/** Agents' turns, with the real orchestration, while one server generation replaces another. */
import { assert, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2StoredEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import type { Calls } from "../../testkit/story/Calls.ts";
import { type ProviderEventBuilder, ProviderEvents } from "../../testkit/story/ProviderEvents.ts";
import * as StubAdapter from "../../testkit/story/StubAdapter.ts";
import {
  type CommandBuilder,
  type CommandContext,
  Thread,
} from "../../testkit/story/ThreadCommands.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Duty from "./Duty.ts";
import type { Door, FrontDoor } from "./FrontDoor.ts";
import * as Generation from "./Generation.ts";
import * as Handover from "./Handover.ts";

const codex = ProviderInstanceId.make("codex");
const projectId = ProjectId.make("project:handover");
const threadId = Thread.ref("main");

interface GenerationState {
  readonly duty: Duty.DutyRecord;
  readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
  readonly eventSink: EventSink.EventSinkV2["Service"];
  closed: boolean;
}

const setup = Effect.fnUntraced(function* (
  capabilities: StubAdapter.StoryProviderConfig["capabilities"] = {},
) {
  let nextChange = Deferred.makeUnsafe<void>();
  const change = () => {
    Deferred.doneUnsafe(nextChange, Exit.void);
    nextChange = Deferred.makeUnsafe<void>();
  };
  const workspace = yield* checkpointWorkspace("handover");
  /** What each generation's own provider code was asked for, in order. */
  const asked: Array<string> = [];
  const starting = new Map<ThreadId, string>();
  const turns = new Map<ThreadId, StubAdapter.StubTurn>();
  const setTurn = turns.set.bind(turns);
  // A turn counts as asked for once its events can follow.
  turns.set = (id, turn) => {
    setTurn(id, turn);
    asked.push(starting.get(id)!);
    change();
    return turns;
  };
  const generations = new Map<string, GenerationState>();
  const dismissed: Array<string> = [];
  /** The events a reactor handled, in whichever generation. */
  const reacted: Array<number> = [];
  /** The generation whose processes run work in the background, or owe a reply to ended work. */
  const working = {
    background: undefined as string | undefined,
    owesReply: undefined as string | undefined,
  };
  /** The skills switched off for `threadId` each time a generation handed out its tools. */
  const skillsOff: Array<readonly [string, ReadonlyArray<string>]> = [];
  const continuations = Context.get(
    yield* Layer.build(ProviderContinuationRequests.layer),
    ProviderContinuationRequests.ProviderContinuationRequests,
  );

  const build = (name: string, startError?: string) => {
    const hasPendingBackgroundWork = Effect.sync(() => working.background === name);
    const suspend = (
      op: string,
      view: { readonly threadId: ThreadId; readonly text?: string; readonly decision?: string },
    ) =>
      Effect.sync(() => {
        // Without the note that says which agent a message is from.
        const text = view.text?.replace(/^\[T3 Code: .*\]\n\n/, "");
        const request = `${name} ${op}: ${text ?? view.decision ?? ""}`;
        if (op === "startTurn") return void starting.set(view.threadId, request);
        if (!op.startsWith("apply") && op !== "unloadThread") asked.push(request);
        change();
      });
    const adapter = StubAdapter.make({
      key: codex,
      config: {
        capabilities,
        scriptResumeThread: true,
        hasPendingBackgroundWork,
        hasPendingBackgroundWorkForThread: () => hasPendingBackgroundWork,
        owesReply: Effect.sync(() => working.owesReply === name),
      },
      calls: { suspend } as unknown as Calls,
      turns,
    });
    return Handover.buildOf(
      Layer.effectDiscard(
        Effect.gen(function* () {
          const context = yield* Effect.context<
            Orchestrator.OrchestratorV2 | EventSink.EventSinkV2
          >();
          const duty = (yield* Duty.Duty)!;
          const orchestrator = Context.get(context, Orchestrator.OrchestratorV2);
          const state: GenerationState = {
            duty,
            orchestrator,
            eventSink: Context.get(context, EventSink.EventSinkV2),
            closed: false,
          };
          generations.set(name, state);
          const door: Door = {
            listeners: [],
            use: () => {},
            isAnswered: () => true,
          };
          duty.clients.add(() => {
            dismissed.push(name);
            change();
          });
          duty.frontDoor = { current: () => door, useNewest: () => {} } as FrontDoor["Service"];
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              state.closed = true;
              change();
            }),
          );
          if (startError !== undefined) return yield* Effect.die(new Error(startError));
          // Reacts to every event, as the server's own reactors do.
          const built = yield* state.eventSink.latestSequence();
          yield* state.eventSink.stream({ afterSequence: built }).pipe(
            Stream.runForEach(({ sequence }) =>
              Effect.sync(() => {
                reacted.push(sequence);
                change();
              }),
            ),
            Duty.onDuty,
            Effect.forkScoped,
          );
          // As serverRuntimeStartup does.
          yield* Duty.standBy.pipe(
            Effect.andThen(duty.first ? Effect.void : orchestrator.recoverDelegatedTasks),
            Effect.andThen(Deferred.succeed(duty.ready, undefined)),
            Effect.forkScoped,
          );
        }),
      ).pipe(
        Layer.provide(
          ProviderReplayHarness.layerWithRegistry(
            { name: "handover" },
            ProviderAdapterRegistry.layerFromAdapters([adapter]),
            {
              continuationRequests: Layer.succeed(
                ProviderContinuationRequests.ProviderContinuationRequests,
                continuations,
              ),
              databaseLayer: SqlitePersistence.layerMemory.pipe(Generation.hostLayer("sqlite", 1)),
              onMcpSession: (session) =>
                Effect.sync(() => {
                  if (session.threadId === threadId)
                    skillsOff.push([name, session.tools?.disabledSkills ?? []]);
                }),
              settings: { providerInstances: { [codex]: { driver: "codex", enabled: true } } },
            },
          ),
        ),
      ),
    );
  };

  /** Each check of a new generation; a test can make one fail. */
  const health = { failure: undefined as string | undefined };
  const server = yield* Handover.make(yield* build("first"), Layer.makeMemoMapUnsafe(), {
    check: () =>
      Effect.suspend(() =>
        health.failure === undefined ? Effect.void : Effect.die(new Error(health.failure)),
      ),
  });
  let current = "first";
  const generation = (name = current) => generations.get(name)!;

  /** Everything recorded, as a client that never lost its connection would hear it. */
  const heard: Array<OrchestrationV2StoredEvent> = [];
  yield* generation()
    .eventSink.stream({ afterSequence: 0 })
    .pipe(
      Stream.runForEach((stored) =>
        Effect.sync(() => {
          heard.push(stored);
          change();
        }),
      ),
      Effect.forkScoped,
    );

  /** Waits for what the server records, asks of a provider or closes, whichever makes it true. */
  const until = Effect.fnUntraced(function* <A, E>(
    read: Effect.Effect<A, E>,
    isDone: (value: A) => boolean,
  ) {
    while (true) {
      const signal = nextChange;
      const value = yield* read;
      if (isDone(value)) return value;
      yield* Deferred.await(signal);
    }
  });

  let ids = 0;
  const contextOf = (name: string): CommandContext => ({
    orchestrator: generation(name).orchestrator,
    defaultModel: { instanceId: codex, model: "test-model" },
    defaultProjectId: projectId,
    nextCommandId: (prefix) => CommandId.make(`handover:${prefix}:${++ids}`),
    nextMessageId: (prefix) => MessageId.make(`handover:${prefix}:${++ids}`),
  });
  const dispatch = Effect.fnUntraced(function* (builder: CommandBuilder, name = current) {
    const context = contextOf(name);
    const command = yield* builder.build(context, builder.threadId, builder.threadId);
    return yield* context.orchestrator.dispatch(command);
  });
  const projection = (id = threadId) =>
    Effect.suspend(() => generation().orchestrator.getThreadProjection(id));
  const untilRuns = (statuses: ReadonlyArray<string>, id = threadId) =>
    until(projection(id), ({ runs }) =>
      statuses.every((status, index) => runs[index]?.status === status),
    );
  const untilAsked = (last: string) =>
    until(
      Effect.sync(() => asked.at(-1)),
      (request) => request === last,
    );
  /** The provider's side of the thread's latest turn. */
  const emit = Effect.fnUntraced(function* (event: ProviderEventBuilder) {
    const turn = turns.get(event.threadId)!;
    const { events, ingested } = yield* event.build(turn, contextOf(current));
    const after = heard.length;
    yield* Queue.offerAll(turn.session, events);
    yield* until(
      Effect.sync(() => heard.slice(after)),
      (stored) => stored.some((one) => ingested!(one.event)),
    );
  });
  /** Replaces the running generation. `name` then runs, and can still give the work back. */
  const swapTo = Effect.fnUntraced(function* (name: string) {
    const handover = yield* Effect.forkChild(server.next(yield* build(name)));
    yield* until(
      Effect.sync(() => dismissed.at(-1)),
      (last) => last === current,
    );
    current = name;
    return Effect.andThen(TestClock.adjust("1 minute"), Fiber.join(handover));
  });
  const untilClosed = Effect.fnUntraced(function* (name: string) {
    const { duty } = generation(name);
    yield* duty.activity.awaitIdle;
    // The quiet time starts over when the work ended during it.
    yield* TestClock.adjust("5 seconds");
    yield* TestClock.adjust("5 seconds");
    yield* until(
      Effect.sync(() => generation(name).closed),
      Boolean,
    );
  });
  /** Lets the running turn end. */
  const complete = (id = threadId) => emit(ProviderEvents.turnCompleted(id));
  const start = (text: string) =>
    Effect.gen(function* () {
      yield* dispatch({
        ...Thread.create(threadId, { worktreePath: workspace }),
      });
      yield* dispatch(Thread.send(threadId, text));
      yield* untilAsked(`first startTurn: ${text}`);
      yield* emit(ProviderEvents.turnRunning(threadId));
    });
  /** Every event once and in order: in the log, to the client, and to one generation's reactor. */
  const expectNoEventLostOrRepeated = Effect.gen(function* () {
    const last = yield* generation().eventSink.latestSequence();
    yield* until(
      Effect.sync(() => heard.at(-1)?.sequence),
      (at) => at === last,
    );
    const all = Array.from({ length: last }, (_, index) => index + 1);
    assert.deepStrictEqual(
      heard.map(({ sequence }) => sequence),
      all,
    );
    yield* until(
      Effect.sync(() => reacted.at(-1)),
      (at) => at === last,
    );
    assert.deepStrictEqual(reacted, all);
    const eventIds = heard.map(({ event }) => event.id);
    assert.equal(new Set(eventIds).size, eventIds.length);
  });
  return {
    asked,
    working,
    skillsOff,
    continuations,
    health,
    server,
    build,
    generation,
    use: (name: string) => void (current = name),
    until,
    dispatch,
    projection,
    untilRuns,
    untilAsked,
    emit,
    swapTo,
    untilClosed,
    complete,
    start,
    expectNoEventLostOrRepeated,
  };
});

