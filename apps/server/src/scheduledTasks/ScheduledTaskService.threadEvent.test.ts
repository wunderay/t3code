import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import { makeRun, makeThread } from "../../testkit/PersistenceFixtures.ts";
import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const projectId = ProjectId.make("project:thread-events");
const watched = ThreadId.make("thread:watched");
const target = ThreadId.make("thread:target");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} as const;
const decodeUpsertInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);

/** Runs `test` with the watched and target threads seeded and `poll` standing in for a scheduler tick. */
const withThreads = <A, E, R>(
  test: (tools: {
    readonly poll: Effect.Effect<void>;
    readonly turns: Effect.Effect<ReadonlyArray<string>>;
    readonly finishTurns: Effect.Effect<boolean>;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const sql = yield* SqlClient.SqlClient;
    const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const capturedTurns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
    const finish = yield* Deferred.make<void>();
    const layer = makeScheduledTaskServiceLayer({
      sql,
      adapters: [
        makeCapturingCodexAdapter(capturedTurns, {
          response: "ok",
          modelSelection,
          holdTurn: Deferred.await(finish),
        }),
      ],
      scheduler: {
        register: (name, work) =>
          name !== "scheduled-tasks"
            ? Effect.void
            : Effect.context<Effect.Services<typeof work>>().pipe(
                Effect.flatMap((context) =>
                  Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                ),
              ),
      },
    });
    return yield* Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [watched, target].map((threadId) => ({
          id: EventId.make(`seed:${threadId}`),
          type: "thread.created" as const,
          threadId,
          occurredAt: now,
          payload: makeThread(threadId, now, { projectId }),
        })),
      });
      return yield* test({
        poll: Effect.flatten(Ref.get(runDueWork)),
        turns: Ref.get(capturedTurns).pipe(Effect.map((all) => all.map(({ text }) => text))),
        finishTurns: Deferred.succeed(finish, undefined),
      });
    }).pipe(Effect.provide(layer));
  });

const save = (
  schedule: Record<string, unknown>,
  changes?: Record<string, unknown>,
  modeLimit?: Parameters<ScheduledTaskService.ScheduledTaskService["Service"]["upsert"]>[1],
) =>
  Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    return yield* service.upsert(
      yield* decodeUpsertInput({
        id: "scheduled-task:thread-event",
        title: "Follow up",
        prompt: "Follow up",
        enabled: true,
        schedule: { type: "thread_event", threadId: watched, ...schedule },
        projectId,
        threadId: target,
        workspaceStrategy: { type: "root" },
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        ...changes,
      }),
      modeLimit,
    );
  });

const sendToWatched = (message: string) =>
  Effect.gen(function* () {
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
    yield* threads.sendToThread({
      commandId: CommandId.make(`command:${message}`),
      projectId,
      threadId: watched,
      messageId: MessageId.make(`message:${message}`),
      text: message,
      attachments: [],
      modelSelection,
      createdBy: "user",
      creationSource: "web",
      mode: "auto",
    });
    yield* worker.drain();
  });

const writeRun = (id: string, status: "running" | "completed", ordinal: number) =>
  Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`run:${id}:${status}:${yield* Clock.currentTimeMillis}`),
          type: status === "running" ? ("run.created" as const) : ("run.updated" as const),
          threadId: watched,
          occurredAt: now,
          payload: makeRun(watched, RunId.make(id), now, {
            ordinal,
            status,
            startedAt: now,
            completedAt: status === "completed" ? now : null,
          }),
        },
      ],
    });
  });

const awaitTasks = (done: (count: number, runCount: number) => boolean) =>
  Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    yield* service.subscribeList().pipe(
      Stream.filter(({ tasks }) => done(tasks.length, tasks[0]?.runCount ?? 0)),
      Stream.runHead,
    );
  });

const onlyTask = Effect.gen(function* () {
  const service = yield* ScheduledTaskService.ScheduledTaskService;
  return (yield* service.list()).tasks[0];
});

