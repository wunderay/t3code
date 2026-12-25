import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import { ClaudeProviderCapabilities } from "./Adapters/ClaudeAdapter.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
  turnItemUpdatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import { limitRecoveryCommand } from "./usageLimitRecovery.ts";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import {
  continuesAfterLimit,
  limitContinuationOf,
  limitSwitchCommand,
} from "./UsageLimitRecoveryWorker.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    yield* TestClock.setTime(startMs);
    const startAt = DateTime.makeUnsafe(startMs);
    const queries = yield* Queue.unbounded<number>();
    const settings = {
      autoResumeLimitedThreads: true,
      snoozeLimitedThreads: false,
    };

    const databaseLayer = SqlitePersistence.layerMemory;
    const baseRuntime = ProviderReplayHarness.layerWithRegistry(
      { name: "usage-limit-recovery-worker" },
      ProviderAdapterRegistry.layerFromAdapters([]),
      { databaseLayer, runEffectWorker: false, settings },
    );
    const observedProjectionStore = Layer.effect(
      ProjectionStore.ProjectionStoreV2,
      Effect.gen(function* () {
        const store = yield* ProjectionStore.ProjectionStoreV2;
        return ProjectionStore.ProjectionStoreV2.of({
          ...store,
          getLimitRecoveryCandidates: (now) =>
            Clock.currentTimeMillis.pipe(
              Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
              Effect.andThen(store.getLimitRecoveryCandidates(now)),
            ),
        });
      }),
    ).pipe(Layer.provide(baseRuntime));

    const workerDeps = Layer.mergeAll(
      baseRuntime,
      observedProjectionStore,
      Scheduler.layer,
      ServerSettings.layerTest(settings),
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the test needs only this one method of a wide service
      Layer.mock(ProviderRegistry.ProviderRegistry)({ streamChanges: Stream.never }),
    );

    const threadId = ThreadId.make("thread:limit-recovery-idle-sweep");
    const armedRunId = RunId.make("run:limit-recovery-armed");
    const failedRunId = RunId.make("run:limit-recovery-failed");

    yield* Effect.gen(function* () {
      const sink = yield* EventSink.EventSinkV2;
      // Seed one armed thread whose resetAt is 60s ahead so SQLite reports a 60s wake time.
      const thread = makeThread(threadId, startAt, {
        limitRecovery: {
          runId: armedRunId,
          resetAt: DateTime.formatIso(DateTime.makeUnsafe(startMs + 60_000)),
          autoResume: true,
        },
      });
      yield* sink.write({
        events: [
          threadCreatedEvent("event:limit-sweep:thread", thread, startAt),
          runEvent(
            "event:limit-sweep:armed-run",
            "run.created",
            makeRun(threadId, armedRunId, startAt, {
              status: "completed",
              completedAt: startAt,
            }),
            startAt,
          ),
        ],
      });

      yield* Layer.build(UsageLimitRecoveryWorker.layer);

      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);

      const streamingEvent: OrchestrationV2DomainEvent = turnItemUpdatedEvent(
        "event:limit-sweep:assistant-delta",
        {
          id: TurnItemId.make("item:limit-sweep:assistant"),
          threadId,
          runId: armedRunId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "running",
          title: null,
          startedAt: DateTime.makeUnsafe(startMs + 60_000),
          completedAt: null,
          updatedAt: DateTime.makeUnsafe(startMs + 60_000),
          type: "assistant_message",
          messageId: MessageId.make("message:limit-sweep:assistant"),
          text: "working",
          streaming: true,
        },
        DateTime.makeUnsafe(startMs + 60_000),
      );
      yield* sink.write({ events: [streamingEvent] });
      yield* TestClock.adjust("30 seconds");

      const failedAt = DateTime.makeUnsafe(startMs + 90_000);
      yield* sink.write({
        events: [
          runEvent(
            "event:limit-sweep:failed-run",
            "run.updated",
            makeRun(threadId, failedRunId, failedAt, {
              ordinal: 2,
              status: "failed",
              completedAt: failedAt,
            }),
            failedAt,
          ),
        ],
      });
      yield* TestClock.adjust("5 seconds");
      // A streaming item does not wake the worker; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(workerDeps));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");
const model = "gpt-6.1-sol";
const driver = ProviderDriverKind.make("codex");
const accountA = ProviderInstanceId.make("a");
const accountB = ProviderInstanceId.make("b");

const account = (instanceId: ProviderInstanceId, usedPercent: number): ServerProvider => ({
  instanceId,
  driver,
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-10-19T11:00:00.000Z",
  models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
  slashCommands: [],
  skills: [],
  continuation: { groupKey: "shared" },
  usageLimits: {
    checkedAt: "2026-10-19T11:00:00.000Z",
    windows: [
      {
        id: "primary",
        kind: "session",
        label: "Session",
        usedPercent,
        resetsAt: "2026-10-19T14:00:00.000Z",
      },
    ],
  },
});

const switchSettings = {
  ...DEFAULT_SERVER_SETTINGS,
  switchAccountOnUsageLimit: true,
  autoResumeLimitedThreads: true,
  providerInstances: {
    [accountA]: { driver, enabled: true, config: {} },
    [accountB]: { driver, enabled: true, config: {} },
  },
};

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    projectId: ProjectId.make("project"),
    providerInstanceId: accountA,
    modelSelection: { instanceId: accountA, model },
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it.effect.each([
    { cancel: "after its limit", cancelStatus: "failed", resumed: false },
    { cancel: "as its limit lands", cancelStatus: "cancel_requested", resumed: false },
    { cancel: "never", cancelStatus: null, resumed: true },
  ] as const)(
    "a delegated child whose task is cancelled $cancel resumes at the reset: $resumed",
    ({ cancel, cancelStatus, resumed }) =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make("claudeAgent");
        const instanceId = ProviderInstanceId.make("claudeAgent");
        const modelSelection = { instanceId, model: "claude-test" };
        const cwd = yield* checkpointWorkspace("task-cancel-usage-limit");
        let limitInFlight: Effect.Effect<void> = Effect.void;
        const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
        const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
          instanceId,
          driver,
          model: modelSelection.model,
          cwd,
          capabilities: ClaudeProviderCapabilities,
          turns,
          onInterrupt: () => Effect.suspend(() => limitInFlight),
        });
        const sweeps = new Map<string, Effect.Effect<void>>();
        const base = McpToolkitSupport.makeMcpTestBaseLayer({
          prefix: "t3-task-cancel-usage-limit-",
          name: "task-cancel-usage-limit",
          adapterRegistry: ProviderAdapterRegistry.layerSingle(adapter),
          settings: { autoResumeLimitedThreads: true },
          environmentDescriptor: descriptorOf(
            EnvironmentId.make("environment:task-cancel-limit"),
            "Task Cancel Limit",
          ),
        });
        const layerTest = Layer.merge(
          OrchestratorMcpService.layer,
          UsageLimitRecoveryWorker.layer.pipe(
            Layer.provide(
              Layer.succeed(Scheduler.Scheduler, {
                register: <E, R>(name: string, work: Effect.Effect<void, E, R>) =>
                  Effect.gen(function* () {
                    const context = yield* Effect.context<R>();
                    sweeps.set(name, work.pipe(Effect.provideContext(context), Effect.orDie));
                  }),
              }),
            ),
          ),
        ).pipe(Layer.provideMerge(base));

        yield* Effect.gen(function* () {
          const service = yield* OrchestratorMcpService.OrchestratorMcpService;
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const worker = yield* EffectWorker.OrchestrationEffectWorkerV2;
          const eventSink = yield* EventSink.EventSinkV2;
          const parentThreadId = ThreadId.make("thread:task-cancel-limit-parent");
          // Read the cursor before forking: `streamDomainEvents` reads it only once the fiber
          // runs, so an event committed in between would be missed and the join would hang.
          const watch = (predicate: (event: OrchestrationV2DomainEvent) => boolean) =>
            eventSink
              .latestSequence()
              .pipe(
                Effect.flatMap((afterSequence) =>
                  orchestrator
                    .streamDomainEventsFrom(afterSequence)
                    .pipe(
                      Stream.filter(predicate),
                      Stream.take(1),
                      Stream.runDrain,
                      Effect.forkScoped,
                    ),
                ),
              );
          const turnRunning = () =>
            watch(
              (event) =>
                event.type === "provider-turn.updated" && event.payload.status === "running",
            );
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("create-parent"),
            threadId: parentThreadId,
            projectId: ProjectId.make("project:task-cancel-limit"),
            title: "Parent",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: cwd,
            createdBy: "user",
            creationSource: "web",
          });
          const parentRunning = yield* turnRunning();
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("start-parent"),
            threadId: parentThreadId,
            messageId: MessageId.make("message:start-parent"),
            text: "Delegate a review",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            createdBy: "user",
            creationSource: "web",
          });
          yield* worker.drain();
          yield* Fiber.join(parentRunning);
          const parentRun = (yield* orchestrator.getThreadProjection(parentThreadId)).runs[0]!;
          const childRunning = yield* turnRunning();
          const delegation = {
            type: "delegated_task.request",
            commandId: CommandId.make("delegate"),
            parentThreadId,
            parentRunId: parentRun.id,
            parentNodeId: parentRun.rootNodeId!,
            task: "Review the change",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            completionWake: "always",
            createdBy: "agent",
            creationSource: "mcp",
          } as const;
          yield* orchestrator.dispatch(delegation);
          yield* worker.drain();
          yield* Fiber.join(childRunning);
          const task = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents[0]!;
          const childThreadId = task.childThreadId!;
          const child = turns.find((entry) => entry.turn.threadId === childThreadId)!;
          const childTurn = (yield* orchestrator.getThreadProjection(childThreadId))
            .providerTurns[0]!;
          const sweep = Effect.andThen(
            Effect.suspend(() => sweeps.get("usage-limit-recovery")!),
            worker.drain(),
          );
          const scope: McpInvocationScope = {
            environmentId: EnvironmentId.make("environment:task-cancel-limit"),
            requestNamespace: "provider-session:task-cancel-limit",
            thread: {
              threadId: parentThreadId,
              providerSessionId: "provider-session:task-cancel-limit",
              providerInstanceId: instanceId,
            },
            client: undefined,
            capabilities: new Set(["orchestration"]),
            issuedAt: 1,
          };
          const cancelTask = Effect.gen(function* () {
            const result = yield* service.cancelTask(scope, {
              taskId: task.id,
              clientRequestId: "cancel-task",
            });
            yield* worker.drain();
            return result.status;
          });
          const now = yield* DateTime.now;
          const childFailed = yield* watch(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === child.turn.runId &&
              event.payload.status === "failed",
          );
          const hitLimit = Effect.forEach(
            [
              {
                type: "provider_turn.updated",
                driver,
                providerTurn: { ...childTurn, status: "failed", completedAt: now },
              },
              {
                type: "turn.terminal",
                driver,
                providerThreadId: childTurn.providerThreadId,
                providerTurnId: childTurn.id,
                runOrdinal: child.turn.runOrdinal,
                failureItemOrdinal: 1,
                status: "failed",
                failure: {
                  class: "usage_limit",
                  message: "Claude usage limit reached.",
                  code: null,
                  retryable: null,
                  resetAt: DateTime.formatIso(DateTime.add(now, { minutes: 1 })),
                },
                threadDisposition: "reusable",
              },
            ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
            (event) => Queue.offer(child.events, event),
            { discard: true },
          );
          let cancelled: string | null = null;
          if (cancel === "as its limit lands") {
            limitInFlight = hitLimit;
            cancelled = yield* cancelTask;
          } else {
            yield* hitLimit;
          }
          yield* Fiber.join(childFailed);
          yield* worker.drain();
          yield* sweep;
          if (cancel === "after its limit") cancelled = yield* cancelTask;
          if (cancel === "never") {
            const sibling = { ...delegation, commandId: CommandId.make("waiting-sibling") };
            yield* orchestrator.dispatch(sibling);
            const siblings = (yield* orchestrator.getThreadProjection(parentThreadId)).subagents;
            const parked = yield* Deferred.make<void>();
            const start = yield* worker
              .runOnce({
                launchSlot: { capacity: 1, release: Deferred.succeed(parked, undefined) },
              })
              .pipe(Effect.forkScoped);
            yield* Deferred.await(parked);
            yield* TestClock.adjust("59 seconds");
            yield* orchestrator.dispatch(sibling);
            assert.deepEqual(
              (yield* orchestrator.getThreadProjection(parentThreadId)).subagents.map(
                (item) => item.id,
              ),
              siblings.map((item) => item.id),
            );
            assert.lengthOf(turns, 2);
            yield* service.cancelTask(scope, {
              taskId: siblings.find((item) => item.id !== task.id)!.id,
              clientRequestId: "cancel-waiting",
            });
            yield* Fiber.join(start);
            yield* TestClock.adjust("1 second");
            assert.lengthOf(turns, 2);
          }
          assert.equal(cancelled, cancelStatus);
          if (cancel !== "never") yield* TestClock.adjust("1 minute");
          yield* sweep;
          const childAfter = yield* orchestrator.getThreadProjection(childThreadId);
          assert.deepEqual(
            childAfter.messages.flatMap((message) =>
              message.role === "user" ? [message.text] : [],
            ),
            resumed ? ["Review the change", "Continue where you left off."] : ["Review the change"],
          );
        }).pipe(Effect.provide(layerTest));
      }),
  );
});