const texts = ({
  messages,
}: Effect.Success<ReturnType<Orchestrator.OrchestratorV2["Service"]["getThreadProjection"]>>) =>
  messages.filter(({ role }) => role === "assistant").map(({ text }) => text);

it.effect("a running turn ends on its old code, and the next one starts on the new code", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.start("one");
    yield* t.emit(ProviderEvents.assistantMessage(threadId, "before"));
    const handover = yield* t.swapTo("second");
    yield* t.emit(ProviderEvents.assistantMessage(threadId, "after"));
    yield* handover;
    assert.isFalse(t.generation("first").closed);
    yield* t.emit(ProviderEvents.turnCompleted(threadId));
    assert.deepStrictEqual(texts(yield* t.untilRuns(["completed"])), ["before", "after"]);
    assert.isFalse(t.generation("first").closed);

    yield* t.dispatch(Thread.send(threadId, "two"));
    yield* t.untilAsked("second startTurn: two");
    yield* t.emit(ProviderEvents.turnRunning(threadId));
    yield* t.emit(ProviderEvents.turnCompleted(threadId));
    yield* t.untilRuns(["completed", "completed"]);
    assert.deepStrictEqual(t.asked, [
      "first startTurn: one",
      "second resumeThread: ",
      "second startTurn: two",
    ]);
    yield* t.untilClosed("first");
    yield* t.expectNoEventLostOrRepeated;
  }).pipe(Effect.scoped),
);

