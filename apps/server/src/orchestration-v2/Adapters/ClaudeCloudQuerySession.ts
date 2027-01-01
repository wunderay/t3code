import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { CloudSessionError } from "@t3tools/contracts/cloudSession";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Fiber from "effect/Fiber";
import * as HttpClient from "effect/http/HttpClient";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import { cloudPrompts, cloudSessions } from "./claudeProviderCard.ts";
import * as ClaudeCloudClient from "../../cloudSessions/claudeCloudClient.ts";
import * as CloudThreads from "../../cloudSessions/cloudThreads.ts";
import * as LinkedFiles from "../../linkedFiles.ts";
import { makeSessionReader } from "../../coordinator/cloud/claudeCloud.ts";
import * as ProcessRunner from "../../processRunner.ts";
import {
  ClaudeAgentSdkQueryRunnerError,
  type ClaudeAgentSdkQueryOptions,
  type ClaudeAgentSdkQuerySession,
} from "./ClaudeAdapterSupport.ts";

const POLL_INTERVAL = 1_500;
const EVENT_PAGE = 100;
const PermissionRequest = Schema.Struct({
  type: Schema.Literal("control_request"),
  request_id: Schema.String,
  request: Schema.Struct({
    subtype: Schema.Literal("can_use_tool"),
    tool_name: Schema.String,
    tool_use_id: Schema.String,
    input: Schema.Record(Schema.String, Schema.Unknown),
    server_ask_title: Schema.optional(Schema.String),
  }),
});
const permissionRequest = Schema.decodeUnknownOption(PermissionRequest);
const settledRequest = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Struct({
      type: Schema.Literal("control_response"),
      response: Schema.Struct({ request_id: Schema.String }),
    }),
    Schema.Struct({ type: Schema.Literal("control_cancel_request"), request_id: Schema.String }),
  ]),
);
// Authentication and protocol failures still end the turn after about a minute.
const MAX_POLL_FAILURES = 40;
const isCloudSessionError = Schema.is(CloudSessionError);
const FORWARDED = new Set([
  "assistant",
  "user",
  "system",
  "result",
  "stream_event",
  "rate_limit_event",
  "tool_progress",
  "tool_use_summary",
  "prompt_suggestion",
  "conversation_reset",
]);
const STOPPED =
  "Stopped here. Claude Code cloud has no stop the CLI can send, so the session may still be working; open it at claude.ai/code to stop it there.";

const runnerError = (method: string) => (cause: unknown) =>
  new ClaudeAgentSdkQueryRunnerError({ method, cause });

type Payload = { readonly type?: unknown; readonly message?: { readonly content?: unknown } };

/** The text of a prompt; the CLI sends text only, so other blocks are named, not sent. */
export const promptText = (message: SDKUserMessage) => {
  const content = message.message.content;
  if (typeof content === "string") return content;
  return content
    .map((block) =>
      block.type === "text" ? block.text : `[${block.type} not sent to Claude Code cloud]`,
    )
    .join("\n");
};

/**
 * The SDK message a cloud event carries, under this thread's session id, or undefined
 * for what a local query would not yield: protocol traffic and the echo of a prompt.
 * Claude can accept several prompts in one turn. Translate the cloud's echoes
 * back to local IDs so the adapter can acknowledge steers and match results.
 */
export const cloudMessage = (
  payload: unknown,
  nativeThreadId: string,
  promptUuids: readonly string[] = [],
): SDKMessage | undefined => {
  if (typeof payload !== "object" || payload === null) return undefined;
  const { type, message } = payload as Payload;
  if (typeof type !== "string" || !FORWARDED.has(type)) return undefined;
  if (type === "user") {
    const content = message?.content;
    const toolResult =
      Array.isArray(content) &&
      content.some(
        (block) => typeof block === "object" && block !== null && block.type === "tool_result",
      );
    if (!toolResult) return undefined;
  }
  const prompt =
    promptUuids.length > 0
      ? { user_message_uuid: promptUuids[0], user_message_uuids: promptUuids }
      : {};
  return { ...(payload as object), ...prompt, session_id: nativeThreadId } as SDKMessage;
};

/**
 * A Claude query that runs in a Claude Code cloud session. The first prompt creates the
 * session, later ones are sent with `claude -p --cloud`, and replies are polled from the
 * session's events while a turn is out.
 */
