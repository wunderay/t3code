// oxlint-disable effecttsgo/node-builtin-import -- Drives the real PowerShell updater against a stand-in app.
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

// The stand-in app serves like the server does and names its build; a "broken" build exits.
const APP = `
const fs = require("node:fs");
const path = require("node:path");
const build = fs.readFileSync(path.join(__dirname, "resources", "server.asar"), "utf8").trim();
if (build === "broken") process.exit(1);
const resources = path.join(__dirname, "resources");
const pending = path.join(resources, "restart-" + process.pid + ".pending");
const watcher = fs.watch(resources, () => {
  if (!fs.existsSync(pending) || process.env.FAKE_T3_BUSY) return;
  try { fs.renameSync(pending, pending + ".accepted"); }
  catch (error) {
    if (error.code === "EBUSY" || error.code === "EPERM") return;
    throw error;
  }
  close();
});
function close() {
  watcher.close();
  server.close();
}
const server = require("node:http").createServer((request, response) => {
  response.end("ok");
  if (request.url === "/shutdown") close();
});
server.listen(0, "127.0.0.1", () => {
  fs.writeFileSync(
    path.join(process.env.FAKE_T3_HOME, "userdata", "server-runtime.json"),
    JSON.stringify({ pid: process.pid, origin: "http://127.0.0.1:" + server.address().port, serverVersion: build }),
  );
});
`;

// Lists the threads of the build that is running and records anything it is asked to send.
const CLI = `
const fs = require("node:fs");
const path = require("node:path");
const home = process.env.T3CODE_HOME;
const [, , group, command, ...rest] = process.argv;
if (group !== "thread") process.exit(2);
if (command === "list") {
  const { serverVersion } = JSON.parse(fs.readFileSync(path.join(home, "userdata", "server-runtime.json"), "utf8"));
  process.stdout.write(fs.readFileSync(path.join(home, "threads-" + serverVersion + ".json"), "utf8"));
} else if (command === "send") {
  fs.appendFileSync(path.join(home, "sent.log"), rest[0] + "\\n");
}
`;

const thread = (threadId: string, status: string, latestRunId: string) => ({
  threadId,
  title: threadId,
  status,
  latestRunId,
});

const callApp = (origin: string, action: "health" | "shutdown") =>
  (action === "shutdown" ? HttpClient.post(origin + "/shutdown") : HttpClient.get(origin)).pipe(
    Effect.flatMap((response) => response.text),
    Effect.provide(FetchHttpClient.layer),
    Effect.runPromise,
  );

async function runUpdate(
  build: string,
  {
    blockBackup = false,
    busy = false,
    guiCli = false,
    // What the new build lists; null fails every list.
    newThreads = [thread("continued", "running", "run-3"), thread("stuck", "interrupted", "run-2")],
  }: {
    blockBackup?: boolean;
    busy?: boolean;
    guiCli?: boolean;
    newThreads?: ReturnType<typeof thread>[] | null;
  } = {},
) {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-update-desktop-"));
  const install = NodePath.join(root, "install");
  const home = NodePath.join(root, "home");
  const runtimeFile = NodePath.join(home, "userdata", "server-runtime.json");
  const appExe = NodePath.join(install, "FakeApp.exe");
  await NodeFSP.mkdir(NodePath.join(install, "resources"), { recursive: true });
  await NodeFSP.mkdir(NodePath.join(home, "userdata"), { recursive: true });
  await NodeFSP.copyFile(process.execPath, appExe);
  await NodeFSP.writeFile(NodePath.join(install, "app.js"), APP);
  await NodeFSP.writeFile(NodePath.join(root, "cli.js"), CLI);
  await NodeFSP.writeFile(NodePath.join(install, "resources", "server.asar"), "old");
  await NodeFSP.writeFile(NodePath.join(root, "server.asar"), build);
  await NodeFSP.writeFile(NodePath.join(home, "userdata", "statev2.sqlite"), "database");
  // The log a running server keeps; a build that never starts must not see it on rollback.
  await NodeFSP.writeFile(NodePath.join(home, "userdata", "statev2.sqlite-wal"), "log");
  await NodeFSP.writeFile(
    NodePath.join(home, "threads-old.json"),
    JSON.stringify([thread("continued", "running", "run-1"), thread("stuck", "running", "run-2")]),
  );
  if (newThreads !== null) {
    await NodeFSP.writeFile(NodePath.join(home, "threads-new.json"), JSON.stringify(newThreads));
  }
  const runDir = NodePath.join(home, "updates", "run");
  if (blockBackup) {
    // A file where the backup folder goes: creating the backup fails.
    await NodeFSP.mkdir(runDir, { recursive: true });
    await NodeFSP.writeFile(NodePath.join(runDir, "backup"), "");
  }
  const env = { ...process.env, FAKE_T3_HOME: home, FAKE_T3_BUSY: busy ? "1" : "" };
  // Electron remains a Windows GUI executable when invoked as a CLI. A console
  // binary such as node.exe cannot reproduce PowerShell returning early.
  const cli = guiCli
    ? "'" + NodePath.join(home, "GuiCli.exe") + "'"
    : `'${process.execPath}','${NodePath.join(root, "cli.js")}'`;
  if (guiCli) {
    NodeChildProcess.execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        `
      Add-Type -OutputAssembly (Join-Path $env:FAKE_T3_HOME "GuiCli.exe") -OutputType WindowsApplication -TypeDefinition '
        using System;
        using System.IO;
        public class GuiCli {
          public static void Main() {
            var home = Environment.GetEnvironmentVariable("T3CODE_HOME");
            Console.WriteLine(File.ReadAllText(Path.Combine(home, "threads-old.json")));
          }
        }'`,
      ],
      { env, windowsHide: true },
    );
  }
  const readRuntime = async () =>
    JSON.parse(await NodeFSP.readFile(runtimeFile, "utf8")) as {
      pid: number;
      serverVersion: string;
      origin: string;
    };
  NodeChildProcess.spawn(appExe, ["app.js"], {
    cwd: install,
    env,
    detached: true,
    stdio: "ignore",
  }).unref();
  await expect.poll(() => readRuntime().catch(() => null), { timeout: 15_000 }).not.toBeNull();
  const result = NodeChildProcess.spawnSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-ExecutionPolicy",
      "Bypass",
      "-Command",
      `& '${NodePath.resolve(import.meta.dirname, "update-desktop.ps1")}' -ServerAsar '${NodePath.join(root, "server.asar")}' -InstallDir '${install}' -T3Home '${home}' -Cli ${cli} -AppArguments 'app.js' -StopTimeoutSec 2 -StartTimeoutSec 15 -ResumeWaitSec 6${blockBackup ? ` -RunDir '${runDir}'` : ""}; exit $LASTEXITCODE`,
    ],
    { env, encoding: "utf8" },
  );
  const runtime = await readRuntime();
  const [runName] = await NodeFSP.readdir(NodePath.join(home, "updates"));
  return {
    status: result.status,
    output: result.stdout + result.stderr,
    runtime,
    installed: await NodeFSP.readFile(NodePath.join(install, "resources", "server.asar"), "utf8"),
    outcome: JSON.parse(
      (
        await NodeFSP.readFile(NodePath.join(home, "updates", runName!, "result.json"), "utf8")
      ).replace(/^﻿/, ""),
    ) as { outcome: string; continued?: string[]; stalled?: string[]; oldBuildRunning?: boolean },
    sent: await NodeFSP.readFile(NodePath.join(home, "sent.log"), "utf8").catch(() => ""),
    resources: await NodeFSP.readdir(NodePath.join(install, "resources")),
    userData: (await NodeFSP.readdir(NodePath.join(home, "userdata"))).filter((name) =>
      name.startsWith("statev2"),
    ),
    [Symbol.asyncDispose]: async () => {
      await callApp(runtime.origin, "shutdown").catch(() => undefined);
      await NodeFSP.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    },
  };
}