it.effect("tells which threads replaced code still runs, and when one has left it", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    const other = Thread.ref("other");
    yield* t.start("one");
    const { worktreePath } = (yield* t.projection()).thread;
    // Both threads share a session, which stays when one of them leaves.
    yield* t.dispatch(Thread.create(other, { worktreePath: worktreePath! }));
    yield* t.dispatch(Thread.send(other, "elsewhere"));
    yield* t.untilAsked("first startTurn: elsewhere");
    yield* t.emit(ProviderEvents.turnRunning(other));
    const { oldThreads, onProgress } = t.server.installed;
    assert.deepStrictEqual(oldThreads(), []);
    let told = 0;
    onProgress.add(() => void told++);
    yield* yield* t.swapTo("second");
    assert.deepStrictEqual(oldThreads(), [threadId, other]);
    yield* t.complete();
    yield* t.untilRuns(["completed"]);
    assert.strictEqual(told, 0);

    yield* t.dispatch(Thread.send(threadId, "two"));
    yield* t.untilAsked("second startTurn: two");
    assert.strictEqual(told, 1);
    assert.deepStrictEqual(oldThreads(), [other]);
  }).pipe(Effect.scoped),
);

it.effect("a request made before the handover is answered once, by the code that asked", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.start("one");
    yield* t.emit(ProviderEvents.approvalRequest(threadId, { id: "run-it" }));
    yield* yield* t.swapTo("second");
    yield* t.dispatch(Thread.respond(threadId, "run-it", { decision: "accept" }));
    yield* t.untilAsked("first respondToRuntimeRequest: accept");
    yield* t.complete();
    yield* t.untilRuns(["completed"]);
    assert.deepStrictEqual(t.asked, [
      "first startTurn: one",
      "first respondToRuntimeRequest: accept",
    ]);
    yield* t.expectNoEventLostOrRepeated;
  }).pipe(Effect.scoped),
);

