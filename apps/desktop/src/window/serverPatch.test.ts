// oxlint-disable effecttsgo/node-builtin-import -- The patch writer takes Node's fs, so its test builds real archives with it.
import { assert, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { buildServerPatch, promoteServerPatch } from "./serverPatch.ts";

function writeArchive(file: string, root: object, data: Buffer) {
  const json = Buffer.from(JSON.stringify(root));
  const padded = json.length + ((4 - (json.length % 4)) % 4);
  const header = Buffer.alloc(16 + padded);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(8 + padded, 4);
  header.writeUInt32LE(4 + padded, 8);
  header.writeUInt32LE(json.length, 12);
  json.copy(header, 16);
  NodeFS.writeFileSync(file, Buffer.concat([header, data]));
}
function readArchive(file: string, path: string[]) {
  const bytes = NodeFS.readFileSync(file);
  const root = JSON.parse(bytes.subarray(16, 16 + bytes.readUInt32LE(12)).toString());
  let entry = root;
  for (const name of path) entry = entry.files[name];
  if (!entry.offset) return entry;
  const start = 8 + bytes.readUInt32LE(4) + Number(entry.offset);
  return bytes.subarray(start, start + entry.size).toString();
}

it("replaces the server build inside the installed archive and keeps everything else", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "server-patch-"));
  const installed = NodePath.join(dir, "server.asar");
  writeArchive(
    installed,
    {
      files: {
        node_modules: { files: { "dep.js": { size: 3, offset: "0" } } },
        apps: {
          files: {
            server: {
              files: {
                dist: {
                  files: {
                    "bin.mjs": { size: 3, offset: "3" },
                    "old.mjs": { size: 3, offset: "6" },
                    "tool.exe": { size: 9, unpacked: true },
                  },
                },
              },
            },
          },
        },
      },
    },
    Buffer.from("depoldstl"),
  );
  const dist = NodePath.join(dir, "dist");
  NodeFS.mkdirSync(NodePath.join(dist, "client"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(dist, "bin.mjs"), "fixed");
  NodeFS.writeFileSync(NodePath.join(dist, "client", "index.html"), "<html>");
  const patchDir = NodePath.join(dir, "patch");
  NodeFS.mkdirSync(patchDir);
  await buildServerPatch(NodeFS, installed, dist, NodePath.join(patchDir, "server.asar.next"));
  NodeFS.writeFileSync(NodePath.join(patchDir, "server.asar.failed"), "");
  promoteServerPatch(NodeFS, patchDir);
  assert.isFalse(NodeFS.existsSync(NodePath.join(patchDir, "server.asar.failed")));
  const patch = NodePath.join(patchDir, "server.asar");
  assert.equal(readArchive(patch, ["apps", "server", "dist", "bin.mjs"]), "fixed");
  assert.equal(readArchive(patch, ["apps", "server", "dist", "client", "index.html"]), "<html>");
  assert.equal(readArchive(patch, ["node_modules", "dep.js"]), "dep");
  assert.isTrue(readArchive(patch, ["apps", "server", "dist", "tool.exe"]).unpacked);
  assert.isUndefined(readArchive(patch, ["apps", "server", "dist"]).files["old.mjs"]);
  NodeFS.rmSync(dir, { recursive: true, force: true });
});