describe("limitSwitchCommand", () => {
  const limited = failedThread(HOUR_MS, -HOUR_MS);
  const providers = [account(accountA, 20), account(accountB, 40)];
  const limitSnooze = {
    limitRecovery: {
      runId: limited.latestRunId!,
      resetAt: limited.usageLimitResetAt!,
      autoResume: false,
      snooze: true,
    },
    snoozedUntil: DateTime.makeUnsafe(nowMs + HOUR_MS),
  };

  it.each([
    ["a thread inside its limit window", {}],
    ["a thread the limit itself snoozed", limitSnooze],
  ])("continues %s on the account with room", (_name, overrides) => {
    const command = limitSwitchCommand(
      { ...limited, ...overrides },
      providers,
      switchSettings,
      nowMs,
    );
    assert.equal(command?.manualContinuationOfRunId, limited.latestRunId);
    assert.deepEqual(command?.modelSelection, { instanceId: accountB, model });
    assert.deepEqual(command?.dispatchMode, { type: "start_immediately" });
  });

  it.each<
    [
      string,
      Partial<ProjectionStore.ProjectionLimitRecoveryCandidate>,
      Partial<typeof switchSettings>,
      ReadonlyArray<ProviderInstanceId>,
    ]
  >([
    ["the setting is off", {}, { switchAccountOnUsageLimit: false }, []],
    [
      "the cloud environment belongs to the limited account",
      {},
      {
        threadCloudRuns: {
          [limited.id]: {
            cloud: "codex",
            environmentId: "private",
            environmentName: "Personal",
            instanceId: accountA,
          },
        },
      },
      [],
    ],
    ["the limit has reset", failedThread(2 * HOUR_MS, HOUR_MS), {}, []],
    ["the thread is settled", { settledOverride: "settled" }, {}, []],
    ["the thread is archived", { archivedAt: DateTime.makeUnsafe(nowMs) }, {}, []],
    ["the user snoozed the thread", { snoozedUntil: DateTime.makeUnsafe(nowMs + 60_000) }, {}, []],
    [
      "the user already chose another account",
      { modelSelection: { instanceId: accountB, model } },
      {},
      [],
    ],
    ["a thread just stopped on the other account", {}, {}, [accountB]],
  ])("leaves the thread alone when %s", (_name, overrides, settings, limitedAccounts) => {
    assert.isNull(
      limitSwitchCommand(
        { ...limited, ...overrides },
        providers,
        { ...switchSettings, ...settings },
        nowMs,
        new Set(limitedAccounts),
      ),
    );
  });
});

