import {
  CommandId,
  MessageId,
  type OrchestrationV2Command,
  type OrchestrationV2Run,
  type ProviderInstanceId,
  type RunId,
  type ServerProvider,
  type ServerSettings as ServerSettingsContract,
} from "@t3tools/contracts";
import { balanceAccount, windowLimitsModel } from "@t3tools/shared/usageLimits";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

/**
 * Whether this worker may still go on, by itself, with a thread stopped at a usage limit. It
 * stops trying a day past the reset, or a day past the failure when the reset is unknown.
 */
export const continuesAfterLimit = (
  thread: {
    readonly lastErrorClass?: string | null | undefined;
    readonly usageLimitResetAt?: string | null | undefined;
    readonly archivedAt: DateTime.Utc | null;
    readonly settledOverride: "settled" | "active" | null;
    readonly pendingRuntimeRequest: unknown;
    readonly updatedAt: DateTime.Utc;
    readonly limitRecovery?:
      | { readonly resetAt: string; readonly autoResume: boolean }
      | null
      | undefined;
  },
  settings: Pick<ServerSettingsContract, "switchAccountOnUsageLimit" | "autoResumeLimitedThreads">,
  nowMs: number,
) => {
  if (
    thread.lastErrorClass !== "usage_limit" ||
    thread.archivedAt != null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest != null
  )
    return false;
  const resetMs = thread.usageLimitResetAt == null ? null : Date.parse(thread.usageLimitResetAt);
  const from = resetMs ?? DateTime.toEpochMillis(thread.updatedAt);
  if (!(nowMs <= from + MAX_OVERDUE_ARM_MS)) return false;
  // A switch moves only a thread still inside its limit window (limitSwitchCommand).
  const switches = settings.switchAccountOnUsageLimit && (resetMs === null || resetMs > nowMs);
  // A resume needs a known reset, and the setting or a resume already armed for that reset.
  const resumes =
    resetMs !== null &&
    (settings.autoResumeLimitedThreads ||
      (thread.limitRecovery?.autoResume === true &&
        thread.limitRecovery.resetAt === thread.usageLimitResetAt));
  return switches || resumes;
};

/** The run this worker, or "Continue on", started in place of a run a usage limit stopped. */
export const limitContinuationOf = <R extends OrchestrationV2Run>(
  runs: ReadonlyArray<R>,
  stopped: RunId,
) =>
  runs.find(
    (run) =>
      run.usageLimitContinuationOfRunId === stopped || run.manualContinuationOfRunId === stopped,
  );

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    if (!autoResume && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

/**
 * Continues a thread stopped at a usage limit on another account, as the manual "Continue on"
 * action does. `limited` are accounts known to be at their limit for the thread's model.
 */
export function limitSwitchCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  providers: ReadonlyArray<ServerProvider>,
  settings: ServerSettingsContract,
  nowMs: number,
  limited: ReadonlySet<ProviderInstanceId> = new Set(),
): Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }> | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null ||
    // The user already chose another account for the next turn.
    thread.modelSelection.instanceId !== thread.providerInstanceId
  )
    return null;
  const resetMs = thread.usageLimitResetAt == null ? null : Date.parse(thread.usageLimitResetAt);
  // Past its reset the thread's own account works again.
  if (resetMs !== null && !(resetMs > nowMs)) return null;
  const snoozedMs =
    thread.snoozedUntil == null ? null : DateTime.toEpochMillis(thread.snoozedUntil);
  // A snooze the user set holds the thread; one the limit set ends with the limit.
  if (
    snoozedMs !== null &&
    snoozedMs > nowMs &&
    !(thread.limitRecovery?.snooze === true && snoozedMs === resetMs)
  )
    return null;
  const move = balanceAccount({
    selection: thread.modelSelection,
    providers,
    now: nowMs,
    settings,
    projectId: thread.projectId,
    limited: new Set([...limited, thread.providerInstanceId]),
  });
  if (move === null) return null;
  const identity = `limit-switch:${thread.id}:${thread.latestRunId}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(identity),
    messageId: MessageId.make(identity),
    threadId: thread.id,
    manualContinuationOfRunId: thread.latestRunId,
    modelSelection: move.selection,
    text: "",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  // An account that gains room lets a waiting thread move to it.
  yield* forkParked(
    Stream.runForEach(providerRegistry.streamChanges, () =>
      settings.getSettings.pipe(
        Effect.flatMap((preferences) =>
          preferences.switchAccountOnUsageLimit ? due.invalidate : Effect.void,
        ),
        Effect.ignore,
      ),
    ),
  );
  // Reported usage can lag a limit, so a thread never moves to an account a thread just stopped on,
  // and a stopped run is moved once: the two together keep threads from bouncing between accounts.
  const limitedUntil = new Map<string, number>();
  const limitsWithoutReset = new Map<string, number>();
  const switched = new Set<CommandId>();
  const limitKey = (instanceId: ProviderInstanceId, model: string) => `${instanceId}\n${model}`;
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
      switchAccount: preferences.switchAccountOnUsageLimit,
    });
    const providers = preferences.switchAccountOnUsageLimit
      ? yield* providerRegistry.getProviders
      : [];
    for (const thread of candidates) {
      const key = limitKey(thread.providerInstanceId, thread.modelSelection.model);
      if (thread.usageLimitResetAt == null) {
        const failedAt = DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt);
        limitsWithoutReset.set(key, Math.max(limitsWithoutReset.get(key) ?? -Infinity, failedAt));
        continue;
      }
      const resetMs = Date.parse(thread.usageLimitResetAt);
      if (resetMs > nowMs) {
        limitedUntil.set(key, Math.max(limitedUntil.get(key) ?? 0, resetMs));
      }
    }
    let acted = false;
    for (const thread of candidates) {
      const move = limitSwitchCommand(
        thread,
        providers,
        preferences,
        nowMs,
        new Set(
          providers
            .filter((provider) => {
              const key = limitKey(provider.instanceId, thread.modelSelection.model);
              if ((limitedUntil.get(key) ?? 0) > nowMs) return true;
              const failedAt = limitsWithoutReset.get(key);
              if (failedAt === undefined) return false;
              const limits = provider.usageLimits;
              const model = thread.modelSelection.model;
              return !(
                limits &&
                !limits.unavailable &&
                Date.parse(limits.checkedAt) > failedAt &&
                limits.windows.some(
                  (window) =>
                    (window.kind === "session" || window.kind === "weekly") &&
                    windowLimitsModel(window, model) &&
                    window.modelIds?.includes(model) !== false &&
                    window.providerIds?.includes(model.split("/")[0] ?? "") !== false &&
                    window.usedPercent < 100,
                )
              );
            })
            .map((provider) => provider.instanceId),
        ),
      );
      const command =
        move !== null && !switched.has(move.commandId)
          ? move
          : limitRecoveryCommand(
              thread,
              preferences.autoResumeLimitedThreads,
              nowMs,
              preferences.snoozeLimitedThreads,
            );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command).pipe(
            Effect.tapError((error) =>
              Effect.sync(() => {
                if (
                  command === move &&
                  error._tag === "OrchestratorCommandPreviouslyRejectedError"
                ) {
                  switched.add(command.commandId);
                }
              }),
            ),
          );
          if (command === move) switched.add(command.commandId);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
