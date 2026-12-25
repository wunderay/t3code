import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  MAX_THREAD_EVENT_DELAY_MINUTES,
  type ScheduledTask,
  type ScheduledTaskSchedule,
  type ScheduledTaskThreadEvent,
  type ScheduledTaskUpsertSchedule,
} from "@t3tools/contracts/scheduledTask";
import { mSource, msg } from "gt-i18n";
import type { M, Msg } from "gt-i18n";

type ThreadEventSchedule = Extract<ScheduledTaskSchedule, { readonly type: "thread_event" }>;

export interface ThreadEventDraft {
  /** Empty until the user picks the thread to watch. */
  readonly watchedThreadId: string;
  readonly threadEvent: ScheduledTaskThreadEvent;
  readonly eventDelayMinutes: string;
  readonly eventRepeats: boolean;
}

export const THREAD_EVENT_OPTIONS: ReadonlyArray<{
  readonly event: ScheduledTaskThreadEvent;
  readonly label: string | Msg;
}> = [
  { event: "idle", label: msg("Stops working") },
  { event: "settled", label: msg("Settles") },
  { event: "needs_input", label: msg("Needs input") },
];

export function threadEventDraft(schedule?: ScheduledTaskSchedule): ThreadEventDraft {
  const watched = schedule?.type === "thread_event" ? schedule : undefined;
  return {
    watchedThreadId: watched?.threadId ?? "",
    threadEvent: watched?.event ?? "idle",
    eventDelayMinutes: String(watched?.delayMinutes ?? 0),
    eventRepeats: watched?.repeat ?? false,
  };
}

export function parseThreadEventDraft(
  draft: ThreadEventDraft,
  destinationThreadId: string | null,
  resolve: M = mSource,
):
  | { readonly schedule: Extract<ScheduledTaskUpsertSchedule, { readonly type: "thread_event" }> }
  | { readonly error: string } {
  if (!draft.watchedThreadId) return { error: resolve(msg("Pick the thread to watch.")) };
  if (draft.watchedThreadId === destinationThreadId) {
    return { error: resolve(msg("A task cannot watch the thread it runs in.")) };
  }
  const delayMinutes = Number(draft.eventDelayMinutes.trim() || 0);
  if (
    !Number.isInteger(delayMinutes) ||
    delayMinutes < 0 ||
    delayMinutes > MAX_THREAD_EVENT_DELAY_MINUTES
  ) {
    return {
      error: resolve(
        msg`Enter whole minutes from 0 to ${{ max: MAX_THREAD_EVENT_DELAY_MINUTES }} for the delay.`,
      ),
    };
  }
  return {
    schedule: {
      type: "thread_event",
      threadId: ThreadId.make(draft.watchedThreadId),
      event: draft.threadEvent,
      ...(delayMinutes === 0 ? {} : { delayMinutes }),
      ...(draft.eventRepeats ? { repeat: true } : {}),
    },
  };
}

/** The thread whose title a task's schedule names, if any. */
export const watchedThreadId = (schedule: ScheduledTaskSchedule): ThreadId | null =>
  schedule.type === "thread_event" ? schedule.threadId : null;

/** The tasks that send to a thread, then those that wait for its events. */
export function scheduledTasksForThread(
  tasks: ReadonlyArray<ScheduledTask>,
  threadId: ThreadId | null,
): ReadonlyArray<ScheduledTask> {
  if (threadId === null) return [];
  return [
    ...tasks.filter((task) => task.threadId === threadId),
    ...tasks.filter((task) => watchedThreadId(task.schedule) === threadId),
  ];
}

export function threadEventLabel(
  schedule: ThreadEventSchedule,
  threadTitle: string | null,
  resolve: M = mSource,
): string {
  const thread = threadTitle || resolve(msg("another thread"));
  const label = {
    idle: schedule.repeat
      ? msg`Each time ${{ thread }} stops working`
      : msg`Once ${{ thread }} stops working`,
    settled: schedule.repeat
      ? msg`Each time ${{ thread }} settles`
      : msg`Once ${{ thread }} settles`,
    needs_input: schedule.repeat
      ? msg`Each time ${{ thread }} needs input`
      : msg`Once ${{ thread }} needs input`,
  }[schedule.event];
  return schedule.delayMinutes
    ? resolve(msg`${{ event: resolve(label) }}, after ${{ minutes: schedule.delayMinutes }} min`)
    : resolve(label);
}
