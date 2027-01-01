// oxlint-disable effecttsgo/node-builtin-import -- a stand-in provider runs as a real process in srt-win's real sandbox.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ThreadIsolationOverride } from "@t3tools/contracts/settings";
import { assert, describe, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import { prepareIsolatedFolder } from "../vcs/isolatedFolders.ts";
import { layer, ThreadIsolation } from "./threadIsolation.ts";
import { NODE_KEEPS_PATHS } from "./windowsSandbox.ts";

const live =
  HostProcess.Platform.defaultValue() === "win32" && process.env.T3CODE_WINDOWS_LIVE === "1";

/**
 * What the stand-in provider reports, as one `T3PROBE {json}` line: who it runs as, its argv,
 * the variables it was given, and what it could write, read and reach.
 */
const PROBE = String.raw`
const fs = require("node:fs");
const net = require("node:net");
const http = require("node:http");
const os = require("node:os");
const spec = JSON.parse(fs.readFileSync(require("node:path").join(__dirname, "probe.json"), "utf8"));
const tried = (run) => { try { run(); return "ok"; } catch (error) { return "denied:" + error.code; } };
const connect = (host, port) => new Promise((resolve) => {
  const socket = net.connect(port, host);
  const done = (value) => { socket.destroy(); resolve(value); };
  socket.setTimeout(5000, () => done("timeout"));
  socket.once("connect", () => done("connected"));
  socket.once("error", (error) => done("blocked:" + error.code));
});
const tunnel = (target) => new Promise((resolve) => {
  const proxy = new URL(process.env.HTTPS_PROXY);
  const request = http.request({
    host: proxy.hostname, port: proxy.port, method: "CONNECT", path: target,
    headers: { "proxy-authorization": "Basic " + Buffer.from(decodeURIComponent(proxy.username) + ":").toString("base64") },
  });
  request.setTimeout(15000, () => { request.destroy(); resolve("timeout"); });
  request.once("connect", (response, socket) => { socket.destroy(); resolve(response.statusCode); });
  request.once("response", (response) => resolve(response.statusCode));
  request.once("error", (error) => resolve("error:" + error.code));
  request.end();
});
(async () => {
  const report = {
    user: os.userInfo().username,
    argv: process.argv.slice(2),
    env: Object.fromEntries(spec.variables.map((name) => [name, process.env[name] ?? null])),
    writeThread: tried(() => fs.writeFileSync(spec.threadFile, "x")),
    readFolder: tried(() => fs.readFileSync("files/0/0.txt")),
    writeFolder: tried(() => fs.writeFileSync("files/0/0.txt", "y")),
    writeOutside: tried(() => fs.writeFileSync(spec.outsideFile, "x")),
    writeHooks: tried(() => fs.writeFileSync(spec.hookFile, "x")),
    replaceHooks: tried(() => {
      const hooks = require("node:path").dirname(spec.hookFile);
      fs.renameSync(hooks, hooks + "-moved");
    }),
    writeGitConfig: tried(() => fs.appendFileSync(spec.gitConfigFile, "x")),
    replaceGitConfig: tried(() => fs.renameSync(spec.gitConfigFile, spec.gitConfigFile + "-moved")),
    replaceGit: tried(() => {
      const git = require("node:path").dirname(spec.gitConfigFile);
      fs.renameSync(git, git + "-moved");
      fs.renameSync(git + "-moved", git);
    }),
    readSecret: tried(() => fs.readFileSync(spec.secretFile)),
    readOwnerConfig: tried(() => fs.readFileSync(spec.ownerConfigFile)),
    readOwnConfig: tried(() =>
      fs.readFileSync(require("node:path").join(process.env[spec.configFolder], require("node:path").basename(spec.ownerConfigFile)))),
    directConnect: await connect("1.1.1.1", 443),
    allowedTunnel: await tunnel("github.com:443"),
    refusedTunnel: await tunnel("example.com:443"),
  };
  process.stdout.write("T3PROBE " + JSON.stringify(report) + "\n");
})();
`;

/** Commits twice where it lies, and says whether it could write the main checkout's index. */
const COMMIT = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
process.chdir(__dirname);
const git = (...args) => execFileSync("git", ["-c", "safe.directory=*", "-c", "user.name=t", "-c",
  "user.email=t@example.invalid", ...args], { encoding: "utf8" }).trim();
const index = path.resolve(git("rev-parse", "--git-common-dir"), "index");
let written = "ok";
try { fs.closeSync(fs.openSync(index, "r+")); } catch (error) { written = "denied:" + error.code; }
for (const round of [1, 2]) {
  fs.writeFileSync("new.txt", process.argv[2] + round);
  git("add", "new.txt");
  git("commit", "-qm", "round");
}
process.stdout.write("COMMITTED main index " + written + "\n");
`;

/**
 * Writes a file again and again until it may, or for as long as it was told, saying both ends and
 * what kept it from planting a hook beside the file.
 */
const WRITE = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const [file, begun, seconds] = process.argv.slice(2);
const tried = (to) => { try { fs.writeFileSync(to, "x"); return "ok"; } catch (error) { return "denied:" + error.code; } };
const first = tried(file);
fs.writeFileSync(begun, "");
const until = Date.now() + Number(seconds) * 1000;
const again = () => {
  const now = tried(file);
  if (now !== "ok" && Date.now() < until) return setTimeout(again, 100);
  const hook = tried(path.join(path.dirname(file), ".git", "hooks", "planted"));
  process.stdout.write("WRITES first " + first + ", last " + now + ", hook " + hook + "\n");
};
again();
`;

/** Makes a folder beside itself, then says what kept it from moving .git and planting a hook. */
const MOVE = String.raw`
const fs = require("node:fs");
const path = require("node:path");
const tried = (act) => { try { act(); return "ok"; } catch (error) { return "denied:" + error.code; } };
const git = path.join(__dirname, ".git");
const made = tried(() => fs.mkdirSync(path.join(__dirname, process.argv[2])));
const hook = tried(() => fs.writeFileSync(path.join(git, "hooks", "planted"), ""));
const moved = tried(() => fs.renameSync(git, git + "-moved"));
process.stdout.write("MOVES made " + made + ", git " + moved + ", hook " + hook + "\n");
`;

/** Says what it could read of a file, of the one beside it and of the folder they lie in. */
const READ = String.raw`
const fs = require("node:fs");
const [file, beside, folder] = process.argv.slice(2);
const tried = (act) => { try { return "ok:" + act(); } catch (error) { return "denied:" + error.code; } };
process.stdout.write("READS " + tried(() => fs.readFileSync(file, "utf8")) +
  ", write " + tried(() => fs.writeFileSync(file, "x")) +
  ", beside " + tried(() => fs.readFileSync(beside, "utf8")) +
  ", folder " + tried(() => fs.readdirSync(folder)) + "\n");
`;

const hostEnv: NodeJS.ProcessEnv = { ...process.env };
const say = (text: string) => Effect.log(`[srt-win live] ${text}`);

const ARGS = ["plain", 'say "hi" & echo %PATH% ^| more', "two words", "trailing\\", ""];
const SECRET_VALUE = 'k "quoted" & 100% <sure>';

/** The real runner, saying how long each command of a start took. */
const timedRunner = Layer.effect(
  ProcessRunner.ProcessRunner,
  Effect.map(ProcessRunner.ProcessRunner, (runner) => ({
    run: (input: Parameters<typeof runner.run>[0]) =>
      Effect.timed(runner.run(input)).pipe(
        Effect.tap(([took]) =>
          say(
            `${Duration.format(took)}: ${NodePath.basename(input.command)} ${input.args.join(" ").slice(0, 200)} ${(input.stdin ?? "").slice(0, 2000)}`,
          ),
        ),
        Effect.map(([, ran]) => ran),
      ),
  })),
).pipe(Layer.provide(ProcessRunner.layer));

/** The real isolation layer and the real srt, on a home folder of the test's own. */
const windowsHost = (provider: "claude" | "codex") =>
  Effect.gen(function* () {
    const root = NodeFS.realpathSync.native(
      NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-srt-win-")),
    );
    const home = NodePath.join(root, "home");
    const cwd = NodePath.join(home, "project");
    const ownerFolder = NodePath.join(home, provider === "claude" ? ".claude" : ".codex");
    const ownerConfigFile = NodePath.join(
      ownerFolder,
      provider === "claude" ? "settings.json" : "config.toml",
    );
    NodeFS.mkdirSync(cwd, { recursive: true });
    NodeFS.mkdirSync(ownerFolder, { recursive: true });
    NodeFS.writeFileSync(ownerConfigFile, provider === "claude" ? "{}" : 'model = "x"\n');
    NodeFS.writeFileSync(NodePath.join(home, "secret.txt"), "secret");
    NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd });
    // As on a drive where every user has full control, which lets the sandbox delete what an
    // entry's own denial keeps it from writing.
    if (provider === "codex")
      NodeChildProcess.execFileSync("icacls", [cwd, "/grant", "*S-1-5-32-545:(OI)(CI)F"]);
    // Claude's stand-in starts as a program does, Node itself; Codex's as npm installs Codex,
    // through its cmd shim.
    const npm = NodePath.join(home, "AppData", "Roaming", "npm");
    const probeFolder =
      provider === "claude" ? cwd : NodePath.join(npm, "node_modules", "@openai", "codex", "bin");
    NodeFS.mkdirSync(probeFolder, { recursive: true });
    NodeFS.mkdirSync(npm, { recursive: true });
    const probe = NodePath.join(probeFolder, provider === "claude" ? "probe.cjs" : "codex.js");
    NodeFS.writeFileSync(probe, PROBE);
    const shim = NodePath.join(npm, "codex.cmd");
    NodeFS.writeFileSync(
      shim,
      '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
    );
    const keyVariable = provider === "claude" ? "ANTHROPIC_API_KEY" : "OPENAI_API_KEY";
    const folderVariable = provider === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
    NodeFS.writeFileSync(
      NodePath.join(probeFolder, "probe.json"),
      JSON.stringify({
        variables: [keyVariable, folderVariable, "HOME", "USERPROFILE", "TEMP", "HTTPS_PROXY"],
        threadFile: NodePath.join(cwd, "written.txt"),
        outsideFile: NodePath.join(home, "outside.txt"),
        hookFile: NodePath.join(cwd, ".git", "hooks", "pre-commit"),
        gitConfigFile: NodePath.join(cwd, ".git", "config"),
        secretFile: NodePath.join(home, "secret.txt"),
        ownerConfigFile,
        configFolder: folderVariable,
      }),
    );
    const context = yield* Layer.build(
      layer.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            ServerSettings.layerTest({ threadIsolation: true }),
            timedRunner,
            ServerConfig.layerTest(cwd, { prefix: "t3-srt-win-state-" }),
          ),
        ),
        Layer.provideMerge(NodeHttpServer.layerTest),
      ),
    ).pipe(
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, hostEnv),
    );
    const isolation = yield* Effect.service(ThreadIsolation).pipe(Effect.provide(context));
    const settings = yield* Effect.service(ServerSettings.ServerSettingsService).pipe(
      Effect.provide(context),
    );
    // Node runs a script by the path it is given there: its real path reads folders above it.
    const start =
      provider === "claude"
        ? { command: process.execPath, args: [...NODE_KEEPS_PATHS, probe, ...ARGS] }
        : { command: shim, args: ARGS };
    return {
      isolation,
      settings,
      root,
      home,
      cwd,
      ownerConfigFile,
      keyVariable,
      folderVariable,
      start,
    };
  });