it.effect("messages queued behind a turn start once each, on the new code", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.start("one");
    yield* t.dispatch(Thread.queue(threadId, "queued before"));
    const handover = yield* t.swapTo("second");
    yield* t.dispatch(Thread.queue(threadId, "queued after"));
    yield* t.complete();
    yield* t.untilAsked("second startTurn: queued before");
    yield* t.emit(ProviderEvents.turnRunning(threadId));
    yield* handover;
    yield* t.complete();
    yield* t.untilAsked("second startTurn: queued after");
    yield* t.emit(ProviderEvents.turnRunning(threadId));
    yield* t.complete();
    const { runs } = yield* t.untilRuns(["completed", "completed", "completed"]);
    assert.equal(runs.length, 3);
    assert.deepStrictEqual(t.asked, [
      "first startTurn: one",
      "second resumeThread: ",
      "second startTurn: queued before",
      "second startTurn: queued after",
    ]);
    yield* t.expectNoEventLostOrRepeated;
  }).pipe(Effect.scoped),
);

it.effect("a child still at work reports to its parent once", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.start("one");
    yield* t.dispatch(Thread.delegate(threadId, "build it"));
    yield* t.untilAsked("first startTurn: build it");
    const childThreadId = (yield* t.projection()).subagents[0]!.childThreadId!;
    yield* t.emit(ProviderEvents.turnRunning(childThreadId));
    yield* t.complete();
    yield* yield* t.swapTo("second");
    yield* t.emit(ProviderEvents.assistantMessage(childThreadId, "built"));
    yield* t.complete(childThreadId);
    yield* t.until(t.projection(), ({ subagents }) => subagents[0]!.status === "completed");
    yield* t.until(
      Effect.sync(() => t.asked.filter((request) => request.startsWith("second startTurn"))),
      ({ length }) => length > 0,
    );
    yield* t.emit(ProviderEvents.turnRunning(threadId));
    yield* t.complete();
    const { runs } = yield* t.untilRuns(["completed", "completed"]);
    assert.equal(runs.length, 2);
    assert.equal(t.asked.filter((request) => request.includes("startTurn")).length, 3);
    yield* t.expectNoEventLostOrRepeated;
  }).pipe(Effect.scoped),
);

