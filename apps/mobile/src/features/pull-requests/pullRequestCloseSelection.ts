import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { scopedPullRequestListKey, type EnvironmentPullRequestListEntry } from "./pullRequestList";

export interface BatchCloseScope {
  readonly writableEnvironments: ReadonlySet<EnvironmentId>;
  /** The row whose single action from its menu is still running. */
  readonly busyKey: string | null;
}

export const canBatchClosePullRequest = (
  entry: EnvironmentPullRequestListEntry,
  scope: BatchCloseScope,
) =>
  entry.state === "open" &&
  scope.writableEnvironments.has(entry.environmentId) &&
  scopedPullRequestListKey(entry) !== scope.busyKey;

/** The selected rows still listed and still closable, in list order. */
export const selectedClosablePullRequests = (
  entries: readonly EnvironmentPullRequestListEntry[],
  selectedKeys: ReadonlySet<string>,
  scope: BatchCloseScope,
) =>
  entries.filter(
    (entry) =>
      selectedKeys.has(scopedPullRequestListKey(entry)) && canBatchClosePullRequest(entry, scope),
  );

export function toggledPullRequestKey(keys: ReadonlySet<string>, key: string) {
  const next = new Set(keys);
  if (!next.delete(key)) next.add(key);
  return next;
}

/** Selects every closable row, or clears the selection when all of them are selected already. */
export function toggledAllClosablePullRequests(
  entries: readonly EnvironmentPullRequestListEntry[],
  selectedCount: number,
  scope: BatchCloseScope,
): ReadonlySet<string> {
  const closable = entries
    .filter((entry) => canBatchClosePullRequest(entry, scope))
    .map(scopedPullRequestListKey);
  return closable.length > 0 && selectedCount === closable.length ? new Set() : new Set(closable);
}

/**
 * Closes every entry at once; `close` resolves to null on success or to the failure's text.
 * Entries whose key is in `pending` are already being closed and are skipped, as web's batch does.
 */
export async function closePullRequestBatch(
  entries: readonly EnvironmentPullRequestListEntry[],
  pending: Set<string>,
  close: (entry: EnvironmentPullRequestListEntry) => Promise<string | null>,
) {
  const batch = entries.filter((entry) => !pending.has(scopedPullRequestListKey(entry)));
  for (const entry of batch) pending.add(scopedPullRequestListKey(entry));
  const outcomes = await Promise.all(
    batch.map(async (entry) => {
      const failure = await close(entry).catch((cause: unknown) =>
        cause instanceof Error ? cause.message : String(cause),
      );
      pending.delete(scopedPullRequestListKey(entry));
      return { entry, failure };
    }),
  );
  return {
    attempted: batch,
    failures: outcomes.flatMap((outcome) =>
      outcome.failure === null ? [] : [{ entry: outcome.entry, message: outcome.failure }],
    ),
  };
}
