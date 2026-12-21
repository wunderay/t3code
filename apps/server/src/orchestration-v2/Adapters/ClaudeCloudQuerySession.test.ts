import { claudeProviderCard } from "./claudeProviderCard.ts";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type { ClaudeCloudClient, CloudEvent } from "../../cloudSessions/claudeCloudClient.ts";
import type { CloudThread, CloudThreads } from "../../cloudSessions/cloudThreads.ts";
import { cloudMessage, open, promptText } from "./ClaudeCloudQuerySession.ts";

const event = (id: string, payload: object): CloudEvent => ({
  event_id: id,
  event_type: String((payload as { type?: string }).type),
  created_at: "2026-12-12T00:00:00Z",
  payload,
});
const assistant = (text: string) => ({
  type: "assistant",
  session_id: "cloud-internal",
  message: { role: "assistant", content: [{ type: "text", text }] },
});
const result = { type: "result", subtype: "success", session_id: "cloud-internal" };
const prompt = (content: string) =>
  ({ type: "user", message: { role: "user", content }, parent_tool_use_id: null }) as never;

const fakes = (input: {
  readonly stored?: CloudThread;
  readonly events: Array<CloudEvent>;
  readonly calls: Array<string>;
}) => {
  let stored = input.stored;
  const client: ClaudeCloudClient = {
    create: (create) =>
      Effect.sync(() => {
        input.calls.push(`create ${create.prompt}`);
        return { id: "session_new", url: "https://claude.ai/code/session_new" };
      }),
    send: (send) => Effect.sync(() => void input.calls.push(`send ${send.sessionId} ${send.text}`)),
    events: () => Effect.sync(() => [...input.events]),
  };
  const threads = {
    all: Effect.sync(() => (stored ? [stored] : [])),
    get: () => Effect.sync(() => stored),
    put: (thread: CloudThread) => Effect.sync(() => void (stored = thread)),
  } as unknown as CloudThreads;
  return { client, threads, stored: () => stored };
};

const openWith = (fake: ReturnType<typeof fakes>) =>
  open({
    nativeThreadId: "thread-1",
    title: "Fix the bug",
    options: { cwd: "/repo" } as never,
    client: fake.client,
    threads: fake.threads,
    readToken: Effect.succeed("token"),
    uuid: Effect.succeed("uuid-1"),
  });

it("sends a prompt's text and names what it cannot send", () => {
  assert.equal(promptText(prompt("hello")), "hello");
  assert.equal(
    promptText({
      type: "user",
      message: {
        role: "user",
        content: [
          { type: "text", text: "look" },
          { type: "image", source: { type: "base64", media_type: "image/png", data: "" } },
        ],
      },
      parent_tool_use_id: null,
    } as never),
    "look\n[image not sent to Claude Code cloud]",
  );
});

it("forwards SDK messages under the thread's id and drops prompt echoes and protocol", () => {
  assert.equal(cloudMessage(assistant("hi"), "thread-1")?.session_id, "thread-1");
  assert.isUndefined(cloudMessage({ type: "control_response", response: {} }, "thread-1"));
  assert.isUndefined(
    cloudMessage({ type: "user", message: { role: "user", content: "the prompt" } }, "thread-1"),
  );
  assert.equal(
    cloudMessage(
      {
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "t", content: "" }],
        },
      },
      "thread-1",
    )?.type,
    "user",
  );
});

it("names the prompt sent here in a result, not the cloud's copy of it", () => {
  const message = cloudMessage(
    { ...result, user_message_uuid: "cloud-copy", user_message_uuids: ["cloud-copy"] },
    "thread-1",
    "prompt-1",
  );
  assert.deepInclude(message, {
    user_message_uuid: "prompt-1",
    user_message_uuids: ["prompt-1"],
  });
});

it.effect("creates the session from the first prompt and streams its turn to the result", () =>
  Effect.gen(function* () {
    const calls: Array<string> = [];
    const events: Array<CloudEvent> = [];
    const fake = fakes({ events, calls });
    const query = yield* openWith(fake);
    const seen = yield* query.messages.pipe(
      Stream.takeUntil((message: SDKMessage) => message.type === "result"),
      Stream.runCollect,
      Effect.forkChild,
    );
    yield* query.offer(prompt("Fix the bug"));
    events.push(
      event("1", { type: "user", message: { role: "user", content: "Fix the bug" } }),
      event("2", assistant("Done.")),
      event("3", result),
    );
    yield* TestClock.adjust("2 seconds");
    const messages = yield* Fiber.join(seen);
    assert.deepEqual(calls, ["create Fix the bug"]);
    assert.deepEqual(
      messages.map((message) => message.type),
      ["assistant", "result"],
    );
    assert.equal(fake.stored()?.sessionId, "session_new");
  }),
);

it.effect("sends later prompts to the stored session and skips what it already held", () =>
  Effect.gen(function* () {
    const calls: Array<string> = [];
    const events = [event("old", assistant("Earlier reply")), event("old-r", result)];
    const fake = fakes({
      events,
      calls,
      stored: {
        nativeThreadId: "thread-1",
        sessionId: "session_1",
        url: "https://claude.ai/code/session_1",
        title: "Fix the bug",
        startedAt: 0,
      },
    });
    const query = yield* openWith(fake);
    const seen = yield* query.messages.pipe(
      Stream.takeUntil((message: SDKMessage) => message.type === "result"),
      Stream.runCollect,
      Effect.forkChild,
    );
    yield* query.offer(prompt("And the test"));
    events.push(event("4", assistant("Test added.")), event("5", result));
    yield* TestClock.adjust("2 seconds");
    const messages = yield* Fiber.join(seen);
    assert.deepEqual(calls, ["send session_1 And the test"]);
    assert.deepEqual(
      messages.map((message) => (message.type === "assistant" ? "Test added." : message.type)),
      ["Test added.", "result"],
    );
  }),
);

