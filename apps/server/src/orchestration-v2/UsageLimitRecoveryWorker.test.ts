import { assert, describe, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import {
  continuesAfterLimit,
  limitContinuationOf,
  limitRecoveryCommand,
  limitSwitchCommand,
} from "./UsageLimitRecoveryWorker.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
          Layer.mock(ProviderRegistry.ProviderRegistry)({ streamChanges: Stream.never }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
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

  it("arms a reset that is exactly 24 hours overdue", () => {
    const thread = failedThread(30 * HOUR_MS, 24 * HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it("does not arm a reset that is 24 hours and 1ms overdue", () => {
    const thread = failedThread(30 * HOUR_MS, 24 * HOUR_MS + 1);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
  });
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
              getLimitRecoveryCandidates: () => Effect.succeed(candidates),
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
        { ...passed, limitRecovery: { resetAt, autoResume: true } },
        switching,
        afterReset,
      ),
    );
    assert.isFalse(
      continuesAfterLimit(
        { ...passed, limitRecovery: { resetAt: "2026-10-19T11:00:00.000Z", autoResume: true } },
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
