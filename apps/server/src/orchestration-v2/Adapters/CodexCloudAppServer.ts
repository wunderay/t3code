import * as HostProcess from "@t3tools/shared/HostProcess";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as CodexClient from "effect-codex-app-server/client";
import type * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

import {
  CODEX_CLOUD_URL,
  type CodexCloudLaunch,
  type CodexCloudTurnInput,
  type CodexExecEvent,
  makeRunTurn,
} from "../../cloudSessions/codexCloudExec.ts";
import * as CloudThreads from "../../cloudSessions/cloudThreads.ts";
import * as LinkedFiles from "../../linkedFiles.ts";
import * as ProcessRunner from "../../processRunner.ts";

type Frame = { readonly id?: number | string; readonly method?: string; readonly params?: unknown };
type TurnStatus = "completed" | "failed" | "interrupted";

interface ThreadState {
  readonly id: string;
  readonly cwd: string;
  readonly model: string;
  readonly createdAt: number;
  name: string | null;
  cloudId: string | undefined;
  /** Digest of the linked files' text it was last sent. */
  linkedFiles: string | undefined;
  turn: { readonly id: string; readonly fiber: Fiber.Fiber<void> } | undefined;
}

export interface CodexCloudAppServerInput {
  readonly threads: CloudThreads.CloudThreads;
  readonly threadId?: ThreadId;
  readonly offload?: boolean;
  readonly providerInstanceId?: ProviderInstanceId;
  /** The linked files' text now; it goes with the first turn and again once it changes. */
  readonly linkedFiles?: Effect.Effect<LinkedFiles.CloudText | undefined>;
  readonly runTurn: (
    input: Omit<CodexCloudTurnInput, "launch">,
  ) => Effect.Effect<
    { readonly code: number | null; readonly problem: string },
    ProcessRunner.ProcessRunError
  >;
  readonly options?: CodexClient.CodexAppServerClientOptions;
}

const seconds = Clock.currentTimeMillis.pipe(Effect.map((ms) => Math.floor(ms / 1000)));
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" ? (value as Record<string, unknown>) : {};
const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** A result with work that must follow the reply. */
class Reply {
  readonly result: object;
  readonly after: Effect.Effect<unknown>;
  constructor(result: object, after: Effect.Effect<unknown>) {
    this.result = result;
    this.after = after;
  }
}

const NO_OPS = new Set([
  "thread/settings/update",
  "thread/unsubscribe",
  "thread/archive",
  "thread/unarchive",
  "thread/goal/clear",
]);

/**
 * A Codex app-server for threads that run in Codex cloud. The adapter speaks its usual
 * protocol; each turn is one `codex exec --cloud` run, and its JSON events become the
 * notifications a local app-server sends. The CLI decides which activity is available.
 */