it.effect("a thread with work in the background stays on the code that runs it", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.start("one");
    yield* t.complete();
    yield* t.untilRuns(["completed"]);
    t.working.background = "first";
    yield* yield* t.swapTo("second");
    for (const [text, name] of [
      ["two", "first"],
      ["three", "second"],
    ] as const) {
      yield* t.dispatch(Thread.send(threadId, text));
      yield* t.untilAsked(`${name} startTurn: ${text}`);
      yield* t.emit(ProviderEvents.turnRunning(threadId));
      yield* t.complete();
      yield* t.until(t.projection(), ({ runs }) => runs.at(-1)!.status === "completed");
      t.working.background = undefined;
    }
    yield* t.untilClosed("first");
    yield* t.expectNoEventLostOrRepeated;
  }).pipe(Effect.scoped),
);

const oneThreadASession = {
  sessions: { supportsMultipleProviderThreadsPerSession: false },
  turns: { supportsNativeResume: true },
};
const backgroundTask = { taskId: "build", kind: "background_task" as const };

it.effect.each([
  { session: "shared", capabilities: {} },
  { session: "one thread's", capabilities: oneThreadASession },
])("a turn the provider began itself stays in its process: $session session", (provider) =>
  Effect.gen(function* () {
    const t = yield* setup(provider.capabilities);
    yield* t.start("one");
    yield* t.complete();
    yield* t.untilRuns(["completed"]);
    const [providerThread] = (yield* t.projection()).providerThreads;
    yield* yield* t.swapTo("second");
    yield* t.continuations.offer({
      threadId,
      providerThreadId: providerThread!.id,
      driver: providerThread!.driver,
      detail: "build finished",
    });
    yield* t.until(
      Effect.sync(() => t.asked),
      ({ length }) => length > 1,
    );
    assert.deepStrictEqual(t.asked, ["first startTurn: one", "first startTurn: build finished"]);
    yield* t.emit(ProviderEvents.turnRunning(threadId));
    yield* t.complete();
    yield* t.untilRuns(["completed", "completed"]);
    yield* t.dispatch(Thread.send(threadId, "two"));
    yield* t.untilAsked("second startTurn: two");
    yield* t.expectNoEventLostOrRepeated;
  }).pipe(Effect.scoped),
);

it.effect("a thread stays on its code while the provider owes it a turn for ended work", () =>
  Effect.gen(function* () {
    const t = yield* setup(oneThreadASession);
    yield* t.start("one");
    yield* t.emit(ProviderEvents.backgroundTasks(threadId, [backgroundTask]));
    yield* t.complete();
    yield* t.untilRuns(["completed"]);
    t.working.owesReply = "first";
    yield* yield* t.swapTo("second");
    yield* t.dispatch(Thread.send(threadId, "two"));
    yield* t.until(
      Effect.sync(() => t.asked),
      ({ length }) => length > 1,
    );
    assert.deepStrictEqual(t.asked, ["first startTurn: one", "first startTurn: two"]);
    yield* t.emit(ProviderEvents.turnRunning(threadId));
    yield* t.emit(ProviderEvents.backgroundTasks(threadId, []));
    t.working.owesReply = undefined;
    yield* t.complete();
    yield* t.untilRuns(["completed", "completed"]);
    yield* t.dispatch(Thread.send(threadId, "three"));
    yield* t.untilAsked("second startTurn: three");
    yield* t.expectNoEventLostOrRepeated;
  }).pipe(Effect.scoped),
);

