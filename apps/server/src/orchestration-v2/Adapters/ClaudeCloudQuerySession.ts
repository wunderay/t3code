import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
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
import * as Stream from "effect/Stream";

import { cloudPrompts, cloudSessions } from "./claudeProviderCard.ts";
import * as ClaudeCloudClient from "../../cloudSessions/claudeCloudClient.ts";
import * as CloudThreads from "../../cloudSessions/cloudThreads.ts";
import { makeSessionReader } from "../../coordinator/cloud/claudeCloud.ts";
import * as ProcessRunner from "../../processRunner.ts";
import {
  ClaudeAgentSdkQueryRunnerError,
  type ClaudeAgentSdkQueryOptions,
  type ClaudeAgentSdkQuerySession,
} from "./ClaudeAdapterSupport.ts";

const POLL_INTERVAL = "1500 millis";
const EVENT_PAGE = 100;
// Consecutive unread polls before the turn fails; about a minute of Claude not answering.
const MAX_POLL_FAILURES = 40;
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
 * A result names the cloud's copy of the prompt, so it is renamed to the prompt sent here,
 * which is how the adapter tells this turn's result from another's.
 */
export const cloudMessage = (
  payload: unknown,
  nativeThreadId: string,
  promptUuid?: string,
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
    type === "result" && promptUuid !== undefined
      ? { user_message_uuid: promptUuid, user_message_uuids: [promptUuid] }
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
  readonly options: ClaudeAgentSdkQueryOptions;
  readonly environment?: { readonly id: string; readonly kind?: string | null | undefined };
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
  let session = yield* input.threads.get(input.nativeThreadId);
  let poller: Fiber.Fiber<void> | undefined;
  let lastResult: object | undefined;
  let pending: { text: string; uuid: string | undefined; cloudUuid?: string } | undefined;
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
      .events({ token, sessionId: session.sessionId, limit: EVENT_PAGE })
      .pipe(Effect.mapError(runnerError("cloudEvents")));
  });

  // A reopened thread starts after what its session already holds.
  if (session) {
    const history = yield* readEvents.pipe(Effect.orElseSucceed(() => []));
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

  // Track the cloud copy of a local prompt. A result from another client must
  // never acknowledge a prompt that T3 has just sent.
  const pollOnce = Effect.gen(function* () {
    const page = yield* readEvents;
    for (const event of page) {
      if (seen.has(event.event_id)) continue;
      seen.add(event.event_id);
      const payload = event.payload;
      if (!payload || typeof payload !== "object") continue;
      const frame = payload as Payload & {
        uuid?: string;
        user_message_uuid?: string;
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
        if (pending && !pending.cloudUuid && content.trim() === pending.text.trim()) {
          pending.cloudUuid = frame.uuid ?? event.event_id;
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
      const owner = frame.user_message_uuid;
      const elsewhere =
        owner && (external.has(owner) || (pending?.cloudUuid && pending.cloudUuid !== owner));
      if (frame.type === "result" && owner) external.delete(owner);
      // Leave foreign result ids intact while idle. During a local turn its
      // result alone may terminate the turn.
      if (pending && elsewhere && frame.type === "result") continue;
      const message = cloudMessage(payload, input.nativeThreadId, pending?.uuid);
      if (!message) continue;
      if (session && message.type === "system") cloudSessions.set(message, session.sessionId);
      idleTicks = 0;
      if (message.type === "result") {
        lastResult = message;
        pending = undefined;
      }
      yield* Queue.offer(queue, message);
    }
    // The API returns a rolling latest page, so keep memory bounded.
    if (seen.size > EVENT_PAGE * 3) {
      seen.clear();
      for (const event of page) seen.add(event.event_id);
    }
  });

  const follow = Effect.gen(function* () {
    let failures = 0;
    while (true) {
      yield* Effect.sleep(POLL_INTERVAL);
      // Stay responsive after a turn, then reduce requests for quiet sessions.
      if (!pending) {
        idleTicks++;
        const every = idleTicks <= 80 ? 2 : idleTicks <= 400 ? 10 : 40;
        if (idleTicks % every !== 0) continue;
      }
      const looked = yield* pollOnce.pipe(Effect.exit);
      if (Exit.isSuccess(looked) || !pending) {
        failures = 0;
      } else if (++failures >= MAX_POLL_FAILURES) {
        const error = Cause.findErrorOption(looked.cause);
        yield* Queue.fail(
          queue,
          error._tag === "Some" ? error.value : runnerError("cloudEvents")(looked.cause),
        );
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
    const text = promptText(message);
    pending = { text, uuid: message.uuid };
    if (session) {
      yield* input.client.send({ launch, cwd, sessionId: session.sessionId, text }).pipe(
        Effect.onError(() =>
          Effect.sync(() => {
            pending = undefined;
          }),
        ),
        Effect.mapError(runnerError("cloudSend")),
      );
    } else {
      const created = yield* input.client
        .create({
          launch,
          cwd,
          prompt: text,
          name: input.title,
          model: input.options.model,
          ...(input.environment === undefined ? {} : { environment: input.environment }),
        })
        .pipe(Effect.mapError(runnerError("cloudCreate")));
      session = {
        nativeThreadId: input.nativeThreadId,
        sessionId: created.id,
        url: created.url,
        title: input.title,
        startedAt: yield* Clock.currentTimeMillis,
      };
      yield* input.threads.put(session).pipe(Effect.ignoreCause({ log: true }));
    }
    onQueued?.();
    yield* startFollowing;
  });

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
      if (!pending || poller === undefined || poller.pollUnsafe() !== undefined) return;
      pending = undefined;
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
  readonly title: string;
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