export const make = Effect.fn("CodexCloudAppServer.make")(function* (
  input: CodexCloudAppServerInput,
) {
  const scope = yield* Scope.Scope;
  const random = yield* SecureRandom.SecureRandom;
  const platform = yield* HostProcess.Platform;
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);
  const nowMs = () => Effect.runSyncWith(context)(Clock.currentTimeMillis);
  const toClient = yield* Queue.unbounded<Uint8Array, Cause.Done<void>>();
  yield* Scope.addFinalizer(scope, Queue.end(toClient));
  const encoder = new TextEncoder();
  const send = (frame: object) =>
    Queue.offerUnsafe(toClient, encoder.encode(`${JSON.stringify(frame)}\n`));
  const notify = (method: string, params: object) => send({ method, params });
  const threads = new Map<string, ThreadState>();

  const threadOf = (state: ThreadState) => ({
    id: state.id,
    sessionId: state.id,
    forkedFromId: null,
    parentThreadId: null,
    preview: "",
    ephemeral: false,
    projectId: null,
    modelProvider: "openai",
    model: state.model,
    reasoningEffort: null,
    createdAt: state.createdAt,
    updatedAt: state.createdAt,
    status: state.turn === undefined ? { type: "idle" } : { type: "active", activeFlags: [] },
    path: null,
    cwd: state.cwd,
    cliVersion: "cloud",
    source: "exec",
    name: state.name,
    turns: [],
  });
  const opened = (state: ThreadState) => ({
    thread: threadOf(state),
    model: state.model,
    modelProvider: "openai",
    cwd: state.cwd,
    approvalPolicy: "never",
    approvalsReviewer: "user",
    sandbox: { type: "dangerFullAccess" },
  });

  const open = (
    id: string,
    params: Record<string, unknown>,
    createdAt: number,
    stored?: CloudThreads.CloudThread,
  ) => {
    const known = threads.get(id);
    if (known) return known;
    const state: ThreadState = {
      id,
      cwd: text(params.cwd) ?? "",
      model: text(params.model) ?? "",
      createdAt,
      name: null,
      cloudId: stored?.sessionId,
      linkedFiles: stored?.linkedFiles,
      turn: undefined,
    };
    threads.set(id, state);
    return state;
  };

  const runTurn = Effect.fn("CodexCloudAppServer.runTurn")(function* (
    state: ThreadState,
    turnId: string,
    prompt: string,
    images: ReadonlyArray<string>,
    effort: string | undefined,
  ) {
    const startedAt = yield* seconds;
    const items: Array<object> = [];
    let failure: string | undefined;
    let saved: Fiber.Fiber<void> | undefined;
    const linked = yield* input.linkedFiles ?? Effect.undefined;
    const startedItems = new Set<string>();
    const item = (event: CodexExecEvent) => {
      const source = event.item;
      if (source === undefined) return;
      const id = turnId + ":" + source.id;
      const status =
        source.status === "failed" || source.status === "declined" ? "failed" : "completed";
      if (source.type === "error" || source.type === "warning") {
        notify("warning", {
          threadId: state.id,
          message: source.message ?? source.text ?? source.type,
        });
        return;
      }
      const activity = () => {
        switch (source.type) {
          case "command_execution":
            return {
              id,
              type: "commandExecution",
              command: source.command ?? "",
              cwd: state.cwd,
              commandActions: [],
              status,
              aggregatedOutput: source.aggregated_output ?? "",
              exitCode: source.exit_code ?? null,
            };
          case "web_search":
            return { id, type: "webSearch", query: source.query ?? "" };
          case "todo_list":
            return {
              id,
              type: "plan",
              text:
                source.items
                  ?.map((task) => (task.completed ? "- [x] " : "- [ ] ") + task.text)
                  .join("\n") ??
                source.text ??
                "",
            };
          case "context_compaction":
            return { id, type: "contextCompaction" };
          default: {
            const summary =
              source.changes?.map((change) => change.kind + " " + change.path).join("\n") ??
              source.message ??
              source.text;
            return {
              id,
              type: "dynamicToolCall",
              tool: source.tool ?? source.type,
              namespace: source.server ?? "Codex",
              arguments: {},
              status,
              success: status === "completed",
              contentItems: summary ? [{ type: "inputText", text: summary }] : [],
            };
          }
        }
      };
      const converted =
        source.type === "agent_message"
          ? {
              type: "agentMessage",
              id: `${turnId}:${source.id}`,
              text: source.text ?? "",
              phase: source.phase ?? null,
            }
          : source.type === "reasoning"
            ? {
                type: "reasoning",
                id: `${turnId}:${source.id}`,
                summary: [source.text ?? ""],
                content: [],
              }
            : activity();
      const at = { threadId: state.id, turnId };
      const started =
        converted.type === "agentMessage"
          ? { ...converted, text: "" }
          : converted.type === "reasoning"
            ? { ...converted, summary: [] }
            : "status" in converted
              ? { ...converted, status: "inProgress" }
              : converted;
      const ms = nowMs();
      if (!startedItems.has(id)) {
        notify("item/started", { ...at, startedAtMs: ms, item: started });
        startedItems.add(id);
      }
      if (event.type !== "item.completed") return;
      notify("item/completed", { ...at, completedAtMs: ms, item: converted });
      items.push(converted);
    };
    const onEvent = (event: CodexExecEvent) => {
      if (event.type === "thread.started" && event.thread_id && state.cloudId === undefined) {
        state.cloudId = event.thread_id;
        const sessionId = event.thread_id;
        saved = runFork(
          Clock.currentTimeMillis.pipe(
            Effect.flatMap((startedMs) =>
              input.threads.put({
                nativeThreadId: state.id,
                sessionId,
                ...(input.threadId ? { threadId: input.threadId } : {}),
                ...(input.providerInstanceId
                  ? { providerInstanceId: input.providerInstanceId }
                  : {}),
                url: CODEX_CLOUD_URL,
                title: state.name ?? prompt.trim().split(/\r?\n/, 1)[0]?.slice(0, 80) ?? "",
                startedAt: startedMs,
              }),
            ),
            Effect.catchCause(() =>
              Effect.sync(() => {
                failure =
                  "Cannot save the Codex cloud session. Check available storage before resuming.";
              }),
            ),
          ),
        );
      } else if (
        event.type === "thread.started" &&
        event.thread_id &&
        event.thread_id !== state.cloudId
      )
        failure = "Codex resumed a different cloud session.";
      else if (event.type === "item.started" || event.type === "item.completed") item(event);
      else if (event.type === "warning" && event.message)
        notify("warning", { threadId: state.id, message: event.message });
      else if (event.type === "turn.failed")
        failure ??= event.error?.message ?? "Codex cloud failed.";
      else if (event.type === "error") failure ??= event.message ?? "Codex cloud failed.";
    };
    const finish = (status: TurnStatus) =>
      Effect.map(seconds, (completedAt) => {
        state.turn = undefined;
        notify("turn/completed", {
          threadId: state.id,
          turn: {
            id: turnId,
            items,
            itemsView: "summary",
            status,
            error: status === "failed" ? { message: failure ?? "Codex cloud failed." } : null,
            startedAt,
            completedAt,
            durationMs: (completedAt - startedAt) * 1000,
          },
        });
      });
    return yield* input
      .runTurn({
        cwd: state.cwd,
        prompt: LinkedFiles.withCloudText(prompt, linked, state.linkedFiles),
        resume: state.cloudId,
        model: state.model || undefined,
        effort,
        images,
        onEvent,
      })
      .pipe(
        Effect.tap(() => (saved ? Fiber.join(saved) : Effect.void)),
        Effect.flatMap(({ code, problem }) => {
          if (code !== 0) failure ??= problem || `Codex exited with ${String(code)}.`;
          if (input.offload && state.cloudId === undefined)
            failure ??= "Codex did not provide a cloud session to resume.";
          if (failure !== undefined) return finish("failed");
          // A resume may omit thread.started, and a turn can still fail after that event.
          if (!linked || linked.digest === state.linkedFiles) return finish("completed");
          state.linkedFiles = linked.digest;
          return input.threads.get(state.id, input.offload ? input.threadId : undefined).pipe(
            Effect.flatMap((stored) =>
              stored ? input.threads.put({ ...stored, linkedFiles: linked.digest }) : Effect.void,
            ),
            Effect.ignoreCause({ log: true }),
            Effect.andThen(finish("completed")),
          );
        }),
        Effect.catchCause(() => {
          failure ??= "Codex could not be run.";
          return finish("failed");
        }),
        Effect.onInterrupt(() => finish("interrupted")),
      );
  });

  const storedSession = Effect.fn("CodexCloudAppServer.storedSession")(function* (id: string) {
    const stored = yield* input.threads
      .get(id, input.offload ? input.threadId : undefined)
      .pipe(Effect.mapError(() => "Cannot read the saved Codex cloud session."));
    if (stored?.providerInstanceId && stored.providerInstanceId !== input.providerInstanceId)
      return yield* Effect.fail("This cloud session belongs to another Codex account.");
    return stored;
  });

  const request = Effect.fn("CodexCloudAppServer.request")(function* (
    method: string,
    params: Record<string, unknown>,
  ) {
    const now = yield* seconds;
    switch (method) {
      case "initialize":
        return {
          userAgent: "codex-cloud",
          codexHome: "",
          platformFamily: platform === "win32" ? "windows" : "unix",
          platformOs: platform,
        };
      case "config/read":
        return { config: {}, origins: {} };
      case "thread/start": {
        const id = yield* random.uuidV4();
        const stored = input.offload ? yield* storedSession(id) : undefined;
        return opened(open(id, params, now, stored));
      }
      case "thread/resume":
      case "thread/read": {
        const id = text(params.threadId) ?? "";
        const state = open(id, params, now, yield* storedSession(id));
        return method === "thread/read" ? { thread: threadOf(state) } : opened(state);
      }
      case "thread/name/set": {
        const state = threads.get(text(params.threadId) ?? "");
        if (state) state.name = text(params.name) ?? null;
        return {};
      }
      case "turn/start": {
        const state = threads.get(text(params.threadId) ?? "");
        if (state === undefined) return yield* Effect.fail("This cloud thread is not open.");
        if (state.turn !== undefined)
          return yield* Effect.fail("This cloud thread is already running a turn.");
        const inputs = Array.isArray(params.input) ? params.input.map(record) : [];
        const prompt = inputs.flatMap((part) => text(part.text) ?? []).join("\n\n");
        const images = inputs.flatMap((part) =>
          part.type === "localImage" ? (text(part.path) ?? []) : [],
        );
        const turnId = yield* random.uuidV4();
        const turn = {
          id: turnId,
          items: [],
          itemsView: "notLoaded",
          status: "inProgress",
          error: null,
          startedAt: now,
          completedAt: null,
          durationMs: null,
        };
        const userMessage = {
          type: "userMessage",
          id: yield* random.uuidV4(),
          clientId: null,
          content: [{ type: "text", text: prompt, text_elements: [] }],
        };
        const at = { threadId: state.id, turnId };
        const go = yield* Deferred.make<void>();
        const fiber = yield* Deferred.await(go).pipe(
          Effect.andThen(runTurn(state, turnId, prompt, images, text(params.effort))),
          Effect.forkIn(scope),
        );
        state.turn = { id: turnId, fiber };
        // Codex answers turn/start before it reports the turn.
        return new Reply(
          { turn },
          Effect.sync(() => {
            notify("turn/started", { threadId: state.id, turn });
            const ms = nowMs();
            notify("item/started", { ...at, startedAtMs: ms, item: userMessage });
            notify("item/completed", { ...at, completedAtMs: ms, item: userMessage });
          }).pipe(Effect.andThen(Deferred.succeed(go, undefined))),
        );
      }
      case "turn/interrupt": {
        const state = threads.get(text(params.threadId) ?? "");
        // Stopping the CLI ends the turn here; the cloud may finish it anyway.
        if (state?.turn) yield* Fiber.interrupt(state.turn.fiber);
        return {};
      }
      default:
        if (NO_OPS.has(method)) return {};
        return yield* Effect.fail(`Codex cloud threads do not support ${method}.`);
    }
  });

  const handle = (frame: Frame) => {
    if (frame.id === undefined || frame.method === undefined) return Effect.void;
    const id = frame.id;
    return request(frame.method, record(frame.params)).pipe(
      Effect.matchEffect({
        onSuccess: (result) =>
          result instanceof Reply
            ? Effect.sync(() => send({ id, result: result.result })).pipe(
                Effect.andThen(result.after),
              )
            : Effect.sync(() => send({ id, result })),
        onFailure: (message) =>
          Effect.sync(() => send({ id, error: { code: -32601, message: String(message) } })),
      }),
      Effect.forkIn(scope),
      Effect.asVoid,
    );
  };

  const decoder = new TextDecoder();
  let pending = "";
  const stdio = Stdio.make({
    args: Effect.succeed([]),
    stdin: Stream.fromQueue(toClient),
    stdout: () =>
      Sink.forEach((chunk: string | Uint8Array) => {
        pending += typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        return Effect.forEach(
          lines.filter((line) => line.trim()),
          (line) => handle(JSON.parse(line) as Frame),
          { discard: true },
        );
      }),
    stderr: () => Sink.drain,
  });

  return yield* CodexClient.make(stdio, input.options ?? {});
});

