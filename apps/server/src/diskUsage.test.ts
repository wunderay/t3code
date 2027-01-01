// oxlint-disable effecttsgo/node-builtin-import -- exercise hard links and directory junctions on the host filesystem
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";
import { applicationDirectory, scanDiskUsage } from "./diskUsage.ts";

it.each(["server.asar", "app.asar"])("measures the desktop install containing %s", (archive) => {
  const install = NodePath.resolve("T3 Code");
  expect(
    applicationDirectory(NodePath.join(install, "resources", archive, "apps/server/dist/bin.mjs")),
  ).toBe(install);
  expect(
    applicationDirectory(
      NodePath.join(install, "Contents/Resources", archive, "apps/server/dist/bin.mjs"),
    ),
  ).toBe(install);
});

it("counts nested projects, managed and external worktrees, and app data once", async ({
  onTestFinished,
}) => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-disk-"));
  onTestFinished(() => NodeFSP.rm(root, { recursive: true, force: true }));
  const at = (name: string) => NodePath.join(root, name);
  const write = async (name: string, size: number) => {
    await NodeFSP.mkdir(NodePath.dirname(at(name)), { recursive: true });
    await NodeFSP.writeFile(at(name), Buffer.alloc(size));
  };
  await write("server/dist/bin.mjs", 1);
  await write("data/projects/repo/file", 2);
  await write("data/projects/repo/linked/file", 3);
  await write("data/worktrees/repo/branch/file", 4);
  await write("data/userdata/statev2.sqlite", 10);
  await write("data/userdata/statev2.sqlite-wal", 5);
  await write("data/userdata/logs/provider/events", 6);
  await write("data/userdata/logs/terminals/log", 7);
  await write("data/userdata/attachments/img", 8);
  await write("data/caches/cache", 9);
  await NodeFSP.link(at("data/projects/repo/file"), at("data/projects/repo/duplicate"));
  await NodeFSP.symlink(root, at("data/projects/repo/cycle"), "junction");
  const input = {
    application: applicationDirectory(at("server/dist/bin.mjs")),
    baseDir: at("data"),
    projects: [at("data/projects/repo"), at("data/projects/repo/.")],
    managed: [at("data/worktrees")],
    worktrees: [at("data/projects/repo/linked")],
    agentBytes: 5,
    partial: false,
  };
  const report = await scanDiskUsage(input);
  expect(report).toMatchObject({ totalBytes: 55, partial: false, agentBytes: 5 });
  expect(Object.fromEntries(report.groups.map((g) => [g.category, g.bytes]))).toEqual({
    app: 1,
    projects: 2,
    worktrees: 7,
    database: 15,
    agents: 6,
    terminal: 7,
    attachments: 8,
    cache: 9,
  });
  expect(report.groups.find((g) => g.category === "worktrees")?.entries).toEqual([
    { path: at("data/worktrees/repo/branch"), bytes: 4 },
    { path: at("data/projects/repo/linked"), bytes: 3 },
  ]);
  await write("data/userdata/logs/provider/events", 16);
  expect(
    await scanDiskUsage({
      ...input,
      projects: [...input.projects, at("missing"), NodePath.parse(root).root],
    }),
  ).toMatchObject({ totalBytes: 65, partial: true });
});