export const open = Effect.fn("ClaudeCloudQuerySession.open")(function* (input: {
  readonly nativeThreadId: string;
  readonly title: string;
  readonly threadId?: ThreadId;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly branch?: string;
  readonly options: ClaudeAgentSdkQueryOptions;
  readonly environment?: { readonly id: string; readonly kind?: string | null | undefined };
  /** The linked files' text now; it goes with the first message and again once it changes. */
  readonly linkedFiles?: Effect.Effect<LinkedFiles.CloudText | undefined>;
  readonly client: ClaudeCloudClient.ClaudeCloudClient;
  readonly threads: CloudThreads.CloudThreads;
  readonly readToken: Effect.Effect<string | undefined>;
  readonly uuid: Effect.Effect<string>;
}) {
  const launch = {
    binary: input.options.pathToClaudeCodeExecutable ?? "claude",
    env: input.options.env ?? process.env,
  };
  const cwd = input.options.cwd ?? ".";
  const queue = yield* Queue.unbounded<SDKMessage, ClaudeAgentSdkQueryRunnerError | Cause.Done>();
  const scope = yield* Scope.make();
  const seen = new Set<string>();
  let session = yield* input.threads
    .get(input.nativeThreadId, input.branch ? input.threadId : undefined)
    .pipe(Effect.mapError(runnerError("cloudResume")));
  if (session?.providerInstanceId && session.providerInstanceId !== input.providerInstanceId)
    return yield* runnerError("cloudResume")("This session belongs to another Claude account.");
  let poller: Fiber.Fiber<void> | undefined;
  let lastResult: object | undefined;
  const sends = Semaphore.makeUnsafe(1);
  type Prompt = { text: string; uuid: string | undefined; cloudUuid?: string };
  let pending: Prompt[] = [];
  let idleTicks = 0;
  const external = new Set<string>();

  const readEvents = Effect.gen(function* () {
    const token = yield* input.readToken;
    if (!session || !token)
      return yield* new ClaudeAgentSdkQueryRunnerError({
        method: "cloudEvents",
        cause: "No Claude sign-in token to read the cloud session with.",
      });
    return yield* input.client
      .events({ token, sessionId: session.sessionId, limit: EVENT_PAGE, cursor: session.cursor })
      .pipe(Effect.mapError(runnerError("cloudEvents")));
  });

  if (session && session.cursor === undefined) {
    const history = yield* readEvents;
    const cursor = history.at(-1)?.sequence_num;
    if (cursor !== undefined) session = { ...session, cursor };
    for (const event of history) {
      seen.add(event.event_id);
      // A prompt already running on reopen can finish before our first local echo.
      const payload = event.payload;
      if (!payload || typeof payload !== "object") continue;
      const frame = payload as { type?: string; uuid?: string; user_message_uuid?: string };
      if (frame.type === "user") external.add(frame.uuid ?? event.event_id);
      if (frame.type === "result" && frame.user_message_uuid)
        external.delete(frame.user_message_uuid);
    }
  }

  const outstanding = new Map<string, Fiber.Fiber<void>>();
  const handlePermission = Effect.fn("ClaudeCloudQuerySession.handlePermission")(function* (
    sessionId: string,
    frame: typeof PermissionRequest.Type,
  ) {
    const { request, request_id: requestId } = frame;
    const canUseTool = input.options.canUseTool;
    if (!canUseTool || outstanding.has(requestId)) return;
    const reply = Effect.gen(function* () {
      const result = yield* Effect.tryPromise({
        try: (signal) =>
          Promise.resolve(
            canUseTool(request.tool_name, request.input, {
              signal,
              requestId,
              toolUseID: request.tool_use_id,
              suppressAlwaysAllowRule: true,
              ...(request.server_ask_title ? { title: request.server_ask_title } : {}),
            }),
          ),
        catch: runnerError("cloudPermission"),
      });
      if (result === null)
        return yield* runnerError("cloudPermission")("Missing permission decision.");
      const token = yield* input.readToken;
      if (!token) return yield* runnerError("cloudPermission")("Claude is no longer signed in.");
      const uuid = yield* input.uuid;
      yield* input.client
        .respond({ token, sessionId, requestId, uuid, result })
        .pipe(Effect.mapError(runnerError("cloudPermission")));
    });
    const fiber = yield* reply.pipe(
      Effect.catch((error) => Queue.fail(queue, error)),
      Effect.ensuring(Effect.sync(() => outstanding.delete(requestId))),
      Effect.asVoid,
      Effect.forkIn(scope),
    );
    if (!fiber.pollUnsafe()) outstanding.set(requestId, fiber);
  });

  // Track the cloud copy of a local prompt. A result from another client must
  // never acknowledge a prompt that T3 has just sent.
  const pollOnce = Effect.gen(function* () {
    const page = yield* readEvents;
    const answered = new Set<string>();
    for (const event of page) {
      const settled = settledRequest(event.payload);
      if (Option.isSome(settled)) {
        const frame = settled.value;
        const id = frame.type === "control_response" ? frame.response.request_id : frame.request_id;
        answered.add(id);
        const waiting = outstanding.get(id);
        if (waiting) yield* Fiber.interrupt(waiting);
      }
    }
    for (const event of page) {
      if (seen.has(event.event_id)) continue;
      seen.add(event.event_id);
      const payload = event.payload;
      if (!payload || typeof payload !== "object") continue;
      const permission = permissionRequest(payload);
      if (session && Option.isSome(permission) && !answered.has(permission.value.request_id)) {
        yield* handlePermission(session.sessionId, permission.value);
        continue;
      }
      const frame = payload as Payload & {
        uuid?: string;
        user_message_uuid?: string;
        user_message_uuids?: unknown;
        isSynthetic?: boolean;
        is_virtual?: boolean;
        parent_tool_use_id?: unknown;
      };
      const blocks = frame.message?.content;
      const content =
        Array.isArray(blocks) &&
        blocks.every((b) => b?.type === "text" && typeof b.text === "string")
          ? blocks.map((b) => b.text).join("\n")
          : blocks;
      if (
        frame.type === "user" &&
        typeof content === "string" &&
        !frame.isSynthetic &&
        !frame.is_virtual &&
        !frame.parent_tool_use_id
      ) {
        const own = pending.find((p) => !p.cloudUuid && content.trim() === p.text.trim());
        if (own) {
          own.cloudUuid = frame.uuid ?? event.event_id;
        } else if (content.trim()) {
          const remote = {
            ...frame,
            session_id: input.nativeThreadId,
            uuid: frame.uuid ?? event.event_id,
          } as SDKMessage;
          external.add(frame.uuid ?? event.event_id);
          cloudPrompts.set(remote, content);
          yield* Queue.offer(queue, remote);
        }
        idleTicks = 0;
        continue;
      }
      const owners = Array.isArray(frame.user_message_uuids)
        ? frame.user_message_uuids.filter((id): id is string => typeof id === "string")
        : [];
      if (frame.user_message_uuid) owners.push(frame.user_message_uuid);
      const local = pending.filter((p) => p.cloudUuid && owners.includes(p.cloudUuid));
      if (frame.type === "result") {
        const foreign = owners.some((id) => external.has(id));
        for (const id of owners) external.delete(id);
        if (pending.length && !local.length) {
          if (foreign || (owners.length && pending.some((p) => p.cloudUuid))) continue;
          // A legacy result with no IDs cannot acknowledge a newer, unread steer.
          const echoed = pending.filter((p) => p.cloudUuid);
          local.push(...(echoed.length ? echoed : [pending[0]!]));
        }
      }
      const message = cloudMessage(
        payload,
        input.nativeThreadId,
        local.flatMap((p) => (p.uuid ? [p.uuid] : [])),
      );
      if (!message) continue;
      if (session && message.type === "system") cloudSessions.set(message, session.sessionId);
      idleTicks = 0;
      if (message.type === "result") {
        lastResult = message;
        pending = pending.filter((p) => !local.includes(p));
      }
      yield* Queue.offer(queue, message);
    }
    const cursor = page.at(-1)?.sequence_num;
    const advanced = cursor !== undefined && cursor !== session?.cursor;
    if (session && advanced) {
      session = { ...session, cursor };
      // After a restart an unanswered request must be offered again.
      if (!outstanding.size)
        yield* input.threads.put(session).pipe(Effect.ignoreCause({ log: true }));
    }
    // Legacy replies without a sequence use a rolling latest page.
    if (seen.size > EVENT_PAGE * 3) {
      seen.clear();
      for (const event of page) seen.add(event.event_id);
    }
    return page.length === EVENT_PAGE && advanced;
  });

  const follow = Effect.gen(function* () {
    let failures = 0;
    let interval = POLL_INTERVAL;
    while (true) {
      yield* Effect.sleep(interval);
      // Stay responsive after a turn, then reduce requests for quiet sessions.
      if (!pending.length) {
        idleTicks++;
        const every = idleTicks <= 80 ? 2 : idleTicks <= 400 ? 10 : 40;
        if (idleTicks % every !== 0) continue;
      }
      const looked = yield* pollOnce.pipe(Effect.repeat({ while: (more) => more }), Effect.exit);
      if (Exit.isSuccess(looked) || !pending.length) {
        interval = POLL_INTERVAL;
        failures = 0;
        continue;
      }
      const error = Option.getOrElse(Cause.findErrorOption(looked.cause), () =>
        runnerError("cloudEvents")(looked.cause),
      );
      // The job keeps running during an outage. Retry only the event read from
      // its last cursor, never the prompt, the job or an approval.
      failures++;
      if (input.branch && isCloudSessionError(error.cause) && error.cause.retryable) {
        interval = Math.min(30_000, interval * 2);
        if (failures === 3) {
          const notice = cloudMessage(
            {
              type: "system",
              subtype: "notification",
              uuid: yield* input.uuid,
              text: "Reconnecting to Claude Code cloud. The task has not been sent again.",
            },
            input.nativeThreadId,
          );
          if (notice) yield* Queue.offer(queue, notice);
        }
        continue;
      }
      interval = POLL_INTERVAL;
      if (failures >= MAX_POLL_FAILURES) {
        yield* Queue.fail(queue, error);
        return;
      }
    }
  });

  const startFollowing = Effect.suspend(() =>
    poller === undefined || poller.pollUnsafe() !== undefined
      ? follow.pipe(
          Effect.forkIn(scope),
          Effect.tap((fiber) => Effect.sync(() => (poller = fiber))),
          Effect.asVoid,
        )
      : Effect.void,
  );

  const offer = Effect.fn("ClaudeCloudQuerySession.offer")(function* (
    message: SDKUserMessage,
    onQueued?: () => void,
  ) {
    const own = promptText(message);
    // Anything after a slash command would be its argument, so the text waits for a later message.
    const linked = own.trimStart().startsWith("/")
      ? undefined
      : yield* input.linkedFiles ?? Effect.undefined;
    const text = LinkedFiles.withCloudText(own, linked, session?.linkedFiles);
    const prompt = { text, uuid: message.uuid };
    if (session) {
      pending.push(prompt);
      yield* input.client.send({ launch, cwd, sessionId: session.sessionId, text }).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            pending = pending.filter((p) => p !== prompt);
          }),
        ),
        Effect.mapError(runnerError("cloudSend")),
      );
      if (text !== own && linked !== undefined) {
        session = { ...session, linkedFiles: linked.digest };
        yield* input.threads.put(session).pipe(Effect.ignoreCause({ log: true }));
      }
    } else {
      const created = yield* input.client
        .create({
          launch,
          cwd,
          prompt: text,
          promptWithoutLinks: own,
          name: input.title,
          model: input.options.model,
          ...(input.branch ? { branch: input.branch } : {}),
          ...(input.branch ||
          input.options.permissionMode === "bypassPermissions" ||
          input.options.permissionMode === "acceptEdits"
            ? { permissionMode: "acceptEdits" as const }
            : {}),
          ...(input.environment === undefined ? {} : { environment: input.environment }),
        })
        .pipe(Effect.mapError(runnerError("cloudCreate")));
      session = {
        nativeThreadId: input.nativeThreadId,
        sessionId: created.id,
        cursor: "0",
        ...(linked === undefined || created.omittedLinkedFiles
          ? {}
          : { linkedFiles: linked.digest }),
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.providerInstanceId ? { providerInstanceId: input.providerInstanceId } : {}),
        url: created.url,
        title: input.title,
        startedAt: yield* Clock.currentTimeMillis,
      };
      yield* input.threads.put(session).pipe(Effect.mapError(runnerError("cloudSave")));
      pending.push(created.omittedLinkedFiles ? { ...prompt, text: own } : prompt);
    }
    onQueued?.();
    yield* startFollowing;
  }, sends.withPermits(1));

  const unsupported = (method: string) =>
    Effect.fail(
      new ClaudeAgentSdkQueryRunnerError({
        method,
        cause: `${method} is not available in a Claude Code cloud session.`,
      }),
    );

  return {
    messages: Stream.fromQueue(queue),
    offer,
    // The cloud session keeps the model and settings it was created with.
    setModel: () => Effect.void,
    applyFlagSettings: () => Effect.void,
    setPermissionMode: () => Effect.void,
    renameSession: () => Effect.void,
    stopTask: () => Effect.void,
    backgroundTasks: () => Effect.succeed(false),
    hasListeningServer: Effect.succeed(false),
    mcpServerStatus: Effect.succeed([]),
    readMcpResource: () => unsupported("readMcpResource"),
    mcpAuthenticate: () => unsupported("mcpAuthenticate"),
    mcpSubmitOAuthCallbackUrl: () => unsupported("mcpSubmitOAuthCallbackUrl"),
    reconnectMcpServer: () => unsupported("reconnectMcpServer"),
    callMcpTool: () => unsupported("callMcpTool"),
    listPermissionRules: Effect.succeed([]),
    interrupt: Effect.gen(function* () {
      if (!pending.length || poller === undefined || poller.pollUnsafe() !== undefined) return;
      pending = [];
      for (const waiting of outstanding.values()) yield* Fiber.interrupt(waiting);
      yield* Fiber.interrupt(poller);
      yield* Queue.offer(queue, {
        ...lastResult,
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        errors: [STOPPED],
        session_id: input.nativeThreadId,
        uuid: yield* input.uuid,
      } as unknown as SDKMessage);
    }),
    close: Scope.close(scope, Exit.void).pipe(Effect.andThen(Queue.end(queue)), Effect.asVoid),
  } satisfies ClaudeAgentSdkQuerySession;
});

