import { claudeProviderCard } from "./claudeProviderCard.ts";
import type { SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { CloudSessionError } from "@t3tools/contracts/cloudSession";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import type { ClaudeCloudClient, CloudEvent } from "../../cloudSessions/claudeCloudClient.ts";
import type { CloudThread, CloudThreads } from "../../cloudSessions/cloudThreads.ts";
import type { CloudText } from "../../linkedFiles.ts";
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
    respond: () => Effect.undefined,
  };
  const threads = {
    all: Effect.sync(() => (stored ? [stored] : [])),
    get: (id: string, assignment?: ThreadId) =>
      Effect.sync(() =>
        (assignment ? stored?.threadId === assignment : stored?.nativeThreadId === id)
          ? stored
          : undefined,
      ),
    put: (thread: CloudThread) => Effect.sync(() => void (stored = thread)),
  } as unknown as CloudThreads;
  return { client, threads, stored: () => stored };
};

const openWith = (
  fake: ReturnType<typeof fakes>,
  options: Partial<Parameters<typeof open>[0]> = {},
) =>
  open({
    nativeThreadId: "thread-1",
    title: "Fix the bug",
    options: { cwd: "/repo" } as never,
    client: fake.client,
    threads: fake.threads,
    readToken: Effect.succeed("token"),
    uuid: Effect.succeed("uuid-1"),
    ...options,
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
    ["prompt-1"],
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

it.effect(
  "requests supported cloud edits for full access without upgrading supervised sessions",
  () =>
    Effect.gen(function* () {
      for (const permissionMode of [
        "bypassPermissions",
        "acceptEdits",
        "plan",
        "default",
        "dontAsk",
      ] as const) {
        const fake = fakes({ events: [], calls: [] });
        const modes: Array<string | undefined> = [];
        const query = yield* openWith(fake, {
          options: { cwd: "/repo", permissionMode } as never,
          client: {
            ...fake.client,
            create: (args) => {
              modes.push(args.permissionMode);
              return fake.client.create(args);
            },
          },
        });
        yield* query.offer(prompt("Fix the bug"));
        yield* query.close;
        assert.deepEqual(modes, [
          permissionMode === "bypassPermissions" || permissionMode === "acceptEdits"
            ? "acceptEdits"
            : undefined,
        ]);
      }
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

it.effect("sends linked text with the first message and again only once it changed", () =>
  Effect.gen(function* () {
    const calls: Array<string> = [];
    const fake = fakes({ events: [], calls });
    let linked: CloudText | undefined = { text: "names v1", digest: "1" };
    const linkedFiles = Effect.sync(() => linked);
    const first = yield* openWith(fake, { linkedFiles });
    yield* first.offer(prompt("one"));
    yield* first.offer(prompt("two"));
    // A server that restarted knows what the session already has.
    const query = yield* openWith(fake, { linkedFiles });
    yield* query.offer(prompt("three"));
    linked = { text: "names v2", digest: "2" };
    yield* query.offer(prompt("/compact"));
    yield* query.offer(prompt("four"));
    linked = undefined;
    yield* query.offer(prompt("five"));
    assert.deepEqual(calls, [
      "create one\n\nnames v1",
      "send session_new two",
      "send session_new three",
      "send session_new /compact",
      "send session_new four\n\nnames v2",
      "send session_new five",
    ]);
  }),
);

it.effect("sends omitted launch text over stdin on the next Claude message", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const fake = fakes({ events: [], calls });
    const session = yield* openWith(fake, {
      linkedFiles: Effect.succeed({ text: "names", digest: "1" }),
      client: {
        ...fake.client,
        create: (input) =>
          Effect.gen(function* () {
            assert.equal(input.promptWithoutLinks, "one");
            return { ...(yield* fake.client.create(input)), omittedLinkedFiles: true };
          }),
      },
    });
    yield* session.offer(prompt("one"));
    assert.isUndefined(fake.stored()?.linkedFiles);
    yield* session.offer(prompt("two"));
    assert.equal(calls.at(-1), "send session_new two\n\nnames");
    assert.equal(fake.stored()?.linkedFiles, "1");
  }),
);

const promptWithId = (text: string, n: number): SDKUserMessage => ({
  type: "user",
  session_id: "thread-1",
  parent_tool_use_id: null,
  message: { role: "user", content: text },
  uuid: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
});
const echo = (id: string, text: string) =>
  event(id, { type: "user", uuid: id, message: { content: text } });

it.effect("matches repeated live steers and the original prompt in one cloud turn", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const events: CloudEvent[] = [];
    const fake = fakes({ events, calls });
    const query = yield* openWith(fake);
    const seen = yield* query.messages.pipe(Stream.take(2), Stream.runCollect, Effect.forkChild);
    const prompts = [promptWithId("build", 1), promptWithId("again", 2), promptWithId("again", 3)];
    yield* Effect.forEach(prompts, (p) => query.offer(p), { concurrency: "unbounded" });
    assert.deepEqual(calls, ["create build", "send session_new again", "send session_new again"]);
    const ids = ["cloud1", "cloud2", "cloud3"];
    events.push(
      echo("cloud1", "build"),
      echo("cloud2", "again"),
      echo("cloud3", "again"),
      event("status", { type: "system", subtype: "status", user_message_uuids: ids }),
      event("end", { ...result, user_message_uuid: "cloud3", user_message_uuids: ids }),
    );
    yield* TestClock.adjust("2 seconds");
    const frames = yield* Fiber.join(seen);
    assert.deepEqual(
      frames.map((m) => m.type),
      ["system", "result"],
    );
    for (const frame of frames) {
      assert.deepEqual(
        Reflect.get(frame, "user_message_uuids"),
        prompts.map((p) => p.uuid),
      );
    }
    yield* query.close;
  }),
);

it.effect("retains a steer when a foreign result and the original answer arrive first", () =>
  Effect.gen(function* () {
    const events: CloudEvent[] = [];
    const query = yield* openWith(fakes({ events, calls: [] }));
    const seen = yield* query.messages.pipe(Stream.take(3), Stream.runCollect, Effect.forkChild);
    const first = promptWithId("build", 1);
    const next = promptWithId("report progress", 2);
    yield* query.offer(first);
    yield* query.offer(next);
    events.push(
      echo("root", "build"),
      echo("foreign", "unrelated"),
      event("other", { ...result, user_message_uuids: ["foreign"] }),
      event("first", { ...result, user_message_uuid: "root" }),
      echo("steer", "report progress"),
      event("second", { ...result, user_message_uuid: "steer" }),
    );
    yield* TestClock.adjust("2 seconds");
    const frames = yield* Fiber.join(seen);
    assert.deepEqual(
      frames.map((m) => m.type),
      ["user", "result", "result"],
    );
    assert.equal(Reflect.get(frames[1]!, "user_message_uuid"), first.uuid);
    assert.equal(Reflect.get(frames[2]!, "user_message_uuid"), next.uuid);
    yield* query.close;
  }),
);

it.effect("a refused steer leaves the original cloud turn active", () =>
  Effect.gen(function* () {
    const events: CloudEvent[] = [];
    const fake = fakes({ events, calls: [] });
    const query = yield* openWith(fake, {
      client: {
        ...fake.client,
        send: () => Effect.fail(new CloudSessionError({ message: "Offline" })),
      },
    });
    const seen = yield* query.messages.pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);
    const first = promptWithId("build", 1);
    yield* query.offer(first);
    assert.isTrue(yield* Effect.isFailure(query.offer(promptWithId("check", 2))));
    events.push(echo("root", "build"), event("end", { ...result, user_message_uuid: "root" }));
    yield* TestClock.adjust("2 seconds");
    const [frame] = yield* Fiber.join(seen);
    assert.equal(frame?.type, "result");
    assert.equal(Reflect.get(frame!, "user_message_uuid"), first.uuid);
    yield* query.close;
  }),
);

