import { findThreadSearchOccurrences } from "@t3tools/shared/threadSearch";
import { useSyncExternalStore } from "react";

export interface ThreadFindMatch {
  readonly entryId: string;
  readonly occurrence: number;
}

/** Where the next search starts: the match on screen, stepped by `offset`. */
export interface ThreadFindCursor {
  readonly start: ThreadFindMatch | null;
  readonly offset: number;
}

export const INITIAL_THREAD_FIND_CURSOR: ThreadFindCursor = { start: null, offset: 0 };

/**
 * The cursor after pressing next (+1) or previous (-1). Steps taken before the server answered
 * the last one add up from the same start, so fast presses are not lost.
 */
export function stepThreadFindCursor(
  cursor: ThreadFindCursor,
  shown: ThreadFindMatch | null,
  answered: boolean,
  delta: number,
): ThreadFindCursor {
  if (!answered) return { start: cursor.start, offset: cursor.offset + delta };
  if (shown === null) return cursor;
  return { start: { entryId: shown.entryId, occurrence: shown.occurrence }, offset: delta };
}

export function matchExcerpt(segments: readonly string[], query: string, occurrence: number) {
  for (const segment of segments) {
    const offsets = findThreadSearchOccurrences(segment, query);
    const start = offsets[occurrence];
    if (start !== undefined) {
      const end = start + query.length;
      return [
        segment.slice(Math.max(0, start - 36), start),
        segment.slice(start, end),
        segment.slice(end, end + 60),
      ] as const;
    }
    occurrence -= offsets.length;
  }
  return null;
}

let openThreadKey: string | null = null;
const listeners = new Set<() => void>();

function publish(next: string | null) {
  openThreadKey = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function openThreadFind(threadKey: string): void {
  publish(threadKey);
}

/** Closes find; with a thread key, only while it is open on that thread. */
export function closeThreadFind(threadKey?: string): void {
  if (threadKey === undefined || openThreadKey === threadKey) publish(null);
}

/** Find is open on one thread at a time; opening another thread's closes it. */
export function useThreadFindOpen(threadKey: string): boolean {
  return useSyncExternalStore(subscribe, () => openThreadKey === threadKey);
}