const switchSkillOff: CommandBuilder = {
  _tag: "CommandBuilder",
  label: "thread.tool-overrides.set",
  threadId,
  build: ({ nextCommandId }) =>
    Effect.succeed({
      type: "thread.tool-overrides.set",
      commandId: nextCommandId("skill-off"),
      threadId,
      toolOverrides: { skills: { "grill-me": false } },
    }),
};

it.effect.each([
  { session: "a shared session", capabilities: {} },
  { session: "one thread's session", capabilities: oneThreadASession },
  { session: "a session another thread works in", capabilities: {}, other: Thread.ref("other") },
])("a tool change and a handover apply at one message, with one restart: $session", (provider) =>
  Effect.gen(function* () {
    const t = yield* setup(provider.capabilities);
    yield* t.start("one");
    yield* t.complete();
    yield* t.untilRuns(["completed"]);
    if (provider.other !== undefined) {
      const { worktreePath } = (yield* t.projection()).thread;
      yield* t.dispatch(Thread.create(provider.other, { worktreePath: worktreePath! }));
      yield* t.dispatch(Thread.send(provider.other, "elsewhere"));
      yield* t.untilAsked("first startTurn: elsewhere");
      yield* t.emit(ProviderEvents.turnRunning(provider.other));
    }
    yield* t.dispatch(switchSkillOff);
    // Neither applies while the old process still works for the thread.
    t.working.background = "first";
    yield* yield* t.swapTo("second");
    t.asked.length = 0;
    for (const text of ["two", "three", "four"]) {
      yield* t.dispatch(Thread.send(threadId, text));
      yield* t.untilAsked(`${text === "two" ? "first" : "second"} startTurn: ${text}`);
      yield* t.emit(ProviderEvents.turnRunning(threadId));
      yield* t.complete();
      yield* t.until(t.projection(), ({ runs }) => runs.at(-1)!.status === "completed");
      t.working.background = undefined;
    }
    assert.deepStrictEqual(t.asked, [
      "first startTurn: two",
      "second resumeThread: ",
      "second startTurn: three",
      "second startTurn: four",
    ]);
    const applied = t.skillsOff.findIndex(([, skills]) => skills.length > 0);
    assert.deepStrictEqual(
      new Set(t.skillsOff.slice(0, applied).map(([name]) => name)),
      new Set(["first"]),
    );
    assert.deepStrictEqual(
      new Set(t.skillsOff.slice(applied).map((entry) => JSON.stringify(entry))),
      new Set([JSON.stringify(["second", ["grill-me"]])]),
    );
    if (provider.other !== undefined) {
      yield* t.complete(provider.other);
      yield* t.untilRuns(["completed"], provider.other);
      yield* t.dispatch(Thread.send(provider.other, "later"));
      yield* t.untilAsked("second startTurn: later");
    }
    yield* t.untilClosed("first");
    yield* t.expectNoEventLostOrRepeated;
  }).pipe(Effect.scoped),
);

it.effect("a session held twice is asked about a thread's work where that thread is", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    const other = Thread.ref("other");
    yield* t.start("one");
    const { worktreePath } = (yield* t.projection()).thread;
    yield* t.emit(ProviderEvents.backgroundTasks(threadId, [backgroundTask]));
    yield* t.complete();
    yield* t.untilRuns(["completed"]);
    t.working.background = "first";
    yield* yield* t.swapTo("second");
    yield* t.dispatch(Thread.create(other, { worktreePath: worktreePath! }));
    yield* t.dispatch(Thread.send(other, "elsewhere"));
    yield* t.untilAsked("second startTurn: elsewhere");
    const before = yield* t.projection();
    const [providerThread] = before.providerThreads;
    const sessionId = providerThread!.providerSessionId;
    assert.equal((yield* t.projection(other)).providerThreads[0]!.providerSessionId, sessionId);
    yield* t.generation().orchestrator.dispatch({
      type: "thread.background-work.settle",
      commandId: CommandId.make("handover:settle"),
      threadId,
      providerThreadId: providerThread!.id,
      providerTurnId: before.providerTurns[0]!.id,
    });
    const [after] = (yield* t.projection()).providerThreads;
    assert.lengthOf(after!.pendingBackgroundTasks!, 1);
  }).pipe(Effect.scoped),
);

