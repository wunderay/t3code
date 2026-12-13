// oxlint-disable effecttsgo/node-builtin-import -- Drives the real watchdog against real processes.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, it } from "@effect/vitest";

const workerPath = NodePath.join(import.meta.dirname, "DesktopKeepAliveWorker.ts");

// Stands in for desktop main: starts the watchdog the way DesktopKeepAlive does, then reports its pid.
const parentSource = `
const { fork } = require("node:child_process");
const [workerPath, marker] = process.argv.slice(2);
const relaunch = "const fs = require('node:fs'), path = process.argv[1]; fs.writeFileSync(path + '.tmp', 'relaunched'); fs.renameSync(path + '.tmp', path)";
const watchdog = fork(workerPath, [String(process.pid), "0", process.execPath, "-e", relaunch, marker], {
  detached: true,
  stdio: ["ignore", "ignore", "ignore", "ipc"],
});
watchdog.unref();
watchdog.channel.unref();
process.send(watchdog.pid);
setInterval(() => {}, 1000);
`;

it("relaunches the app when desktop main dies without disarming it", async () => {
  const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-keep-alive-"));
  const marker = NodePath.join(directory, "relaunched");
  const parentPath = NodePath.join(directory, "parent.cjs");
  await NodeFSP.writeFile(parentPath, parentSource);
  const relaunched = new Promise<void>((resolve) => {
    const watcher = NodeFS.watch(directory, () => {
      if (!NodeFS.existsSync(marker)) return;
      watcher.close();
      resolve();
    });
  });
  try {
    const parent = NodeChildProcess.fork(parentPath, [workerPath, marker], {
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    const watchdogPid = await new Promise<number>((resolve) => parent.once("message", resolve));
    assert.isTrue(watchdogPid > 0);
    parent.kill("SIGKILL");
    await relaunched;
    assert.equal(await NodeFSP.readFile(marker, "utf8"), "relaunched");
  } finally {
    await NodeFSP.rm(directory, { recursive: true, force: true });
  }
});
