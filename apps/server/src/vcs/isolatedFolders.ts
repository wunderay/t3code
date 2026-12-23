import * as Effect from "effect/Effect";
import type * as Scope from "effect/Scope";

import { keptByModules } from "../hot/Generation.ts";

/** What thread isolation does for a new worktree; nothing where it has nothing to prepare. */
interface FolderPreparation {
  readonly wanted: (thread: string) => Effect.Effect<boolean>;
  readonly prepare: (folder: string, thread: string) => Effect.Effect<void>;
  readonly holds: Effect.Effect<boolean>;
  readonly hold: (worktree: string) => Effect.Effect<boolean>;
  readonly leave: (worktree: string) => Effect.Effect<void, never, Scope.Scope>;
}
const NO_PREPARATION: FolderPreparation = {
  wanted: () => Effect.succeed(false),
  prepare: () => Effect.void,
  holds: Effect.succeed(false),
  hold: () => Effect.succeed(true),
  leave: () => Effect.void,
};

/**
 * Folders an isolated thread could write. The server's own git calls there, outside the
 * sandbox, must not run what the thread wrote: a nested repository's fsmonitor (reached through
 * submodule status) or a submodule fetch. Applied only while thread isolation is on, checked
 * at each call, so with it off git runs exactly as without it.
 */
const isolated = keptByModules("isolated folders", 1, () => ({
  folders: new Set<string>(),
  active: Effect.succeed(false) as Effect.Effect<boolean>,
  preparation: NO_PREPARATION,
}));

export const addIsolatedFolder = (folder: string) => {
  isolated.folders.add(folder.replace(/\/+$/, ""));
};

/** Thread isolation tells whether it is on, and loads the folders it recorded when it is. */
export const setIsolationActive = (check: Effect.Effect<boolean>) => {
  isolated.active = check;
};

export const setFolderPreparation = (next: FolderPreparation = NO_PREPARATION) => {
  isolated.preparation = next;
};

/**
 * Whether the thread's sandbox should get its worktree while that holds only git's own file: on
 * Windows a grant writes the access of every file there is, and a file made later has it already.
 */
export const preparesIsolatedFolder = (thread: string) =>
  Effect.suspend(() => isolated.preparation.wanted(thread));

export const prepareIsolatedFolder = (folder: string, thread: string) =>
  Effect.suspend(() => isolated.preparation.prepare(folder, thread));

/** Whether a sandbox may be running that could write a new worktree's part of the .git. */
export const holdsNewWorktrees = Effect.suspend(() => isolated.preparation.holds);

/**
 * Keeps running sandboxes out of a new worktree's part of the repository's .git, whoever the
 * worktree is for. False when one had already changed where git looks from there.
 */
export const holdNewWorktree = (worktree: string) =>
  Effect.suspend(() => isolated.preparation.hold(worktree));

/** Ends what idle sandboxes hold in a worktree, for as long as the scope that removes it. */
export const leaveIsolatedFolder = (worktree: string) =>
  Effect.suspend(() => isolated.preparation.leave(worktree));

/**
 * Git runs nothing a nested repository the thread made supplies, and no hook: a hook the thread
 * cannot write still runs scripts, package scripts and tools from the checkout it can. The
 * repository's own config and other configuration that runs commands are read-only to it.
 */
const HARDENED: ReadonlyArray<readonly [string, string]> = [
  ["core.fsmonitor", "false"],
  ["core.hooksPath", "/dev/null"],
  ["diff.ignoreSubmodules", "all"],
  ["status.submoduleSummary", "false"],
  ["submodule.recurse", "false"],
  ["fetch.recurseSubmodules", "false"],
  ["push.recurseSubmodules", "no"],
  ["protocol.ext.allow", "never"],
];

const related = (cwd: string, folder: string) =>
  cwd === folder || cwd.startsWith(`${folder}/`) || folder.startsWith(`${cwd}/`);

/** The configuration git runs with in `cwd`; none outside isolated folders or with isolation off. */
export const isolatedGitConfig = (
  cwd: string | undefined,
): Effect.Effect<ReadonlyArray<readonly [string, string]>> =>
  cwd === undefined
    ? Effect.succeed([])
    : Effect.map(isolated.active, (on) => {
        const at = cwd.replace(/\/+$/, "");
        return on && [...isolated.folders].some((folder) => related(at, folder)) ? HARDENED : [];
      });
