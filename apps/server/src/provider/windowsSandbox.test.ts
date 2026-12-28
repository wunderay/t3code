// oxlint-disable effecttsgo/node-builtin-import -- the launcher runs as a real Node process.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  deletesChildren,
  deniesOnly,
  examines,
  inheritsAccess,
  foldersHolding,
  inheritsFolderDeny,
  NODE_KEEPS_PATHS,
  npmNodeShimScript,
  SRT_WIN_LAUNCHER,
  SRT_WIN_STDIN,
  srtWinHandBack,
  srtWinKept,
  srtWinEnvironment,
  srtWinLaunch,
  srtWinStdin,
  unpackedPath,
  windowsSandboxProblem,
  resolveWindowsSandboxClaudeEnvironment,
  resolveWindowsSandboxLaunch,
} from "./windowsSandbox.ts";

it.effect("srt on Windows: the sign-in keeps explicit credentials and other accounts", () =>
  Effect.gen(function* () {
    const environment = { CLAUDE_CODE_OAUTH_TOKEN: "explicit-account" };
    assert.strictEqual(
      yield* resolveWindowsSandboxClaudeEnvironment(environment, true, "absent"),
      environment,
    );
    const otherAccount = { CLAUDE_CONFIG_DIR: "another-account" };
    assert.strictEqual(
      yield* resolveWindowsSandboxClaudeEnvironment(otherAccount, false, "absent"),
      otherAccount,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("srt on Windows: the sign-in is read without changing the caller environment", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const directory = yield* fs.makeTempDirectoryScoped();
    const configPath = path.join(directory, "windows-sandbox.json");
    yield* fs.writeFileString(
      configPath,
      JSON.stringify({
        python: process.execPath,
        bridge: path.join(directory, "bridge.py"),
        state: directory,
        claudeCredential: "fixture/account",
      }),
    );
    const environment = { EXAMPLE: "preserved" };
    const resolved = yield* resolveWindowsSandboxClaudeEnvironment(
      environment,
      true,
      configPath,
    ).pipe(
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, {
        ...spawner,
        spawn: () =>
          spawner.spawn(
            ChildProcess.make(process.execPath, ["-e", "process.stdout.write('fixture-token')"]),
          ),
      }),
    );
    assert.deepEqual(resolved, { ...environment, CLAUDE_CODE_OAUTH_TOKEN: "fixture-token" });
    assert.deepEqual(environment, { EXAMPLE: "preserved" });
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

const input = {
  provider: "codex" as const,
  command: "codex",
  args: ["app-server", "--config", 'example="a b"'],
  cwd: "C:\\projects\\example",
  threadId: "test-thread",
  folder: "C:\\Users\\example\\.t3",
};

it.effect("srt on Windows refuses other platforms and absent workspaces", () =>
  Effect.gen(function* () {
    const platform = yield* resolveWindowsSandboxLaunch(input).pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.flip,
    );
    assert.equal(platform.reason, "platform");
    const workspace = yield* resolveWindowsSandboxLaunch({ ...input, cwd: null }).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.flip,
    );
    assert.equal(workspace.reason, "workspace");
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("srt on Windows fails closed on missing setup and keeps argv when setup is valid", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    // T3 home, wherever T3CODE_HOME puts it: the Claude driver and settings read it there too.
    const folder = yield* fs.makeTempDirectoryScoped();
    const run = () =>
      resolveWindowsSandboxLaunch({ ...input, folder }).pipe(
        Effect.provideService(HostProcess.Platform, "win32"),
      );
    const problem = windowsSandboxProblem(folder).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
    );
    const current = path.join(folder, "windows-sandbox.json");
    assert.equal((yield* run().pipe(Effect.flip)).reason, "installation");
    assert.equal(yield* problem, `srt is not prepared on this machine: ${current} is missing`);
    const python = path.join(folder, "python.exe");
    const bridge = path.join(folder, "a folder", "sandbox_bridge.py");
    const state = path.join(folder, "state");
    // A machine prepared by earlier tooling keeps its guild-sandbox.json.
    yield* fs.writeFileString(
      path.join(folder, "guild-sandbox.json"),
      JSON.stringify({ python, bridge, state }),
    );
    const command = yield* run();
    assert.isUndefined(yield* problem);
    assert.equal(command.command, python);
    assert.deepEqual(command.args.slice(-input.args.length), input.args);
    assert.include(command.args, bridge);
    // windows-sandbox.json, when there, is read first, and says what is wrong with it.
    yield* fs.writeFileString(current, JSON.stringify({ python: "python", bridge, state: "s" }));
    assert.equal((yield* run().pipe(Effect.flip)).reason, "installation");
    assert.include(yield* problem, `${current} must name python, state by full path`);
    yield* fs.writeFileString(current, "{");
    assert.include(yield* problem, `${current} is not JSON naming python, bridge and state`);
    // Windows PowerShell 5 writes a byte-order mark before the JSON.
    yield* fs.writeFileString(current, `\uFEFF${JSON.stringify({ python, bridge, state })}`);
    assert.isUndefined(yield* problem);
    assert.isDefined(
      yield* windowsSandboxProblem(folder).pipe(
        Effect.provideService(HostProcess.Platform, "linux"),
      ),
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it("srt-win: the launch's variables and argv go in its spec, never on a command line", () => {
  const wrapped = [
    "C:\\T3\\srt-win.exe",
    "exec",
    "--quiet",
    "--deny-write",
    "C:\\p\\.git\\hooks",
    "--env",
    "PATH=C:\\Windows",
    "--",
    "C:\\Windows\\System32\\cmd.exe",
    "/d",
    "/s",
    "/c",
    "",
  ];
  const argv = ["C:\\bin\\claude.exe", '"quoted" & %PATH%', "a\\b\\", "line\nbreak", ""];
  const env = { ANTHROPIC_API_KEY: "sk-secret", HTTP_PROXY: "http://id@127.0.0.1:60081" };
  const launch = (overrides: Partial<Parameters<typeof srtWinLaunch>[0]> = {}) =>
    srtWinLaunch({
      wrapped,
      node: ["C:\\T3\\T3 Code.exe"],
      launcher: "C:\\t3\\launcher.cjs",
      spec: "C:\\t3\\tmp\\launch-1.json",
      stdin: "name:key:iv",
      env,
      argv,
      ...overrides,
    });
  const built = launch();
  assert.notStrictEqual(typeof built, "string");
  if (typeof built === "string") return;
  assert.deepEqual(built.argv, [
    "C:\\T3\\T3 Code.exe",
    "C:\\t3\\launcher.cjs",
    "relay",
    ...wrapped.slice(0, 7),
    "--env",
    "ELECTRON_RUN_AS_NODE=1",
    "--",
    "C:\\T3\\T3 Code.exe",
    "C:\\t3\\launcher.cjs",
    "C:\\t3\\tmp\\launch-1.json",
  ]);
  assert.deepEqual(JSON.parse(built.spec), { env, argv, stdin: "name:key:iv" });
  // The relay learns the pipe and its key from a variable, which no command line shows.
  assert.deepEqual(built.env, { ELECTRON_RUN_AS_NODE: "1", [SRT_WIN_STDIN]: "name:key:iv" });
  assert.isFalse(built.argv.some((arg) => arg.includes("sk-secret") || arg.includes("id@")));
  // What cmd would run, or Windows cannot carry, never starts.
  assert.include(launch({ argv: ["C:\\npm\\codex.cmd"] }), "not a script");
  assert.include(launch({ env: { "A=B": "x" } }), '"A=B"');
  assert.include(launch({ env: { A: "x\0y" } }), '"A"');
  assert.include(launch({ argv: ["C:\\a.exe", "x\0"] }), "NUL");
  assert.include(launch({ argv: ["C:\\a.exe", "x".repeat(30_000)] }), "longer");
  assert.include(launch({ wrapped: ["srt-win.exe", "exec"] }), "separator");
});

it("reads an access list as icacls saves it, in either form of its rights", () => {
  const account = "S-1-5-21-1-2-3-1001";
  const denial = (flags: string, rights: string, sid = account) =>
    inheritsFolderDeny(`folder\r\nD:AI(D;${flags};${rights};;;${sid})(A;OICIID;FA;;;SY)`, account);
  assert.isTrue(denial("OICIID", "DCLCRPDTCRSDWDWO"));
  assert.isTrue(denial("OICIID", "0xd0156"));
  assert.isFalse(denial("OICI", "0xd0156"));
  assert.isFalse(denial("OICIID", "0x40"));
  assert.isFalse(denial("OICIID", "0xd0156", `${account}0`));
  const deletes = (flags: string, rights: string, sid: string) =>
    deletesChildren(`folder\r\nD:AI(A;${flags};${rights};;;${sid})(A;OICIID;FA;;;BA)`, account);
  assert.isTrue(deletes("OICIID", "FA", "BU"));
  assert.isTrue(deletes("", "0x40", "WD"));
  assert.isTrue(deletes("", "DCDT", account));
  // The grant T3 Code makes, the owner's own access, and one only for what lies below.
  assert.isFalse(deletes("OICI", "0x1301bf", account));
  assert.isFalse(deletes("OICIID", "FA", "S-1-5-21-1-2-3-500"));
  assert.isFalse(deletes("OICIIOID", "FA", "BU"));
  assert.isTrue(deletesChildren("", account));
  const examined = (flags: string, rights: string, sid: string) =>
    examines(`folder\r\nD:AI(A;${flags};${rights};;;${sid})`, account);
  assert.isTrue(examined("", "0x100080", account));
  assert.isTrue(examined("OICIID", "0x1200a9", "BU"));
  assert.isFalse(examined("OICIID", "0x1301bf", account));
  assert.isFalse(examined("OICIIO", "0x1200a9", "BU"));
  assert.isFalse(examined("", "0x100080", "S-1-5-21-1-2-3-500"));
  assert.isFalse(examined("", "0x100000", account));
  const denies = (entries: string, rights: string) =>
    deniesOnly(`folder\r\nD:AI${entries}`, account, rights);
  assert.isTrue(denies(`(D;;SDDT;;;${account})(D;OICIID;0xd0156;;;${account})`, "DE,DC"));
  assert.isTrue(denies(`(D;;0x10000;;;${account})`, "DE"));
  assert.isFalse(denies(`(D;;SD;;;${account})`, "DE,DC"));
  assert.isFalse(denies(`(D;OICI;SD;;;${account})`, "DE"));
  assert.isFalse(denies(`(D;;SD;;;${account})(D;OICI;0xd0156;;;${account})`, "DE"));
  assert.isFalse(denies(`(D;ID;SD;;;${account})`, "DE"));
  const inherits = (list: string) => inheritsAccess(`folder\r\nD:${list}`, account);
  assert.isTrue(inherits(`AI(A;OICIID;0x1301bf;;;${account})`));
  assert.isTrue(inherits(`(D;OICI;0xd0156;;;${account})`));
  assert.isFalse(inherits(`PAI(A;OICI;FA;;;BA)`));
  assert.isFalse(inherits(`AI(D;OICIID;0xd0156;;;${account})`));
  assert.isFalse(inheritsAccess("", account));
});

it.effect("srt-win: the folders above a protected entry stop below the thread's own folder", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const holding = (entries: Array<string>, cwd: string, writable: Array<string>) =>
      [
        ...foldersHolding(
          path,
          entries.map(path.normalize),
          path.normalize(cwd),
          writable.map(path.normalize),
        ),
      ]
        .map((folder) => folder.replaceAll(path.sep, "/"))
        .toSorted();
    assert.deepEqual(holding(["/p/.git/hooks", "/p/.git"], "/p", ["/p/.git"]), []);
    assert.deepEqual(holding(["/p/.git/hooks", "/p/a/b/c"], "/p", ["/p/.git"]), [
      "/p/.git",
      "/p/a",
      "/p/a/b",
    ]);
    // A worktree's: up to the shared git folder, never the main checkout around it.
    assert.deepEqual(
      holding(["/m/.git/worktrees/w/commondir"], "/w", ["/m/.git", "/m/.git/worktrees/w"]),
      ["/m/.git", "/m/.git/worktrees", "/m/.git/worktrees/w"],
    );
    assert.deepEqual(holding(["/elsewhere/file"], "/p", []), []);
  }).pipe(Effect.provide(NodeServices.layer)),
);

it("srt-win: a kept folder is neither granted nor handed back, a thread's folder in it only handed back", () => {
  const kept = srtWinKept("\\", ["C:\\kept"], {
    read: ["C:\\kept\\docs", "C:\\node", "C:\\kept-other"],
    writable: ["C:\\kept", "C:\\kept\\thread", "C:\\state\\home"],
  });
  assert.deepEqual(kept, {
    read: ["C:\\node", "C:\\kept-other"],
    write: ["C:\\state\\home"],
    returned: ["C:\\kept\\thread", "C:\\state\\home"],
  });
});

it("srt-win: the hand-back command runs the launcher in the sandbox over the folders", () => {
  const handBack = (wrapped: Array<string>, folders: Array<string>) =>
    srtWinHandBack({ wrapped, node: ["node.exe"], launcher: "C:\\l.cjs", folders });
  assert.deepEqual(handBack(["srt-win.exe", "exec", "--", "ignored"], ["C:\\p", "C:\\h"]), [
    "srt-win.exe",
    "exec",
    "--env",
    "ELECTRON_RUN_AS_NODE=1",
    "--",
    "node.exe",
    "C:\\l.cjs",
    "hand-back",
    "C:\\p",
    "C:\\h",
  ]);
  assert.isUndefined(handBack(["srt-win.exe", "exec"], ["C:\\p"]));
  assert.isUndefined(handBack(["srt-win.exe", "exec", "--"], []));
});

// icacls is Windows' own.
it.skipIf(HostProcess.Platform.defaultValue() !== "win32")(
  "srt-win: handing back gives a folder made private its folder's access again",
  () => {
    const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-hand-back-"));
    try {
      const launcher = NodePath.join(folder, "launcher.cjs");
      NodeFS.writeFileSync(launcher, SRT_WIN_LAUNCHER);
      const kept = NodePath.join(folder, "state", "pty");
      NodeFS.mkdirSync(kept, { recursive: true });
      const icacls = (args: Array<string>) =>
        NodeChildProcess.execFileSync("icacls.exe", args, { encoding: "utf8" });
      // As OpenCode leaves its terminal folder: no inherited access, its account's only.
      icacls([kept, "/inheritance:r", "/grant:r", `${NodeOS.userInfo().username}:(OI)(CI)F`]);
      assert.notInclude(icacls([kept]), "(I)");
      NodeChildProcess.execFileSync(process.execPath, [
        launcher,
        "hand-back",
        NodePath.join(folder, "state"),
      ]);
      assert.include(icacls([kept]), "(I)");
    } finally {
      NodeFS.rmSync(folder, { recursive: true, force: true });
    }
  },
);

it.skipIf(HostProcess.Platform.defaultValue() !== "win32")(
  "srt-win: Git Bash precedes Store aliases but preserves earlier tools",
  () => {
    const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-bash-"));
    try {
      const launcher = NodePath.join(folder, "launcher.cjs");
      const spec = NodePath.join(folder, "launch.json");
      const bin = NodePath.join(folder, "Git", "bin");
      NodeFS.writeFileSync(launcher, SRT_WIN_LAUNCHER);
      NodeFS.mkdirSync(bin, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(bin, "bash.exe"), "");
      const alias = NodePath.join(folder, "WindowsApps");
      NodeFS.writeFileSync(
        spec,
        JSON.stringify({
          env: { Path: [folder, alias].join(";") },
          argv: [process.execPath, "-e", "process.stdout.write(process.env.PATH)"],
        }),
      );
      const result = NodeChildProcess.execFileSync(process.execPath, [launcher, spec], {
        env: { ProgramFiles: folder, SystemRoot: process.env.SystemRoot },
        encoding: "utf8",
      });
      assert.equal(result, [folder, bin, alias].join(";"));
    } finally {
      NodeFS.rmSync(folder, { recursive: true, force: true });
    }
  },
);

it("srt-win: the launcher starts the spec's program as given, and deletes the spec", () => {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-launcher-"));
  try {
    // Through a link, as T3 Code's data folder may be reached.
    NodeFS.mkdirSync(NodePath.join(folder, "real"));
    NodeFS.symlinkSync(NodePath.join(folder, "real"), NodePath.join(folder, "linked"));
    const launcher = NodePath.join(folder, "linked", "launcher.cjs");
    const spec = NodePath.join(folder, "linked", "launch.json");
    NodeFS.writeFileSync(launcher, SRT_WIN_LAUNCHER);
    const report =
      'process.stdout.write(JSON.stringify([process.argv.slice(1), process.env.KEY, Object.entries(process.env).find(([name]) => name === "key")?.[1] ?? null, process.env.ELECTRON_RUN_AS_NODE ?? null]))';
    // As Node runs it by the path given, and as the Windows CLI's single executable runs it.
    const starts = [
      [...NODE_KEEPS_PATHS, launcher],
      [
        "-e",
        // As bin.ts runs it, with argv[1] standing for the single executable's own entry.
        'const script = process.argv[3]; process.argv.splice(1, 2); new Function("require", "__filename", require("node:fs").readFileSync(script, "utf8"))(require("node:module").createRequire(script), script)',
        "entry",
        "__srt-win-launch",
        launcher,
      ],
    ];
    for (const start of starts) {
      NodeFS.writeFileSync(
        spec,
        JSON.stringify({
          env: { KEY: 'v "q" & %x%' },
          argv: [process.execPath, "-e", report, "a b"],
        }),
      );
      const out = NodeChildProcess.execFileSync(
        process.execPath,
        [...start, spec, "--appended", '"x"'],
        {
          env: { PATH: process.env.PATH, key: "stale", ELECTRON_RUN_AS_NODE: "1" },
          encoding: "utf8",
        },
      );
      assert.deepEqual(JSON.parse(out), [["a b", "--appended", '"x"'], 'v "q" & %x%', null, null]);
      assert.isFalse(NodeFS.existsSync(spec));
    }
    // A spec it cannot read is deleted all the same.
    NodeFS.writeFileSync(spec, "{ not json");
    const failed = NodeChildProcess.spawnSync(process.execPath, [launcher, spec], {
      env: { PATH: process.env.PATH },
    });
    assert.notStrictEqual(failed.status, 0);
    assert.isFalse(NodeFS.existsSync(spec));
  } finally {
    NodeFS.rmSync(folder, { recursive: true, force: true });
  }
});

it.skipIf(HostProcess.Platform.defaultValue() !== "win32")(
  "srt-win: waits through lock timeouts only before the launcher consumes its spec",
  () => {
    const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-lock-"));
    try {
      const launcher = NodePath.join(folder, "launcher.cjs");
      const spec = NodePath.join(folder, "launch.json");
      NodeFS.writeFileSync(launcher, SRT_WIN_LAUNCHER);
      NodeFS.writeFileSync(spec, "");
      const fake = `
        const fs = require("node:fs");
        const spec = process.argv[2];
        if (!fs.existsSync(spec)) process.exit(42);
        fs.appendFileSync(spec, "x");
        if (fs.statSync(spec).size === 4) fs.unlinkSync(spec);
        console.log("attempt");
        console.error("srt-win: error: init lock .acl-init.lock not acquired within 60000ms");
        process.exitCode = 1;
      `;
      const result = NodeChildProcess.spawnSync(
        process.execPath,
        [launcher, "relay", process.execPath, "-e", fake, launcher, spec],
        { env: { ...process.env, [SRT_WIN_STDIN]: srtWinStdin() }, timeout: 10000 },
      );
      assert.strictEqual(result.status, 1, result.stderr.toString());
      assert.strictEqual(result.stdout.toString().trim().split(/\r?\n/).length, 4);
    } finally {
      NodeFS.rmSync(folder, { recursive: true, force: true });
    }
  },
);

// Only Windows has the pipes the relay serves.
it.skipIf(HostProcess.Platform.defaultValue() !== "win32")(
  "srt-win: the relay carries its stdin to the launcher's program, round what it starts",
  async () => {
    const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-relay-"));
    try {
      const launcher = NodePath.join(folder, "launcher.cjs");
      const spec = NodePath.join(folder, "launch.json");
      NodeFS.writeFileSync(launcher, SRT_WIN_LAUNCHER);
      const stdin = srtWinStdin();
      const echo =
        "process.stdin.on('data', (chunk) => process.stdout.write('got:' + chunk)).on('end', () => process.stdout.write('end'))";
      NodeFS.writeFileSync(
        spec,
        JSON.stringify({ env: {}, argv: [process.execPath, "-e", echo], stdin }),
      );
      // Node stands for srt-win: it starts the launcher, and gives it no stdin either.
      const child = NodeChildProcess.spawn(
        process.execPath,
        [launcher, "relay", process.execPath, launcher, spec],
        { env: { ...process.env, [SRT_WIN_STDIN]: stdin }, stdio: ["pipe", "pipe", "inherit"] },
      );
      let out = "";
      child.stdout.on("data", (chunk) => {
        out += chunk;
        // The second line goes only once the first came back: stdin stays open meanwhile.
        if (out === "got:one\n") child.stdin.end("two\n");
      });
      child.stdin.write("one\n");
      const code = await new Promise((resolve) => child.on("exit", resolve));
      assert.strictEqual(out, "got:one\ngot:two\nend");
      assert.strictEqual(code, 0);
    } finally {
      NodeFS.rmSync(folder, { recursive: true, force: true });
    }
  },
);

it("srt-win: a thread's variables point into its private state and the proxy carries its id", () => {
  const env = srtWinEnvironment({
    env: { PATH: "C:\\bin", HOME: "C:\\Users\\ada" },
    home: "C:\\s\\home",
    tmp: "C:\\s\\tmp",
    appData: "C:\\s\\home\\AppData\\Roaming",
    localAppData: "C:\\s\\home\\AppData\\Local",
    proxy: "http://id@127.0.0.1:60080",
  });
  assert.deepEqual(env, {
    PATH: "C:\\bin",
    HOME: "C:\\s\\home",
    USERPROFILE: "C:\\s\\home",
    APPDATA: "C:\\s\\home\\AppData\\Roaming",
    LOCALAPPDATA: "C:\\s\\home\\AppData\\Local",
    TEMP: "C:\\s\\tmp",
    TMP: "C:\\s\\tmp",
    HTTPS_PROXY: "http://id@127.0.0.1:60080",
    HTTP_PROXY: "http://id@127.0.0.1:60080",
    ALL_PROXY: "http://id@127.0.0.1:60080",
  });
});

it("srt-win: an npm or pnpm shim's Node script is read, any other script is not", () => {
  const npm =
    'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n';
  assert.strictEqual(npmNodeShimScript(npm), "node_modules\\@openai\\codex\\bin\\codex.js");
  const pnpm =
    '@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\..\\@openai\\codex\\bin\\codex.js" %*\r\n) ELSE (';
  assert.strictEqual(npmNodeShimScript(pnpm), "..\\@openai\\codex\\bin\\codex.js");
  // Arguments of its own before %*, a native program, or anything else: not understood.
  for (const other of [
    '"%_prog%"  "%dp0%\\x.js" --flag %*',
    '"%dp0%\\node_modules\\x\\x.exe"   %*',
    '"%_prog%"  "%dp0%\\%OTHER%.js" %*',
    "node x.js %*",
  ]) {
    assert.isUndefined(npmNodeShimScript(other), other);
  }
});

it("srt-win: Windows runs it from Electron's unpacked copy", () => {
  assert.strictEqual(
    unpackedPath("C:\\T3\\resources\\server.asar\\node_modules\\srt-win.exe"),
    "C:\\T3\\resources\\server.asar.unpacked\\node_modules\\srt-win.exe",
  );
  assert.strictEqual(unpackedPath("/opt/srt/srt-win.exe"), "/opt/srt/srt-win.exe");
});