it.effect.each([
  { supportsNativeResume: true, name: "second" },
  // Only the process it runs in knows its conversation.
  { supportsNativeResume: false, name: "first" },
])("a session of one thread moves only if it can resume: $supportsNativeResume", (provider) =>
  Effect.gen(function* () {
    const { supportsNativeResume } = provider;
    const t = yield* setup({
      sessions: { supportsMultipleProviderThreadsPerSession: false },
      turns: { supportsNativeResume },
    });
    yield* t.start("one");
    yield* t.complete();
    yield* t.untilRuns(["completed"]);
    yield* yield* t.swapTo("second");
    yield* t.dispatch(Thread.send(threadId, "two"));
    yield* t.untilAsked(`${provider.name} startTurn: two`);
    yield* t.emit(ProviderEvents.turnRunning(threadId));
    yield* t.complete();
    yield* t.untilRuns(["completed", "completed"]);
    yield* t.expectNoEventLostOrRepeated;
  }).pipe(Effect.scoped),
);

it.effect("one turn outlasts ten handovers", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.start("one");
    const names = Array.from({ length: 10 }, (_, index) => `build ${index + 1}`);
    for (const [index, name] of names.entries()) {
      yield* yield* t.swapTo(name);
      yield* t.emit(ProviderEvents.assistantMessage(threadId, name));
      if (index > 0) yield* t.untilClosed(names[index - 1]!);
    }
    assert.isFalse(t.generation("first").closed);
    yield* t.complete();
    assert.deepStrictEqual(texts(yield* t.untilRuns(["completed"])), names);
    yield* t.dispatch(Thread.send(threadId, "two"));
    yield* t.untilAsked("build 10 startTurn: two");
    yield* t.untilClosed("first");
    yield* t.expectNoEventLostOrRepeated;
  }).pipe(Effect.scoped),
);

it.effect("a build that does not start leaves the running turn alone", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.start("one");
    const error = yield* Effect.flip(t.server.next(yield* t.build("broken", "no such module")));
    assert.include(error.message, "no such module");
    yield* t.complete();
    yield* t.untilRuns(["completed"]);
    yield* t.dispatch(Thread.send(threadId, "two"));
    yield* t.untilAsked("first startTurn: two");
    assert.isTrue(t.generation("broken").closed);
    yield* t.expectNoEventLostOrRepeated;
  }).pipe(Effect.scoped),
);

it.effect("a build that fails after taking over gives the work back", () =>
  Effect.gen(function* () {
    const t = yield* setup();
    yield* t.start("one");
    const handover = yield* t.swapTo("second");
    yield* t.complete();
    yield* t.dispatch(Thread.send(threadId, "two"));
    yield* t.untilAsked("second startTurn: two");
    yield* t.emit(ProviderEvents.turnRunning(threadId));
    yield* t.dispatch(Thread.queue(threadId, "three"));
    t.health.failure = "it stopped answering";
    const error = yield* Effect.flip(handover);
    assert.include(error.message, "it stopped answering");
    t.use("first");
    // The turn it began is its own to end; the queued one is the first generation's again.
    yield* t.emit(ProviderEvents.assistantMessage(threadId, "still here"));
    yield* t.complete();
    yield* t.untilAsked("first startTurn: three");
    yield* t.emit(ProviderEvents.turnRunning(threadId));
    yield* t.complete();
    const { runs } = yield* t.untilRuns(["completed", "completed", "completed"]);
    assert.equal(runs.length, 3);
    yield* t.untilClosed("second");
    yield* t.expectNoEventLostOrRepeated;
  }).pipe(Effect.scoped),
);
