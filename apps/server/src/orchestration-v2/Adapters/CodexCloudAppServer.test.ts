import { assert, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import type { CodexCloudTurnInput, CodexExecEvent } from "../../cloudSessions/codexCloudExec.ts";
import type { CloudThread, CloudThreads } from "../../cloudSessions/cloudThreads.ts";
import type { CloudText } from "../../linkedFiles.ts";
import { make } from "./CodexCloudAppServer.ts";

const fakes = (input: {
  readonly stored?: CloudThread;
  readonly events: ReadonlyArray<CodexExecEvent>;
  readonly code?: number;
  readonly problem?: string;
  readonly failSave?: boolean;
}) => {
  let stored = input.stored;
  const turns: Array<Omit<CodexCloudTurnInput, "launch">> = [];
  const threads = {
    all: Effect.sync(() => (stored ? [stored] : [])),
    get: (id: string, assignment?: ThreadId) =>
      Effect.sync(() =>
        (assignment ? stored?.threadId === assignment : stored?.nativeThreadId === id)
          ? stored
          : undefined,
      ),
    put: (thread: CloudThread) =>
      input.failSave ? Effect.fail("no space") : Effect.sync(() => void (stored = thread)),
  } as unknown as CloudThreads;
  const runTurn = (turn: Omit<CodexCloudTurnInput, "launch">) =>
    Effect.sync(() => {
      turns.push(turn);
      for (const event of input.events) turn.onEvent(event);
      return { code: input.code ?? 0, problem: input.problem ?? "" };
    });
  return { threads, runTurn, turns, stored: () => stored };
};

/** Starts the app-server, runs one turn on `threadId` (a new thread without it), returns what came back. */
const runOneTurn = (
  fake: ReturnType<typeof fakes>,
  threadId?: string,
  assignment?: ThreadId,
  linkedFiles?: CloudText,
) =>
  Effect.gen(function* () {
    const client = yield* make({
      threads: fake.threads,
      runTurn: fake.runTurn,
      ...(assignment ? { threadId: assignment, offload: true } : {}),
      linkedFiles: Effect.succeed(linkedFiles),
    });
    const completed = yield* Deferred.make<unknown>();
    const messages: Array<string> = [];
    const seen: Array<string> = [];
    yield* client.handleServerNotification("warning", (payload) =>
      Effect.sync(() => seen.push(payload.message)),
    );
    yield* client.handleServerNotification("turn/started", () =>
      Effect.sync(() => seen.push("turn")),
    );
    yield* client.handleServerNotification("item/started", (payload) =>
      Effect.sync(() => seen.push(payload.item.type)),
    );
    yield* client.handleServerNotification("item/completed", (payload) =>
      Effect.sync(() => {
        if (payload.item.type === "agentMessage") messages.push(payload.item.text);
      }),
    );
    yield* client.handleServerNotification("turn/completed", (payload) =>
      Deferred.succeed(completed, payload.turn).pipe(Effect.asVoid),
    );
    yield* client.request("initialize", {
      clientInfo: { name: "test", title: "test", version: "0" },
      capabilities: null,
    });
    const id =
      threadId ??
      (yield* client.request("thread/start", { cwd: "/repo", model: "gpt-test" })).thread.id;
    if (threadId) yield* client.request("thread/resume", { threadId });
    const started = yield* client.request("turn/start", {
      threadId: id,
      input: [{ type: "text", text: "Fix the bug", text_elements: [] }],
    });
    const turn = (yield* Deferred.await(completed)) as {
      readonly id: string;
      readonly status: string;
      readonly error: { readonly message: string } | null;
    };
    return { id, started, turn, messages, seen };
  }).pipe(Effect.scoped, Effect.provide(SecureRandom.layerWebCrypto));

it.effect("runs a new thread's first turn in Codex cloud and keeps its cloud thread", () =>
  Effect.gen(function* () {
    const fake = fakes({
      events: [
        { type: "thread.started", thread_id: "cloud-1" },
        { type: "turn.started" },
        { type: "item.completed", item: { id: "m1", type: "agent_message", text: "Done." } },
        { type: "item.completed", item: { id: "r1", type: "reasoning", text: "Checked it." } },
        { type: "turn.completed" },
      ],
    });
    const { id, started, turn, messages, seen } = yield* runOneTurn(fake);
    assert.deepStrictEqual(seen, ["turn", "userMessage", "agentMessage", "reasoning"]);
    assert.equal(turn.id, started.turn.id);
    assert.equal(turn.status, "completed");
    assert.deepStrictEqual(messages, ["Done."]);
    assert.equal(fake.turns[0]?.prompt, "Fix the bug");
    assert.equal(fake.turns[0]?.resume, undefined);
    assert.equal(fake.turns[0]?.model, "gpt-test");
    assert.equal(fake.stored()?.nativeThreadId, id);
    assert.equal(fake.stored()?.sessionId, "cloud-1");
  }),
);

it.effect("continues the stored cloud thread after a restart", () =>
  Effect.gen(function* () {
    const fake = fakes({
      stored: {
        nativeThreadId: "thread-1",
        sessionId: "cloud-1",
        url: "https://chatgpt.com/codex",
        title: "Fix the bug",
        startedAt: 0,
      },
      events: [{ type: "turn.completed" }],
    });
    const { turn } = yield* runOneTurn(fake, "thread-1");
    assert.equal(turn.status, "completed");
    assert.equal(fake.turns[0]?.resume, "cloud-1");
  }),
);

it.effect("sends linked text with the first turn and again only once it changed", () =>
  Effect.gen(function* () {
    const fake = fakes({
      events: [{ type: "thread.started", thread_id: "cloud-1" }, { type: "turn.completed" }],
    });
    const { id } = yield* runOneTurn(fake, undefined, undefined, { text: "names v1", digest: "1" });
    yield* runOneTurn(fake, id, undefined, { text: "names v1", digest: "1" });
    yield* runOneTurn(fake, id, undefined, { text: "names v2", digest: "2" });
    yield* runOneTurn(fake, id, undefined, { text: "names v2", digest: "2" });
    assert.deepEqual(
      fake.turns.map((turn) => turn.prompt),
      ["Fix the bug\n\nnames v1", "Fix the bug", "Fix the bug\n\nnames v2", "Fix the bug"],
    );
  }),
);

it.effect("retries linked text after a failure and remembers a resume without thread.started", () =>
  Effect.gen(function* () {
    const events: CodexExecEvent[] = [{ type: "thread.started", thread_id: "cloud-1" }];
    const fake = fakes({ events });
    const { id } = yield* runOneTurn(fake, undefined, undefined, { text: "old", digest: "1" });
    const changed = { text: "new", digest: "2" };
    events.push({ type: "turn.failed", error: { message: "try again" } });
    const failed = yield* runOneTurn(fake, id, undefined, changed);
    assert.equal(failed.turn.status, "failed");
    assert.equal(fake.stored()?.linkedFiles, "1");
    events.splice(0, events.length, { type: "turn.completed" });
    yield* runOneTurn(fake, id, undefined, changed);
    yield* runOneTurn(fake, id, undefined, changed);
    assert.deepEqual(
      fake.turns.map((turn) => turn.prompt),
      ["Fix the bug\n\nold", "Fix the bug\n\nnew", "Fix the bug\n\nnew", "Fix the bug"],
    );
  }),
);

it.effect("fails the turn with what Codex said when the CLI fails", () =>
  Effect.gen(function* () {
    const fake = fakes({
      events: [],
      code: 1,
      problem: "Error: the thread needs approval",
    });
    const { turn } = yield* runOneTurn(fake);
    assert.equal(turn.status, "failed");
    assert.equal(turn.error?.message, "Error: the thread needs approval");
  }),
);

it.effect("reports an offload that cannot be resumed instead of silently losing its session", () =>
  Effect.gen(function* () {
    const id = ThreadId.make("cloud-assignment");
    const started = { type: "thread.started", thread_id: "new-cloud" } as const;
    const noSpace = yield* runOneTurn(fakes({ failSave: true, events: [started] }), undefined, id);
    assert.equal(noSpace.turn.status, "failed");
    assert.match(noSpace.turn.error!.message, /save the Codex cloud session/);
    const noId = yield* runOneTurn(fakes({ events: [] }), undefined, id);
    assert.equal(noId.turn.status, "failed");
    assert.match(noId.turn.error!.message, /provide a cloud session/);
  }),
);

it.effect("keeps each turn's messages apart though every run numbers its items from item_0", () =>
  Effect.gen(function* () {
    const fake = fakes({
      events: [
        { type: "thread.started", thread_id: "cloud-1" },
        { type: "item.completed", item: { id: "item_0", type: "agent_message", text: "Hi." } },
        { type: "turn.completed" },
      ],
    });
    const ids: Array<string> = [];
    yield* Effect.gen(function* () {
      const client = yield* make({ threads: fake.threads, runTurn: fake.runTurn });
      let completed = yield* Deferred.make<void>();
      yield* client.handleServerNotification("item/completed", (payload) =>
        Effect.sync(() => {
          if (payload.item.type === "agentMessage") ids.push(payload.item.id);
        }),
      );
      yield* client.handleServerNotification("turn/completed", () =>
        Deferred.succeed(completed, undefined).pipe(Effect.asVoid),
      );
      const { thread } = yield* client.request("thread/start", { cwd: "/repo" });
      for (const text of ["one", "two"]) {
        completed = yield* Deferred.make<void>();
        yield* client.request("turn/start", {
          threadId: thread.id,
          input: [{ type: "text", text, text_elements: [] }],
        });
        yield* Deferred.await(completed);
      }
    }).pipe(Effect.scoped, Effect.provide(SecureRandom.layerWebCrypto));
    assert.equal(ids.length, 2);
    assert.notEqual(ids[0], ids[1]);
    assert.equal(fake.turns[1]?.resume, "cloud-1");
  }),
);

it.effect("keeps cloud activities and warnings in order", () =>
  Effect.gen(function* () {
    const { seen } = yield* runOneTurn(
      fakes({
        events: [
          {
            type: "item.completed",
            item: {
              type: "command_execution",
              id: "1",
              command: "pwd",
              aggregated_output: "/repo",
              exit_code: 0,
            },
          },
          { type: "item.completed", item: { type: "web_search", id: "2", query: "example" } },
          {
            type: "item.completed",
            item: { type: "mcp_tool_call", id: "3", server: "git", tool: "list_repos" },
          },
          {
            type: "item.completed",
            item: { type: "file_change", id: "4", changes: [{ kind: "add", path: "example.txt" }] },
          },
          {
            type: "item.completed",
            item: { type: "todo_list", id: "5", items: [{ text: "verify", completed: true }] },
          },
          { type: "warning", message: "Review this" },
        ],
      }),
    );
    assert.deepEqual(seen, [
      "turn",
      "userMessage",
      "commandExecution",
      "webSearch",
      "dynamicToolCall",
      "dynamicToolCall",
      "plan",
      "Review this",
    ]);
  }),
);

it.effect("resumes a cloud assignment even when a fresh native thread is allocated", () =>
  Effect.gen(function* () {
    const assignment = ThreadId.make("child-1");
    const fake = fakes({
      stored: {
        threadId: assignment,
        nativeThreadId: "old",
        sessionId: "cloud-1",
        url: "https://chatgpt.com/codex",
        title: "Test",
        startedAt: 1,
      },
      events: [{ type: "thread.started", thread_id: "cloud-1" }, { type: "turn.completed" }],
    });
    const { turn } = yield* runOneTurn(fake, undefined, assignment);
    assert.equal(turn.status, "completed");
    assert.equal(fake.turns[0]?.resume, "cloud-1");
    yield* runOneTurn(fake, undefined, ThreadId.make("child-2"));
    assert.isUndefined(fake.turns[1]?.resume);
  }),
);