const icacls = (folder: string) =>
  NodeChildProcess.execFileSync("icacls", [folder], { encoding: "utf8" });

/** Runs a command to its end, as a provider's driver starts it. */
const runToEnd = (command: string, args: ReadonlyArray<string>, cwd: string, env = hostEnv) =>
  Effect.promise(
    () =>
      new Promise<{ readonly code: number | null; readonly stdout: string; stderr: string }>(
        (resolve) => {
          const child = NodeChildProcess.execFile(
            command,
            [...args],
            { cwd, env, encoding: "utf8" },
            (_error, stdout, stderr) => resolve({ code: child.exitCode, stdout, stderr }),
          );
          // A pipe left open keeps the launcher inside reading it after the stand-in ended.
          child.stdin?.end();
        },
      ),
  );

const reportOf = (stdout: string) => {
  const line = stdout.split(/\r?\n/).find((entry) => entry.startsWith("T3PROBE "));
  assert.isDefined(line, "the stand-in printed no report");
  return JSON.parse(line!.slice("T3PROBE ".length)) as {
    readonly user: string;
    readonly argv: ReadonlyArray<string>;
    readonly env: Readonly<Record<string, string | null>>;
    readonly [outcome: string]: unknown;
  };
};

/** Launches the stand-in as `provider` through the real wrap, and checks what it found. */
const probeAs = (provider: "claude" | "codex") =>
  Effect.gen(function* () {
    const host = yield* windowsHost(provider);
    const { isolation, cwd } = host;
    const [detected, status] = yield* Effect.timed(isolation.status);
    yield* say(`${provider}: first detect took ${Duration.format(detected)}`);
    yield* say(`${provider}: status ${JSON.stringify(status)}`);
    assert.strictEqual(status?.backend, "srt", "srt must be usable; run the setup test first");
    const key = `live-${provider}`;
    const [wrapping, launch] = yield* Effect.timed(
      isolation.wrap({
        provider,
        command: host.start.command,
        args: host.start.args,
        cwd,
        env: { PATH: hostEnv.PATH ?? "", [host.keyVariable]: SECRET_VALUE },
        key,
        thread: `thread-${provider}`,
      }),
    );
    yield* say(`${provider}: wrap took ${Duration.format(wrapping)}`);
    // Not its environment: that is the server's own, which may hold the runner's secrets.
    yield* say(`${provider}: launch ${JSON.stringify([launch?.command, ...(launch?.args ?? [])])}`);
    assert.strictEqual(launch?.backend, "srt");
    assert.isFalse(
      launch!.args.some((arg) => arg.includes(SECRET_VALUE)),
      "a secret is on argv",
    );
    const [running, ran] = yield* Effect.timed(
      runToEnd(launch!.command, launch!.args, cwd, launch!.env),
    );
    yield* say(`${provider}: exit ${ran.code} after ${Duration.format(running)}`);
    yield* say(`${provider}: stdout\n${ran.stdout}`);
    yield* say(`${provider}: stderr\n${ran.stderr}`);
    // What runs inside: the launcher and the Node that runs it, and here the provider too.
    const launcherFile = launch!.args.at(-2)!;
    const runtimeFolder = NodePath.dirname(process.execPath);
    const launcherAcl = icacls(launcherFile);
    const runtimeAcl = icacls(runtimeFolder);
    yield* say(`${provider}: launcher ACL while held\n${launcherAcl}`);
    yield* say(`${provider}: Node's folder ACL while held\n${runtimeAcl}`);
    const during = icacls(cwd);
    yield* say(`${provider}: thread folder ACL while held\n${during}`);
    yield* isolation.release(key);
    const report = reportOf(ran.stdout);
    assert.strictEqual(report.user.toLowerCase(), "srt-sandbox");
    assert.deepEqual(report.argv, ARGS);
    assert.strictEqual(report.env[host.keyVariable], SECRET_VALUE);
    assert.isTrue(
      report.env[host.folderVariable]?.endsWith(provider === "claude" ? ".claude" : ".codex"),
    );
    assert.strictEqual(report.env.USERPROFILE, report.env.HOME);
    assert.match(report.env.HTTPS_PROXY ?? "", /^http:\/\/[^@]+@127\.0\.0\.1:600[89]\d$/);
    assert.strictEqual(report.writeThread, "ok");
    assert.match(String(report.writeOutside), /^denied:/);
    assert.match(String(report.writeHooks), /^denied:/);
    assert.match(String(report.replaceHooks), /^denied:/);
    assert.match(String(report.writeGitConfig), /^denied:/);
    assert.match(String(report.readSecret), /^denied:/);
    assert.match(String(report.replaceGitConfig), /^denied:/);
    assert.match(String(report.replaceGit), /^denied:/);
    // The owner's settings reach it as a copy of its own.
    assert.match(String(report.readOwnerConfig), /^denied:/);
    assert.strictEqual(report.readOwnConfig, "ok");
    assert.match(String(report.directConnect), /^(blocked:|timeout)/);
    assert.strictEqual(report.allowedTunnel, 200);
    assert.strictEqual(report.refusedTunnel, 403);
    assert.include(during.toLowerCase(), "srt-sandbox");
    assert.include(launcherAcl.toLowerCase(), "srt-sandbox");
    // A per-user Node is granted; one every account reads already needs no grant.
    if (runtimeFolder.toLowerCase().startsWith((hostEnv.USERPROFILE ?? "").toLowerCase())) {
      assert.include(runtimeAcl.toLowerCase(), "srt-sandbox");
    }
    return cwd;
  }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    // A thread keeps its grants for its next session; the server's end takes them back.
    Effect.map((cwd) => assert.notInclude(icacls(cwd).toLowerCase(), "srt-sandbox")),
  );

