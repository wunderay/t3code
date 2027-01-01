import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { threadKey } from "./entities.ts";
import type { EnvironmentThreadShell } from "./models.ts";
import { isThreadRunWorking } from "./threadInbox.ts";
import { effectiveSnoozed } from "./threadSettled.ts";

const MAX_SAVES_AT_ONCE = 8;
const CHECK_INTERVAL_MS = 60_000;
const RETRY_AFTER_MS = 2 * 60_000;
/** A host that goes away in the middle of a run leaves at most this much of it unsaved. */
const WORKING_INTERVAL_MS = 2 * 60_000;

type ListedThread = Pick<EnvironmentThreadShell, "environmentId" | "id" | "settledOverride"> &
  Parameters<typeof isThreadRunWorking>[0] &
  Parameters<typeof effectiveSnoozed>[0];

interface SeenThread {
  readonly working: boolean;
  readonly runId: string | null;
  readonly finished: boolean;
}

/**
 * The listed threads that stopped working since `seen`, newest first, and the next `seen`. A
 * finished row that is new to `seen` counts, and one that leaves the list keeps its last state.
 */
export function threadsThatWentIdle(
  seen: ReadonlyMap<string, SeenThread>,
  threads: ReadonlyArray<ListedThread>,
  now: string,
): {
  readonly seen: ReadonlyMap<string, SeenThread>;
  readonly idle: ReadonlyArray<ScopedThreadRef>;
} {
  const next = new Map(seen);
  const idle: ListedThread[] = [];
  for (const thread of threads) {
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    // A guest request leaves the run going, so its finish must still save the page.
    const working = isThreadRunWorking(thread);
    const runId = thread.latestRun?.runId ?? null;
    const finished = (thread.latestRun?.completedAt ?? null) !== null;
    const previous = seen.get(key);
    next.set(key, { working, runId, finished });
    if (working) continue;
    // A run can start, or resume from a pause, and finish between two updates.
    const unchanged =
      previous === undefined
        ? !finished
        : !previous.working && previous.runId === runId && previous.finished === finished;
    if (unchanged) continue;
    if (thread.settledOverride === "settled" || effectiveSnoozed(thread, { now })) continue;
    idle.push(thread);
  }
  const finishedAt = (thread: ListedThread) => thread.latestRun?.completedAt ?? "";
  return {
    seen: next,
    idle: idle
      .sort((left, right) => finishedAt(right).localeCompare(finishedAt(left)))
      .map((thread) => ({ environmentId: thread.environmentId, threadId: thread.id })),
  };
}

/**
 * Keeps the latest page of each listed thread on the device, whatever screen shows: once it stops
 * working, and every few minutes while it works. A page that could not be saved is tried again.
 * Returns the stop.
 */
export function startIdleThreadPageSaver(input: {
  readonly registry: AtomRegistry.AtomRegistry;
  /** The rows a thread list can show: no archived rows and no subagents shown under a parent. */
  readonly threadsAtom: Atom.Atom<ReadonlyArray<EnvironmentThreadShell>>;
  /**
   * Skips a page saved under the same `pageToken` before, also by an earlier launch. Resolves to
   * false when the page is to be asked for again later.
   */
  readonly save: (ref: ScopedThreadRef, pageToken: string | undefined) => Promise<boolean>;
}): () => void {
  let seen: ReadonlyMap<string, SeenThread> = new Map();
  let previous: ReadonlyArray<EnvironmentThreadShell> = [];
  /** Threads whose page is to be saved, and from when. */
  const owed = new Map<string, number>();
  const saving = new Map<EnvironmentId, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isStopped = false;
  // oxlint-disable-next-line effecttsgo/global-date -- Atom subscriptions run outside an Effect runtime
  const currentTime = () => Date.now();

  const saveOwed = () => {
    const now = currentTime();
    const isDue = (at: number) => at <= now;
    // Rows change many times a second while a run streams, mostly with nothing due.
    const due = (Array.from(owed.values()).some(isDue) ? previous : [])
      .map((thread) => ({
        thread,
        ref: { environmentId: thread.environmentId, threadId: thread.id },
        working: isThreadRunWorking(thread),
      }))
      .filter(({ ref }) => isDue(owed.get(threadKey(ref)) ?? Infinity))
      .sort(
        (left, right) =>
          Number(right.working) - Number(left.working) ||
          (right.thread.latestRun?.completedAt ?? "").localeCompare(
            left.thread.latestRun?.completedAt ?? "",
          ),
      );
    for (const { ref, working, thread } of due) {
      const count = saving.get(ref.environmentId) ?? 0;
      if (count >= MAX_SAVES_AT_ONCE) continue;
      const key = threadKey(ref);
      saving.set(ref.environmentId, count + 1);
      if (working) owed.set(key, now + WORKING_INTERVAL_MS);
      else owed.delete(key);
      const run = thread.latestRun;
      void input
        .save(ref, working || run === null ? undefined : `${run.runId} ${run.completedAt}`)
        .then((isSettled) => {
          saving.set(ref.environmentId, (saving.get(ref.environmentId) ?? 1) - 1);
          if (!isSettled) owed.set(key, currentTime() + RETRY_AFTER_MS);
          if (!isStopped) saveOwed();
        });
    }
    schedule();
  };
  const schedule = () => {
    if (isStopped || timer !== undefined || owed.size === 0) return;
    // oxlint-disable-next-line effecttsgo/global-timers -- Atom subscriptions run outside an Effect runtime
    timer = setTimeout(() => {
      timer = undefined;
      saveOwed();
    }, CHECK_INTERVAL_MS);
  };
  const update = (threads: ReadonlyArray<EnvironmentThreadShell>) => {
    // Rows are rebuilt while a run streams, and a row that stays the same object cannot change.
    if (
      threads.length === previous.length &&
      threads.every((thread, index) => previous[index] === thread)
    ) {
      return;
    }
    previous = threads;
    const now = currentTime();
    // oxlint-disable-next-line effecttsgo/global-date -- Atom subscriptions run outside an Effect runtime
    const result = threadsThatWentIdle(seen, threads, new Date(now).toISOString());
    const known = seen;
    seen = result.seen;
    for (const ref of result.idle) owed.set(threadKey(ref), now);
    for (const thread of threads) {
      const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
      // One that was working before this client connected may have a long run behind it.
      if (isThreadRunWorking(thread) && !owed.has(key)) {
        owed.set(key, known.has(key) ? now + CHECK_INTERVAL_MS : now);
      }
    }
    saveOwed();
  };
  const unsubscribe = input.registry.subscribe(input.threadsAtom, update, { immediate: true });
  return () => {
    isStopped = true;
    clearTimeout(timer);
    unsubscribe();
  };
}