describe.skipIf(HostProcess.Platform.defaultValue() !== "win32")("update-desktop.ps1", () => {
  it("waits for a single GUI executable to finish listing active threads", async () => {
    await using update = await runUpdate("new", { guiCli: true });
    expect(update.status, update.output).toBe(0);
    expect(update.outcome).toMatchObject({ outcome: "updated", continued: ["continued", "stuck"] });
    expect(update.sent).toBe("");
  });

  it("withdraws a timed-out request and leaves the busy server and its tools alone", async () => {
    await using update = await runUpdate("new", { busy: true });
    expect(update.status, update.output).toBe(1);
    expect(update.outcome).toEqual({ outcome: "deferred" });
    expect(update.installed).toBe("old");
    expect(update.resources).toEqual(["server.asar"]);
    expect(await callApp(update.runtime.origin, "health")).toBe("ok");
    expect(update.sent).toBe("");
  });

  it("installs a patch, restarts the app and records the thread that did not continue", async () => {
    await using update = await runUpdate("new");
    expect(update.status, update.output).toBe(0);
    expect(update.installed).toBe("new");
    expect(update.runtime.serverVersion).toBe("new");
    expect(update.outcome).toMatchObject({
      outcome: "updated",
      continued: ["continued"],
      stalled: ["stuck"],
    });
    // The server continues it; a message could race that and queue a second turn.
    expect(update.sent).toBe("");
  });

  it("puts the old build back when the new one does not come up", async () => {
    await using update = await runUpdate("broken");
    expect(update.status, update.output).toBe(1);
    expect(update.installed).toBe("old");
    expect(update.runtime.serverVersion).toBe("old");
    expect(update.outcome).toEqual({ outcome: "rolled_back", oldBuildRunning: true });
    expect(update.userData.toSorted()).toEqual([
      "statev2.sqlite",
      "statev2.sqlite-wal",
      "statev2.sqlite-wal.rolled-back",
      "statev2.sqlite.rolled-back",
    ]);
    expect(update.sent).toBe("");
  });

  it("records no thread when the new build lists none", async () => {
    await using update = await runUpdate("new", { newThreads: null });
    expect(update.status, update.output).toBe(0);
    expect(update.outcome).toMatchObject({ outcome: "updated", continued: [], stalled: [] });
    expect(update.sent).toBe("");
  });

  it("counts only an interrupted run as stalled", async () => {
    await using update = await runUpdate("new", {
      newThreads: [thread("continued", "running", "run-3"), thread("stuck", "failed", "run-2")],
    });
    expect(update.status, update.output).toBe(0);
    expect(update.outcome).toMatchObject({ outcome: "updated", stalled: [] });
    expect(update.sent).toBe("");
  });

  it("starts the app again and records the failure when the backup fails", async () => {
    await using update = await runUpdate("new", { blockBackup: true });
    expect(update.status, update.output).toBe(1);
    expect(update.installed).toBe("old");
    expect(update.runtime.serverVersion).toBe("old");
    expect(update.outcome).toEqual({ outcome: "backup_failed", oldBuildRunning: true });
    expect(update.sent).toBe("");
  });
});
