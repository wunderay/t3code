// oxlint-disable effecttsgo/node-builtin-import -- Writes asar archives through Electron's original-fs, which Effect's FileSystem cannot use.
import * as NodeCrypto from "node:crypto";
import type * as NodeFS from "node:fs";
import * as NodePath from "node:path";

type Entry = {
  files?: Record<string, Entry>;
  size?: number;
  offset?: string;
  unpacked?: boolean;
  executable?: boolean;
  link?: string;
  integrity?: { algorithm: "SHA256"; hash: string; blockSize: number; blocks: string[] };
};
type Source = { from: "archive"; offset: number } | { from: "disk"; path: string };

const BLOCK = 4 * 1024 * 1024;
const DIST = ["apps", "server", "dist"];

async function readHeader(input: NodeFS.promises.FileHandle) {
  const sizes = Buffer.alloc(16);
  await input.read(sizes, 0, 16, 0);
  const pickleSize = sizes.readUInt32LE(4);
  const length = sizes.readUInt32LE(12);
  const header = Buffer.alloc(length);
  await input.read(header, 0, length, 16);
  return { root: JSON.parse(header.toString("utf8")) as Entry, dataStart: 8 + pickleSize };
}

function integrity(data: Buffer): NonNullable<Entry["integrity"]> {
  const blocks: string[] = [];
  for (let at = 0; at < data.length || at === 0; at += BLOCK) {
    blocks.push(
      NodeCrypto.createHash("sha256")
        .update(data.subarray(at, at + BLOCK))
        .digest("hex"),
    );
    if (data.length === 0) break;
  }
  return {
    algorithm: "SHA256",
    hash: NodeCrypto.createHash("sha256").update(data).digest("hex"),
    blockSize: BLOCK,
    blocks,
  };
}

/**
 * Writes the installed server archive with its `apps/server/dist` replaced by a fresh build, so a
 * fix reaches the running app at its next start without an installer. Files the archive keeps
 * outside itself (unpacked) stay as installed. `fs` must not treat .asar paths as folders.
 * Asynchronous throughout: it runs on the desktop main thread, and the archive is hundreds of MB.
 */
export async function buildServerPatch(
  fs: typeof NodeFS,
  installed: string,
  dist: string,
  target: string,
) {
  const io = fs.promises;
  const input = await io.open(installed, "r");
  try {
    const { root, dataStart } = await readHeader(input);
    let parent = root;
    for (const name of DIST.slice(0, -1)) {
      const next = parent.files?.[name];
      if (!next?.files) throw Error("The installed server has no " + DIST.join("/"));
      parent = next;
    }
    const old = parent.files![DIST.at(-1)!];
    const fresh: Entry = { files: {} };
    const sources = new Map<Entry, Source>();
    const addDisk = async (dir: string, into: Entry) => {
      for (const name of (await io.readdir(dir)).sort()) {
        // As in the release build: source maps only add weight.
        if (name.endsWith(".map")) continue;
        const file = NodePath.join(dir, name);
        const stat = await io.stat(file);
        if (stat.isDirectory()) await addDisk(file, (into.files![name] = { files: {} }));
        else {
          const entry: Entry = { size: stat.size, integrity: integrity(await io.readFile(file)) };
          sources.set(entry, { from: "disk", path: file });
          into.files![name] = entry;
        }
      }
    };
    for (const required of ["bin.mjs", "client/index.html"])
      if (!fs.existsSync(NodePath.join(dist, required)))
        throw Error("The build has no " + required);
    await addDisk(dist, fresh);
    // Unpacked files live beside the archive, so the installed ones stay authoritative.
    const keepUnpacked = (from: Entry | undefined, into: Entry) => {
      for (const [name, entry] of Object.entries(from?.files ?? {})) {
        if (entry.files) keepUnpacked(entry, (into.files![name] ??= { files: {} }));
        else if (entry.unpacked) into.files![name] = entry;
      }
    };
    keepUnpacked(old, fresh);
    parent.files![DIST.at(-1)!] = fresh;
    let offset = 0;
    const order: Entry[] = [];
    const place = (entry: Entry) => {
      for (const child of Object.values(entry.files ?? {})) {
        if (child.files) place(child);
        else if (!child.unpacked && child.link === undefined) {
          if (!sources.has(child))
            sources.set(child, { from: "archive", offset: Number(child.offset) });
          child.offset = String(offset);
          offset += child.size ?? 0;
          order.push(child);
        }
      }
    };
    place(root);
    const json = Buffer.from(JSON.stringify(root), "utf8");
    const padded = json.length + ((4 - (json.length % 4)) % 4);
    const header = Buffer.alloc(16 + padded);
    header.writeUInt32LE(4, 0);
    header.writeUInt32LE(8 + padded, 4);
    header.writeUInt32LE(4 + padded, 8);
    header.writeUInt32LE(json.length, 12);
    json.copy(header, 16);
    const partial = target + ".partial";
    const output = await io.open(partial, "w");
    try {
      await output.write(header);
      const chunk = Buffer.alloc(BLOCK);
      for (const entry of order) {
        const source = sources.get(entry)!;
        if (source.from === "disk") {
          await output.write(await io.readFile(source.path));
          continue;
        }
        for (let done = 0; done < (entry.size ?? 0);) {
          const { bytesRead: read } = await input.read(
            chunk,
            0,
            Math.min(BLOCK, entry.size! - done),
            dataStart + source.offset + done,
          );
          if (read <= 0) throw Error("The installed server archive is truncated");
          await output.write(chunk, 0, read);
          done += read;
        }
      }
    } finally {
      await output.close();
    }
    await io.rm(target, { force: true });
    await io.rename(partial, target);
  } finally {
    await input.close();
  }
}

/** Moves a patch written while the old one was in use into place before the server starts. */
export function promoteServerPatch(fs: typeof NodeFS, dir: string) {
  const next = NodePath.join(dir, "server.asar.next");
  if (!fs.existsSync(next)) return;
  try {
    fs.rmSync(NodePath.join(dir, "server.asar"), { force: true });
    fs.rmSync(NodePath.join(dir, "server.asar.failed"), { force: true });
    fs.renameSync(next, NodePath.join(dir, "server.asar"));
  } catch {
    // A server from the last run still holds the old patch; the next start tries again.
  }
}
