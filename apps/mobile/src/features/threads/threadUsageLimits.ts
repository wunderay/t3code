import { useSyncExternalStore } from "react";

// The thread menu opens the same usage-limits panel as /usage, which the thread's composer owns.
const openers = new Map<string, () => void>();
const listeners = new Set<() => void>();

/** Calls `listener` whenever a thread's usage limits become openable or stop being so. */
export function subscribeThreadUsageLimits(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Lets the thread menu open this thread's usage limits; returns the unregister function. */
export function registerThreadUsageLimits(threadKey: string, open: () => void): () => void {
  openers.set(threadKey, open);
  for (const listener of listeners) listener();
  return () => {
    // A newer composer for the same thread keeps its own registration.
    if (openers.get(threadKey) !== open) return;
    openers.delete(threadKey);
    for (const listener of listeners) listener();
  };
}

export function openThreadUsageLimits(threadKey: string): void {
  openers.get(threadKey)?.();
}

export function useThreadUsageLimitsAvailable(threadKey: string): boolean {
  return useSyncExternalStore(subscribeThreadUsageLimits, () => openers.has(threadKey));
}