it.effect("ends an interrupted turn here with a result that says the cloud may go on", () =>
  Effect.gen(function* () {
    const fake = fakes({ events: [], calls: [] });
    const query = yield* openWith(fake);
    const seen = yield* query.messages.pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);
    yield* query.offer(prompt("Long task"));
    yield* query.interrupt;
    const [stopped] = yield* Fiber.join(seen);
    assert.equal(stopped?.type, "result");
    assert.include(JSON.stringify(stopped), "may still be working");
  }),
);

it.effect(
  "follows another client after a result, preserving the prompt and refusal but not synthetic retries",
  () =>
    Effect.gen(function* () {
      const events: Array<CloudEvent> = [];
      const query = yield* openWith(fakes({ events, calls: [] }));
      const frames: SDKMessage[] = [];
      yield* query.messages.pipe(
        Stream.runForEach((frame) =>
          Effect.sync(() => {
            frames.push(frame);
          }),
        ),
        Effect.forkChild,
      );
      yield* query.offer(prompt("ping"));
      events.push(
        event("1", { type: "user", uuid: "a", message: { content: "ping" } }),
        event("2", { ...result, user_message_uuid: "a" }),
      );
      yield* TestClock.adjust("2 seconds");
      events.push(
        event("3", { type: "user", uuid: "b", message: { content: "a question" } }),
        event("4", { type: "user", isSynthetic: true, message: { content: "retry" } }),
        event("5", {
          type: "system",
          subtype: "model_refusal_no_fallback",
          uuid: "warning",
          original_model: "test",
          api_refusal_category: "category",
          api_refusal_explanation: "Explanation",
          content: "",
        }),
        event("6", { ...result, user_message_uuid: "b" }),
      );
      yield* TestClock.adjust("7 seconds");
      assert.deepEqual(
        frames.map((f) => f.type),
        ["result", "user", "system", "result"],
      );
      assert.equal(claudeProviderCard(frames[1]!)?.message, "a question");
      const warning = claudeProviderCard(frames[2]!);
      assert.equal(warning?.title, "Message flagged");
      assert.equal(warning?.providerCard.details, "test\ncategory\nExplanation");
      assert.equal(warning?.providerCard.claudeSessionId, "session_new");
      assert.equal(Reflect.get(frames[3]!, "user_message_uuid"), "b");
      yield* query.close;
    }),
);

it("limits fallback cards to visible notice fields", () => {
  const card = (subtype: string, extra: object) =>
    claudeProviderCard({ type: "system", subtype, ...extra } as SDKMessage);
  assert.equal(
    card("future_warning", { message: "Visible", private: "hidden" })?.message,
    "Visible",
  );
  assert.isUndefined(card("ui_panes", { content: "internal" }));
  assert.isUndefined(card("task_notification", { summary: "handled elsewhere" }));
  assert.equal(card("notification", { text: "Ready", priority: "high" })?.level, "warning");
});

it.effect.each(["live", "reopened"] as const)(
  "does not acknowledge the local prompt with another client's earlier result (%s)",
  (source) =>
    Effect.gen(function* () {
      const remote = event("1", {
        type: "user",
        uuid: "b",
        message: { content: [{ type: "text", text: "remote" }] },
      });
      const events: Array<CloudEvent> = source === "reopened" ? [remote] : [];
      const query = yield* openWith(
        fakes({
          events,
          calls: [],
          stored: {
            nativeThreadId: "thread-1",
            sessionId: "session_1",
            url: "https://claude.ai/code/session_1",
            title: "Fix the bug",
            startedAt: 1,
          },
        }),
      );
      const frames: SDKMessage[] = [];
      yield* query.messages.pipe(
        Stream.runForEach((frame) =>
          Effect.sync(() => {
            frames.push(frame);
          }),
        ),
        Effect.forkChild,
      );
      yield* query.offer({
        type: "user",
        parent_tool_use_id: null,
        session_id: "thread-1",
        message: { role: "user", content: "local" },
        uuid: "00000000-0000-4000-8000-000000000111",
      });
      events.push(
        ...(source === "live" ? [remote] : []),
        event("2", { ...result, user_message_uuid: "b" }),
        event("3", { type: "user", uuid: "a", message: { content: "local" } }),
      );
      yield* TestClock.adjust("2 seconds");
      assert.deepEqual(
        frames.map((f) => f.type),
        source === "live" ? ["user"] : [],
      );
      events.push(event("4", { ...result, user_message_uuid: "a" }));
      yield* TestClock.adjust("2 seconds");
      assert.deepEqual(
        frames.map((f) => f.type),
        source === "live" ? ["user", "result"] : ["result"],
      );
      assert.equal(
        Reflect.get(frames.at(-1)!, "user_message_uuid"),
        "00000000-0000-4000-8000-000000000111",
      );
      yield* query.close;
    }),
);
