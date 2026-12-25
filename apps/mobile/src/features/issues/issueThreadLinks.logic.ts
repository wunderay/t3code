import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { threadIssueKeysEqual, type ThreadIssueKey } from "@t3tools/contracts/issue";

/**
 * Threads an issue can be linked to: the environment's unarchived threads that do not link it yet
 * and whose title or project matches `query`, most recently updated first. The link is stored on
 * that environment, so another environment's thread is never a candidate.
 */
export function issueLinkCandidates<
  Thread extends {
    readonly environmentId: EnvironmentId;
    readonly title: string;
    readonly archivedAt: string | null;
    readonly updatedAt: string;
    readonly issues?: ReadonlyArray<ThreadIssueKey> | undefined;
  },
>(
  threads: ReadonlyArray<Thread>,
  environmentId: EnvironmentId,
  issue: ThreadIssueKey,
  query: string,
  projectName: (thread: Thread) => string | undefined,
): Thread[] {
  const needle = query.trim().toLocaleLowerCase();
  return threads
    .filter(
      (thread) =>
        thread.environmentId === environmentId &&
        thread.archivedAt === null &&
        !(thread.issues ?? []).some((linked) => threadIssueKeysEqual(linked, issue)) &&
        `${thread.title} ${projectName(thread) ?? ""}`.toLocaleLowerCase().includes(needle),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
