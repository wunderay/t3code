// oxlint-disable effecttsgo/node-builtin-import -- isolated CLI worker; no server runtime is loaded here.
import type * as NodeFS from "node:fs";
import * as NodePath from "node:path";

// Electron's `node:fs` never unlinks `.asar` files; `original-fs` is its unpatched fs.
const nodeFs = () =>
  (process.getBuiltinModule("original-fs") as typeof NodeFS | undefined) ??
  process.getBuiltinModule("node:fs");

/**
 * Links move as links, so nothing outside the tree is followed. `from` goes only once empty: with
 * `keepExisting`, what `to` already holds stays behind there. Returns whether `from` is gone.
 */
function moveTree(from: string, to: string, keepExisting = false): boolean {
  const fs = nodeFs();
  const { mode } = fs.statSync(from);
  // Moving back, a directory that was never removed is already there and keeps its mode.
  const created = fs.mkdirSync(to, { recursive: true }) !== undefined;
  const entries = fs.readdirSync(from, { withFileTypes: true });
  // `.git` moves last, so a worktree whose move was killed is still one.
  entries.sort((a, b) => Number(a.name === ".git") - Number(b.name === ".git"));
  let emptied = true;
  for (const entry of entries) {
    const source = NodePath.join(from, entry.name);
    const target = NodePath.join(to, entry.name);
    const existing = keepExisting ? fs.lstatSync(target, { throwIfNoEntry: false }) : undefined;
    if (entry.isDirectory() && (existing === undefined || existing.isDirectory())) {
      if (!moveTree(source, target, keepExisting)) emptied = false;
    } else if (existing === undefined) fs.renameSync(source, target);
    else emptied = false;
  }
  if (created) fs.chmodSync(to, mode);
  if (emptied) fs.rmdirSync(from);
  return emptied;
}

function deleteTree(root: string) {
  const fs = nodeFs();
  // A link into the worktree, such as a junction Next.js keeps in `.next`, now points nowhere.
  // Electron 44's rmSync on Windows returns without deleting anything from a tree that holds one.
  const unlinkLinks = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = NodePath.join(directory, entry.name);
      if (entry.isSymbolicLink()) fs.unlinkSync(target);
      else if (entry.isDirectory()) unlinkLinks(target);
    }
  };
  unlinkLinks(root);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  if (fs.existsSync(root)) throw new Error(`'${root}' is still there after deleting it`);
}

/**
 * Removes a worktree's folder, or leaves it as it was. Deleting in place cannot be undone when
 * it stops partway, so every file is first moved into a folder beside the worktree and each
 * emptied directory removed. A file that cannot move, or a directory a running process keeps
 * writing into, stops that, and everything moves back. Only a folder that is gone is deleted.
 */
export function removeWorktreeContents(worktreePath: string) {
  const fs = nodeFs();
  // Beside the worktree, so the moves stay on its filesystem. The process id tells a later
  // cleanup whether this removal is still running (see `interruptedRemoval`).
  const aside = fs.mkdtempSync(`${worktreePath}.removing-${process.pid}-`);
  try {
    moveTree(worktreePath, aside);
  } catch (cause) {
    try {
      moveTree(aside, worktreePath);
    } catch (restoreCause) {
      // oxlint-disable-next-line eslint/preserve-caught-error -- the AggregateError below carries both this error and the original
      throw new Error(`could not put back the files moved to '${aside}'`, {
        cause: new AggregateError([cause, restoreCause]),
      });
    }
    throw cause;
  }
  let complete = `${worktreePath}.deleting-${aside.slice(`${worktreePath}.removing-`.length)}`;
  try {
    fs.renameSync(aside, complete);
  } catch {
    // On Windows an open handle inside stops this rename but not the deletion.
    complete = aside;
  }
  deleteTree(complete);
}

/** The worktree a folder left beside it belongs to, when a removal was killed partway. */
export function interruptedRemoval(folder: string) {
  const match = /^(.+)\.(removing|deleting)-(\d+)-[A-Za-z0-9]{6}$/.exec(folder);
  return match === null
    ? null
    : { worktreePath: match[1]!, complete: match[2] === "deleting", pid: Number(match[3]) };
}

/**
 * Finishes a killed removal whose files had all moved, and otherwise puts them back. A worktree's
 * folder goes only once empty, so without it the rest is what a deletion left.
 */
export function recoverWorktreeContents(folder: string) {
  const removal = interruptedRemoval(folder);
  if (removal === null) throw new Error(`'${folder}' was not left by a worktree removal`);
  const worktree = nodeFs().lstatSync(removal.worktreePath, { throwIfNoEntry: false });
  if (removal.complete || worktree === undefined) deleteTree(folder);
  else if (!moveTree(folder, removal.worktreePath, true))
    throw new Error(`'${folder}' holds files that '${removal.worktreePath}' has too`);
}