/* oxlint-disable t3code/no-mock-soup-in-tests -- the fork's own tests, written before the rule; each needs only a few methods of wide services */
describe("usage limit sweep", () => {
  const sweepActions = (
    settings: typeof switchSettings,
    providers: ReadonlyArray<ServerProvider>,
    count: number,
    candidates: ReadonlyArray<ProjectionStore.ProjectionLimitRecoveryCandidate> = [
      failedThread(HOUR_MS, -HOUR_MS),
    ],
    firstDispatchFailure?: "transient" | "rejected",
  ) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(nowMs);
      const actions = yield* Queue.unbounded<string>();
      const layer = UsageLimitRecoveryWorker.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Scheduler.layer,
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getLimitRecoveryCandidates: () =>
                Effect.succeed(
                  candidates.map((candidate) => ({
                    ...candidate,
                    latestRunModel: candidate.modelSelection.model,
                  })),
                ),
              getLimitRecoveryWakeAt: () => Effect.succeed(null),
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              dispatch: Effect.fnUntraced(function* (command) {
                yield* Queue.offer(
                  actions,
                  command.type === "message.dispatch"
                    ? `continue on ${command.modelSelection?.instanceId}`
                    : command.type,
                );
                if (firstDispatchFailure) {
                  const failure = firstDispatchFailure;
                  firstDispatchFailure = undefined;
                  const identity = {
                    commandId: command.commandId,
                    commandType: command.type,
                  };
                  return yield* failure === "rejected"
                    ? new Orchestrator.OrchestratorCommandPreviouslyRejectedError({
                        ...identity,
                        detail: "The switch was rejected.",
                      })
                    : new Orchestrator.OrchestratorDispatchError({
                        ...identity,
                        cause: "The store was temporarily unavailable.",
                      });
                }
                return {} as never;
              }),
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({
              streamDomainEvents: Stream.never,
              autoArmLimitRecovery: () => Queue.offer(actions, "arm").pipe(Effect.as({} as never)),
            }),
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed(settings),
              streamChanges: Stream.never,
            }),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed(providers),
              streamChanges: Stream.never,
            }),
          ),
        ),
      );
      return yield* Effect.gen(function* () {
        const seen = [yield* Queue.take(actions)];
        while (seen.length < count) {
          yield* TestClock.adjust("5 seconds");
          seen.push(yield* Queue.take(actions));
        }
        return seen;
      }).pipe(Effect.provide(layer));
    });

  it.effect("moves a limited thread at once, and the same stopped run only once", () =>
    Effect.gen(function* () {
      // The store keeps returning the thread, as when the move was refused.
      assert.deepEqual(
        yield* sweepActions(switchSettings, [account(accountA, 20), account(accountB, 40)], 2),
        ["continue on b", "arm"],
      );
    }),
  );

  it.effect("moves an old untimed failure without waiting for a reset", () =>
    Effect.gen(function* () {
      const untimed = { ...failedThread(7 * 24 * HOUR_MS, 0), usageLimitResetAt: null };
      assert.deepEqual(
        yield* sweepActions(
          { ...switchSettings, autoResumeLimitedThreads: false },
          [account(accountA, 20), account(accountB, 40)],
          1,
          [untimed],
        ),
        ["continue on b"],
      );
    }),
  );

  it.effect.each([
    {
      label: "retries a switch after a transient dispatch failure",
      firstDispatchFailure: "transient",
      expected: ["continue on b", "continue on b", "arm"],
    },
    {
      label: "stops retrying a switch after a recorded rejection",
      firstDispatchFailure: "rejected",
      expected: ["continue on b", "arm"],
    },
  ] as const)("$label", ({ firstDispatchFailure, expected }) =>
    Effect.gen(function* () {
      assert.deepEqual(
        yield* sweepActions(
          switchSettings,
          [account(accountA, 20), account(accountB, 40)],
          expected.length,
          undefined,
          firstDispatchFailure,
        ),
        [...expected],
      );
    }),
  );

  it.effect("waits for the reset when every account is limited", () =>
    Effect.gen(function* () {
      assert.deepEqual(
        yield* sweepActions(switchSettings, [account(accountA, 100), account(accountB, 100)], 1),
        ["arm"],
      );
    }),
  );

  it.effect.each([
    { reading: "stale", expected: "arm" },
    { reading: "missing windows", expected: "arm" },
    { reading: "unrelated windows", expected: "arm" },
    { reading: "applicable headroom", expected: "continue on b" },
  ] as const)("requires headroom to revisit an untimed limit ($reading)", ({ reading, expected }) =>
    Effect.gen(function* () {
      const timed = failedThread(HOUR_MS / 2, -HOUR_MS);
      const untimed = {
        ...failedThread(HOUR_MS / 2, -HOUR_MS),
        id: ThreadId.make("thread:limited-b"),
        providerInstanceId: accountB,
        modelSelection: { instanceId: accountB, model },
        usageLimitResetAt: null,
      };
      const other = account(accountB, 40);
      const limits = other.usageLimits!;
      assert.deepEqual(
        yield* sweepActions(
          switchSettings,
          [
            account(accountA, 20),
            {
              ...other,
              usageLimits: {
                ...limits,
                checkedAt:
                  reading === "stale"
                    ? limits.checkedAt
                    : DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
                windows:
                  reading === "missing windows"
                    ? []
                    : reading === "unrelated windows"
                      ? limits.windows.map((window) => ({ ...window, modelIds: ["another-model"] }))
                      : limits.windows,
              },
            },
          ],
          1,
          [timed, untimed],
        ),
        [expected],
      );
    }),
  );

  it.effect("waits for the reset when the setting is off", () =>
    Effect.gen(function* () {
      assert.deepEqual(
        yield* sweepActions(
          { ...switchSettings, switchAccountOnUsageLimit: false },
          [account(accountA, 20), account(accountB, 40)],
          1,
        ),
        ["arm"],
      );
    }),
  );
});