it.effect("resumes after a long outage from the last cursor without sending the job again", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const fake = fakes({ events: [], calls });
    const cursors: string[] = [];
    let online = false;
    const query = yield* openWith(fake, {
      branch: "main",
      client: {
        ...fake.client,
        events: ({ cursor }) =>
          Effect.suspend(() => {
            cursors.push(String(cursor));
            if (cursor === "0")
              return Effect.succeed([{ ...echo("root", "build"), sequence_num: "1" }]);
            if (cursor === "2") return Effect.succeed([]);
            if (!online)
              return Effect.fail(new CloudSessionError({ message: "DNS down", retryable: true }));
            return Effect.succeed([
              { ...event("done", { ...result, user_message_uuid: "root" }), sequence_num: "2" },
            ]);
          }),
      },
    });
    const seen = yield* query.messages.pipe(
      Stream.takeUntil((m) => m.type === "result"),
      Stream.runCollect,
      Effect.forkChild,
    );
    yield* query.offer(promptWithId("build", 1));
    yield* TestClock.adjust("3 minutes");
    assert.equal(fake.stored()?.cursor, "1");
    assert.isBelow(cursors.length, 15);
    const retries = cursors.length;
    online = true;
    yield* TestClock.adjust("31 seconds");
    const frames = yield* Fiber.join(seen);
    assert.deepEqual(
      frames.map((m) => m.type),
      ["system", "result"],
    );
    assert.include(claudeProviderCard(frames[0]!)?.message ?? "", "Reconnecting");
    assert.equal(fake.stored()?.cursor, "2");
    assert.deepEqual(cursors.slice(0, retries + 1), ["0", ...Array<string>(retries).fill("1")]);
    assert.isTrue(cursors.slice(retries + 1).every((cursor) => cursor === "2"));
    assert.deepEqual(calls, ["create build"]);
    yield* query.close;
  }),
);