it.effect("sends to another thread once the watched one stops working, then is deleted", () =>
  withThreads(({ poll, turns, finishTurns }) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagementService.ThreadManagementService;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      yield* sendToWatched("Build it");
      yield* save({ event: "idle" });
      yield* poll;
      expect((yield* onlyTask)?.nextRunAt).toBeNull();
      expect(yield* turns).toEqual(["Build it"]);

      yield* finishTurns;
      yield* threads.waitForThread({ projectId, threadId: watched, timeoutMs: 60_000 });
      yield* worker.drain();
      yield* poll;
      yield* awaitTasks((_count, runCount) => runCount === 1);
      yield* worker.drain();
      yield* awaitTasks((count) => count === 0);
      expect(yield* turns).toEqual(["Build it", expect.stringContaining("Follow up")]);
    }),
  ).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("repeats per occurrence, holds a delay only while the thread stays idle", () =>
  withThreads(({ poll, finishTurns }) =>
    Effect.gen(function* () {
      yield* finishTurns;
      yield* writeRun("run:1", "running", 1);
      yield* writeRun("run:1", "completed", 1);
      // A repeating watch waits for the next occurrence, not the one it was created in.
      yield* save({ event: "idle", repeat: true, delayMinutes: 5 });
      yield* poll;
      expect((yield* onlyTask)?.nextRunAt).toBeNull();

      yield* writeRun("run:2", "running", 2);
      yield* writeRun("run:2", "completed", 2);
      yield* poll;
      expect((yield* onlyTask)?.nextRunAt).toBe("2026-07-01T09:05:00.000Z");

      // An unrelated edit keeps the due time.
      yield* save({ event: "idle", repeat: true, delayMinutes: 5 }, { title: "Renamed" });
      yield* poll;
      expect((yield* onlyTask)?.nextRunAt).toBe("2026-07-01T09:05:00.000Z");

      yield* TestClock.adjust("2 minutes");
      yield* writeRun("run:3", "running", 3);
      yield* poll;
      expect((yield* onlyTask)?.nextRunAt).toBeNull();
      yield* writeRun("run:3", "completed", 3);
      yield* poll;
      expect((yield* onlyTask)?.nextRunAt).toBe("2026-07-01T09:07:00.000Z");

      yield* TestClock.adjust("5 minutes");
      yield* poll;
      yield* awaitTasks((_count, runCount) => runCount === 1);
      yield* poll;
      expect(yield* onlyTask).toMatchObject({ enabled: true, nextRunAt: null, runCount: 1 });
    }),
  ).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("leaves a minute between runs of tasks that could wake each other", () =>
  withThreads(({ poll, finishTurns }) =>
    Effect.gen(function* () {
      yield* finishTurns;
      yield* save({ event: "idle", repeat: true });
      yield* writeRun("run:1", "running", 1);
      yield* writeRun("run:1", "completed", 1);
      yield* poll;
      yield* awaitTasks((_count, runCount) => runCount === 1);

      yield* writeRun("run:2", "running", 2);
      yield* writeRun("run:2", "completed", 2);
      yield* poll;
      expect(yield* onlyTask).toMatchObject({ nextRunAt: "2026-07-01T09:01:00.000Z", runCount: 1 });
    }),
  ).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("refuses its own thread and pauses when the watched thread is deleted", () =>
  withThreads(({ poll }) =>
    Effect.gen(function* () {
      const eventSink = yield* EventSink.EventSinkV2;
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const own = yield* save({ event: "settled", threadId: target }).pipe(Effect.flip);
      expect(own).toMatchObject({ message: "A task cannot watch the thread it runs in." });

      yield* save({ event: "settled" });
      const now = yield* DateTime.now;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("watched:deleted"),
            type: "thread.deleted",
            threadId: watched,
            occurredAt: now,
            payload: makeThread(watched, now, { projectId, deletedAt: now }),
          },
        ],
      });
      yield* poll;
      const paused = yield* onlyTask;
      expect(paused).toMatchObject({
        enabled: false,
        lastRunStatus: "failed",
        lastRunError: "The watched thread no longer exists.",
      });
      const resumed = yield* service
        .setEnabled({ id: paused!.id, enabled: true })
        .pipe(Effect.flip);
      expect(resumed.message).toBe("The watched thread no longer exists.");
    }),
  ).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect.each([
  { sent: false, handled: null, enabled: 1 },
  { sent: true, handled: "run:1", enabled: 0 },
])("a run a restart cut short fires again only if unsent (sent: $sent)", (expected) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* withThreads(() => save({ event: "idle" }));
    const startedAt = "2026-07-01T09:00:00.000Z";
    yield* sql`UPDATE scheduled_tasks SET last_run_status = 'running', last_run_at = ${startedAt},
      next_run_at = ${startedAt}, schedule_json = json_set(schedule_json, '$.handled', 'run:1')`;
    if (expected.sent) {
      yield* sql`
        INSERT INTO orchestration_command_receipts (command_id, aggregate_kind, aggregate_id,
          command_type, accepted_at, result_sequence, status, error)
        VALUES (${`scheduled-task:scheduled-task:thread-event:${Date.parse(startedAt)}:scheduled`},
          'thread', ${target}, 'message.dispatch', ${startedAt}, 1, 'accepted', NULL)`;
    }
    yield* Effect.scoped(Layer.build(makeScheduledTaskServiceLayer({ sql })));
    const rows = yield* sql`SELECT enabled, next_run_at,
      json_extract(schedule_json, '$.handled') AS handled FROM scheduled_tasks`;
    expect(rows).toEqual([
      { enabled: expected.enabled, next_run_at: null, handled: expected.handled },
    ]);
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("sends nothing to a thread above the saved limit until the user saves the task", () =>
  withThreads(({ turns, finishTurns }) =>
    Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const event = { event: "idle", repeat: true };
      const limit = { runtimeMode: "approval-required", interactionMode: "default" } as const;
      const { task } = yield* save(event, {}, limit);
      yield* save(event, { title: "Renamed" }, "keep");
      const refused = yield* service.runNow({ id: task.id });
      expect(refused).toMatchObject({ threadId: null, task: { lastRunStatus: "failed" } });

      yield* save(event);
      expect((yield* service.runNow({ id: task.id })).threadId).toBe(target);
      yield* finishTurns;
      yield* worker.drain();
      expect(yield* turns).toEqual([expect.stringContaining("Follow up")]);
    }),
  ).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);
