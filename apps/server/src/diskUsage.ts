// oxlint-disable effecttsgo/node-builtin-import -- lstat counts hard links without following symlinks
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { DiskUsage } from "@t3tools/contracts/server";
import { isNetworkPath } from "@t3tools/shared/path";

type Category = DiskUsage["groups"][number]["category"];
type Bucket = { category: Category; path: string; bytes: number };

export function applicationDirectory(entry: string | undefined) {
  if (!entry || !NodePath.isAbsolute(entry)) return null;
  const server = NodePath.dirname(NodePath.dirname(entry));
  const archive = NodePath.dirname(NodePath.dirname(server));
  if (["app.asar", "server.asar"].includes(NodePath.basename(archive))) {
    const resources = NodePath.dirname(archive);
    return NodePath.basename(resources) === "Resources"
      ? NodePath.dirname(NodePath.dirname(resources))
      : NodePath.dirname(resources);
  }
  if (NodePath.basename(entry) === "t3.mjs" && NodePath.basename(NodePath.dirname(entry)) === "bin")
    return server;
  return /^bin\.(mjs|ts|js)$/.test(NodePath.basename(entry)) &&
    ["src", "dist"].includes(NodePath.basename(NodePath.dirname(entry)))
    ? server
    : null;
}

export async function scanDiskUsage(
  input: {
    baseDir: string;
    application: string | null;
    projects: readonly string[];
    managed: readonly string[];
    worktrees: readonly string[];
    agentBytes: number | null;
    partial: boolean;
  },
  signal?: AbortSignal,
): Promise<DiskUsage> {
  let partial = input.partial || input.agentBytes === null || !input.application;
  const key = (value: string) => (NodePath.sep === "\\" ? value.toLowerCase() : value);
  const roots = new Map<string, { root: string; category: Category; depth: number }>();
  async function addRoot(directory: string, category: Category, depth = 0, optional = false) {
    if (!NodePath.isAbsolute(directory) || isNetworkPath(directory)) {
      partial = true;
      return;
    }
    try {
      const root = await NodeFSP.realpath(directory);
      if (NodePath.dirname(root) === root || isNetworkPath(root)) {
        partial = true;
        return;
      }
      roots.set(key(root), { root, category, depth });
    } catch (error) {
      if (!optional || !(error instanceof Error && "code" in error && error.code === "ENOENT"))
        partial = true;
    }
  }
  for (const project of input.projects) await addRoot(project, "projects");
  for (const directory of input.managed) await addRoot(directory, "worktrees", 2, true);
  for (const tree of input.worktrees) await addRoot(tree, "worktrees");
  if (input.application) await addRoot(input.application, "app");
  await addRoot(input.baseDir, "other", 1);

  const buckets = new Map<string, Bucket>();
  const links = new Set<string>();
  function bucket(category: Category, target: string) {
    let row = buckets.get(target);
    if (!row) {
      row = { category, path: target, bytes: 0 };
      buckets.set(target, row);
    }
    return row;
  }
  for (const { root, category, depth } of roots.values()) {
    if (category === "app") {
      const stat = await NodeFSP.stat(root).catch(() => null);
      if (stat?.isFile()) {
        bucket(category, root).bytes = stat.size;
        continue;
      }
    }
    const stack = [{ dir: root, row: bucket(category, root), depth }];
    while (stack.length) {
      signal?.throwIfAborted();
      const current = stack.pop()!;
      const names = await NodeFSP.readdir(current.dir).catch(() => {
        partial = true;
        return [];
      });
      for (let i = 0; i < names.length; i += 16) {
        signal?.throwIfAborted();
        await Promise.all(
          names.slice(i, i + 16).map(async (name) => {
            const target = NodePath.join(current.dir, name);
            if (roots.has(key(target))) return;
            const stat = await NodeFSP.lstat(target).catch(() => {
              partial = true;
              return null;
            });
            if (!stat) return;
            if (stat.isDirectory()) {
              let row = current.row;
              let remaining = Math.max(0, current.depth - 1);
              if (category === "other") {
                const relative = NodePath.relative(root, target).split(NodePath.sep);
                const folder =
                  relative[0] === "userdata" || relative[0] === "dev"
                    ? relative.slice(1).join("/")
                    : relative.join("/");
                const kind = appFolders.get(folder);
                if (kind) {
                  row = bucket(kind, target);
                  remaining = kind === "projects" || kind === "scratch" ? 1 : 0;
                } else if (current.depth > 0) {
                  row = bucket(row.category, target);
                  if (!folder) remaining = 1;
                }
              } else if (current.depth > 0) row = bucket(category, target);
              stack.push({ dir: target, row, depth: remaining });
            } else if (stat.isFile()) {
              if (stat.nlink > 1 && stat.ino) {
                const id = stat.dev + "-" + stat.ino;
                if (links.has(id)) return;
                links.add(id);
              }
              const row =
                category === "other" &&
                current.row.category === "other" &&
                /\.(sqlite3?|db)(-(wal|shm|journal))?$/i.test(name)
                  ? bucket("database", target)
                  : current.row;
              row.bytes += stat.size;
            }
          }),
        );
      }
    }
  }
  const grouped = new Map<
    Category,
    { category: Category; bytes: number; entries: { path: string; bytes: number }[] }
  >();
  let totalBytes = 0;
  for (const row of buckets.values()) {
    if (!row.bytes) continue;
    const group = grouped.get(row.category) ?? { category: row.category, bytes: 0, entries: [] };
    group.entries.push({ path: row.path, bytes: row.bytes });
    group.bytes += row.bytes;
    totalBytes += row.bytes;
    grouped.set(row.category, group);
  }
  const largestFirst = (a: { bytes: number }, b: { bytes: number }) => b.bytes - a.bytes;
  const groups = [...grouped.values()].sort(largestFirst);
  for (const group of groups) group.entries.sort(largestFirst);
  return { groups, totalBytes, partial, agentBytes: input.agentBytes };
}

const appFolders = new Map<string, Category>([
  ["projects", "projects"],
  ["scratch", "scratch"],
  ["logs", "logs"],
  ["logs/provider", "agents"],
  ["logs/terminals", "terminal"],
  ["browser-artifacts", "browser"],
  ["attachments", "attachments"],
  ["caches", "cache"],
  ["workflows", "workflows"],
]);