it.effect("permanent event errors still end the turn", () =>
  Effect.gen(function* () {
    const fake = fakes({ events: [], calls: [] });
    const query = yield* openWith(fake, {
      branch: "main",
      client: {
        ...fake.client,
        events: () => Effect.fail(new CloudSessionError({ message: "Sign-in required" })),
      },
    });
    const failed = yield* query.messages.pipe(Stream.runDrain, Effect.flip, Effect.forkChild);
    yield* query.offer(prompt("test"));
    yield* TestClock.adjust("61 seconds");
    assert.equal((yield* Fiber.join(failed)).method, "cloudEvents");
    yield* query.close;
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

it.effect("follows a burst over several pages without dropping events or replaying on reopen", () =>
  Effect.gen(function* () {
    const calls: string[] = [];
    const fake = fakes({ events: [], calls });
    const cursors: string[] = [];
    const threadId = ThreadId.make("t3-assignment");
    const account = ProviderInstanceId.make("cloud-account");
    const history = Array.from({ length: 224 }, (_, i) => ({
      ...event(String(i + 1), i === 223 ? result : assistant("message " + i)),
      sequence_num: String(i + 1),
    }));
    const input = {
      threadId,
      providerInstanceId: account,
      branch: "main",
      client: {
        ...fake.client,
        events: ((request) =>
          Effect.sync(() => {
            const start = Number(request.cursor);
            cursors.push(String(request.cursor));
            return history.slice(start, start + request.limit);
          })) satisfies ClaudeCloudClient["events"],
      },
    };
    const first = yield* openWith(fake, input);
    const seen = yield* first.messages.pipe(
      Stream.takeUntil((m) => m.type === "result"),
      Stream.runCollect,
      Effect.forkChild,
    );
    yield* first.offer(prompt("burst"));
    yield* TestClock.adjust("3 seconds");
    const messages = yield* Fiber.join(seen);
    assert.equal(messages.length, 224);
    assert.deepEqual(cursors, ["0", "100", "200"]);
    assert.equal(fake.stored()?.cursor, "224");
    yield* first.close;
    const reopened = yield* openWith(fake, { ...input, nativeThreadId: "new-native-id" });
    yield* reopened.offer(prompt("continue"));
    yield* TestClock.adjust("2 seconds");
    assert.equal(cursors.at(-1), "224");
    assert.deepEqual(calls, ["create burst", "send session_new continue"]);
    yield* reopened.close;
    assert.isTrue(
      yield* Effect.isFailure(
        openWith(fake, { ...input, providerInstanceId: ProviderInstanceId.make("other") }),
      ),
    );
  }),
);

it.effect(
  "forwards live permissions once and skips requests already answered by the provider",
  () =>
    Effect.gen(function* () {
      const ask = (id: string) =>
        event(id, {
          type: "control_request",
          request_id: id,
          request: {
            subtype: "can_use_tool",
            tool_use_id: "tool-" + id,
            tool_name: "ExitPlanMode",
            input: { plan: "read the manifest" },
          },
        });
      const events = [
        ask("A"),
        ask("B"),
        event("stop", { type: "control_cancel_request", request_id: "B" }),
      ];
      const fake = fakes({ events, calls: [] });
      const answers: string[] = [];
      const query = yield* openWith(fake, {
        client: {
          ...fake.client,
          respond: (response) =>
            Effect.sync(() => {
              answers.push(response.sessionId + "/" + response.requestId);
              return undefined;
            }),
        },
        options: {
          cwd: "/repo",
          canUseTool: () => Promise.resolve({ behavior: "deny", message: "Read only" }),
        } as never,
      });
      yield* query.offer(prompt("plan"));
      yield* TestClock.adjust("6 seconds");
      assert.deepEqual(answers, ["session_new/A"]);
      yield* query.close;
    }),
);