/** Opens the cloud app-server for an instance with "Run in Codex cloud" on. */
export const makeFactory = Effect.fn("CodexCloudAppServer.makeFactory")(function* (input: {
  readonly stateDir: string;
  readonly launch: CodexCloudLaunch;
  readonly linkedFiles?: Effect.Effect<LinkedFiles.CloudText | undefined>;
}) {
  const runner = yield* Effect.serviceOption(ProcessRunner.ProcessRunner);
  // Without one no thread can run in the cloud, so none is offered.
  if (Option.isNone(runner)) return undefined;
  const runCloudTurn = yield* makeRunTurn;
  const threads = yield* CloudThreads.make(input.stateDir, "codex");
  const random = yield* SecureRandom.SecureRandom;
  return {
    /** A new cloud thread starts in `environment`; Codex picks one from the repository without it. */
    open: (
      threadId: ThreadId,
      providerInstanceId: ProviderInstanceId,
      environment?: string,
      offload = false,
    ) =>
      make({
        threads,
        ...(input.linkedFiles === undefined ? {} : { linkedFiles: input.linkedFiles }),
        offload,
        threadId,
        providerInstanceId,
        runTurn: (turn) =>
          runCloudTurn(runner.value, {
            ...turn,
            ...(environment === undefined ? {} : { environment }),
            launch: input.launch,
          }),
      }).pipe(Effect.provideService(SecureRandom.SecureRandom, random)),
  };
});
