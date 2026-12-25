import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import { resolveWorktreeCleanup } from "@t3tools/shared/projectSettings";
import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

/**
 * What a delete confirmation adds when the server then removes the threads' worktrees too, and
 * which deletions may send `discardWorktree` once the user has confirmed that text.
 */
export function worktreeDeletion(
  threads: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    readonly branch: string | null;
    readonly worktreePath: string | null;
  }>,
  serverConfigs: ReadonlyMap<EnvironmentId, Pick<ServerConfig, "environment" | "settings">>,
  resolve: M = mSource,
): {
  readonly notice: string | null;
  readonly discards: (thread: {
    readonly environmentId: EnvironmentId;
    readonly id: ThreadId;
  }) => boolean;
} {
  const removed = threads.filter((thread) => {
    const settings = serverConfigs.get(thread.environmentId)?.settings;
    return (
      settings !== undefined &&
      thread.worktreePath !== null &&
      // A scratch folder has no branch, and stays when it holds files.
      thread.branch !== null &&
      resolveWorktreeCleanup(settings, thread.projectId).worktreeOnDelete
    );
  });
  // One text covers them all, so a server that keeps local changes decides it for the others.
  const whole =
    removed.length > 0 &&
    removed.every(
      ({ environmentId }) =>
        serverConfigs.get(environmentId)?.environment.capabilities.deletedWorktreeDiscard === true,
    );
  const single = threads.length === 1;
  const notice = whole
    ? single
      ? msg(
          "T3 Code also deletes its worktree with everything in it, unless another thread uses it or it is outside the worktree folder. Commits on its branch that are not pushed stay.",
        )
      : msg(
          "T3 Code also deletes their worktrees with everything in them, except those used by other threads or outside the worktree folder. Commits on their branches that are not pushed stay.",
        )
    : single
      ? msg(
          "T3 Code also deletes its worktree, unless it has local changes, is outside the worktree folder or another thread uses it.",
        )
      : msg(
          "T3 Code also deletes their worktrees, except those with local changes, outside the worktree folder or used by other threads.",
        );
  return {
    notice: removed.length === 0 ? null : resolve(notice),
    discards: ({ environmentId, id }) =>
      whole && removed.some((thread) => thread.environmentId === environmentId && thread.id === id),
  };
}

/** Why the server refused to remove a worktree; null when something else went wrong. */
export function worktreeRemovalRefusal(error: unknown): string | null {
  return typeof error === "object" &&
    error !== null &&
    "_tag" in error &&
    error._tag === "GitCommandError" &&
    "detail" in error &&
    typeof error.detail === "string"
    ? error.detail
    : null;
}
