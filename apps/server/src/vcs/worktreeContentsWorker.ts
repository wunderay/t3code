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
  const directory = fs.lstatSync(from);
  if (!directory.isDirectory()) throw new Error(`'${from}' is not a directory`);
  // Moving back, a directory that was never removed is already there and keeps its mode.
  const created = fs.mkdirSync(to, { recursive: true }) !== undefined;
  if (!created && !fs.lstatSync(to).isDirectory()) throw new Error(`'${to}' is not a directory`);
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
  if (created) fs.chmodSync(to, directory.mode);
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
  if (!fs.lstatSync(root).isDirectory()) throw new Error(`'${root}' is not a directory`);
  if (NodePath.sep === "\\") unlinkLinks(root);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  if (fs.existsSync(root)) throw new Error(`'${root}' is still there after deleting it`);
}

/**
 * Removes a worktree's folder, or puts it back. Deleting in place cannot be undone partway, so
 * everything first moves into a folder beside it. If a file cannot move or a process keeps writing,
 * it all moves back, except over anything new: that stays, and the older copy is left aside.
 */
export function removeWorktreeContents(worktreePath: string) {
  const fs = nodeFs();
  // Beside the worktree, so the moves stay on its filesystem. The process id tells a later
  // cleanup whether this removal is still running (see `interruptedRemoval`).
  const aside = fs.mkdtempSync(`${worktreePath}.removing-${process.pid}-`);
  try {
    moveTree(worktreePath, aside);
  } catch (cause) {
    let restored: boolean;
    try {
      restored = moveTree(aside, worktreePath, true);
    } catch (restoreCause) {
      // oxlint-disable-next-line eslint/preserve-caught-error -- the AggregateError below carries both this error and the original
      throw new Error(`could not put back the files moved to '${aside}'`, {
        cause: new AggregateError([cause, restoreCause]),
      });
    }
    if (!restored) {
      throw new Error(
        `kept what was written to '${worktreePath}' during the removal; the older copies are in '${aside}'`,
        { cause },
      );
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

/**
 * Deletes ignored folders that an install or build fills again, or leaves them all as they were.
 * Each folder's entries first move into a folder inside it. A file in use on Windows stops that
 * with nothing lost, and no installer mistakes a half-deleted folder for a finished install. A
 * delete that is cut short stays inside the ignored folder, where the next cleanup finds it.
 */
export function removeRebuildableFolders(folders: ReadonlyArray<string>) {
  const fs = nodeFs();
  const asides: string[] = [];
  const moved: Array<{ readonly from: string; readonly to: string }> = [];
  const links: string[] = [];
  // What marks a folder as deletable stays in place until everything else is gone.
  const tags = new Map<string, number>();
  const inspect = (directory: string) => {
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    const names = new Set(entries.map((entry) => entry.name.toLowerCase()));
    if (names.has(".git") || ["head", "objects", "refs"].every((name) => names.has(name)))
      throw new Error(`'${directory}' is a Git repository`);
    for (const entry of entries) {
      const target = NodePath.join(directory, entry.name);
      if (entry.isSymbolicLink()) links.push(target);
      else if (entry.isDirectory()) inspect(target);
    }
  };
  try {
    for (const folder of folders) {
      // A folder swapped for a link since it was measured leads somewhere else.
      if (!fs.lstatSync(folder).isDirectory() || fs.realpathSync(folder) !== folder)
        throw new Error(`'${folder}' is not a folder in this worktree`);
      const names = fs.readdirSync(folder);
      const aside = fs.mkdtempSync(NodePath.join(folder, ".removing-"));
      asides.push(aside);
      for (const name of names) {
        const entry = { from: NodePath.join(folder, name), to: NodePath.join(aside, name) };
        const stat = fs.lstatSync(entry.from);
        if (name === "CACHEDIR.TAG" && stat.isFile()) {
          tags.set(entry.from, stat.mtimeMs);
          continue;
        }
        fs.renameSync(entry.from, entry.to);
        moved.push(entry);
      }
    }
    // The last look before anything is deleted: a clone made since the folders were measured.
    for (const aside of asides) inspect(aside);
  } catch (cause) {
    // Something may have written the same name again. That one is newer, so the old one stays aside.
    for (const { from, to } of moved.toReversed())
      if (fs.lstatSync(from, { throwIfNoEntry: false }) === undefined) fs.renameSync(to, from);
    for (const aside of asides) if (fs.readdirSync(aside).length === 0) fs.rmdirSync(aside);
    throw cause;
  }
  // See removeWorktreeContents: moved junctions point nowhere, and rmSync can stop at them.
  for (const link of links) fs.unlinkSync(link);
  for (const [index, folder] of folders.entries()) {
    const aside = asides[index]!;
    fs.rmSync(aside, { recursive: true, force: true, maxRetries: 3 });
    if (fs.existsSync(aside)) throw new Error(`'${aside}' is still there after deleting it`);
    // Anything written since the move is not what was measured, so it stays with its folder.
    const rest = fs.readdirSync(folder).map((name) => NodePath.join(folder, name));
    if (
      !rest.every(
        (entry) => tags.get(entry) === fs.lstatSync(entry, { throwIfNoEntry: false })?.mtimeMs,
      )
    )
      continue;
    for (const entry of rest) fs.rmSync(entry, { force: true });
    try {
      fs.rmdirSync(folder);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "ENOTEMPTY") throw cause;
    }
  }
}