export interface ClaudeCloudOpenInput {
  readonly nativeThreadId: string;
  readonly threadId?: ThreadId;
  readonly providerInstanceId?: ProviderInstanceId;
  readonly branch?: string;
  readonly title: string;
  readonly linkedFiles?: Effect.Effect<LinkedFiles.CloudText | undefined>;
  readonly options: ClaudeAgentSdkQueryOptions;
  /** The environment a new session runs in; Claude Code's default without one. */
  readonly environment?: { readonly id: string; readonly kind?: string | null | undefined };
}

/** Opens cloud queries with the instance's Claude config folder for the sign-in token. */
export const makeOpener = Effect.fn("ClaudeCloudQuerySession.makeOpener")(function* (input: {
  readonly stateDir: string;
  readonly configDir: string;
}) {
  // Looked up, not required, so instances without cloud need none of these.
  const pty = yield* Effect.serviceOption(PtyAdapter.PtyAdapter);
  const runner = yield* Effect.serviceOption(ProcessRunner.ProcessRunner);
  const http = yield* Effect.serviceOption(HttpClient.HttpClient);
  // Without them no thread can run in the cloud, so none is offered.
  if (Option.isNone(pty) || Option.isNone(runner) || Option.isNone(http)) return undefined;
  const client = yield* ClaudeCloudClient.make.pipe(
    Effect.provideService(PtyAdapter.PtyAdapter, pty.value),
    Effect.provideService(ProcessRunner.ProcessRunner, runner.value),
    Effect.provideService(HttpClient.HttpClient, http.value),
  );
  const threads = yield* CloudThreads.make(input.stateDir, "claude");
  const reader = yield* makeSessionReader.pipe(
    Effect.provideService(HttpClient.HttpClient, http.value),
  );
  const random = yield* SecureRandom.SecureRandom;
  return (query: ClaudeCloudOpenInput) =>
    open({
      ...query,
      client,
      threads,
      readToken: reader.readToken(input.configDir),
      uuid: random.uuidV4(),
    });
});
