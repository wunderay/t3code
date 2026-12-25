import type { OrchestrationV2ThreadShell } from "@t3tools/contracts/orchestrationV2";
import type { ScheduledTaskThreadEvent } from "@t3tools/contracts/scheduledTask";
import {
  backgroundWorkHoldsCompletion,
  backgroundWorkNeedsUserAction,
} from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import * as DateTime from "effect/DateTime";

type WatchedThread = Pick<
  OrchestrationV2ThreadShell,
  | "activityRunStatus"
  | "archivedAt"
  | "latestRunId"
  | "limitRecovery"
  | "pendingBackgroundTasks"
  | "pendingRuntimeRequest"
  | "settledAt"
  | "settledOverride"
  | "status"
>;

/**
 * Names the occurrence of `event` the thread is in now, or null while it is in none. The name
 * stays the same until the state ends and starts again, so an occurrence runs a task once.
 */
export function threadEventOccurrence(
  thread: WatchedThread,
  event: ScheduledTaskThreadEvent,
): string | null {
  const backgroundTasks = thread.pendingBackgroundTasks ?? [];
  switch (event) {
    case "settled": {
      const at =
        thread.settledOverride === "settled"
          ? (thread.settledAt ?? thread.archivedAt)
          : thread.archivedAt;
      return at === null ? null : DateTime.formatIso(at);
    }
    case "needs_input":
      return (
        thread.pendingRuntimeRequest?.id ??
        (backgroundWorkNeedsUserAction(backgroundTasks) ? thread.latestRunId : null)
      );
    case "idle": {
      const working =
        (thread.activityRunStatus ?? null) !== null ||
        thread.status === "queued" ||
        thread.status === "preparing" ||
        thread.status === "starting" ||
        thread.status === "running" ||
        thread.status === "waiting" ||
        thread.pendingRuntimeRequest !== null ||
        backgroundWorkHoldsCompletion(backgroundTasks) ||
        // It continues by itself once the usage limit resets.
        (thread.limitRecovery?.autoResume === true &&
          thread.limitRecovery.runId === thread.latestRunId);
      return working ? null : thread.latestRunId;
    }
  }
}
