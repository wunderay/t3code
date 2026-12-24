import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { use, useEffect } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { NativeWorkspaceTabActivityContext } from "../../native/v5-workspace-context";
import type { ThreadListRowItem } from "./threadList";

type ListItem = ThreadListRowItem | { readonly type: "list-show-more" };
type ListedThreads = (threadKey: string) => ReadonlyArray<EnvironmentThreadShell> | null;

/** In precedence order: on a tablet the sidebar is the list in view, Home sits behind it. */
const LIST_SOURCES = ["sidebar", "home"] as const;
export type ThreadListSource = (typeof LIST_SOURCES)[number];

const lists = new Map<ThreadListSource, ListedThreads>();

/**
 * The threads listed after `threadKey` that are neither settled nor snoozed, in list order,
 * without wrapping to the top; null when the list does not show `threadKey`.
 */
export function threadsListedAfter(
  items: ReadonlyArray<ListItem>,
  threadKey: string,
): ReadonlyArray<EnvironmentThreadShell> | null {
  const rows = items.flatMap((item) => (item.type === "list-thread" ? [item.item] : []));
  const index = rows.findIndex(
    (row) => scopedThreadKey(row.thread.environmentId, row.thread.id) === threadKey,
  );
  if (index === -1) return null;
  return rows
    .slice(index + 1)
    .flatMap((row) => (row.variant === "slim" || row.snoozed ? [] : [row.thread]));
}

/** The first candidate still open, awake and unsettled, as `readShell` reads it now. */
export function pickNextThread(
  candidates: ReadonlyArray<EnvironmentThreadShell>,
  readShell: (thread: EnvironmentThreadShell) => EnvironmentThreadShell | null,
  now: string,
): EnvironmentThreadShell | null {
  for (const candidate of candidates) {
    const shell = readShell(candidate);
    if (
      shell !== null &&
      shell.archivedAt === null &&
      shell.settledOverride !== "settled" &&
      !effectiveSnoozed(shell, { now })
    ) {
      return shell;
    }
  }
  return null;
}

export function registerThreadListOrder(
  source: ThreadListSource,
  listed: ListedThreads,
): () => void {
  lists.set(source, listed);
  return () => {
    if (lists.get(source) === listed) lists.delete(source);
  };
}

/** Asks the first registered list, by source precedence, that shows `threadKey`. */
export function nextThreadCandidates(threadKey: string): ReadonlyArray<EnvironmentThreadShell> {
  for (const source of LIST_SOURCES) {
    const candidates = lists.get(source)?.(threadKey) ?? null;
    if (candidates !== null) return candidates;
  }
  return [];
}

export type AdvanceTarget =
  | { readonly kind: "thread"; readonly thread: EnvironmentThreadShell }
  | { readonly kind: "new-task" };

/**
 * Snapshots the candidates before a send moves the thread in the list. The returned step
 * opens one only after a send that went out, and only if the user is still on the page.
 */
export function planAdvanceToNextThread(
  threadKey: string,
  deps: {
    readonly candidates: (threadKey: string) => ReadonlyArray<EnvironmentThreadShell>;
    readonly watchShownPage: () => () => boolean;
    readonly readShell: (thread: EnvironmentThreadShell) => EnvironmentThreadShell | null;
    readonly now: () => string;
    readonly open: (target: AdvanceTarget) => void;
  },
): (sentMessageId: string | null) => void {
  const candidates = deps.candidates(threadKey);
  const stillShown = deps.watchShownPage();
  return (sentMessageId) => {
    if (sentMessageId === null || !stillShown()) return;
    const next = pickNextThread(candidates, deps.readShell, deps.now());
    deps.open(next ? { kind: "thread", thread: next } : { kind: "new-task" });
  };
}

/** Offers this list's order to "Send and go to next thread" while its tab is active. */
export function useThreadListOrderForNextThread(
  source: ThreadListSource,
  items: ReadonlyArray<ListItem>,
) {
  const tabActive = use(NativeWorkspaceTabActivityContext)?.active ?? true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this list's order in the module-level next-thread registry
  useEffect(() => {
    if (!tabActive) return;
    return registerThreadListOrder(source, (threadKey) => threadsListedAfter(items, threadKey));
  }, [source, items, tabActive]);
}