/* oxlint-enable t3code/no-mock-soup-in-tests */

describe("waiting out a usage limit", () => {
  const off = { switchAccountOnUsageLimit: false, autoResumeLimitedThreads: false };
  const switching = { ...off, switchAccountOnUsageLimit: true };
  const resetAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs + HOUR_MS));
  const limit = {
    lastErrorClass: "usage_limit",
    usageLimitResetAt: null,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    updatedAt: DateTime.makeUnsafe(nowMs),
  } as const;

  it("goes on when another account takes over, or the thread resumes at a known reset", () => {
    assert.isTrue(continuesAfterLimit(limit, switching, nowMs));
    assert.isTrue(
      continuesAfterLimit(
        { ...limit, usageLimitResetAt: resetAt },
        { ...off, autoResumeLimitedThreads: true },
        nowMs,
      ),
    );
  });

  it("stops for another failure, an unknown reset without a switch, or both settings off", () => {
    const both = { switchAccountOnUsageLimit: true, autoResumeLimitedThreads: true };
    assert.isFalse(
      continuesAfterLimit({ ...limit, lastErrorClass: "provider_error" }, both, nowMs),
    );
    assert.isFalse(continuesAfterLimit(limit, { ...off, autoResumeLimitedThreads: true }, nowMs));
    assert.isFalse(continuesAfterLimit({ ...limit, usageLimitResetAt: resetAt }, off, nowMs));
  });

  it("stops for a put-away or waiting thread, and a day after the reset or the failure", () => {
    const later = DateTime.makeUnsafe(nowMs);
    assert.isFalse(continuesAfterLimit({ ...limit, archivedAt: later }, switching, nowMs));
    assert.isFalse(continuesAfterLimit({ ...limit, settledOverride: "settled" }, switching, nowMs));
    assert.isFalse(continuesAfterLimit({ ...limit, pendingRuntimeRequest: {} }, switching, nowMs));
    const dayAfter = nowMs + 24 * HOUR_MS;
    assert.isTrue(continuesAfterLimit(limit, switching, dayAfter));
    assert.isFalse(continuesAfterLimit(limit, switching, dayAfter + 1));
    const resuming = { ...off, autoResumeLimitedThreads: true };
    assert.isTrue(
      continuesAfterLimit({ ...limit, usageLimitResetAt: resetAt }, resuming, dayAfter + 1),
    );
    assert.isFalse(
      continuesAfterLimit(
        { ...limit, usageLimitResetAt: resetAt },
        resuming,
        dayAfter + HOUR_MS + 1,
      ),
    );
  });

  it("stops once a known reset passes when only a switch, and no armed resume, could act", () => {
    const passed = { ...limit, usageLimitResetAt: resetAt };
    const afterReset = nowMs + 2 * HOUR_MS;
    assert.isTrue(continuesAfterLimit(passed, switching, nowMs));
    assert.isFalse(continuesAfterLimit(passed, switching, afterReset));
    assert.isTrue(
      continuesAfterLimit(
        { ...passed, limitRecovery: { runId: RunId.make("stopped"), resetAt, autoResume: true } },
        switching,
        afterReset,
      ),
    );
    assert.isFalse(
      continuesAfterLimit(
        {
          ...passed,
          limitRecovery: {
            runId: RunId.make("stopped"),
            resetAt: "2026-10-19T11:00:00.000Z",
            autoResume: true,
          },
        },
        switching,
        afterReset,
      ),
    );
  });

  it("finds the run a switch or a resume continued a stopped run with", () => {
    const stopped = RunId.make("stopped");
    const runs = [
      { id: RunId.make("other") },
      { id: RunId.make("switched"), manualContinuationOfRunId: stopped },
      { id: RunId.make("resumed"), usageLimitContinuationOfRunId: RunId.make("earlier") },
    ] as never as ReadonlyArray<Parameters<typeof limitContinuationOf>[0][number]>;
    assert.equal(limitContinuationOf(runs, stopped)?.id, "switched");
    assert.equal(limitContinuationOf(runs, RunId.make("earlier"))?.id, "resumed");
    assert.isUndefined(limitContinuationOf(runs, RunId.make("other")));
  });
});