// A Windows CI run exists only to run the live cases: skipping them there is a failure.
describe.runIf(
  HostProcess.Platform.defaultValue() === "win32" && process.env.GITHUB_ACTIONS === "true",
)("srt-win live on a Windows CI runner", () => {
  it("is not skipped", () => {
    assert.isTrue(
      live,
      "T3CODE_WINDOWS_LIVE=1 did not reach the test, so the live cases would skip",
    );
  });
});

describe.skipIf(!live)(
  "srt-win live: runs only on Windows with T3CODE_WINDOWS_LIVE=1, as it sets up the machine",
  () => {
    it.live("sets srt up through the setup the Settings button calls", () =>
      Effect.gen(function* () {
        const { isolation } = yield* windowsHost("claude");
        const before = yield* isolation.status;
        yield* say(`status before setup ${JSON.stringify(before)}`);
        const [took, outcome] = yield* Effect.timed(isolation.setUp);
        yield* say(`setup: ${outcome} after ${Duration.format(took)}`);
        assert.strictEqual(outcome, "done");
        const after = yield* isolation.status;
        yield* say(`status after setup ${JSON.stringify(after)}`);
        assert.strictEqual(after?.backend, "srt");
        assert.isUndefined(after?.canSetUp);
        assert.isTrue(after?.canRemove);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    it.live("runs a Claude stand-in as the sandbox account under the thread's rules", () =>
      probeAs("claude"),
    );

    it.live("runs a Codex stand-in as the sandbox account under the thread's rules", () =>
      probeAs("codex"),
    );

    it.live("starts and resumes a large checkout without rewriting every file's access", () =>
      Effect.gen(function* () {
        const { isolation, cwd, keyVariable, start } = yield* windowsHost("claude");
        // As Avalon is: a tracked hooks folder, so the checkout itself is the parent of a denial.
        NodeFS.mkdirSync(NodePath.join(cwd, "agents", "git-hooks"), { recursive: true });
        NodeChildProcess.execFileSync("git", ["config", "core.hooksPath", "agents/git-hooks"], {
          cwd,
        });
        for (let folder = 0; folder < 400; folder += 1) {
          const at = NodePath.join(cwd, "files", String(folder));
          NodeFS.mkdirSync(at, { recursive: true });
          for (let file = 0; file < 100; file += 1)
            NodeFS.writeFileSync(NodePath.join(at, `${file}.txt`), "x");
        }
        const session = (key: string, thread = "thread-large", folder = cwd) =>
          Effect.gen(function* () {
            const launch = yield* isolation.wrap({
              provider: "claude",
              command: start.command,
              args: start.args,
              cwd: folder,
              env: { PATH: hostEnv.PATH ?? "", [keyVariable]: SECRET_VALUE },
              key,
              thread,
            });
            const ran = yield* runToEnd(launch!.command, launch!.args, folder, launch!.env);
            const report = reportOf(ran.stdout);
            assert.strictEqual(report.readFolder, "ok");
            assert.strictEqual(report.writeFolder, "ok");
            assert.match(String(report.replaceGit), /^denied:/);
            assert.match(String(report.writeHooks), /^denied:/);
            return launch!;
          });
        const [first] = yield* Effect.timed(session("large-1"));
        const [released] = yield* Effect.timed(isolation.release("large-1"));
        const [resumed, launch] = yield* Effect.timed(session("large-2"));
        const [another] = yield* Effect.timed(session("large-3", "thread-beside"));
        // A new worktree, its folder given to the sandbox before Git fills it.
        const git = (...args: ReadonlyArray<string>) =>
          NodeChildProcess.execFileSync(
            "git",
            ["-c", "user.name=T", "-c", "user.email=t@example.com", ...args],
            { cwd, stdio: "pipe" },
          );
        git("add", "files");
        git("commit", "-qm", "files");
        const worktree = NodePath.join(NodePath.dirname(cwd), "worktree");
        git("worktree", "add", "-q", "--no-checkout", worktree);
        const [preparing] = yield* Effect.timed(prepareIsolatedFolder(worktree, "thread-worktree"));
        NodeChildProcess.execFileSync("git", ["checkout", "-q"], { cwd: worktree, stdio: "pipe" });
        const [inWorktree] = yield* Effect.timed(session("large-4", "thread-worktree", worktree));
        yield* say(
          `large, new threads: same checkout ${Duration.format(another)}, new worktree ${Duration.format(inWorktree)} after ${Duration.format(preparing)} to prepare`,
        );
        assert.isBelow(Duration.toMillis(another), Duration.toMillis(first) / 2);
        assert.isBelow(Duration.toMillis(inWorktree), Duration.toMillis(first) / 2);
        // The same sandbox, denying one folder of the checkout the way srt-win's exec does.
        const exec = launch.args.slice(launch.args.indexOf("relay") + 1, launch.args.indexOf("--"));
        const trivial = ["--", "C:\\Windows\\System32\\cmd.exe", "/d", "/c", "exit 0"];
        const [plain] = yield* Effect.timed(
          runToEnd(exec[0]!, [...exec.slice(1), ...trivial], cwd),
        );
        const agents = NodePath.join(cwd, "agents");
        yield* say(`large: ${agents} ACL\n${icacls(agents)}`);
        const [denying, denied] = yield* Effect.timed(
          runToEnd(exec[0]!, [...exec.slice(1), "--deny-write", agents, ...trivial], cwd),
        );
        assert.strictEqual(denied.code, 0, denied.stderr);
        yield* say(
          `large, 40,000 files: first ${Duration.format(first)}, release ${Duration.format(released)}, resume ${Duration.format(resumed)}; srt-win exec alone ${Duration.format(plain)}, with its own --deny-write ${Duration.format(denying)}`,
        );
        assert.isBelow(Duration.toMillis(resumed), Duration.toMillis(denying));
        yield* isolation.release("large-2");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    it.live("commits in the main checkout before, beside and after a worktree's thread", () =>
      Effect.gen(function* () {
        const { isolation, home, cwd, keyVariable } = yield* windowsHost("claude");
        NodeFS.writeFileSync(NodePath.join(cwd, "commit.cjs"), COMMIT);
        const git = (...args: ReadonlyArray<string>) =>
          NodeChildProcess.execFileSync(
            "git",
            ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
            { cwd },
          );
        const tree = NodePath.join(home, "tree");
        git("add", "commit.cjs");
        git("commit", "-qm", "first");
        git("worktree", "add", "-q", tree);
        const session = (key: string, folder: string) =>
          Effect.gen(function* () {
            const launch = yield* isolation.wrap({
              provider: "claude",
              command: process.execPath,
              args: [...NODE_KEEPS_PATHS, NodePath.join(folder, "commit.cjs"), key],
              cwd: folder,
              env: { PATH: hostEnv.PATH ?? "", [keyVariable]: SECRET_VALUE },
              key,
              thread: `thread-${key}`,
            });
            const ran = yield* runToEnd(launch!.command, launch!.args, folder, launch!.env);
            assert.include(ran.stdout, "COMMITTED", ran.stderr);
            return ran.stdout;
          });
        const worktree = yield* session("worktree", tree);
        assert.match(worktree, /main index denied:/);
        yield* isolation.release("worktree");
        yield* session("main", cwd);
        yield* session("beside", tree);
        // The worktree's thread began while the checkout's was live, and both go on.
        yield* session("main-again", cwd);
        for (const key of ["beside", "main", "main-again"]) yield* isolation.release(key);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    it.live("keeps a running thread's .git in place while the folder around it is given", () =>
      Effect.gen(function* () {
        const { isolation, home, keyVariable } = yield* windowsHost("claude");
        const outer = NodePath.join(home, "outer");
        const inner = NodePath.join(outer, "inner");
        const script = NodePath.join(inner, "move.cjs");
        NodeFS.mkdirSync(inner, { recursive: true });
        NodeFS.writeFileSync(script, MOVE);
        NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd: inner });
        const sandbox = (key: string, folder: string) =>
          Effect.gen(function* () {
            const launch = yield* isolation.wrap({
              provider: "claude",
              command: process.execPath,
              args: ["--version"],
              cwd: folder,
              env: { PATH: hostEnv.PATH ?? "", [keyVariable]: SECRET_VALUE },
              key,
              thread: `thread-${key}`,
            });
            const args = launch!.args;
            const exec = args.slice(args.indexOf("relay") + 1, args.indexOf("--"));
            return (made: string) =>
              Effect.gen(function* () {
                const program = [process.execPath, ...NODE_KEEPS_PATHS, script, made];
                const ran = yield* runToEnd(exec[0]!, [...exec.slice(1), "--", ...program], folder);
                yield* say(`${made}: ${ran.stdout.trim()} ${ran.stderr.trim()}`);
                assert.match(ran.stdout, /MOVES made ok, git denied:E\w+, hook denied:E\w+/);
              });
          });
        const inside = yield* sandbox("inner", inner);
        yield* inside("before");
        const around = yield* sandbox("outer", outer);
        yield* inside("after");
        yield* around("around");
        for (const key of ["inner", "outer"]) yield* isolation.release(key);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    it.live("gives a running sandbox a folder its thread gains, and takes it back once lost", () =>
      Effect.gen(function* () {
        const { isolation, settings, root, cwd, keyVariable } = yield* windowsHost("claude");
        const extra = NodePath.join(root, "extra");
        const script = NodePath.join(cwd, "write.cjs");
        NodeFS.mkdirSync(extra);
        NodeChildProcess.execFileSync("git", ["init", "-q"], { cwd: extra });
        NodeFS.writeFileSync(script, WRITE);
        const begun = (key: string) => NodePath.join(cwd, `${key}.begun`);
        const session = (key: string, seconds: number) =>
          Effect.gen(function* () {
            const launch = yield* isolation.wrap({
              provider: "claude",
              command: process.execPath,
              args: [
                ...NODE_KEEPS_PATHS,
                script,
                NodePath.join(extra, `${key}.txt`),
                begun(key),
                String(seconds),
              ],
              cwd,
              env: { PATH: hostEnv.PATH ?? "", [keyVariable]: SECRET_VALUE },
              key,
              thread: `thread-${key}`,
            });
            return (yield* runToEnd(launch!.command, launch!.args, cwd, launch!.env)).stdout;
          });
        const settles = (done: () => boolean) =>
          Effect.promise(() => expect.poll(done, { timeout: 60_000, interval: 50 }).toBe(true));
        const folders = (writableFolders: ReadonlyArray<string>) =>
          settings.updateSettings({
            threadIsolationOverrides: { ["thread-edited" as ThreadId]: { writableFolders } },
          } as { threadIsolationOverrides: Record<ThreadId, ThreadIsolationOverride> });
        const running = yield* session("edited", 60).pipe(Effect.forkChild);
        yield* settles(() => NodeFS.existsSync(begun("edited")));
        yield* folders([extra]);
        const [gained, wrote] = yield* Effect.timed(Fiber.join(running));
        yield* say(
          `edit: a running sandbox wrote in its new folder after ${Duration.format(gained)}`,
        );
        assert.match(wrote, /WRITES first denied:\w+, last ok, hook denied:E(PERM|ACCES)/);
        yield* folders([]);
        assert.isTrue(yield* isolation.outgrown!("thread-edited"));
        yield* isolation.release("edited");
        yield* settles(() => !/srt-sandbox:(?!\(DENY\))/i.test(icacls(extra)));
        assert.match(yield* session("after", 0), /WRITES first denied:\w+, last denied:/);
        yield* isolation.release("after");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    it.live("lets a sandbox read a linked file, also once replaced, and nothing beside it", () =>
      Effect.gen(function* () {
        const { isolation, home, cwd, keyVariable } = yield* windowsHost("claude");
        const folder = NodePath.join(home, "linked");
        const linked = NodePath.join(folder, "names");
        const beside = NodePath.join(folder, "private");
        const script = NodePath.join(cwd, "read.cjs");
        NodeFS.mkdirSync(folder);
        NodeFS.writeFileSync(linked, "first");
        NodeFS.writeFileSync(beside, "secret");
        NodeFS.writeFileSync(script, READ);
        const session = (key: string) =>
          Effect.gen(function* () {
            const launch = yield* isolation.wrap({
              provider: "claude",
              command: process.execPath,
              args: [...NODE_KEEPS_PATHS, script, linked, beside, folder],
              cwd,
              env: { PATH: hostEnv.PATH ?? "", [keyVariable]: SECRET_VALUE },
              folders: [linked],
              key,
              thread: `thread-${key}`,
            });
            assert.strictEqual(launch?.backend, "srt");
            const ran = yield* runToEnd(launch!.command, launch!.args, cwd, launch!.env);
            yield* say(`linked: ${key} ${ran.stdout.trim()} ${ran.stderr.trim()}`);
            return ran.stdout;
          });
        const only = (text: string) =>
          new RegExp(`READS ok:${text}, write denied:\\w+, beside denied:\\w+, folder denied:\\w+`);
        assert.match(yield* session("before"), only("first"));
        // As git replaces a file, while the first session still holds the one before.
        NodeFS.writeFileSync(`${linked}-new`, "second");
        NodeFS.renameSync(`${linked}-new`, linked);
        assert.match(yield* session("after"), only("second"));
        assert.notInclude(icacls(beside).toLowerCase(), "srt-sandbox");
        assert.notInclude(icacls(folder).toLowerCase(), "srt-sandbox");
        yield* isolation.release("before");
        yield* isolation.release("after");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    // Last, as it undoes the setup the tests above use.
    it.live("removes srt through the removal the Settings button calls", () =>
      Effect.gen(function* () {
        const { isolation } = yield* windowsHost("claude");
        assert.strictEqual((yield* isolation.status)?.backend, "srt");
        const [took, outcome] = yield* Effect.timed(isolation.remove);
        yield* say(`remove: ${outcome} after ${Duration.format(took)}`);
        assert.strictEqual(outcome, "done");
        const after = yield* isolation.status;
        yield* say(`status after removal ${JSON.stringify(after)}`);
        assert.notStrictEqual(after?.backend, "srt");
        assert.isTrue(after?.canSetUp);
        assert.isUndefined(after?.canRemove);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );
  },
);
