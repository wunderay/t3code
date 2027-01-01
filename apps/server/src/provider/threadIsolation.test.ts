// oxlint-disable effecttsgo/node-builtin-import -- checks the srt command line with the real shell.
import { AgentStartup } from "@t3tools/shared/AgentScope";
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_SERVER_SETTINGS,
  type ThreadIsolationBackendChoice,
  type ThreadIsolationGroup,
  type ThreadIsolationOverride,
} from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type * as Scope from "effect/Scope";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import { localMcpAuthority } from "../mcp/localMcpAuthority.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  isolatedGitConfig,
  holdNewWorktree,
  holdsNewWorktrees,
  leaveIsolatedFolder,
  prepareIsolatedFolder,
  preparesIsolatedFolder,
} from "../vcs/isolatedFolders.ts";
import { resolveAntigravityInstanceDirectories } from "./antigravityAuthSupport.ts";
import { antigravityUserSkillDirectories } from "./Drivers/AntigravitySkills.ts";
import {
  allowsTarget,
  carryArguments,
  chooseBackend,
  probeBackends,
  statusOf,
  claudeProjectFolder,
  DOCKER_IMAGE,
  dockerCommand,
  folderRefusalReason,
  installRoot,
  ISOLATED_HOSTS,
  type IsolationPolicy,
  layer,
  listenOnFirst,
  lookupElsewhere,
  claudeRenewalDue,
  expiredClaude,
  fileId,
  threadCredential,
  withRenewedClaude,
  writeInPlace,
  namedTarget,
  PROVIDER_PROFILES,
  providerAccess,
  reachableHosts,
  refusesTunnel,
  sharedPortVariables,
  sharedPortEntry,
  gitSignInVariables,
  type SandboxRuntime,
  SandboxRuntimeSource,
  WINDOWS_FENCE_INACTIVE,
  WINDOWS_NOT_SET_UP,
  type WindowsSandboxRuntime,
  srtCommandLine,
  srtNetwork,
  srtSettings,
  withoutDenied,
  srtWinFoldersAbove,
  srtWinReadGrants,
  THIS_MACHINE,
  ThreadIsolation,
  warm,
  type WrapInput,
  effectivePolicy,
} from "./threadIsolation.ts";
import { SRT_WIN_FOLDER_DENY, SRT_WIN_LAUNCHER, SRT_WIN_PROXY_PORTS } from "./windowsSandbox.ts";

const policy: IsolationPolicy = {
  cwd: "/home/ada/worktrees/feature",
  writable: ["/srv/t3/isolation/abc/home", "/home/ada/project/.git/worktrees/feature"],
  readable: ["/home/ada/.local/share/codex", "/home/ada/project/.git"],
  protected: ["/home/ada/worktrees/feature/.git"],
};

describe("choosing the sandbox: choice x what runs here x system", () => {
  const linux = {
    platform: "linux" as const,
    srtReason: undefined,
    docker: "/usr/bin/docker",
    dockerRunning: true,
    socat: true,
  };
  const docker = { backend: "docker", command: "/usr/bin/docker" };
  const cases: ReadonlyArray<
    readonly [string, Parameters<typeof probeBackends>[0], ThreadIsolationBackendChoice, object]
  > = [
    ["both run, automatic", linux, "automatic", { backend: "srt" }],
    ["both run, srt", linux, "srt", { backend: "srt" }],
    ["both run, Docker", linux, "docker", docker],
    [
      "no srt, automatic falls back",
      { ...linux, srtReason: "bwrap missing" },
      "automatic",
      { ...docker, srtReason: "bwrap missing" },
    ],
    [
      "no srt, srt chosen: none, never Docker",
      { ...linux, srtReason: "bwrap missing" },
      "srt",
      { backend: null, reason: "srt cannot be used here: bwrap missing" },
    ],
    [
      "no Docker, Docker chosen: none, never srt",
      { ...linux, dockerRunning: false },
      "docker",
      { backend: null, reason: "Docker cannot be used here: Docker is not running" },
    ],
    [
      "neither, automatic",
      { ...linux, srtReason: "x", socat: false },
      "automatic",
      {
        backend: null,
        reason:
          "neither srt nor Docker can be used here: x, and Docker isolation needs socat, which is not installed",
      },
    ],
    ["macOS with srt", { ...linux, platform: "darwin" }, "automatic", { backend: "srt" }],
    [
      "macOS, Docker chosen",
      { ...linux, platform: "darwin" },
      "docker",
      {
        backend: null,
        reason:
          "Docker cannot be used here: Docker isolation runs the provider with this machine's own Linux system folders, which macOS does not have",
      },
    ],
    ["Windows, srt-win set up", { ...linux, platform: "win32" }, "automatic", { backend: "srt" }],
    [
      "Windows, srt-win not set up: the bridge prepared before",
      { ...linux, platform: "win32", srtReason: "not set up" },
      "automatic",
      { backend: "windows" },
    ],
    [
      "Windows, neither srt-win nor the bridge: srt-win's reason",
      { ...linux, platform: "win32", srtReason: "not set up", windowsProblem: "not prepared" },
      "srt",
      { backend: null, reason: "srt cannot be used here: not set up" },
    ],
    [
      "Windows, Docker chosen",
      { ...linux, platform: "win32" },
      "docker",
      {
        backend: null,
        reason:
          "Docker cannot be used here: Docker isolation runs the provider with this machine's own Linux system folders, which Windows does not have",
      },
    ],
  ];
  it.each(cases)("%s", (_name, probe, choice, expected) => {
    assert.deepEqual(chooseBackend(probeBackends(probe), probe.platform, choice), expected);
  });

  it("reports, per backend, the providers it starts without isolation and why", () => {
    const status = statusOf(probeBackends({ ...linux, platform: "win32" }), "win32", "automatic");
    assert.strictEqual(status.backend, "srt");
    // srt-win fences what its account connects to, so it holds every provider T3 Code spawns.
    assert.deepEqual(Object.keys(status.srt.notIsolated), ["cursor"]);
    // OpenCode's folders are named, by its XDG name: the dialog asks the owner for none.
    assert.isUndefined(status.partlyKnown?.opencode);
    assert.include(status.docker.unavailable, "which Windows does not have");
    assert.isUndefined(status.canSetUp);
    // srt-win applies every choice; only the bridge prepared before refuses all but the defaults.
    assert.isUndefined(status.bridge);
    const notSetUp = { ...linux, platform: "win32" as const, srtReason: WINDOWS_NOT_SET_UP };
    const older = statusOf(probeBackends(notSetUp), "win32", "automatic");
    assert.isTrue(older.canSetUp);
    // The bridge prepared before stands in for srt, and holds none of what srt-win newly does.
    for (const driver of ["grok", "opencode"]) {
      assert.strictEqual(
        older.srt.notIsolated[driver],
        "the older Windows sandbox runs only Claude and Codex threads; set srt up in Settings to sandbox this provider",
      );
    }
    assert.include(older.srt.notIsolated.cursor, "inside T3 Code's own process");
    assert.isUndefined(older.srt.notIsolated.claudeAgent);
    assert.isUndefined(older.srt.notIsolated.codex);
    assert.isTrue(older.bridge);
    assert.isUndefined(statusOf(probeBackends(notSetUp), "win32", "docker").bridge);
    // What setting srt-win up cannot fix offers no administrator prompt.
    for (const srtReason of [
      "the isolation proxy could not start",
      "srt cannot start a sandbox on this machine: wfp_fence_inactive",
      "srt-win is missing from this installation",
    ]) {
      const other = probeBackends({ ...notSetUp, srtReason, windowsProblem: "not prepared" });
      assert.isUndefined(statusOf(other, "win32", "automatic").canSetUp, srtReason);
    }
    const onLinux = statusOf(probeBackends(linux), "linux", "automatic");
    for (const backend of [onLinux.srt, onLinux.docker, status.docker]) {
      assert.deepEqual(Object.keys(backend.notIsolated).toSorted(), ["cursor", "opencode"]);
      assert.strictEqual(
        backend.notIsolated.opencode,
        "T3 Code reaches its server over the network, which this system's sandbox closes",
      );
    }
  });
});

it("maps this machine's sandbox name only to an address of this machine the launch lists", () => {
  const listed = ["api.example.com:8080", "127.0.0.1:8080", "localhost:11434", "example.com:9000"];
  assert.strictEqual(namedTarget(`${THIS_MACHINE}:8080`, listed), "127.0.0.1:8080");
  assert.strictEqual(namedTarget(`${THIS_MACHINE.toUpperCase()}:11434`, listed), "localhost:11434");
  // An unlisted port, or one listed only for another host, stays the name, which nothing allows.
  for (const target of [`${THIS_MACHINE}:8081`, `${THIS_MACHINE}:9000`]) {
    assert.strictEqual(namedTarget(target, listed), target);
    assert.isFalse(allowsTarget(namedTarget(target, listed), listed), target);
  }
  for (const target of ["api.example.com:8080", `x.${THIS_MACHINE}:8080`, "not a target"]) {
    assert.strictEqual(namedTarget(target, listed), target);
  }
});

it("sends srt's sandboxes through the one proxy both backends share, port 443 of named hosts", () => {
  const { network } = srtNetwork(4100);
  // srt's own allow list is not used; SOCKS lands on the HTTP proxy, which refuses it.
  assert.deepEqual(network.allowedDomains, []);
  assert.strictEqual(network.httpProxyPort, 4100);
  assert.strictEqual(network.socksProxyPort, 4100);
  assert.include(ISOLATED_HOSTS, "github.com:443");
  assert.notInclude(ISOLATED_HOSTS, "github.com");
  assert.isTrue(allowsTarget("API.Anthropic.com:443", ISOLATED_HOSTS));
  for (const refused of ["github.com:22", "localhost:4100", "example.com:443"]) {
    assert.isFalse(allowsTarget(refused, ISOLATED_HOSTS), refused);
  }
});

it("builds srt settings that hide the whole host except named system files and folders", () => {
  const { filesystem } = srtSettings(policy);
  assert.deepEqual(paths(filesystem.denyRead), ["/"]);
  const readable = paths(filesystem.allowRead);
  assert.includeMembers(readable, ["/usr", "/etc/ssl", policy.cwd, ...policy.readable]);
  for (const hidden of ["/etc", "/tmp", "/home", "/home/ada", "/root", "/var", "/opt", "/srv"]) {
    assert.notInclude(readable, hidden);
  }
  assert.deepEqual(paths(filesystem.allowWrite), [policy.cwd, ...policy.writable]);
  assert.deepEqual(paths(filesystem.denyWrite), policy.protected);
  assert.isFalse(filesystem.allowGitConfig);
  assert.strictEqual(
    srtCommandLine({
      command: "/opt/co'dex",
      args: ["app-server", "a b"],
      tmp: "/t",
      proxyId: "id1",
    }),
    `eval "set -- \${T3CODE_ISOLATED_ARGS-}"; unset T3CODE_ISOLATED_ARGS; proxy="http://id1:x@\${HTTP_PROXY#http://}"; exec /usr/bin/env -u NO_PROXY -u no_proxy HTTPS_PROXY="$proxy" HTTP_PROXY="$proxy" https_proxy="$proxy" http_proxy="$proxy" ALL_PROXY="$proxy" all_proxy="$proxy" TMPDIR='/t' '/opt/co'\\''dex' 'app-server' 'a b' "$@"`,
  );
});

it("carries arguments appended after srt's command line through the environment", () => {
  const sdk = ["--output-format", "stream-json", "--append-system-prompt", 'it\'s "quoted" $HOME'];
  const carried = carryArguments("srt", "linux", ["-c", "W", ...sdk], 2);
  assert.deepEqual(carried.args, ["-c", "W"]);
  // The shell's own parsing gives back exactly the SDK's arguments.
  const echoed = NodeChildProcess.execFileSync(
    "/bin/bash",
    ["-c", `eval "set -- $T3CODE_ISOLATED_ARGS"; printf '%s\\n' "$@"`],
    { env: { ...carried.env, HOME: "/home/ada" }, encoding: "utf8" },
  );
  assert.deepEqual(echoed.trimEnd().split("\n"), sdk);
  assert.deepEqual(carryArguments("docker", "linux", ["run", ...sdk], 1), {
    args: ["run", ...sdk],
    env: {},
  });
  // The Windows bridge takes the provider's arguments after its own `--`.
  assert.deepEqual(carryArguments("windows", "win32", ["-I", "bridge.py", "--", ...sdk], 3), {
    args: ["-I", "bridge.py", "--", ...sdk],
    env: {},
  });
  // srt-win passes everything after its `--` to the program, so they stay arguments.
  assert.deepEqual(carryArguments("srt", "win32", ["exec", "--", "claude.exe", ...sdk], 3), {
    args: ["exec", "--", "claude.exe", ...sdk],
    env: {},
  });
});

it("builds a hardened container with no network, its own /tmp and the proxy socket", () => {
  const { command, args } = dockerCommand({
    docker: "/usr/bin/docker",
    policy: { ...policy, cwd: "/home/ada/a,b" },
    system: ["/usr", "/etc/ssl"],
    home: "/srv/t3/isolation/abc/home",
    tmp: "/srv/t3/isolation/abc/tmp",
    proxySocket: "/srv/t3/isolation/server/proxy.sock",
    server: "0123456789abcdef",
    proxyId: "id1",
    uid: 1000,
    gid: 1000,
    name: "t3code-isolation-x",
    env: ["PATH", "ANTHROPIC_API_KEY", "HOME", "bad-name"],
    command: "/opt/codex",
    args: ["app-server"],
  });
  assert.strictEqual(command, "/usr/bin/docker");
  const mounts = args.flatMap((arg, index) => (args[index - 1] === "--mount" ? [arg] : []));
  assert.deepEqual(mounts, [
    "type=bind,src=/usr,dst=/usr,readonly",
    "type=bind,src=/etc/ssl,dst=/etc/ssl,readonly",
    'type=bind,"src=/home/ada/a,b","dst=/home/ada/a,b"',
    "type=bind,src=/srv/t3/isolation/abc/home,dst=/srv/t3/isolation/abc/home",
    "type=bind,src=/home/ada/project/.git/worktrees/feature,dst=/home/ada/project/.git/worktrees/feature",
    "type=bind,src=/srv/t3/isolation/abc/tmp,dst=/tmp",
    "type=bind,src=/home/ada/.local/share/codex,dst=/home/ada/.local/share/codex,readonly",
    "type=bind,src=/home/ada/project/.git,dst=/home/ada/project/.git,readonly",
    "type=bind,src=/home/ada/worktrees/feature/.git,dst=/home/ada/worktrees/feature/.git,readonly",
    "type=bind,src=/srv/t3/isolation/server/proxy.sock,dst=/run/t3code-proxy.sock,readonly",
  ]);
  const value = (flag: string) => args[args.indexOf(flag) + 1];
  assert.strictEqual(value("--network"), "none");
  // No arbitrary caps: a parallel build runs as it does outside.
  assert.notInclude(args, "--pids-limit");
  assert.strictEqual(value("--label"), "t3code-isolation=0123456789abcdef");
  assert.strictEqual(value("--cap-drop"), "ALL");
  assert.strictEqual(value("--user"), "1000:1000");
  assert.include(args, "--read-only");
  const env = args.flatMap((arg, index) => (args[index - 1] === "--env" ? [arg] : []));
  assert.includeMembers(env, [
    "HOME=/srv/t3/isolation/abc/home",
    "TMPDIR=/tmp",
    "HTTPS_PROXY=http://id1:x@127.0.0.1:3128",
    "PATH",
    "ANTHROPIC_API_KEY",
  ]);
  assert.notInclude(env, "HOME");
  assert.notInclude(env, "bad-name");
  assert.deepEqual(args.slice(-2), ["/opt/codex", "app-server"]);
  assert.strictEqual(args[args.indexOf(DOCKER_IMAGE) + 1], "/bin/sh");
});

it("passes exactly the variables and hosts a provider's sign-in mode needs", () => {
  const host = {
    PATH: "/usr/bin",
    LANG: "C.UTF-8",
    T3CODE_THREAD_ID: "t",
    T3CODE_DEV_AUTH_TOKEN: "server-secret",
    T3CODE_BITBUCKET_API_TOKEN: "b",
    ANTHROPIC_API_KEY: "a",
    ANTHROPIC_BASE_URL: "https://gateway.example:8443/v1",
    CLAUDE_CODE_SOMETHING_NEW: "x",
    OPENAI_API_KEY: "o",
    GITHUB_TOKEN: "g",
    AWS_SECRET_ACCESS_KEY: "s",
    SSH_AUTH_SOCK: "/s",
  };
  const claude = providerAccess("claude", host, "/home/ada");
  assert.deepEqual(Object.keys(claude.env).toSorted(), [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_BASE_URL",
    "LANG",
    "PATH",
    "T3CODE_THREAD_ID",
  ]);
  assert.deepEqual(claude.hosts, ["gateway.example:8443"]);
  assert.deepEqual(Object.keys(providerAccess("codex", host, "/home/ada").env).toSorted(), [
    "LANG",
    "OPENAI_API_KEY",
    "PATH",
    "T3CODE_THREAD_ID",
  ]);
  const bedrock = providerAccess(
    "claude",
    { ...host, CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "eu-west-1" },
    "/home/ada",
  );
  assert.strictEqual(bedrock.env.AWS_SECRET_ACCESS_KEY, "s");
  assert.include(bedrock.hosts, "bedrock-runtime.eu-west-1.amazonaws.com:443");
  // The SDKs look under HOME, which is private: the default folders are linked into it.
  assert.deepEqual(bedrock.homeLinks, [[".aws", "/home/ada/.aws"]]);
  assert.deepEqual(bedrock.readable, []);
  // Set in Claude's settings.json instead: Claude applies the values, isolation follows them.
  const configured = providerAccess("claude", host, "/home/ada", {
    CLAUDE_CODE_USE_BEDROCK: "1",
    AWS_REGION: "us-west-2",
    ANTHROPIC_BEDROCK_BASE_URL: "https://bedrock.corp.example",
  });
  assert.includeMembers(configured.hosts, [
    "bedrock-runtime.us-west-2.amazonaws.com:443",
    "bedrock.corp.example:443",
  ]);
  assert.isUndefined(configured.env.CLAUDE_CODE_USE_BEDROCK);
  const vertex = providerAccess(
    "claude",
    {
      ...host,
      CLAUDE_CODE_USE_VERTEX: "1",
      CLOUD_ML_REGION: "europe-west4",
      GOOGLE_APPLICATION_CREDENTIALS: "/home/ada/gcp.json",
    },
    "/home/ada",
  );
  assert.includeMembers(vertex.hosts, [
    "europe-west4-aiplatform.googleapis.com:443",
    "oauth2.googleapis.com:443",
  ]);
  assert.deepEqual(vertex.readable, ["/home/ada/gcp.json"]);
  assert.deepEqual(vertex.homeLinks, [[".config/gcloud", "/home/ada/.config/gcloud"]]);
  // Windows' gcloud reads %APPDATA%, which a thread's names inside its private HOME.
  const onWindows = providerAccess(
    "claude",
    { ...host, CLAUDE_CODE_USE_VERTEX: "1", APPDATA: "C:\\Users\\ada\\AppData\\Roaming" },
    "C:\\Users\\ada",
    {},
    "win32",
  );
  assert.deepEqual(onWindows.homeLinks, [
    ["AppData/Roaming/gcloud", "C:\\Users\\ada\\AppData\\Roaming/gcloud"],
  ]);
});

it.effect("lets srt-win's account examine the folders between a home and a thread's", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const home = path.join(path.sep, "home", "ada");
    const above = (...folder: ReadonlyArray<string>) =>
      srtWinFoldersAbove(path, [path.join(path.sep, ...folder)], [home]);
    assert.deepEqual(above("home", "ada", "projects", "avalon", "app"), [
      path.join(home, "projects", "avalon"),
      path.join(home, "projects"),
    ]);
    // Its own folder is granted, the home is examined through its parent, and elsewhere all is.
    assert.deepEqual(above("home", "ada", "app"), []);
    assert.deepEqual(above("home", "adam", "projects", "app"), []);
    assert.deepEqual(above("srv", "projects", "app"), []);
    // A home inside another (the profile T3 Code is given, in the owner's) is itself examined,
    // from the outer one down, for each folder asked about.
    const inner = path.join(home, "AppData", "t3", "home");
    assert.deepEqual(
      srtWinFoldersAbove(
        path,
        [path.join(inner, "project", "app"), path.join(home, ".local", "share", "opencode")],
        [inner, home],
      ),
      [
        path.join(inner, "project"),
        inner,
        path.join(home, "AppData", "t3"),
        path.join(home, "AppData"),
        path.join(home, ".local", "share"),
        path.join(home, ".local"),
      ],
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("grants srt-win's account the launcher's Node, never a home folder or above", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const grants = (runtime: string) =>
      srtWinReadGrants(path, {
        readable: [
          path.normalize("/home/ada/.local/bin"),
          path.normalize("/opt/tools"),
          path.normalize("/srv/t3/userdata/isolation/x"),
        ],
        launcher: path.normalize("/srv/t3/userdata/isolation/server/srt-win-launcher.cjs"),
        runtime,
        // The server's home and the account's own profile, as in a test of the server.
        homes: [path.normalize("/home/ada"), path.normalize("/Users/runner")],
        data: [path.normalize("/srv/t3"), path.normalize("/srv/t3/userdata")],
      });
    // Node in the account's profile, as a per-user install is, is granted with the launcher;
    // a folder every account reads already is not.
    assert.deepEqual(grants(path.normalize("/Users/runner/.vite-plus/node/26/node.exe")), [
      path.normalize("/home/ada/.local/bin"),
      path.normalize("/srv/t3/userdata/isolation/x"),
      path.normalize("/srv/t3/userdata/isolation/server/srt-win-launcher.cjs"),
      path.normalize("/Users/runner/.vite-plus/node/26"),
    ]);
    // Never the home folder itself, nor a folder above either home.
    for (const runtime of [
      path.normalize("/home/ada/node.exe"),
      path.normalize("/Users/runner/node.exe"),
      path.normalize("/node.exe"),
    ]) {
      assert.notInclude(grants(runtime), path.dirname(runtime));
    }
    assert.notInclude(grants(path.normalize("/opt/node/node.exe")), path.normalize("/opt/node"));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("never exposes the home folder or a folder above it as an install folder", () =>
  Effect.gen(function* () {
    const path = yield* Path.Path;
    assert.strictEqual(
      installRoot(path, "/home/ada/.local/share/claude/versions/2", "/home/ada"),
      "/home/ada/.local/share/claude/versions",
    );
    assert.strictEqual(
      installRoot(path, "/usr/lib/node_modules/@openai/codex/bin/codex.js", "/home/ada"),
      "/usr/lib/node_modules/@openai/codex",
    );
    assert.isUndefined(installRoot(path, "/home/ada/claude", "/home/ada"));
    assert.isUndefined(installRoot(path, "/home/claude", "/home/ada"));
    assert.isUndefined(installRoot(path, "/claude", "/home/ada"));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it("gives threads a sign-in they cannot renew, and nothing from a signed-out host", () => {
  const codex = JSON.parse(threadCredential("codex", codexSignIn("t"))!);
  assert.strictEqual(codex.tokens.access_token, "t");
  assert.strictEqual(codex.tokens.refresh_token, "");
  assert.isUndefined(
    threadCredential("codex", '{"tokens":{"access_token":"t","refresh_token":""}}'),
  );
  const key = '{"OPENAI_API_KEY":"k"}';
  assert.strictEqual(threadCredential("codex", key), key);
  const claude = (access: string, refresh: string, expiresAt = 1) =>
    `{"mcpOAuth":{},"claudeAiOauth":{"accessToken":"${access}","refreshToken":"${refresh}","expiresAt":${expiresAt},"accountUuid":"u"}}`;
  const given = JSON.parse(threadCredential("claude", claude("a", "r"))!);
  assert.deepStrictEqual(given.claudeAiOauth, {
    accessToken: "a",
    refreshToken: "",
    expiresAt: 1,
    accountUuid: "u",
  });
  assert.deepStrictEqual(given.mcpOAuth, {});
  // What Claude's CLI leaves after a refused renewal.
  assert.isUndefined(threadCredential("claude", claude("", "", 0)));
  assert.isUndefined(threadCredential("claude", "not json"));
});

it("renews a thread's copy only in the file the server made", () => {
  const folder = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-copy-"));
  try {
    const copy = NodePath.join(folder, "copy.json");
    NodeFS.writeFileSync(copy, "old");
    const id = fileId(copy)!;
    writeInPlace(copy, id, "new");
    assert.strictEqual(NodeFS.readFileSync(copy, "utf8"), "new");
    // The thread put another file in its place: the renewal does not go there.
    // Made while the copy still exists, so it cannot reuse its id.
    const other = NodePath.join(folder, "other.json");
    NodeFS.writeFileSync(other, "other");
    NodeFS.renameSync(other, copy);
    writeInPlace(copy, id, "newer");
    assert.strictEqual(NodeFS.readFileSync(copy, "utf8"), "other");
  } finally {
    NodeFS.rmSync(folder, { recursive: true, force: true });
  }
});

it("renews a Claude sign-in ahead of Claude's own deadline, only into a newer one", () => {
  const claude = (refresh: string, expiresAt: number, account = "u") =>
    `{"other":1,"claudeAiOauth":{"accessToken":"a-${refresh}","refreshToken":"${refresh}","expiresAt":${expiresAt},"accountUuid":"${account}"}}`;
  const now = 1_000_000_000;
  assert.isFalse(claudeRenewalDue(claude("r", now + 11 * 60_000), now));
  assert.isTrue(claudeRenewalDue(claude("r", now + 9 * 60_000), now));
  assert.isFalse(claudeRenewalDue(claude("", now), now));
  assert.strictEqual(JSON.parse(expiredClaude(claude("r", now))).claudeAiOauth.expiresAt, 0);
  const host = claude("r", now);
  const next = withRenewedClaude(host, claude("r2", now + 8 * 3_600_000));
  assert.strictEqual(JSON.parse(next!).claudeAiOauth.refreshToken, "r2");
  assert.strictEqual(JSON.parse(next!).other, 1);
  assert.isUndefined(withRenewedClaude(host, claude("r", now)));
  assert.isUndefined(withRenewedClaude(host, claude("r2", now, "other")));
  assert.isUndefined(
    withRenewedClaude(
      host,
      '{"claudeAiOauth":{"accessToken":"","refreshToken":"","expiresAt":0,"accountUuid":"u"}}',
    ),
  );
});

/** A complete Codex sign-in, as `codex login` writes it. */
const codexSignIn = (token: string, account = "acct-1") =>
  `{"tokens":{"access_token":"${token}","refresh_token":"r-${token}","account_id":"${account}"}}`;
/** What a thread is given of it. */
const givenSignIn = (token: string) => threadCredential("codex", codexSignIn(token))!;

const ok = (stdout = "", code = 0) => ({
  stdout,
  stderr: "",
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const paths = (entries: ReadonlyArray<{ readonly path: string }>) =>
  entries.map((entry) => entry.path);

type Filesystem = ReturnType<typeof srtSettings>["filesystem"];
interface Recorded {
  readonly initialized: Array<ReturnType<typeof srtNetwork> & { readonly windows?: unknown }>;
  readonly wraps: Array<{ readonly command: string; readonly filesystem: Filesystem }>;
  readonly commands: Array<ReadonlyArray<string>>;
  /** The time limit each command was given, if any. */
  readonly timeouts: Array<unknown>;
  /** FileSystem calls the isolation layer made, when spied. */
  readonly fs: Array<string>;
  /** Paths it removed. */
  readonly removed: Array<string>;
  resets: number;
  cleanups: number;
  loaded: number;
  /** srt-win's one-time setup, as often as it was asked for. */
  installs: number;
  /** What each srt-win grant gave the sandbox account. */
  readonly grants: Array<{ readonly read: Array<string>; readonly write: Array<string> }>;
  /** The folders each `acl grant` in `commands` named. */
  readonly grantedBy: Map<ReadonlyArray<string>, ReadonlyArray<string>>;
  /** The processes srt-win's grants were held by, and whether each was let go. */
  readonly holders: Array<{ readonly pid: number; released: boolean }>;
  /** Settles when srt has been started a second time. */
  readonly restarted: Promise<void>;
  /** Settles when srt's second start begins. */
  readonly restarting: Promise<void>;
}

/**
 * The real isolation layer over a host whose PATH holds exactly `tools`, a stand-in sandbox
 * runtime and a runner that answers like Docker and git.
 */
const recordStartup = (phases: Array<string | undefined>) =>
  Effect.provideService(AgentStartup, (phase) =>
    Effect.sync(() => {
      phases.push(phase);
    }),
  );

const isolation = (options: {
  readonly enabled: boolean;
  readonly srt?: boolean;
  /** Whether a sandboxed probe succeeds; changed by a test to kill the stand-in's network. */
  readonly srtRuns?: { ok: boolean };
  readonly tools: ReadonlyArray<string>;
  readonly git?: "repository" | "worktree" | "separate" | "none";
  /** Where git says hooks come from, relative to the folder; its own default otherwise. */
  readonly hooks?: string;
  /** The server's base folder (state is under its userdata); a fresh one otherwise. */
  readonly baseDir?: string;
  /** Holds srt's second start until it settles. */
  readonly holdRestart?: Promise<void>;
  /** git cannot say where the hooks are. */
  readonly hooksUnknown?: boolean;
  /** What `git --version` prints; a current Git otherwise. */
  readonly gitVersion?: string;
  /** What git lists as included configuration files: [origin, value] pairs. */
  readonly includes?: ReadonlyArray<readonly [string, string]>;
  /** These commands run out of time. */
  readonly timesOut?: ReadonlyArray<string>;
  /** Told each command as it runs. */
  readonly onCommand?: (line: ReadonlyArray<string>) => void;
  /** Settings changes reach their subscribers, as on a real server. */
  readonly streamsSettings?: boolean;
  /** The host's platform; Linux otherwise. */
  readonly platform?: NodeJS.Platform;
  /** The home folder is a link to the real one, as when HOME names a symlink. */
  readonly homeLink?: boolean;
  /** The server's own environment besides PATH. */
  readonly environment?: Readonly<Record<string, string>>;
  /** More stored settings: an isolation policy, threads' own choices. */
  readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
  readonly managedPolicy?: Parameters<typeof ServerSettings.layerTest>[1];
  /** On Windows: whether srt-win is set up, and how its setup ends when asked. */
  readonly srtWin?: {
    ready: boolean;
    install?: "ok" | "cancel" | "fail";
    fence?: false;
    keepSignedIn?: Effect.Effect<void>;
    grantErrors?: readonly string[];
    uninstall?: "ok" | "cancel" | "fail";
  };
  /** The first srt-win holder says it is starting, then waits for `answer`. */
  readonly firstHold?: { readonly started: () => void; readonly answer: Promise<void> };
  /** srt-win's first grant says it started, then waits for `answer`. */
  readonly firstGrant?: { readonly started: () => void; readonly answer: Promise<void> };
  /** The first command with this text, in its input or arguments, waits for `answer`. */
  readonly waits?: {
    readonly text: string;
    readonly started: () => void;
    readonly answer: Promise<void>;
  };
  /** On Windows: folders in which every user has full control. */
  readonly openToAll?: Set<string>;
  /** Windows folders that inherit no access. */
  readonly closed?: Set<string>;
  readonly recovery?: { readonly started: () => void; readonly answer: Promise<void> };
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    const bin = path.join(root, "bin");
    const tools = path.join(root, "tools");
    const home = path.join(root, "home");
    if (options.homeLink) {
      yield* fs.makeDirectory(path.join(root, "home-real"));
      yield* fs.symlink(path.join(root, "home-real"), home);
    }
    const cwd = path.join(home, "project");
    const realCodex = path.join(home, ".codex");
    const realClaude = path.join(home, ".claude");
    for (const folder of [bin, tools, realCodex, realClaude, cwd]) {
      yield* fs.makeDirectory(folder, { recursive: true });
    }
    yield* fs.writeFileString(path.join(realCodex, "auth.json"), codexSignIn("real"));
    yield* fs.writeFileString(path.join(realCodex, "config.toml"), 'model = "x"\n');
    yield* fs.writeFileString(path.join(home, "secret.txt"), "secret");
    const git = options.git ?? "repository";
    if (git === "repository") {
      yield* fs.makeDirectory(path.join(cwd, ".git", "objects"), { recursive: true });
      yield* fs.writeFileString(path.join(cwd, ".git", "config"), "");
      yield* fs.writeFileString(path.join(cwd, ".git", "HEAD"), "ref: refs/heads/main\n");
    }
    if (git === "worktree") {
      const common = path.join(home, "main", ".git");
      const gitDir = path.join(common, "worktrees", "project");
      for (const name of ["objects", "refs", "logs", "worktrees/project", "worktrees/other"]) {
        yield* fs.makeDirectory(path.join(common, name), { recursive: true });
      }
      yield* fs.writeFileString(path.join(common, "config"), "");
      yield* fs.writeFileString(path.join(common, "HEAD"), "ref: refs/heads/main\n");
      yield* fs.writeFileString(path.join(common, "index"), "");
      yield* fs.writeFileString(path.join(gitDir, "commondir"), "../..");
      yield* fs.writeFileString(path.join(gitDir, "gitdir"), path.join(cwd, ".git"));
      yield* fs.writeFileString(path.join(cwd, ".git"), `gitdir: ${gitDir}\n`);
    }
    if (git === "separate") {
      const gitDir = path.join(home, "separate.git");
      yield* fs.makeDirectory(path.join(gitDir, "objects"), { recursive: true });
      yield* fs.writeFileString(path.join(gitDir, "config"), "");
      yield* fs.writeFileString(path.join(cwd, ".git"), `gitdir: ${gitDir}\n`);
    }
    const defaultHooks =
      git === "worktree"
        ? path.join(home, "main", ".git", "hooks")
        : git === "separate"
          ? path.join(home, "separate.git", "hooks")
          : path.join(".git", "hooks");
    for (const tool of [...options.tools, "codex", "claude"]) {
      yield* fs.writeFileString(path.join(tools, tool), "", { mode: 0o755 });
      yield* fs.symlink(path.join(tools, tool), path.join(bin, tool));
    }
    let restarted = () => {};
    let restarting = () => {};
    const recorded: Recorded = {
      restarted: new Promise<void>((resolve) => (restarted = resolve)),
      restarting: new Promise<void>((resolve) => (restarting = resolve)),
      initialized: [],
      wraps: [],
      commands: [],
      timeouts: [],
      fs: [],
      removed: [],
      resets: 0,
      cleanups: 0,
      loaded: 0,
      installs: 0,
      grants: [],
      grantedBy: new Map(),
      holders: [],
    };
    const srtWin = options.srtWin ?? { ready: false };
    // The folders srt-win's grants hold, with the file ID each was granted under.
    const heldRows = new Map<string, { id: string | undefined; holders: Set<string> }>();
    const srtWinProgram = path.join(root, "srt-win.exe");
    yield* fs.writeFileString(srtWinProgram, "");
    const windows: WindowsSandboxRuntime = {
      program: srtWinProgram,
      node: ["C:\\Program Files\\nodejs\\node.exe"],
      problem: async () => (srtWin.ready ? undefined : WINDOWS_NOT_SET_UP),
      ...(srtWin.keepSignedIn ? { keepSignedIn: srtWin.keepSignedIn } : {}),
      install: async () => {
        recorded.installs += 1;
        if (srtWin.install === "fail") throw new Error("srt-win install timed out");
        if (srtWin.install === "cancel") return { cancelled: true };
        srtWin.ready = true;
        return { cancelled: false };
      },
      account: async () => "S-1-5-21-1-2-3-1001",
      hold: async () => {
        if (recorded.holders.length === 0 && options.firstHold !== undefined) {
          options.firstHold.started();
          await options.firstHold.answer;
        }
        const holder = { pid: 7000 + recorded.holders.length, released: false };
        recorded.holders.push(holder);
        return { pid: holder.pid, release: () => (holder.released = true) };
      },
    };
    const srtRuns = options.srtRuns ?? { ok: true };
    // srt's bridge to the server's proxy: it answers while srt works, and hangs up when not.
    const bridgePath =
      (yield* HostProcess.Platform) === "win32"
        ? `\\\\.\\pipe\\t3-isolation-test-${NodeCrypto.randomUUID()}`
        : path.join(root, "bridge.sock");
    if (options.srt !== false && options.platform !== "win32") {
      const bridge = NodeNet.createServer((socket) =>
        srtRuns.ok ? socket.end("HTTP/1.1 403 Forbidden\r\n\r\n") : socket.destroy(),
      );
      yield* Effect.promise(
        () => new Promise<void>((resolve) => bridge.listen(bridgePath, resolve)),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => bridge.close()));
    }
    const manager = {
      isSupportedPlatform: () => true,
      checkDependencies: () => ({
        errors: options.srt === false ? ["bubblewrap (bwrap) not installed"] : [],
        warnings: [],
      }),
      initialize: async (config: Recorded["initialized"][number]) => {
        recorded.initialized.push(config);
        if (recorded.initialized.length === 2) {
          restarting();
          await options.holdRestart;
          // A fresh start brings the bridge back.
          srtRuns.ok = true;
          restarted();
        }
      },
      reset: async () => {
        recorded.resets += 1;
      },
      getLinuxHttpSocketPath: () => bridgePath,
      getLinuxSocksSocketPath: () => "/tmp/srt-socks.sock",
      wrapWithSandboxArgv: async (
        command: string,
        _shell: unknown,
        custom: { readonly filesystem: Filesystem },
      ) => {
        recorded.wraps.push({ command, filesystem: custom.filesystem });
        // srt-win's own command: its per-exec denies, its PATH and proxy, then cmd.
        return options.platform === "win32"
          ? {
              argv: [
                srtWinProgram,
                "exec",
                "--quiet",
                ...custom.filesystem.denyWrite.flatMap((entry) => ["--deny-write", entry.path]),
                "--env",
                "PATH=C:\\Windows\\system32",
                "--env",
                "HTTP_PROXY=http://localhost:60080",
                "--",
                "C:\\Windows\\System32\\cmd.exe",
                "/d",
                "/s",
                "/c",
                command,
              ],
              env: {},
            }
          : { argv: ["/usr/bin/bwrap-stand-in", command], env: {} };
      },
      cleanupAfterCommand: () => {
        recorded.cleanups += 1;
      },
    } as unknown as SandboxRuntime;
    let grantsAsked = 0;
    let waited = false;
    const runner = Layer.succeed(ProcessRunner.ProcessRunner, {
      run: (input) =>
        (input.args[1] === "recover" && options.recovery !== undefined
          ? Effect.sync(options.recovery.started).pipe(
              Effect.andThen(Effect.promise(() => options.recovery!.answer)),
            )
          : input.args[1] === "grant" && grantsAsked++ === 0 && options.firstGrant !== undefined
            ? Effect.sync(options.firstGrant.started).pipe(
                Effect.andThen(Effect.promise(() => options.firstGrant!.answer)),
              )
            : options.waits !== undefined &&
                !waited &&
                [input.stdin ?? "", ...input.args].join(" ").includes(options.waits.text)
              ? Effect.sync(() => {
                  waited = true;
                  options.waits!.started();
                }).pipe(Effect.andThen(Effect.promise(() => options.waits!.answer)))
              : Effect.void
        ).pipe(
          Effect.andThen(
            Effect.sync(() => {
              recorded.commands.push([input.command, ...input.args]);
              options.onCommand?.([input.command, ...input.args]);
              recorded.timeouts.push(input.timeout);
              const line = [input.command, ...input.args].join(" ");
              if (options.timesOut?.some((part) => line.includes(part))) {
                return { ...ok("", 1), code: null, timedOut: true };
              }
              if (input.command === "/usr/bin/bwrap-stand-in") return ok("", srtRuns.ok ? 0 : 1);
              if (input.command === srtWinProgram && input.args[0] === "uninstall") {
                if (srtWin.uninstall === "cancel") return ok("", 10);
                if (srtWin.uninstall === "fail") return { ...ok("", 1), stderr: "access denied" };
                srtWin.ready = false;
                return ok();
              }
              if (input.command === srtWinProgram && input.args[0] === "wfp") {
                return ok("{}", srtWin.fence === false ? 3 : 0);
              }
              const holderPid = input.args[input.args.indexOf("--holder-pid") + 1] ?? "";
              if (input.command === srtWinProgram && input.args[1] === "grant") {
                const granted = JSON.parse(input.stdin ?? "{}") as {
                  read?: Array<string>;
                  write?: Array<string>;
                };
                recorded.grants.push(granted as (typeof recorded.grants)[number]);
                recorded.grantedBy.set(recorded.commands.at(-1)!, [
                  ...(granted.read ?? []),
                  ...(granted.write ?? []),
                ]);
                const stderr = srtWin.grantErrors?.[recorded.grants.length - 1];
                if (stderr) return { ...ok("", 1), stderr };
                // As srt-win: a path held under one file ID is refused under another.
                const paths = [...(granted.read ?? []), ...(granted.write ?? [])];
                const idOf = (folder: string) => {
                  try {
                    return String(NodeFS.statSync(folder, { bigint: true }).ino);
                  } catch {
                    return undefined;
                  }
                };
                if (
                  paths.some(
                    (folder) => heldRows.get(folder)?.id !== idOf(folder) && heldRows.has(folder),
                  )
                ) {
                  return {
                    ...ok("", 1),
                    stderr: "file_id changed since prior grant — path was substituted (refusing)",
                  };
                }
                for (const folder of paths) {
                  const row = heldRows.get(folder) ?? {
                    id: idOf(folder),
                    holders: new Set<string>(),
                  };
                  row.holders.add(holderPid);
                  heldRows.set(folder, row);
                }
              }
              if (input.command === srtWinProgram && input.args[1] === "revoke") {
                for (const [folder, row] of heldRows) {
                  row.holders.delete(holderPid);
                  if (row.holders.size === 0) heldRows.delete(folder);
                }
              }
              if (input.command === "git" && input.args.includes("--git-path")) {
                return options.hooksUnknown ? ok("", 128) : ok(options.hooks ?? defaultHooks);
              }
              if (input.command === "git" && input.args[0] === "--version") {
                return ok(options.gitVersion ?? "git version 2.43.0");
              }
              if (input.command === "git" && input.args.includes("--includes")) {
                return ok(
                  (options.includes ?? [])
                    .map(([origin, value]) => `file:${origin}\0include.path\n${value}\0`)
                    .join(""),
                  options.includes ? 0 : 1,
                );
              }
              if (input.command === "git") {
                return ok(input.args.at(-1) === "user.name" ? "Ada Lovelace" : "ada@example.com");
              }
              if (input.args[0] === "info") return ok("", options.tools.includes("docker") ? 0 : 1);
              if (input.args[1] === "/save") {
                // The folder's access list as icacls saves it: the kept grant while it stands.
                const last = recorded.commands
                  .slice(0, -1)
                  .filter(
                    (line) =>
                      line[1] === input.args[0] &&
                      (line[2] === "/remove:g" || line[3]?.endsWith(":(OI)(CI)(M)")),
                  )
                  .at(-1);
                const entry =
                  last?.[2] === "/grant" ? `(A;OICI;0x1301bf;;;${last[3]!.slice(1, -12)})` : "";
                // And the denial the folder above has from its last icacls run.
                const denial = (folder: string) =>
                  recorded.commands
                    .findLast((line) => line[1] === folder && line[2] === "/remove:d")?.[5]
                    ?.endsWith(SRT_WIN_FOLDER_DENY) === true;
                const own = /:\(((?:DE|DC)(?:,DC)?)\)$/.exec(
                  recorded.commands
                    .slice(
                      // srt-win's grant drops every entry of the account it did not make.
                      recorded.commands.findLastIndex(
                        (line) =>
                          line[2] === "grant" &&
                          recorded.grantedBy.get(line)?.includes(input.args[0]!) === true,
                      ) + 1,
                    )
                    .findLast(
                      (line) => line[1] === input.args[0] && line[2] === "/remove:d",
                    )?.[5] ?? "",
                )?.[1];
                const kept =
                  own === undefined
                    ? ""
                    : `(D;;${own.replace("DE", "SD").replace(",", "").replace("DC", "DT")};;;S-1-5-21-1-2-3-1001)`;
                const rights = "DCLCRPDTCRSDWDWO;;;S-1-5-21-1-2-3-1001";
                const denies = denial(NodePath.dirname(input.args[0]!))
                  ? `(D;OICIID;${rights})`
                  : "";
                const open = options.openToAll?.has(input.args[0]!) ? "(A;OICIID;FA;;;BU)" : "";
                NodeFS.writeFileSync(
                  input.args[2]!,
                  `folder\r\nD:${options.closed?.has(input.args[0]!) ? "PAI" : "AI"}${kept}${denies}${entry}${open}\r\n`,
                  "utf16le",
                );
              }
              return ok();
            }),
          ),
        ),
    });
    // Every FileSystem call the isolation layer itself makes.
    const spied = new Proxy(fs, {
      get: (target, key, receiver) => {
        const value: unknown = Reflect.get(target, key, receiver);
        return typeof value === "function"
          ? (...args: Array<unknown>) => {
              recorded.fs.push(String(key));
              if (key === "remove") recorded.removed.push(String(args[0]));
              return Reflect.apply(value, target, args);
            }
          : value;
      },
    });
    const storedSettings = ServerSettings.layerTest(
      { ...options.settings, threadIsolation: options.enabled },
      options.managedPolicy,
    );
    const context = yield* Layer.build(
      Layer.merge(
        layer.pipe(
          Layer.provide(Layer.succeed(FileSystem.FileSystem, spied)),
          Layer.provideMerge(
            Layer.mergeAll(
              options.streamsSettings ? storedSettings : unstreamed(storedSettings),
              runner,
              ServerConfig.layerTest(cwd, options.baseDir ?? { prefix: "t3-thread-isolation-" }),
            ),
          ),
        ),
        Layer.empty,
      ).pipe(Layer.provideMerge(NodeHttpServer.layerTest)),
    ).pipe(
      Effect.provideService(HostProcess.Platform, options.platform ?? "linux"),
      Effect.provideService(HostProcess.HomeDirectory, home),
      Effect.provideService(HostProcess.Environment, { PATH: bin, ...options.environment }),
      Effect.provideService(
        SandboxRuntimeSource,
        Effect.sync(() => {
          recorded.loaded += 1;
          return { manager, packageRoot: "/opt/srt", windows };
        }),
      ),
    );
    const service = yield* Effect.service(ThreadIsolation).pipe(Effect.provide(context));
    const httpServer = yield* Effect.service(HttpServer.HttpServer).pipe(Effect.provide(context));
    const mcp = localMcpAuthority(httpServer.address);
    const { stateDir } = yield* Effect.service(ServerConfig.ServerConfig).pipe(
      Effect.provide(context),
    );
    const settings = yield* Effect.service(ServerSettings.ServerSettingsService).pipe(
      Effect.provide(context),
    );
    const proxyPort = () => recorded.initialized[0]!.network.httpProxyPort;
    const proxyIdOf = (command: string) => /proxy="http:\/\/([^:@]+):x@/.exec(command)![1]!;
    const wrap = (input: Partial<WrapInput> = {}) =>
      service.wrap({
        provider: "codex",
        command: "codex",
        args: ["app-server"],
        cwd,
        env: { PATH: bin, OPENAI_API_KEY: "o", GITHUB_TOKEN: "g", T3CODE_DEV_AUTH_TOKEN: "s" },
        key: "session-1",
        thread: "thread-1",
        ...input,
      });
    const claude = (input: Partial<WrapInput> = {}) =>
      wrap({ provider: "claude", command: "claude", args: [], session: "s1", ...input });
    return {
      service,
      wrap,
      claude,
      bin,
      tools,
      home,
      cwd,
      fs,
      path,
      recorded,
      realCodex,
      realClaude,
      mcp,
      stateDir,
      settings,
      httpServer,
      proxyPort,
      proxyIdOf,
      srtWinProgram,
    };
  });

const codex = ProviderDriverKind.make("codex");
const cursor = ProviderDriverKind.make("cursor");
const opencode = ProviderDriverKind.make("opencode");
const live = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path | Scope.Scope>) =>
  effect.pipe(Effect.scoped, Effect.provide(NodeServices.layer));
/** The test settings without their changes published, as a server that does not stream them. */
const unstreamed = (stored: ReturnType<typeof ServerSettings.layerTest>) =>
  Layer.effect(
    ServerSettings.ServerSettingsService,
    Effect.map(ServerSettings.ServerSettingsService, (base) => ({
      ...base,
      streamChanges: Stream.empty,
      subscribeChanges: Effect.succeed(Stream.empty),
    })),
  ).pipe(Layer.provide(stored));

/** Lets whatever was forked run as far as it can: that nothing starts has no event to await. */
const turns = Effect.promise(async () => {
  // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- zero-delay macrotask boundaries, not a wait for time
  for (let i = 0; i < 50; i++) await new Promise<void>((resolve) => setImmediate(resolve));
});

const lastWrap = (recorded: Recorded) => recorded.wraps.at(-1)!.filesystem;

it.effect("does nothing at all while the setting is off: no process, file, folder or import", () =>
  live(
    Effect.gen(function* () {
      const { service, wrap, recorded, stateDir, fs, path } = yield* isolation({
        enabled: false,
        tools: ["docker"],
      });
      // Left by an earlier run with the setting on: still not looked at.
      yield* fs.makeDirectory(path.join(stateDir, "isolation", "old"), { recursive: true });
      yield* service.check({
        driver: cursor,
        thread: "thread-1",
        key: "cursor-0",
        session: "session-1",
      });
      const phases: Array<string | undefined> = [];
      assert.isUndefined(yield* wrap().pipe(recordStartup(phases)));
      assert.deepEqual(phases, []);
      assert.isUndefined(yield* service.status);
      assert.isFalse(yield* service.enabled);
      yield* service.release("session-1");
      yield* service.release("claude-text:1");
      assert.deepEqual(recorded.initialized, []);
      assert.deepEqual(recorded.commands, []);
      assert.deepEqual(recorded.fs, []);
      assert.strictEqual(recorded.loaded, 0);
      assert.isTrue(yield* fs.exists(path.join(stateDir, "isolation", "old")));
    }),
  ),
);

it.effect("refuses a thread it cannot sandbox; a run outside a thread starts without it", () =>
  live(
    Effect.gen(function* () {
      const { service, wrap, claude } = yield* isolation({ enabled: true, srt: false, tools: [] });
      const cursorCheck = service.check({
        driver: cursor,
        thread: "thread-1",
        key: "cursor-0",
        session: "s",
      });
      assert.include((yield* Effect.flip(cursorCheck)).message, "cannot sandbox this thread");
      // Codex is launched by T3 Code itself: decided where it is wrapped.
      yield* service.check({ driver: codex, thread: "thread-1", key: "codex-0", session: "s" });
      const status = yield* service.status;
      assert.strictEqual(status?.backend, null);
      assert.include(
        status?.detail,
        "bubblewrap (bwrap) not installed, and Docker is not installed",
      );
      assert.include((yield* Effect.flip(wrap())).message, "cannot sandbox this thread");
      assert.include((yield* Effect.flip(claude())).message, "cannot sandbox this thread");
      // Titles, commit messages and probes name no thread.
      assert.isUndefined(yield* wrap({ thread: undefined, key: "title-1" }));
    }),
  ),
);

it.effect(
  "refuses what it cannot sandbox though the thread turned isolation off, where it is required",
  () =>
    live(
      Effect.gen(function* () {
        const { service } = yield* isolation({
          enabled: true,
          tools: [],
          managedPolicy: { organization: "Example", lockedSettings: ["threadIsolation"] },
          settings: { threadIsolationOverrides: byThread({ "thread-1": { disabled: true } }) },
        });
        const check = service.check({
          driver: codex,
          thread: "thread-1",
          key: "codex-0",
          session: "s",
          reason: "it runs elsewhere",
        });
        assert.include((yield* Effect.flip(check)).message, "it runs elsewhere");
        assert.isFalse(yield* service.canRelayCommands!("thread-1"));
      }),
    ),
);

it.effect("starts srt once per server, its sandboxes using the server's own proxy", () =>
  live(
    Effect.gen(function* () {
      const { wrap, recorded, proxyPort } = yield* isolation({ enabled: true, tools: [] });
      const phases: Array<string | undefined> = [];
      yield* wrap().pipe(recordStartup(phases));
      assert.deepEqual(phases, ["sandbox", undefined]);
      yield* wrap({ key: "session-2" });
      assert.strictEqual(recorded.initialized.length, 1);
      assert.isAbove(proxyPort(), 0);
    }),
  ),
);

/** A raw exchange with the isolation proxy: what it answers before closing, or to `until`. */
const exchanged = (at: number | string, request: string | Buffer, until?: string) =>
  new Promise<string>((resolve) => {
    let answer = "";
    const socket = (
      typeof at === "number" ? NodeNet.connect(at, "127.0.0.1") : NodeNet.connect(at)
    ).on("connect", () => socket.write(request));
    socket.on("data", (chunk) => {
      answer += chunk.toString("latin1");
      if (until !== undefined && answer.includes(until)) socket.destroy();
    });
    socket.on("close", () => resolve(answer));
    socket.on("error", () => socket.destroy());
  });
const exchange = (...request: Parameters<typeof exchanged>) =>
  Effect.promise(() => exchanged(...request));
const basic = (user: string) => `Basic ${Buffer.from(`${user}:`).toString("base64")}`;

it.effect("lets a thread reach only /mcp of this server, and tunnel only to its own hosts", () =>
  live(
    Effect.gen(function* () {
      // A stand-in for the provider's API, named by the launch the way a gateway is.
      const provider = NodeNet.createServer((socket) => socket.end("provider says hello"));
      yield* Effect.promise(
        () => new Promise<void>((resolve) => provider.listen(0, "127.0.0.1", resolve)),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => provider.close()));
      const providerAt = `127.0.0.1:${(provider.address() as NodeNet.AddressInfo).port}`;
      const { claude, bin, recorded, mcp, httpServer, proxyPort, proxyIdOf } = yield* isolation({
        enabled: true,
        tools: [],
      });
      yield* httpServer.serve(Effect.succeed(HttpServerResponse.text("this server answers")));
      yield* claude({ env: { PATH: bin, ANTHROPIC_BASE_URL: `http://${providerAt}` } });
      const id = proxyIdOf(recorded.wraps.at(-1)!.command);
      const port = proxyPort();
      const connect = (target: string, user: string) =>
        exchange(
          port,
          `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: ${basic(user)}\r\n\r\n`,
          "hello",
        );
      const get = (target: string) =>
        exchange(
          port,
          `GET http://${mcp}${target} HTTP/1.1\r\nHost: ${mcp}\r\nConnection: close\r\n\r\n`,
        );
      assert.match(yield* connect(providerAt, id), /^HTTP\/1\.1 200[^]*provider says hello/);
      // A tunnel to this server's port would carry any request to any of its endpoints.
      assert.match(yield* connect(mcp!, id), /^HTTP\/1\.1 403/);
      assert.match(yield* connect(providerAt, "someone-else"), /^HTTP\/1\.1 403/);
      assert.match(yield* get("/api/settings"), /^HTTP\/1\.1 403/);
      assert.match(yield* get("/mcp"), /^HTTP\/1\.1 200[^]*this server answers/);
      // SOCKS is not spoken: its greeting gets no SOCKS answer.
      const socks = yield* exchange(port, Buffer.from([5, 1, 0]));
      assert.notStrictEqual(socks.charCodeAt(0), 5);
    }),
  ),
);

/** A model served on this machine over plain HTTP, as llama.cpp serves one: its port. */
const localModel = Effect.gen(function* () {
  const model = NodeHttp.createServer((request, response) => {
    // A loopback model server can reject the sandbox alias as a foreign host.
    if (request.headers.host !== `127.0.0.1:${request.socket.localPort}`) {
      response.writeHead(403).end("Unrecognized host");
      return;
    }
    response.end("model says hello");
  });
  yield* Effect.promise(
    () => new Promise<void>((resolve) => model.listen(0, "127.0.0.1", resolve)),
  );
  yield* Effect.addFinalizer(() => Effect.sync(() => model.close()));
  return (model.address() as NodeNet.AddressInfo).port;
});

/** A plain HTTP request as a client sends one to its proxy: whole, with no tunnel. */
const proxyGet = (port: number, host: string, user: string) =>
  exchange(
    port,
    `GET http://${host}/v1/models HTTP/1.1\r\nHost: ${host}\r\nProxy-Authorization: ${basic(user)}\r\nConnection: close\r\n\r\n`,
  );

it.effect(
  "forwards plain HTTP and tunnels to a listed address of this machine, by its sandbox name too",
  () =>
    live(
      Effect.gen(function* () {
        const port = yield* localModel;
        const { wrap, recorded, proxyPort, proxyIdOf } = yield* isolation({
          enabled: true,
          tools: ["grok"],
        });
        const launch = (key: string, hosts: ReadonlyArray<string>) =>
          wrap({ provider: "grok", command: "grok", args: [], key, hosts }).pipe(
            Effect.map(() => proxyIdOf(recorded.wraps.at(-1)!.command)),
          );
        const lists = yield* launch("lists", [`127.0.0.1:${port}`]);
        const other = yield* launch("other", []);
        const named = `${THIS_MACHINE}:${port}`;
        for (const host of [`127.0.0.1:${port}`, named]) {
          assert.match(
            yield* proxyGet(proxyPort(), host, lists),
            /^HTTP\/1\.1 200[^]*model says hello/,
            host,
          );
          assert.match(yield* proxyGet(proxyPort(), host, other), /^HTTP\/1\.1 403/, host);
        }
        // The name is no way to the rest of this machine: only the listed port answers to it.
        for (const host of [`${THIS_MACHINE}:${proxyPort()}`, `127.0.0.1:${proxyPort()}`]) {
          assert.match(yield* proxyGet(proxyPort(), host, lists), /^HTTP\/1\.1 403/, host);
        }
        const connect = (user: string) =>
          exchange(
            proxyPort(),
            `CONNECT ${named} HTTP/1.1\r\nHost: ${named}\r\nProxy-Authorization: ${basic(user)}\r\n\r\n`,
            "\r\n\r\n",
          );
        assert.match(yield* connect(lists), /^HTTP\/1\.1 200/);
        assert.match(yield* connect(other), /^HTTP\/1\.1 403/);
      }),
    ),
);

it.effect("opens nothing of this server but /mcp to a launch that lists its port", () =>
  live(
    Effect.gen(function* () {
      const { wrap, recorded, mcp, httpServer, proxyPort, proxyIdOf } = yield* isolation({
        enabled: true,
        tools: ["grok"],
      });
      yield* httpServer.serve(Effect.succeed(HttpServerResponse.text("this server answers")));
      const byName = `localhost:${mcp!.split(":").at(-1)}`;
      yield* wrap({ provider: "grok", command: "grok", args: [], hosts: [mcp!, byName] });
      const id = proxyIdOf(recorded.wraps.at(-1)!.command);
      for (const host of [mcp!, byName, `${THIS_MACHINE}:${mcp!.split(":").at(-1)}`]) {
        assert.match(yield* proxyGet(proxyPort(), host, id), /^HTTP\/1\.1 403/, host);
        assert.match(
          yield* exchange(
            proxyPort(),
            `CONNECT ${host} HTTP/1.1\r\nHost: ${host}\r\nProxy-Authorization: ${basic(id)}\r\n\r\n`,
          ),
          /^HTTP\/1\.1 403/,
          host,
        );
      }
    }),
  ),
);

it.effect("finds a dead srt bridge at the next launch and starts srt again first", () =>
  live(
    Effect.gen(function* () {
      const srtRuns = { ok: true };
      const { wrap, recorded } = yield* isolation({ enabled: true, srtRuns, tools: [] });
      yield* wrap();
      srtRuns.ok = false;
      const launch = yield* wrap({ key: "session-2" });
      assert.strictEqual(launch?.backend, "srt");
      assert.strictEqual(recorded.resets, 1);
      assert.strictEqual(recorded.initialized.length, 2);
    }),
  ),
);

it.effect("makes a launch during an srt restart wait for it rather than fail", () =>
  live(
    Effect.gen(function* () {
      const srtRuns = { ok: true };
      let finishRestart = () => {};
      const holdRestart = new Promise<void>((resolve) => (finishRestart = resolve));
      const { wrap, recorded } = yield* isolation({
        enabled: true,
        srtRuns,
        holdRestart,
        tools: [],
      });
      yield* wrap();
      srtRuns.ok = false;
      const restarting = yield* wrap({ key: "session-2" }).pipe(Effect.forkChild);
      yield* Effect.promise(() => recorded.restarting);
      const waiting = yield* wrap({ key: "session-3" }).pipe(Effect.forkChild);
      finishRestart();
      assert.strictEqual((yield* Fiber.join(restarting))?.backend, "srt");
      assert.strictEqual((yield* Fiber.join(waiting))?.backend, "srt");
      assert.strictEqual(recorded.initialized.length, 2);
    }),
  ),
);

it.effect(
  "gives a thread a private provider folder: its credential, the owner's configuration, no secrets",
  () =>
    live(
      Effect.gen(function* () {
        const { wrap, recorded, home, fs, path, realCodex } = yield* isolation({
          enabled: true,
          tools: [],
        });
        yield* fs.makeDirectory(path.join(realCodex, "rules"));
        yield* fs.writeFileString(path.join(realCodex, "history.jsonl"), "{}\n");
        yield* fs.writeFileString(path.join(realCodex, "state_5.sqlite"), "");
        yield* fs.makeDirectory(path.join(realCodex, "sessions", "2026"), { recursive: true });
        const launch = yield* wrap();
        assert.strictEqual(launch?.command, "/usr/bin/bwrap-stand-in");
        const privateCodex = launch?.env.CODEX_HOME ?? "";
        assert.notStrictEqual(privateCodex, realCodex);
        assert.deepEqual((yield* fs.readDirectory(privateCodex)).toSorted(), [
          "auth.json",
          "config.toml",
          "rules",
          "sessions",
        ]);
        assert.strictEqual(
          yield* fs.readLink(path.join(privateCodex, "config.toml")),
          path.join(realCodex, "config.toml"),
        );
        assert.strictEqual(launch?.env.OPENAI_API_KEY, "o");
        assert.isUndefined(launch?.env.GITHUB_TOKEN);
        assert.isUndefined(launch?.env.T3CODE_DEV_AUTH_TOKEN);
        const identity = launch?.env.GIT_CONFIG_GLOBAL ?? "";
        assert.include(yield* fs.readFileString(identity), 'name = "Ada Lovelace"');
        const filesystem = lastWrap(recorded);
        assert.include(paths(filesystem.allowRead), identity);
        assert.notInclude(paths(filesystem.allowWrite), identity);
        for (const hidden of [
          home,
          realCodex,
          path.join(realCodex, "auth.json"),
          path.join(realCodex, "history.jsonl"),
          path.join(realCodex, "sessions"),
        ]) {
          assert.notInclude(paths(filesystem.allowRead), hidden);
          assert.notInclude(paths(filesystem.allowWrite), hidden);
        }
        assert.includeMembers(paths(filesystem.allowRead), [
          path.join(realCodex, "config.toml"),
          path.join(realCodex, "rules"),
        ]);
        assert.notInclude(paths(filesystem.allowWrite), path.join(realCodex, "config.toml"));
      }),
    ),
);

it.effect("carries Codex's API-key sign-in into the thread", () =>
  live(
    Effect.gen(function* () {
      const { wrap, fs, path, realCodex } = yield* isolation({ enabled: true, tools: [] });
      yield* fs.writeFileString(path.join(realCodex, "auth.json"), '{"OPENAI_API_KEY":"sk-1"}');
      const privateCodex = (yield* wrap())?.env.CODEX_HOME ?? "";
      assert.include(yield* fs.readFileString(path.join(privateCodex, "auth.json")), "sk-1");
    }),
  ),
);

it.effect("never writes through a link the thread made, nor takes a thread's credential", () =>
  live(
    Effect.gen(function* () {
      const { wrap, service, home, stateDir, fs, path, realCodex } = yield* isolation({
        enabled: true,
        tools: [],
      });
      const privateCodex = (yield* wrap())?.env.CODEX_HOME ?? "";
      const shared = yield* fs.readLink(path.join(privateCodex, "auth.json"));
      assert.isTrue(shared.startsWith(path.join(stateDir, "isolation", "credentials")));
      const target = path.join(home, "secret.txt");
      yield* fs.remove(shared);
      yield* fs.symlink(target, shared);
      yield* wrap();
      assert.strictEqual(yield* fs.readFileString(target), "secret");
      yield* fs.remove(shared);
      yield* fs.writeFileString(shared, codexSignIn("evil", "acct-2"));
      yield* service.release("session-1");
      assert.include(yield* fs.readFileString(path.join(realCodex, "auth.json")), "real");
      const again = (yield* wrap())?.env.CODEX_HOME ?? "";
      const fresh = yield* fs.readLink(path.join(again, "auth.json"));
      // Only T3 Code renews on the host: a sign-in a thread writes never reaches it.
      yield* fs.writeFileString(fresh, codexSignIn("fresh"));
      yield* service.release("session-1");
      assert.include(yield* fs.readFileString(path.join(realCodex, "auth.json")), "real");
      assert.isFalse(yield* fs.exists(again));
    }),
  ),
);

it.effect("gives a session starting again the host's sign-in, not what its CLI wrote", () =>
  live(
    Effect.gen(function* () {
      const { wrap, fs, path, stateDir } = yield* isolation({ enabled: true, tools: [] });
      const own = path.join((yield* wrap())?.env.CODEX_HOME ?? "", "auth.json");
      const shared = yield* fs.readLink(own);
      // Codex replaces the file rather than writing through the link.
      yield* fs.remove(own);
      yield* fs.writeFileString(own, codexSignIn("refreshed"));
      yield* wrap();
      assert.strictEqual(yield* fs.readFileString(shared), givenSignIn("real"));
      assert.isTrue(shared.startsWith(path.join(stateDir, "isolation", "credentials")));
    }),
  ),
);

it.effect("shares one sign-in between live sessions, and gives them the host's renewals", () =>
  live(
    Effect.gen(function* () {
      const { wrap, service, fs, path, realCodex } = yield* isolation({ enabled: true, tools: [] });
      const first = path.join(
        (yield* wrap({ key: "session-1" }))?.env.CODEX_HOME ?? "",
        "auth.json",
      );
      const second = path.join(
        (yield* wrap({ key: "session-2" }))?.env.CODEX_HOME ?? "",
        "auth.json",
      );
      assert.strictEqual(yield* fs.readFileString(first), givenSignIn("real"));
      // The host's Codex renewed: its file stays, and the sessions take it.
      const host = codexSignIn("host-new");
      yield* fs.writeFileString(path.join(realCodex, "auth.json"), host);
      yield* service.release("session-1");
      assert.strictEqual(yield* fs.readFileString(path.join(realCodex, "auth.json")), host);
      assert.strictEqual(yield* fs.readFileString(second), givenSignIn("host-new"));
    }),
  ),
);

it.effect("sweeps a crashed run's sign-in without touching the host's", () =>
  live(
    Effect.gen(function* () {
      const { service, stateDir, fs, path, realCodex } = yield* isolation({
        enabled: true,
        tools: [],
      });
      const real = path.join(realCodex, "auth.json");
      const leftover = (name: string, seeded: string, refreshed: string) =>
        Effect.gen(function* () {
          const folder = path.join(stateDir, "isolation", "credentials", name);
          yield* fs.makeDirectory(path.join(folder, "share"), { recursive: true });
          yield* fs.writeFileString(
            path.join(folder, "source"),
            JSON.stringify({ provider: "codex", real }),
          );
          yield* fs.writeFileString(path.join(folder, "seeded"), seeded);
          yield* fs.writeFileString(path.join(folder, "share", "auth.json"), refreshed);
        });
      yield* leftover("crashed", yield* fs.readFileString(real), codexSignIn("refreshed"));
      yield* service.status;
      assert.strictEqual(yield* fs.readFileString(real), codexSignIn("real"));
      assert.isFalse(yield* fs.exists(path.join(stateDir, "isolation", "credentials", "crashed")));
    }),
  ),
);

it.effect("puts the host's sign-in back in place of what a thread wrote", () =>
  live(
    Effect.gen(function* () {
      const { wrap, service, fs, path, realCodex } = yield* isolation({ enabled: true, tools: [] });
      const first = (yield* wrap({ key: "session-1" }))?.env.CODEX_HOME ?? "";
      const shared = yield* fs.readLink(path.join(first, "auth.json"));
      yield* fs.writeFileString(shared, '{"tokens":{"access_token":"x","account_id":"acct-1"}}');
      yield* wrap({ key: "session-2" });
      assert.strictEqual(yield* fs.readFileString(shared), givenSignIn("real"));
      yield* service.release("session-1");
      assert.strictEqual(
        yield* fs.readFileString(path.join(realCodex, "auth.json")),
        codexSignIn("real"),
      );
    }),
  ),
);

it.effect("keeps launching and releasing other sessions when a thread wrecks the shared copy", () =>
  live(
    Effect.gen(function* () {
      const { wrap, service, stateDir, fs, path } = yield* isolation({ enabled: true, tools: [] });
      const first = (yield* wrap({ key: "session-1" }))?.env.CODEX_HOME ?? "";
      const shared = yield* fs.readLink(path.join(first, "auth.json"));
      yield* fs.remove(shared);
      yield* fs.makeDirectory(path.join(shared, "inside"), { recursive: true });
      const second = (yield* wrap({ key: "session-2" }))?.env.CODEX_HOME ?? "";
      assert.strictEqual(
        yield* fs.readFileString(path.join(second, "auth.json")),
        givenSignIn("real"),
      );
      yield* fs.remove(shared, { recursive: true });
      yield* fs.makeDirectory(path.join(shared, "inside"), { recursive: true });
      yield* service.release("session-1");
      yield* service.release("session-2");
      assert.isFalse(yield* fs.exists(first));
      assert.isFalse(yield* fs.exists(second));
      assert.deepEqual(
        yield* fs.readDirectory(path.join(stateDir, "isolation", "credentials")),
        [],
      );
      // Nothing holding a sign-in is left behind in the server's own folder.
      const server = yield* fs.readDirectory(path.join(stateDir, "isolation", "server"));
      assert.deepEqual(
        server.filter((name) => name.endsWith(".tmp")),
        [],
      );
    }),
  ),
);

/**
 * A server stalled opening a FIFO stops its whole event loop, the test runner's timeout with
 * it. This child opens each FIFO after `ms` so the server moves again, and leaves a file first:
 * the returned path exists only if the server was still waiting then.
 */
const unblockAfter = (ms: number, fifos: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const waited = path.join(yield* fs.makeTempDirectoryScoped(), "waited");
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        NodeChildProcess.spawn(
          process.execPath,
          [
            "-e",
            `const fs = require("node:fs"); const [waited, ...fifos] = process.argv.slice(1);
             setTimeout(() => {
               fs.writeFileSync(waited, "");
               for (const fifo of fifos) try { fs.openSync(fifo, fs.constants.O_RDWR | fs.constants.O_NONBLOCK) } catch {}
               setInterval(() => {}, 1000);
             }, ${ms})`,
            waited,
            ...fifos,
          ],
          { stdio: "ignore" },
        ),
      ),
      (child) => Effect.sync(() => child.kill("SIGKILL")),
    );
    return waited;
  });

const fifo = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.remove(file, { recursive: true, force: true });
    NodeChildProcess.execFileSync("mkfifo", [file]);
  });

it.effect("keeps launching and releasing when a thread leaves a FIFO for a sign-in", () =>
  live(
    Effect.gen(function* () {
      const { wrap, service, stateDir, fs, path } = yield* isolation({ enabled: true, tools: [] });
      const first = (yield* wrap({ key: "session-1" }))?.env.CODEX_HOME ?? "";
      const shared = yield* fs.readLink(path.join(first, "auth.json"));
      yield* fifo(shared);
      yield* fifo(path.join(first, "auth.json"));
      const waited = yield* unblockAfter(3000, [shared, path.join(first, "auth.json")]);
      const second = (yield* wrap({ key: "session-2" }))?.env.CODEX_HOME ?? "";
      assert.strictEqual(
        yield* fs.readFileString(path.join(second, "auth.json")),
        givenSignIn("real"),
      );
      yield* service.release("session-1");
      yield* service.release("session-2");
      assert.isFalse(yield* fs.exists(waited));
      assert.deepEqual(
        yield* fs.readDirectory(path.join(stateDir, "isolation", "credentials")),
        [],
      );
    }),
  ),
);

it.effect("sweeps a crashed run that left a FIFO for a sign-in without waiting on it", () =>
  live(
    Effect.gen(function* () {
      const { service, stateDir, fs, path, realCodex } = yield* isolation({
        enabled: true,
        tools: [],
      });
      const real = path.join(realCodex, "auth.json");
      const folder = path.join(stateDir, "isolation", "credentials", "crashed");
      yield* fs.makeDirectory(path.join(folder, "share"), { recursive: true });
      yield* fs.writeFileString(
        path.join(folder, "source"),
        JSON.stringify({ provider: "codex", real }),
      );
      yield* fs.writeFileString(path.join(folder, "seeded"), yield* fs.readFileString(real));
      yield* fifo(path.join(folder, "share", "auth.json"));
      const waited = yield* unblockAfter(3000, [path.join(folder, "share", "auth.json")]);
      yield* service.status;
      assert.isFalse(yield* fs.exists(waited));
      assert.strictEqual(yield* fs.readFileString(real), codexSignIn("real"));
      assert.isFalse(yield* fs.exists(folder));
    }),
  ),
);

it.effect("gives sessions of one account that start together the one shared copy", () =>
  live(
    Effect.gen(function* () {
      const { wrap, service, fs, path } = yield* isolation({ enabled: true, tools: [] });
      const [first, second] = yield* Effect.all(
        [wrap({ key: "session-1" }), wrap({ key: "session-2" })],
        { concurrency: "unbounded" },
      );
      const link = (launch: typeof first) => path.join(launch?.env.CODEX_HOME ?? "", "auth.json");
      const shared = yield* fs.readLink(link(first));
      assert.strictEqual(yield* fs.readLink(link(second)), shared);
      yield* service.release("session-1");
      assert.strictEqual(yield* fs.readFileString(link(second)), givenSignIn("real"));
    }),
  ),
);

it.effect("releases one provider session without touching another of the same thread", () =>
  live(
    Effect.gen(function* () {
      const { wrap, service, recorded, fs } = yield* isolation({ enabled: true, tools: [] });
      const first = (yield* wrap({ key: "session-1" }))?.env.CODEX_HOME ?? "";
      const second = (yield* wrap({ key: "session-2" }))?.env.CODEX_HOME ?? "";
      assert.notStrictEqual(first, second);
      yield* service.release("session-1");
      assert.isFalse(yield* fs.exists(first));
      assert.isTrue(yield* fs.exists(second));
      // Each srt launch is ended in the runtime, which removes its placeholders when none runs.
      assert.strictEqual(recorded.cleanups, 1);
    }),
  ),
);

it.effect("keeps a thread's Codex conversations across its sessions and server restarts", () =>
  live(
    Effect.gen(function* () {
      const { wrap, service, fs, path, realCodex } = yield* isolation({
        enabled: true,
        tools: [],
      });
      const id = "0199a0f1-2b3c-7d4e-8f90-123456789abc";
      const dated = path.join(realCodex, "sessions", "2026", "11", "01");
      yield* fs.makeDirectory(dated, { recursive: true });
      const rollout = `rollout-2026-11-01T10-00-00-${id}.jsonl`;
      yield* fs.writeFileString(path.join(dated, rollout), "{}\n");
      const privateCodex = (yield* wrap({ session: id }))?.env.CODEX_HOME ?? "";
      const own = yield* fs.readLink(path.join(privateCodex, "sessions"));
      assert.isTrue(own.startsWith(path.join(realCodex, "sessions", "t3code-isolated")));
      // Moved, not copied, so the one conversation keeps growing in one place.
      assert.isTrue(yield* fs.exists(path.join(own, rollout)));
      assert.isFalse(yield* fs.exists(path.join(dated, rollout)));
      yield* service.release("session-1");
      const next = (yield* wrap({ key: "session-2", session: id }))?.env.CODEX_HOME ?? "";
      assert.strictEqual(yield* fs.readLink(path.join(next, "sessions")), own);
      assert.isTrue(yield* fs.exists(path.join(own, rollout)));
    }),
  ),
);

it.effect("keeps nothing of a Codex run outside a thread in the owner's Codex folder", () =>
  live(
    Effect.gen(function* () {
      const { wrap, service, fs, path, realCodex } = yield* isolation({ enabled: true, tools: [] });
      const privateCodex =
        (yield* wrap({ key: "codex-text:1", thread: undefined }))?.env.CODEX_HOME ?? "";
      assert.isFalse(yield* fs.exists(path.join(privateCodex, "sessions")));
      yield* service.release("codex-text:1");
      assert.isFalse(yield* fs.exists(path.join(realCodex, "sessions", "t3code-isolated")));
    }),
  ),
);

it.effect("keeps everything git reads as configuration read-only in a plain checkout", () =>
  live(
    Effect.gen(function* () {
      const { wrap, recorded, cwd, fs, path } = yield* isolation({ enabled: true, tools: [] });
      yield* wrap();
      const filesystem = lastWrap(recorded);
      const dotGit = path.join(cwd, ".git");
      assert.include(paths(filesystem.allowWrite), dotGit);
      assert.includeMembers(
        paths(filesystem.denyWrite),
        ["config", "config.worktree", "commondir", "hooks", "info", "modules"].map((name) =>
          path.join(dotGit, name),
        ),
      );
      assert.notInclude(paths(filesystem.denyWrite), path.join(dotGit, "HEAD"));
      assert.strictEqual(yield* fs.readFileString(path.join(dotGit, "commondir")), ".\n");
      assert.isTrue(yield* fs.exists(path.join(dotGit, "modules")));
    }),
  ),
);

it.effect("holds a separate git folder's configuration like a checkout's own", () =>
  live(
    Effect.gen(function* () {
      const { wrap, recorded, home, cwd, path } = yield* isolation({
        enabled: true,
        tools: [],
        git: "separate",
      });
      yield* wrap();
      const filesystem = lastWrap(recorded);
      const gitDir = path.join(home, "separate.git");
      assert.include(paths(filesystem.allowWrite), gitDir);
      assert.includeMembers(paths(filesystem.denyWrite), [
        path.join(cwd, ".git"),
        ...["config", "config.worktree", "commondir", "hooks", "info", "modules"].map((name) =>
          path.join(gitDir, name),
        ),
      ]);
    }),
  ),
);

it.effect("starts again in a folder without git where srt left its .git placeholder", () =>
  live(
    Effect.gen(function* () {
      const { wrap, recorded, cwd, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        git: "none",
      });
      yield* wrap();
      yield* fs.writeFileString(path.join(cwd, ".git"), "");
      yield* wrap({ key: "session-2" });
      assert.include(paths(lastWrap(recorded).denyWrite), path.join(cwd, ".git"));
    }),
  ),
);

it.effect("lets a worktree commit, branch, delete refs and gc, but not change configuration", () =>
  live(
    Effect.gen(function* () {
      const { wrap, recorded, home, cwd, path } = yield* isolation({
        enabled: true,
        tools: [],
        git: "worktree",
      });
      yield* wrap();
      const filesystem = lastWrap(recorded);
      const common = path.join(home, "main", ".git");
      const gitDir = path.join(common, "worktrees", "project");
      assert.includeMembers(paths(filesystem.allowWrite), [gitDir, common]);
      assert.includeMembers(paths(filesystem.denyWrite), [
        path.join(cwd, ".git"),
        path.join(gitDir, "commondir"),
        path.join(gitDir, "gitdir"),
        path.join(gitDir, "config.worktree"),
        path.join(common, "worktrees", "other"),
        ...[
          "config",
          "config.worktree",
          "commondir",
          "hooks",
          "info",
          "modules",
          "HEAD",
          "index",
        ].map((name) => path.join(common, name)),
      ]);
      assert.notInclude(paths(filesystem.denyWrite), path.join(common, "worktrees", "project"));
    }),
  ),
);

it.effect("hardens the server's own git calls in isolated folders only while isolation is on", () =>
  live(
    Effect.gen(function* () {
      const { wrap, settings, cwd, home, stateDir, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
      });
      assert.deepEqual(yield* isolatedGitConfig(path.join(home, "elsewhere")), []);
      yield* wrap();
      assert.deepInclude(yield* isolatedGitConfig(cwd), ["core.fsmonitor", "false"]);
      assert.deepInclude(yield* isolatedGitConfig(path.join(cwd, "sub")), [
        "diff.ignoreSubmodules",
        "all",
      ]);
      // No hook runs: one the thread cannot write still runs scripts it can.
      assert.deepInclude(yield* isolatedGitConfig(cwd), ["core.hooksPath", "/dev/null"]);
      assert.deepEqual(yield* isolatedGitConfig(path.join(home, "elsewhere")), []);
      assert.include(yield* fs.readFileString(path.join(stateDir, "isolation", "folders")), cwd);
      // Switched off, git runs as without isolation at once.
      yield* settings.updateSettings({ threadIsolation: false });
      assert.deepEqual(yield* isolatedGitConfig(cwd), []);
    }),
  ),
);

it.effect("holds the files a repository's configuration includes from the checkout", () =>
  live(
    Effect.gen(function* () {
      const { wrap, recorded, cwd, home, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        includes: [
          [".git/config", "../.gitconfig-shared"],
          // Included in turn, and not there yet.
          [".git/../.gitconfig-shared", "tools/git/more"],
          ["/etc/gitconfig", "/etc/gitconfig.d/site"],
        ],
      });
      yield* fs.writeFileString(path.join(cwd, ".gitconfig-shared"), "");
      yield* wrap();
      const denied = paths(lastWrap(recorded).denyWrite);
      // The whole top-level entry, so no folder above the file can be swapped.
      assert.includeMembers(denied, [path.join(cwd, ".gitconfig-shared"), path.join(cwd, "tools")]);
      assert.strictEqual(yield* fs.readFileString(path.join(cwd, "tools", "git", "more")), "");
      assert.isFalse(denied.some((entry) => entry.startsWith("/etc") || entry === home));
    }),
  ),
);

it.effect("refuses a thread where Git cannot be hardened, leaving its Git as is", () =>
  live(
    Effect.gen(function* () {
      const old = { enabled: true, tools: [], gitVersion: "git version 2.30.2" };
      const { service, wrap, cwd } = yield* isolation(old);
      assert.include((yield* Effect.flip(wrap())).message, "older than 2.31");
      assert.isUndefined((yield* service.status)?.threads?.["thread-1"]);
      assert.deepEqual(yield* isolatedGitConfig(cwd), []);
      // An older stored "Prefer" (refuseUnisolated: false) refuses it all the same.
      const prefer = yield* isolation({
        ...old,
        settings: { threadIsolationPolicy: { refuseUnisolated: false } },
      });
      assert.include((yield* Effect.flip(prefer.wrap())).message, "older than 2.31");
    }),
  ),
);

it.effect("hardens recorded folders from server start, before any isolated launch", () =>
  live(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped();
      const recorded = path.join(baseDir, "userdata", "isolation");
      yield* fs.makeDirectory(recorded, { recursive: true });
      const folder = path.join(baseDir, "threads-folder");
      yield* fs.writeFileString(path.join(recorded, "folders"), `${folder}\n`);
      const { stateDir } = yield* isolation({ enabled: true, tools: [], baseDir });
      assert.strictEqual(stateDir, path.join(baseDir, "userdata"));
      assert.deepInclude(yield* isolatedGitConfig(folder), ["core.fsmonitor", "false"]);
    }),
  ),
);

it.effect("holds the whole project entry holding the hooks folder, as husky's .husky/_", () =>
  live(
    Effect.gen(function* () {
      const { wrap, recorded, cwd, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        hooks: ".husky/_",
      });
      yield* wrap();
      // Not only .husky/_: its hooks run scripts in .husky, and .husky could be swapped.
      assert.include(paths(lastWrap(recorded).denyWrite), path.join(cwd, ".husky"));
      assert.isTrue(yield* fs.exists(path.join(cwd, ".husky", "_")));
    }),
  ),
);

it.effect("refuses a launch when git cannot say where the hooks are", () =>
  live(
    Effect.gen(function* () {
      const { wrap } = yield* isolation({ enabled: true, tools: [], hooksUnknown: true });
      assert.include((yield* Effect.flip(wrap())).message, "where this repository's hooks are");
    }),
  ),
);

it.effect("keeps Claude's transcripts for this folder in the real Claude folder, no others", () =>
  live(
    Effect.gen(function* () {
      const { claude, recorded, cwd, fs, path, realClaude } = yield* isolation({
        enabled: true,
        tools: [],
      });
      const launch = yield* claude();
      const privateClaude = launch?.env.CLAUDE_CONFIG_DIR ?? "";
      const transcripts = path.join(realClaude, "projects", claudeProjectFolder(cwd));
      assert.strictEqual(
        yield* fs.readLink(path.join(privateClaude, "projects", claudeProjectFolder(cwd))),
        transcripts,
      );
      const filesystem = lastWrap(recorded);
      assert.includeMembers(paths(filesystem.allowWrite), [
        transcripts,
        path.join(realClaude, "tasks", "s1"),
      ]);
      assert.includeMembers(paths(filesystem.denyWrite), [
        path.join(privateClaude, "projects"),
        path.join(privateClaude, "tasks"),
      ]);
      assert.notInclude(paths(filesystem.allowRead), path.join(realClaude, "projects"));
    }),
  ),
);

it.effect("keeps a package thread's transcripts under its package, where Claude starts", () =>
  live(
    Effect.gen(function* () {
      const { claude, recorded, cwd, fs, path, realClaude } = yield* isolation({
        enabled: true,
        tools: [],
      });
      const pkg = path.join(cwd, "packages", "app");
      yield* fs.makeDirectory(pkg, { recursive: true });
      const launch = yield* claude({ cwd: pkg, root: cwd });
      const privateClaude = launch?.env.CLAUDE_CONFIG_DIR ?? "";
      const transcripts = path.join(realClaude, "projects", claudeProjectFolder(pkg));
      assert.strictEqual(
        yield* fs.readLink(path.join(privateClaude, "projects", claudeProjectFolder(pkg))),
        transcripts,
      );
      const filesystem = lastWrap(recorded);
      assert.include(paths(filesystem.allowWrite), cwd);
      assert.include(paths(filesystem.allowWrite), transcripts);
    }),
  ),
);

it.effect("refuses a package thread whose folder is outside its worktree", () =>
  live(
    Effect.gen(function* () {
      const { claude, cwd, fs, path } = yield* isolation({ enabled: true, tools: [] });
      const outside = path.join(path.dirname(cwd), "elsewhere");
      yield* fs.makeDirectory(outside, { recursive: true });
      const phases: Array<string | undefined> = [];
      const error = yield* claude({ cwd: outside, root: cwd }).pipe(
        recordStartup(phases),
        Effect.flip,
      );
      assert.deepEqual(phases, ["sandbox", undefined]);
      assert.include(String(error.detail), "inside its worktree");
    }),
  ),
);

it.effect("brings the owner's whole Claude configuration and this folder's MCP servers", () =>
  live(
    Effect.gen(function* () {
      const { claude, recorded, cwd, home, fs, path, realClaude } = yield* isolation({
        enabled: true,
        tools: [],
      });
      const dotfiles = path.join(home, "dotfiles");
      yield* fs.makeDirectory(path.join(dotfiles, "my-skill"), { recursive: true });
      yield* fs.writeFileString(path.join(dotfiles, "settings.json"), '{"model":"opus"}');
      yield* fs.symlink(
        path.join(dotfiles, "settings.json"),
        path.join(realClaude, "settings.json"),
      );
      yield* fs.makeDirectory(path.join(realClaude, "skills"));
      yield* fs.symlink(
        path.join(dotfiles, "my-skill"),
        path.join(realClaude, "skills", "my-skill"),
      );
      yield* fs.makeDirectory(path.join(realClaude, "plugins"));
      yield* fs.writeFileString(path.join(realClaude, "history.jsonl"), "{}\n");
      yield* fs.writeFileString(
        path.join(home, ".claude.json"),
        JSON.stringify({
          mcpServers: { user: { command: "u" } },
          projects: {
            [cwd]: { mcpServers: { local: { command: "l" } }, enabledMcpjsonServers: ["p"] },
            [path.join(home, "other")]: { mcpServers: { secret: { command: "s" } } },
          },
          oauthAccount: { emailAddress: "ada@example.com" },
        }),
      );
      const privateClaude = (yield* claude())?.env.CLAUDE_CONFIG_DIR ?? "";
      const names = yield* fs.readDirectory(privateClaude);
      assert.includeMembers(names, ["settings.json", "skills", "plugins", ".claude.json"]);
      assert.notInclude(names, "history.jsonl");
      assert.strictEqual(
        yield* fs.readLink(path.join(privateClaude, "settings.json")),
        path.join(dotfiles, "settings.json"),
      );
      assert.includeMembers(paths(lastWrap(recorded).allowRead), [
        path.join(dotfiles, "settings.json"),
        path.join(dotfiles, "my-skill"),
        path.join(realClaude, "plugins"),
      ]);
      const state = JSON.parse(yield* fs.readFileString(path.join(privateClaude, ".claude.json")));
      assert.deepEqual(state.mcpServers, { user: { command: "u" } });
      assert.deepEqual(Object.keys(state.projects), [cwd]);
      assert.deepEqual(state.projects[cwd].enabledMcpjsonServers, ["p"]);
      assert.isUndefined(state.oauthAccount);
    }),
  ),
);

it.effect("follows sign-in that Claude's settings.json sets, and the scripts it names", () =>
  live(
    Effect.gen(function* () {
      const { claude, recorded, home, fs, path, realClaude } = yield* isolation({
        enabled: true,
        tools: [],
      });
      yield* fs.makeDirectory(path.join(home, "bin"));
      yield* fs.writeFileString(path.join(home, "bin", "key.sh"), "", { mode: 0o755 });
      yield* fs.writeFileString(
        path.join(realClaude, "settings.json"),
        JSON.stringify({
          env: { CLAUDE_CODE_USE_BEDROCK: "1", AWS_REGION: "eu-west-1" },
          apiKeyHelper: "~/bin/key.sh --profile work",
        }),
      );
      yield* fs.makeDirectory(path.join(home, ".aws", "sso", "cache"), { recursive: true });
      const launch = yield* claude();
      assert.include(paths(lastWrap(recorded).allowRead), path.join(home, "bin", "key.sh"));
      // The AWS SDK looks under HOME: the owner's ~/.aws is there, read-only.
      assert.strictEqual(
        yield* fs.readLink(path.join(launch?.env.HOME ?? "", ".aws")),
        path.join(home, ".aws"),
      );
      assert.include(paths(lastWrap(recorded).allowRead), path.join(home, ".aws"));
      assert.notInclude(paths(lastWrap(recorded).allowWrite), path.join(home, ".aws"));
    }),
  ),
);

it.effect(
  "makes the gcloud link only in the private HOME, never through a link the thread made",
  () =>
    live(
      Effect.gen(function* () {
        const { claude, bin, home, fs, path } = yield* isolation({ enabled: true, tools: [] });
        yield* fs.makeDirectory(path.join(home, ".config", "gcloud"), { recursive: true });
        const elsewhere = path.join(home, "elsewhere");
        yield* fs.makeDirectory(elsewhere);
        const env = { PATH: bin, CLAUDE_CODE_USE_VERTEX: "1" };
        const privateHome = (yield* claude({ env }))?.env.HOME ?? "";
        yield* fs.remove(path.join(privateHome, ".config"), { recursive: true });
        yield* fs.symlink(elsewhere, path.join(privateHome, ".config"));
        yield* claude({ env });
        assert.deepEqual(yield* fs.readDirectory(elsewhere), []);
        assert.strictEqual(
          yield* fs.readLink(path.join(privateHome, ".config", "gcloud")),
          path.join(home, ".config", "gcloud"),
        );
      }),
    ),
);

it.effect("gives Vertex on Windows its gcloud sign-in from the owner's %APPDATA%", () =>
  live(
    Effect.gen(function* () {
      const { claude, recorded, bin, home, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
      });
      const appData = path.join(home, "AppData", "Roaming");
      yield* fs.makeDirectory(path.join(appData, "gcloud"), { recursive: true });
      const claudeExe = path.join(home, ".local", "bin", "claude.exe");
      yield* fs.makeDirectory(path.dirname(claudeExe), { recursive: true });
      yield* fs.writeFileString(claudeExe, "");
      const env = { PATH: bin, CLAUDE_CODE_USE_VERTEX: "1", APPDATA: appData };
      const launch = yield* claude({ command: claudeExe, env });
      const privateAppData = srtWinParts(launch!.args).env.APPDATA!;
      assert.strictEqual(
        yield* fs.readLink(path.join(privateAppData, "gcloud")),
        path.join(appData, "gcloud"),
      );
      assert.include(recorded.grants.at(-1)!.read, path.join(appData, "gcloud"));
    }),
  ),
);

it.effect("lets the thread run the tools on the server's PATH, read-only", () =>
  live(
    Effect.gen(function* () {
      const { wrap, recorded, bin, tools } = yield* isolation({
        enabled: true,
        tools: ["npm", "pnpm"],
      });
      yield* wrap();
      const filesystem = lastWrap(recorded);
      assert.includeMembers(paths(filesystem.allowRead), [bin, tools]);
      assert.notInclude(paths(filesystem.allowWrite), tools);
    }),
  ),
);

it.effect("probes from server start while the setting is on, before any client asks", () =>
  live(
    Effect.gen(function* () {
      const { service } = yield* isolation({ enabled: true, tools: [] });
      const probed = yield* Deferred.make<string | null | undefined>();
      yield* warm.pipe(
        Effect.provideService(ThreadIsolation, {
          ...service,
          status: Effect.tap(service.status, (status) => Deferred.succeed(probed, status?.backend)),
        }),
      );
      assert.strictEqual(yield* Deferred.await(probed), "srt");
    }),
  ),
);

it.effect("recovers interrupted Windows grants from startup without blocking the status", () =>
  live(
    Effect.gen(function* () {
      let recovering!: () => void;
      let recovered!: () => void;
      const started = new Promise<void>((resolve) => (recovering = resolve));
      const answer = new Promise<void>((resolve) => (recovered = resolve));
      let probing!: () => void;
      let answered!: () => void;
      const probeStarted = new Promise<void>((resolve) => (probing = resolve));
      const { service } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
        recovery: { started: recovering, answer },
        waits: {
          text: "wfp verify",
          started: probing,
          answer: new Promise<void>((resolve) => (answered = resolve)),
        },
      });
      yield* warm.pipe(Effect.provideService(ThreadIsolation, service));
      // Also when the first probe outlasts what clients wait for it.
      yield* Effect.promise(() => probeStarted);
      yield* TestClock.adjust("2 seconds");
      answered();
      try {
        yield* Effect.promise(() => started);
        assert.strictEqual((yield* service.status)?.backend, "srt");
      } finally {
        recovered();
      }
    }),
  ),
);

it.effect("shows the last probe's answer while the next one runs, then tells clients", () =>
  live(
    Effect.gen(function* () {
      let finishProbe = () => {};
      const holdRestart = new Promise<void>((resolve) => (finishProbe = resolve));
      const { service, recorded } = yield* isolation({
        enabled: true,
        srtRuns: { ok: false },
        holdRestart,
        tools: [],
      });
      assert.strictEqual((yield* service.status)?.backend, null);
      const changes = yield* service.subscribeChanges;
      const changed = yield* Stream.runHead(changes).pipe(Effect.forkChild);
      // A failure stands for a while: clients that reconnect must not each start a probe.
      assert.strictEqual((yield* service.status)?.backend, null);
      yield* turns;
      assert.strictEqual(recorded.initialized.length, 1);
      yield* TestClock.adjust("6 minutes");
      // The second probe is held: a client's snapshot waiting for it would never be sent.
      assert.strictEqual((yield* service.status)?.backend, null);
      yield* Effect.promise(() => recorded.restarting);
      assert.strictEqual((yield* service.status)?.backend, null);
      assert.strictEqual(recorded.initialized.length, 2);
      finishProbe();
      yield* Fiber.join(changed);
      assert.strictEqual((yield* service.status)?.backend, "srt");
    }),
  ),
);

it.effect("holds neither clients nor threads with the sandbox off for a slow first probe", () =>
  live(
    Effect.gen(function* () {
      let probing!: () => void;
      let answered!: () => void;
      const started = new Promise<void>((resolve) => (probing = resolve));
      const answer = new Promise<void>((resolve) => (answered = resolve));
      const { service, recorded } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
        waits: { text: "wfp verify", started: probing, answer },
        settings: { threadIsolationOverrides: byThread({ "thread-1": { disabled: true } }) },
      });
      const changes = yield* service.subscribeChanges;
      const changed = yield* Stream.runHead(changes).pipe(Effect.forkChild);
      const first = yield* service.status.pipe(Effect.forkChild);
      yield* Effect.promise(() => started);
      yield* service.check({ driver: codex, thread: "thread-1", key: "codex-0", session: "s" });
      yield* TestClock.adjust("2 seconds");
      const status = yield* Fiber.join(first);
      assert.strictEqual(status?.backend, null);
      assert.include(status?.detail, "still checking");
      // A launch stopped meanwhile leaves the probe the others wait for running.
      const launch = yield* service
        .check({ driver: codex, thread: "thread-2", key: "codex-1", session: "s-2" })
        .pipe(Effect.forkChild({ startImmediately: true }));
      yield* Fiber.interrupt(launch);
      answered();
      // The answer reaches clients by itself, from the one probe.
      yield* Fiber.join(changed);
      assert.strictEqual((yield* service.status)?.backend, "srt");
      assert.strictEqual(recorded.commands.filter((line) => line[1] === "wfp").length, 1);
    }),
  ),
);

it.effect.each(["launch", "setUp", "remove"] as const)(
  "keeps the probe of an interrupted %s running, and starts no srt beside it",
  (request) =>
    live(
      Effect.gen(function* () {
        let probing!: () => void;
        let answered!: () => void;
        const started = new Promise<void>((resolve) => (probing = resolve));
        const answer = new Promise<void>((resolve) => (answered = resolve));
        let probes = 0;
        const { service, recorded } = yield* isolation({
          enabled: true,
          tools: [],
          platform: "win32",
          srtWin: {
            get ready() {
              probes += 1;
              return true;
            },
            // Set up again right after it is removed, so that probe starts srt too.
            set ready(_) {},
          },
          waits: { text: "wfp verify", started: probing, answer },
        });
        const launch = (thread: string) =>
          service.check({ driver: codex, thread, key: thread, session: thread });
        const first = yield* Effect.forkChild(
          request === "launch" ? launch("thread-1") : service[request],
        );
        yield* Effect.promise(() => started);
        const second = yield* Effect.forkChild(launch("thread-2"));
        yield* Fiber.interrupt(first);
        yield* turns;
        assert.deepEqual(recorded.initialized, []);
        answered();
        yield* Fiber.join(second);
        assert.strictEqual(recorded.initialized.length, 1);
        if (request === "launch") assert.strictEqual(probes, 1);
      }),
    ),
);

it.effect("falls back to Docker when srt cannot start, and the next launch runs no checks", () =>
  live(
    Effect.gen(function* () {
      const { service, wrap, bin, tools, path, recorded } = yield* isolation({
        enabled: true,
        srtRuns: { ok: false },
        tools: ["docker", "socat"],
      });
      const status = yield* service.status;
      assert.strictEqual(status?.backend, "docker");
      assert.strictEqual(status?.detail, "srt cannot start a sandbox on this machine");
      const launch = yield* wrap();
      assert.strictEqual(launch?.command, path.join(bin, "docker"));
      assert.strictEqual(launch?.backend, "docker");
      assert.deepEqual(launch?.args.slice(-2), [path.join(tools, "codex"), "app-server"]);
      recorded.commands.length = 0;
      yield* wrap({ key: "session-2" });
      yield* service.check({
        driver: codex,
        thread: "thread-1",
        key: "codex-0",
        session: "session-1",
      });
      // Only git, asked where the hooks are now and which files its configuration includes
      // (about 3 ms each), so a change is held at once.
      assert.deepEqual(
        recorded.commands.map((command) => command.slice(0, 2)),
        [
          ["git", "rev-parse"],
          ["git", "config"],
        ],
      );
    }),
  ),
);

it.effect("removes only this server's containers left by an earlier run", () =>
  live(
    Effect.gen(function* () {
      const { service, recorded, stateDir, fs, path } = yield* isolation({
        enabled: true,
        tools: ["docker", "socat"],
      });
      yield* fs.makeDirectory(path.join(stateDir, "isolation", "old"), { recursive: true });
      yield* service.status;
      yield* Effect.yieldNow;
      const sweep = recorded.commands.find((command) => command.join(" ").includes("ps -aq"));
      assert.match(sweep?.[2] ?? "", /--filter label=t3code-isolation=[0-9a-f]{16} /);
      assert.isFalse(yield* fs.exists(path.join(stateDir, "isolation", "old")));
    }),
  ),
);

it.effect(
  "refuses Docker on a folder without Git, and Codex's own providers, with the reason",
  () =>
    live(
      Effect.gen(function* () {
        const plain = yield* isolation({
          enabled: true,
          srt: false,
          tools: ["docker", "socat"],
          git: "none",
        });
        assert.include(
          (yield* Effect.flip(plain.wrap())).message,
          "Docker isolation needs the thread's folder to be a Git repository",
        );
        // The folder of a thread refused keeps the server's own git as is.
        assert.deepEqual(yield* isolatedGitConfig(plain.cwd), []);
        const custom = yield* isolation({ enabled: true, tools: [] });
        yield* custom.fs.writeFileString(
          custom.path.join(custom.realCodex, "config.toml"),
          '[model_providers.azure]\nbase_url = "https://x"\n',
        );
        assert.include(
          (yield* Effect.flip(custom.wrap())).message,
          "Codex's custom model providers",
        );
      }),
    ),
);

it.effect("keeps the Docker proxy socket within the Unix socket path limit", () =>
  live(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = path.join(yield* fs.makeTempDirectoryScoped(), "a".repeat(90));
      const { wrap } = yield* isolation({
        enabled: true,
        srt: false,
        tools: ["docker", "socat"],
        baseDir,
      });
      const launch = yield* wrap();
      const socket = launch?.args.find((arg) =>
        arg.endsWith("dst=/run/t3code-proxy.sock,readonly"),
      );
      const source = /src=([^,]+)/.exec(socket ?? "")![1]!;
      assert.isAtMost(Buffer.byteLength(source), 107);
      assert.isTrue(yield* fs.exists(source));
      // A fresh, private name: no other user can claim it beforehand.
      assert.match(path.basename(path.dirname(source)), /^t3code-isolation-\w{6,}$/);
      assert.notMatch(path.basename(path.dirname(source)), /^t3code-isolation-[0-9a-f]{16}$/);
      assert.strictEqual((yield* fs.stat(path.dirname(source))).mode & 0o777, 0o700);
    }),
  ),
);

it.effect("reads the owner's own large files whole: Claude's state and Codex's config", () =>
  live(
    Effect.gen(function* () {
      const { claude, wrap, home, fs, path, realCodex } = yield* isolation({
        enabled: true,
        tools: [],
      });
      const padding = "x".repeat(2 * 1024 * 1024);
      yield* fs.writeFileString(
        path.join(home, ".claude.json"),
        JSON.stringify({ mcpServers: { user: { command: "u" } }, padding }),
      );
      const privateClaude = (yield* claude())?.env.CLAUDE_CONFIG_DIR ?? "";
      const state = JSON.parse(yield* fs.readFileString(path.join(privateClaude, ".claude.json")));
      assert.deepEqual(state.mcpServers, { user: { command: "u" } });
      yield* fs.writeFileString(
        path.join(realCodex, "config.toml"),
        `# ${padding}\n[model_providers.azure]\nbase_url = "https://x"\n`,
      );
      // Found past the first megabyte: the thread is refused.
      assert.include((yield* Effect.flip(wrap())).message, "Codex's custom model providers");
    }),
  ),
);

it.effect("leaves time limits to the process runner, and says when a command ran out of time", () =>
  live(
    Effect.gen(function* () {
      const hooks = yield* isolation({ enabled: true, tools: [], timesOut: ["rev-parse"] });
      assert.include((yield* Effect.flip(hooks.wrap())).message, "git did not answer in time");
      assert.isTrue(hooks.recorded.timeouts.every((timeout) => timeout === undefined));
      const docker = yield* isolation({
        enabled: true,
        srt: false,
        tools: ["docker", "socat"],
        timesOut: ["info"],
      });
      assert.include((yield* docker.service.status)?.detail, "Docker did not answer in time");
      assert.include((yield* Effect.flip(docker.wrap())).message, "Docker did not answer in time");
    }),
  ),
);

it.effect("registers an account only once its folder is made, so a failed first use heals", () =>
  live(
    Effect.gen(function* () {
      const { wrap, service, stateDir, fs, path } = yield* isolation({ enabled: true, tools: [] });
      yield* service.status;
      const credentials = path.join(stateDir, "isolation", "credentials");
      yield* fs.writeFileString(credentials, "in the way");
      yield* Effect.flip(wrap({ key: "session-1" }));
      yield* fs.remove(credentials);
      const privateCodex = (yield* wrap({ key: "session-2" }))?.env.CODEX_HOME ?? "";
      assert.strictEqual(
        yield* fs.readFileString(path.join(privateCodex, "auth.json")),
        givenSignIn("real"),
      );
    }),
  ),
);

it.effect("starts a session again when the thread left files where its folders go", () =>
  live(
    Effect.gen(function* () {
      const { claude, bin, home, fs, path } = yield* isolation({ enabled: true, tools: [] });
      yield* fs.makeDirectory(path.join(home, ".config", "gcloud"), { recursive: true });
      const env = { PATH: bin, CLAUDE_CODE_USE_VERTEX: "1" };
      const first = yield* claude({ env });
      const privateHome = first?.env.HOME ?? "";
      const privateClaude = first?.env.CLAUDE_CONFIG_DIR ?? "";
      yield* fs.remove(path.join(privateHome, ".config"), { recursive: true });
      yield* fs.writeFileString(path.join(privateHome, ".config"), "a file");
      yield* fs.remove(privateClaude, { recursive: true });
      yield* fs.writeFileString(privateClaude, "a file");
      yield* claude({ env });
      assert.strictEqual(
        yield* fs.readLink(path.join(privateHome, ".config", "gcloud")),
        path.join(home, ".config", "gcloud"),
      );
      assert.strictEqual((yield* fs.stat(privateClaude)).type, "Directory");
    }),
  ),
);

it.effect("replaces the shared sign-in in place, so a live session never finds it missing", () =>
  live(
    Effect.gen(function* () {
      const { wrap, recorded, fs, path, realCodex } = yield* isolation({
        enabled: true,
        tools: [],
      });
      const first = (yield* wrap({ key: "session-1" }))?.env.CODEX_HOME ?? "";
      const shared = yield* fs.readLink(path.join(first, "auth.json"));
      yield* fs.writeFileString(path.join(realCodex, "auth.json"), codexSignIn("host-new"));
      recorded.removed.length = 0;
      yield* wrap({ key: "session-2" });
      assert.strictEqual(yield* fs.readFileString(shared), givenSignIn("host-new"));
      // Written beside it and renamed over it: never removed first.
      assert.notInclude(recorded.removed, shared);
    }),
  ),
);

/** A Windows machine prepared for the sandbox, as earlier tooling wrote its file. */
const preparedWindows = (fs: FileSystem.FileSystem, path: Path.Path, stateDir: string) =>
  Effect.gen(function* () {
    // T3 home, which T3CODE_HOME may put outside the home folder; its userdata is the state.
    const folder = path.dirname(stateDir);
    const home = folder;
    const preparation = {
      python: path.join(home, "Python", "python.exe"),
      bridge: path.join(home, "sandbox", "bridge.py"),
      state: path.join(home, "sandbox-state"),
    };
    const configPath = path.join(folder, "guild-sandbox.json");
    yield* fs.writeFileString(configPath, JSON.stringify(preparation));
    return { ...preparation, configPath };
  });

it.effect("launches a thread on Windows exactly as T3 Code's per-provider switch did", () =>
  live(
    Effect.gen(function* () {
      const { service, wrap, claude, recorded, bin, cwd, stateDir, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
      });
      const prepared = yield* preparedWindows(fs, path, stateDir);
      const status = yield* service.status;
      assert.strictEqual(status?.backend, "srt");
      assert.strictEqual(status?.detail, "");
      const env = { PATH: bin, OPENAI_API_KEY: "o", GITHUB_TOKEN: "g", T3CODE_DEV_AUTH_TOKEN: "s" };
      // What the per-provider switch built before isolation, argument for argument.
      const expected = (provider: "codex" | "claude", command: string, args: Array<string>) => ({
        backend: "windows" as const,
        command: prepared.python,
        args: [
          "-I",
          "-B",
          prepared.bridge,
          "--config",
          prepared.configPath,
          "--provider",
          provider,
          "--workspace",
          cwd,
          "--thread",
          "thread-1",
          "--binary",
          command,
          "--",
          ...args,
        ],
        env,
        stopPath: path.join(
          prepared.state,
          "t3",
          NodeCrypto.createHash("sha256").update(`${provider}:thread-1`).digest("hex").slice(0, 24),
          "stop",
        ),
      });
      assert.deepEqual(yield* wrap({ env }), expected("codex", "codex", ["app-server"]));
      assert.deepEqual(yield* claude({ env }), expected("claude", "claude", []));
      // The bridge takes a single folder, so it refuses a package start it would run at the root.
      const inPackage = yield* claude({
        env,
        cwd: path.join(cwd, "packages", "app"),
        root: cwd,
      }).pipe(Effect.flip);
      assert.include(inPackage.message, "cannot start a thread in a package of its worktree");
      // Title and commit-message runs ran outside it, and still do.
      assert.isUndefined(yield* wrap({ key: "codex-text:1", thread: undefined }));
      // Nothing of srt, Docker or the private state is used; git is only asked its version.
      assert.deepEqual(recorded.initialized, []);
      assert.deepEqual(recorded.commands, [["git", "--version"]]);
      // Its changes return to the project, so the server's git there runs no hooks.
      assert.deepInclude(yield* isolatedGitConfig(cwd), ["core.hooksPath", "/dev/null"]);
    }),
  ),
);

it.effect("starts a thread on the Windows bridge again once its hosts are edited", () =>
  live(
    Effect.gen(function* () {
      const { service, wrap, settings, stateDir, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
      });
      yield* preparedWindows(fs, path, stateDir);
      yield* wrap();
      assert.isFalse(yield* service.outgrown!("thread-1"));
      yield* settings.updateSettings({ threadIsolationPolicy: { hosts: ["example.com:443"] } });
      assert.isTrue(yield* service.outgrown!("thread-1"));
      assert.isFalse(yield* service.outgrown!("thread-2"));
      yield* service.release("session-1");
      assert.isFalse(yield* service.outgrown!("thread-1"));
      // The bridge cannot apply them, which only a start says.
      assert.include((yield* Effect.flip(wrap())).message, "allowed hosts");
    }),
  ),
);

it.effect("refuses threads on Windows until srt is set up, and says how", () =>
  live(
    Effect.gen(function* () {
      const { service, wrap, claude } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
      });
      const status = yield* service.status;
      assert.strictEqual(status?.backend, null);
      assert.include(status?.detail, WINDOWS_NOT_SET_UP);
      assert.isTrue(status?.canSetUp);
      yield* service.check({
        driver: codex,
        thread: "thread-1",
        key: "codex-0",
        session: "session-1",
      });
      assert.include((yield* Effect.flip(wrap())).message, WINDOWS_NOT_SET_UP);
      assert.include((yield* Effect.flip(claude())).message, WINDOWS_NOT_SET_UP);
    }),
  ),
);

/**
 * A launch's command after its Node: the relay, srt-win and its flags, and the variables and
 * argv in the launcher's spec.
 */
const srtWinParts = (all: ReadonlyArray<string>) => {
  const relay = all.indexOf("relay");
  const program = all[relay + 1];
  const args = all.slice(relay + 2);
  const separator = args.indexOf("--");
  const flags = args.slice(0, separator);
  const denyWrite = flags.flatMap((flag, index) =>
    flag === "--deny-write" ? [flags[index + 1]!] : [],
  );
  const [node, launcher, specPath] = args.slice(separator + 1);
  const spec = JSON.parse(NodeFS.readFileSync(specPath!, "utf8")) as {
    readonly env: Record<string, string>;
    readonly argv: ReadonlyArray<string>;
  };
  return {
    relay: all.slice(0, relay),
    program,
    flags,
    denyWrite,
    node,
    launcher: launcher!,
    env: spec.env,
    argv: spec.argv,
  };
};

it.effect("runs Claude and Codex on Windows under srt-win, with no shell between", () =>
  live(
    Effect.gen(function* () {
      const hostFs = yield* FileSystem.FileSystem;
      const hostPath = yield* Path.Path;
      const userProfile = yield* hostFs.realPath(yield* hostFs.makeTempDirectoryScoped());
      const packageStore = hostPath.join(userProfile, "pnpm");
      const toolBin = hostPath.join(userProfile, "tools");
      yield* hostFs.makeDirectory(hostPath.join(packageStore, "store"), { recursive: true });
      yield* hostFs.makeDirectory(toolBin);
      yield* hostFs.writeFileString(hostPath.join(toolBin, "helper.CMD"), "");
      let revoked = 0;
      let everyRevoked = () => {};
      const allRevoked = new Promise<void>((resolve) => (everyRevoked = resolve));
      const harness = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
        environment: { PATH: `${packageStore};${toolBin}`, USERPROFILE: userProfile },
        streamsSettings: true,
        onCommand: (line) => {
          if (line.includes("revoke") && ++revoked === 4) everyRevoked();
        },
        includes: [[".git/config", "../shared-config"]],
      });
      const { service, claude, wrap, recorded, home, cwd, bin, fs, path, srtWinProgram } = harness;
      const status = yield* service.status;
      assert.strictEqual(status?.backend, "srt");
      assert.isUndefined(status?.canSetUp);
      // srt-win reaches only its fence's ports, where the server's own proxy listens.
      assert.isAtLeast(harness.proxyPort(), 60080);
      assert.isAtMost(harness.proxyPort(), 60089);
      assert.deepEqual(recorded.initialized[0]!.windows, { srtWin: { path: srtWinProgram } });

      const claudeExe = path.join(home, ".local", "bin", "claude.exe");
      yield* fs.makeDirectory(path.dirname(claudeExe), { recursive: true });
      yield* fs.writeFileString(claudeExe, "");
      const args = ["--append-system-prompt", 'say "hi" & echo %PATH% ^| more'];
      const launch = yield* claude({ command: claudeExe, args });
      assert.strictEqual(launch?.backend, "srt");
      const parts = srtWinParts(launch!.args);
      // The relay runs srt-win, with the launcher's own Node and file.
      assert.deepEqual([launch?.command, ...parts.relay], [parts.node, parts.launcher]);
      assert.strictEqual(parts.program, srtWinProgram);
      // The program and its arguments, exactly; cmd never parses them.
      assert.deepEqual(parts.argv, [claudeExe, ...args]);
      assert.strictEqual(parts.env.USERPROFILE, parts.env.HOME);
      assert.strictEqual(parts.env.CLAUDE_CONFIG_DIR, path.join(parts.env.HOME!, ".claude"));
      assert.strictEqual(parts.env.TEMP, path.join(path.dirname(parts.env.HOME!), "tmp"));
      assert.strictEqual(parts.env.APPDATA, path.join(parts.env.HOME!, "AppData", "Roaming"));
      const proxyId = /^http:\/\/([^:@]+):x@127\.0\.0\.1:(\d+)$/.exec(parts.env.HTTP_PROXY!);
      assert.strictEqual(Number(proxyId?.[2]), harness.proxyPort());
      assert.match(
        yield* exchange(
          harness.proxyPort(),
          `CONNECT github.com:443 HTTP/1.1\r\nHost: github.com:443\r\n\r\n`,
        ),
        /^HTTP\/1\.1 407[^]*Proxy-Authenticate: Basic/,
      );
      assert.isUndefined(parts.env.OLLAMA_HOST);
      assert.isUndefined(parts.env.LM_STUDIO_BASE_URL);
      assert.strictEqual(parts.env.PATH, bin);
      // No variable's value is on srt-win's command line, which other processes can read.
      assert.isFalse(launch!.args.some((arg) => arg.includes(proxyId![1]!)));
      assert.strictEqual(parts.node, "C:\\Program Files\\nodejs\\node.exe");
      assert.strictEqual(NodeFS.readFileSync(parts.launcher, "utf8"), SRT_WIN_LAUNCHER);
      const launcherFileId = NodeFS.statSync(parts.launcher, { bigint: true }).ino;
      // What git reads or runs stays read-only, each by its own entry: srt-win would refuse a
      // file that was replaced, as git's are, and for a folder rewrite its parent's every file.
      assert.deepEqual(parts.denyWrite, []);
      assert.includeMembers(
        recorded.commands.filter((line) => line.includes("/deny")).map((line) => line[1]),
        [path.join(cwd, "shared-config"), path.join(cwd, ".git", "hooks")],
      );
      assert.strictEqual(yield* fs.readFileString(path.join(cwd, "shared-config")), "");
      // The folders it writes, and of what it reads only what Windows does not let it already.
      const grant = recorded.grants.at(-1)!;
      assert.includeMembers(grant.write, [cwd, parts.env.HOME!, parts.env.TEMP!]);
      // One inside another has its access already, and keeps the entry that holds it in place.
      assert.notInclude(grant.write, path.join(cwd, ".git"));
      assert.include(grant.read, path.dirname(claudeExe));
      assert.include(grant.read, parts.launcher);
      assert.notInclude(grant.read, bin);
      assert.include(grant.read, toolBin);
      assert.notInclude(grant.read, packageStore);

      // An npm shim's script starts with Node directly.
      const shim = path.join(bin, "codex.cmd");
      const script = path.join(bin, "node_modules", "@openai", "codex", "bin", "codex.js");
      yield* fs.makeDirectory(path.dirname(script), { recursive: true });
      yield* fs.writeFileString(script, "");
      yield* fs.writeFileString(path.join(bin, "node.exe"), "");
      yield* fs.writeFileString(
        shim,
        '@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n) ELSE (\r\n  SET "_prog=node"\r\n  SET PATHEXT=%PATHEXT:;.JS;=;%\r\n)\r\n\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
      );
      const ownerLocks = path.join(home, ".codex", "thread-writer-locks");
      yield* fs.makeDirectory(ownerLocks, { recursive: true });
      const guardName = ".codex-provisioning-a1b2.guard";
      const hostGuard = path.join(home, ".codex", guardName);
      yield* fs.writeFileString(hostGuard, "host provisioning is active");
      const codex = yield* wrap({ command: shim, key: "session-2", thread: "thread-beside" });
      // srt-win refuses a grant on a file replaced while an earlier grant of it is held.
      assert.isTrue(yield* service.validatePreparedWorkspace!("session-2", cwd));
      assert.isFalse(yield* service.validatePreparedWorkspace!("session-2", bin));
      assert.isFalse(yield* service.validatePreparedWorkspace!("unknown-session", cwd));
      const secondLauncher = srtWinParts(codex!.args).launcher;
      assert.strictEqual(secondLauncher, parts.launcher);
      assert.strictEqual(NodeFS.statSync(secondLauncher, { bigint: true }).ino, launcherFileId);
      // Windows lets no ordinary user link a file: the sign-in and settings are copies.
      const codexParts = srtWinParts(codex!.args);
      assert.strictEqual(codexParts.launcher, parts.launcher);
      assert.strictEqual(
        NodeFS.statSync(codexParts.launcher, { bigint: true }).ino,
        launcherFileId,
      );
      const codexHome = codexParts.env.CODEX_HOME!;
      assert.notInclude(recorded.grants.at(-1)!.read, path.join(home, ".codex", "config.toml"));
      assert.strictEqual(
        yield* fs.readFileString(path.join(codexHome, "config.toml")),
        'model = "x"\n',
      );
      assert.isFalse(yield* fs.exists(path.join(codexHome, "thread-writer-locks")));
      assert.notInclude(recorded.grants.at(-1)!.read, ownerLocks);
      assert.isFalse(yield* fs.exists(path.join(codexHome, guardName)));
      assert.notInclude(recorded.grants.at(-1)!.read, hostGuard);
      assert.notInclude(recorded.grants.at(-1)!.read, path.join(home, ".codex", "config.toml"));
      assert.strictEqual(
        yield* fs.readFileString(path.join(codexHome, "config.toml")),
        'model = "x"\n',
      );
      for (const name of ["auth.json", "config.toml"]) {
        assert.isTrue(
          (yield* Effect.exit(fs.readLink(path.join(codexHome, name))))._tag === "Failure",
        );
      }
      assert.strictEqual(
        yield* fs.readFileString(path.join(codexHome, "auth.json")),
        givenSignIn("real"),
      );
      assert.deepEqual(srtWinParts(codex!.args).argv, [
        path.join(bin, "node.exe"),
        "--preserve-symlinks",
        "--preserve-symlinks-main",
        script,
        "app-server",
      ]);
      // Any other script would be parsed by cmd: the thread is refused.
      const other = path.join(bin, "tool.cmd");
      yield* fs.writeFileString(other, "@echo off\r\nnode tool.js %*\r\n");
      assert.include(
        (yield* Effect.flip(wrap({ command: other, key: "session-3" }))).message,
        "Windows command script",
      );

      // Each key's grants have their own holder. Released, a thread's grants wait for its next
      // session, whose grant then revokes only those.
      assert.strictEqual(recorded.holders.length, 2);
      yield* service.release("session-1");
      assert.isUndefined(recorded.commands.find((line) => line.includes("revoke")));
      assert.deepEqual(
        recorded.holders.map((holder) => holder.released),
        [false, false],
      );
      yield* wrap({ command: shim, key: "session-4" });
      // The other thread, live, still works in the project by the first one's grants: only what
      // Claude alone read is taken back.
      const revokes = () => recorded.commands.filter((line) => line.includes("revoke"));
      const takenBack = () =>
        recorded.commands.filter((line) => line[2] === "/remove:g").map((line) => line[1]);
      assert.deepEqual(revokes(), []);
      assert.include(takenBack(), path.dirname(claudeExe));
      assert.notInclude(takenBack(), cwd);

      // The same provider's next session takes the last one's holder over: no new holder, no
      // revoke, and a grant of only its own new folders, never the project's again.
      const grantsBefore = recorded.grants.length;
      yield* service.release("session-4");
      yield* wrap({ command: shim, key: "session-5" });
      assert.strictEqual(recorded.holders.length, 3);
      assert.deepEqual(revokes(), []);
      for (const grant of recorded.grants.slice(grantsBefore)) {
        assert.notInclude(grant.write, cwd);
      }
      // A folder made again at the same path is another folder, which srt-win refuses while a
      // holder has the old one: it gets an entry without srt-win.
      const extra = path.join(home, "extra-share");
      yield* fs.makeDirectory(extra, { recursive: true });
      yield* harness.settings.updateSettings({
        threadIsolationOverrides: byThread({ "thread-1": { readableFolders: [extra] } }),
      });
      // Given to the session that runs, which its next one takes over.
      yield* settles(() => recorded.grants.some((grant) => grant.read.includes(extra)));
      yield* service.release("session-5");
      yield* wrap({ command: shim, key: "session-5b" });
      assert.notInclude(recorded.grants.at(-1)!.read, extra);
      yield* service.release("session-5b");
      // Made beside the old one, then moved in: another file ID, whatever the file system reuses.
      yield* fs.makeDirectory(`${extra}-new`);
      yield* fs.remove(extra, { recursive: true });
      yield* fs.rename(`${extra}-new`, extra);
      yield* wrap({ command: shim, key: "session-5c" });
      assert.deepEqual(
        recorded.commands.filter((line) => line[2] === "/grant:r").map((line) => line.slice(1)),
        [[extra, "/grant:r", "*S-1-5-21-1-2-3-1001:(OI)(CI)(RX)", "/Q"]],
      );
      assert.strictEqual(recorded.holders.length, 3);
      assert.deepEqual(revokes(), []);
      yield* service.release("session-5c");
      // Dropped by the settings, it is taken back from the idle thread, whose next session still
      // has the rest.
      yield* harness.settings.updateSettings({
        threadIsolationOverrides: byThread({ "thread-1": { readableFolders: [] } }),
      });
      yield* settles(() => takenBack().includes(extra));
      yield* wrap({ command: shim, key: "session-5d" });
      assert.strictEqual(recorded.holders.length, 3);
      // Another thread's launch leaves it lingering.
      yield* service.release("session-5d");
      yield* wrap({ command: shim, key: "other-1", thread: "thread-2" });
      assert.deepEqual(revokes(), []);
      // The thread's sandbox turned off for it: its next launch lets go of what nobody uses.
      yield* harness.settings.updateSettings({
        threadIsolationOverrides: byThread({ "thread-1": { disabled: true } }),
      });
      assert.isUndefined(yield* wrap({ command: shim, key: "session-6" }));
      assert.deepEqual(
        revokes().map((line) => line.slice(1)),
        [
          [
            "acl",
            "revoke",
            "--holder-pid",
            String(recorded.holders[2]!.pid),
            "--sandbox-user-sid",
            "S-1-5-21-1-2-3-1001",
            "--json",
          ],
        ],
      );
      assert.deepEqual(
        recorded.holders.map((holder) => holder.released),
        [false, false, true, false],
      );
      yield* service.release("session-2");
      yield* service.release("other-1");
      // Isolation off ends every thread's.
      yield* harness.settings.updateSettings({ threadIsolation: false });
      yield* Effect.promise(() => allRevoked);
      assert.sameMembers(
        recorded.commands.filter((line) => line.includes("revoke")).map((line) => line[4]),
        recorded.holders.map((holder) => String(holder.pid)),
      );
    }),
  ),
);

it.effect("examines for Claude and Codex on Windows only the folders above the thread's", () =>
  live(
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      // T3 Code's data in the account's profile, as installed: private homes lie folders deep.
      const profile = yield* files.realPath(yield* files.makeTempDirectoryScoped());
      const { claude, wrap, recorded, home, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
        baseDir: profile,
        environment: { USERPROFILE: profile },
      });
      const programs = path.join(home, ".local", "bin");
      yield* fs.makeDirectory(programs, { recursive: true });
      for (const name of ["claude.exe", "codex.exe"]) {
        yield* fs.writeFileString(path.join(programs, name), "");
      }
      const started = [
        yield* claude({ command: path.join(programs, "claude.exe") }),
        yield* wrap({ command: path.join(programs, "codex.exe"), key: "session-2" }),
      ];
      assert.deepEqual(
        started.map((launch) => launch?.backend),
        ["srt", "srt"],
      );
      // The thread's folder is in the home folder itself: no PowerShell runs for these launches.
      assert.isFalse(
        recorded.commands.some((line) => line.some((part) => part.endsWith("srt-win-examine.ps1"))),
      );
    }),
  ),
);

it.effect("examines on Windows the folders above a worktree's git folder, which git looks at", () =>
  live(
    Effect.gen(function* () {
      const { start, recorded, home, path } = yield* twoWorktrees();
      yield* start("first", "thread-1");
      const examined = recorded.commands.find((line) =>
        line.some((part) => part.endsWith("srt-win-examine.ps1")),
      );
      assert.include(examined as Array<string>, path.join(home, "main"));
    }),
  ),
);

it.effect("opens a project to a Windows worktree's git again once another's access has ended", () =>
  live(
    Effect.gen(function* () {
      const { start, service, recorded, home, fs, path } = yield* twoWorktrees();
      const main = path.join(home, "main");
      const elsewhere = path.join(home, "elsewhere");
      yield* fs.makeDirectory(elsewhere);
      const opened = () =>
        recorded.commands.filter(
          (line) =>
            line.some((part) => part.endsWith("srt-win-examine.ps1")) && line.includes(main),
        ).length;
      yield* start("main", "thread-2", main);
      yield* start("worktree", "thread-1");
      yield* service.release("worktree");
      yield* start("resumed", "thread-1");
      assert.strictEqual(opened(), 1);
      for (const key of ["resumed", "main"]) yield* service.release(key);
      yield* start("moved", "thread-2", elsewhere);
      yield* start("again", "thread-1");
      assert.strictEqual(opened(), 2);
    }),
  ),
);

it.effect("asks Windows for a standing examine entry before it starts PowerShell for one", () =>
  live(
    Effect.gen(function* () {
      const openToAll = new Set<string>();
      const { start, recorded, home, fs, path } = yield* windowsClaude({ openToAll });
      const examined = () =>
        recorded.commands
          .filter((line) => line.some((part) => part.endsWith("srt-win-examine.ps1")))
          .map((line) => line.at(-1));
      const [open, closed] = ["open", "closed"].map((name) => path.join(home, name));
      openToAll.add(open!);
      for (const [index, outer] of [open!, closed!].entries()) {
        const project = path.join(outer, "project");
        yield* fs.makeDirectory(project, { recursive: true });
        yield* start(`session-${index}`, `thread-${index}`, project);
      }
      assert.deepEqual(examined(), [closed]);
    }),
  ),
);

/** Waits for what happens apart from the call that sets it off. */
const settles = (done: () => boolean) =>
  Effect.promise(() => expect.poll(done, { timeout: 5_000, interval: 5 }).toBe(true));

it.effect("grants srt-win's folders outside the lock every launch takes, one holder a key", () =>
  live(
    Effect.gen(function* () {
      let release = () => {};
      let started = () => {};
      const grantStarted = new Promise<void>((resolve) => (started = resolve));
      const firstGrant = {
        started: () => started(),
        answer: new Promise<void>((resolve) => (release = resolve)),
      };
      const { claude, recorded, home, cwd, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
        firstGrant,
      });
      const claudeExe = path.join(home, ".local", "bin", "claude.exe");
      yield* fs.makeDirectory(path.dirname(claudeExe), { recursive: true });
      yield* fs.writeFileString(claudeExe, "");
      const slow = yield* claude({ command: claudeExe, key: "slow" }).pipe(Effect.forkChild);
      yield* Effect.promise(() => grantStarted);
      // Another key is past that lock while the first key's grant has not answered: it waits for
      // that grant alone, as srt-win would, and then has what it gave.
      const other = yield* claude({ command: claudeExe, key: "other" }).pipe(Effect.forkChild);
      yield* settles(() => recorded.holders.length === 2);
      assert.lengthOf(recorded.grants, 0);
      release();
      assert.strictEqual((yield* Fiber.join(slow))?.backend, "srt");
      assert.strictEqual((yield* Fiber.join(other))?.backend, "srt");
      assert.lengthOf(
        recorded.grants.filter((grant) => grant.write.includes(cwd)),
        1,
      );
      // A key launched again keeps its holder.
      yield* claude({ command: claudeExe, key: "slow" });
      assert.strictEqual(recorded.holders.length, 2);
    }),
  ),
);

it.effect("checks srt-win's network fence without blocking, before srt checks it again", () =>
  live(
    Effect.gen(function* () {
      const { service, recorded, srtWinProgram } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true, fence: false },
      });
      const status = yield* service.status;
      assert.strictEqual(status?.backend, null);
      assert.include(status?.detail, WINDOWS_FENCE_INACTIVE);
      assert.isTrue(status?.canSetUp);
      // srt-win is set up though it cannot start: removing it is offered too.
      assert.isTrue(status?.canRemove);
      assert.deepEqual(recorded.initialized, []);
      const verifyAt = recorded.commands.findIndex((line) => line[1] === "wfp");
      const verify = recorded.commands[verifyAt]!;
      assert.deepEqual(verify.slice(0, 4), [srtWinProgram, "wfp", "verify", "--target"]);
      // The check runs srt-win as the sandbox account, which must first be let to run it.
      assert.deepEqual(recorded.commands[verifyAt - 1]!.slice(1), [
        srtWinProgram,
        "/grant",
        "*S-1-5-21-1-2-3-1001:(RX)",
      ]);
      const port = Number(verify[4]!.split(":")[1]);
      assert.isTrue(port < 60080 || port > 60089);
    }),
  ),
);

it("moves to the next srt-win port on one in use or reserved, and says where to look", () => {
  /** A server whose listen on each port in `refused` fails with that code. */
  const fake = (refused: Record<number, string>) => {
    const events = new NodeEvents.EventEmitter();
    const tried: Array<number> = [];
    const server = {
      once: (event: string, listener: (cause: NodeJS.ErrnoException) => void) => {
        events.once(event, listener);
        return server;
      },
      listen: (port: number, _host: string, listening: () => void) => {
        tried.push(port);
        const code = refused[port];
        queueMicrotask(() =>
          code === undefined
            ? listening()
            : events.emit("error", Object.assign(new Error(code), { code })),
        );
        return server;
      },
    };
    return { server: server as unknown as Parameters<typeof listenOnFirst>[0], tried };
  };
  const ports = [60080, 60081, 60082];
  return new Promise<void>((done, wrong) => {
    const reserved = fake({ 60080: "EACCES", 60081: "EADDRINUSE" });
    listenOnFirst(reserved.server, ports, wrong, () => {
      assert.deepEqual(reserved.tried, ports);
      const none = fake({ 60080: "EACCES", 60081: "EACCES", 60082: "EADDRINUSE" });
      listenOnFirst(
        none.server,
        ports,
        (cause) => {
          assert.include(cause.message, "60080-60082 are all in use or reserved");
          assert.include(cause.message, "netsh int ipv4 show excludedportrange");
          done();
        },
        () => wrong(new Error("listened with every port refused")),
      );
    });
  });
});

it.effect("says why srt-win's proxy could not start, where a port is reserved", () =>
  live(
    Effect.gen(function* () {
      // Every port of srt-win's fence is taken.
      const taken = yield* Effect.forEach(
        Array.from({ length: 10 }, (_, i) => 60080 + i),
        (port) =>
          Effect.callback<NodeNet.Server>((resume) => {
            const server = NodeNet.createServer();
            // One another process holds is taken too.
            server.once("error", () => resume(Effect.succeed(server)));
            server.listen(port, "127.0.0.1", () => resume(Effect.succeed(server)));
          }),
      );
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => taken.forEach((server) => server.close())),
      );
      const { service } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
      });
      const status = yield* service.status;
      assert.strictEqual(status?.backend, null);
      assert.include(status?.detail, "the isolation proxy could not start: ports 60080-60089");
      assert.include(status?.detail, "excludedportrange");
    }),
  ),
);

it.effect("leaves only Codex Desktop control bridges out of Windows sandboxes", () =>
  live(
    Effect.gen(function* () {
      const { wrap, bin, fs, path, realCodex, service } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
      });
      const command = path.join(bin, "codex.exe");
      yield* fs.writeFileString(command, "");
      const config = path.join(realCodex, "config.toml");
      const desktop = [
        "[mcp_servers.node_repl]",
        "command = 'C:\\OpenAI\\Codex\\runtimes\\cua_node\\abc\\bin\\node_repl.exe'",
        '[plugins."unified-computer-use@openai-bundled"]',
        "enabled = true",
        '[plugins."computer-use@openai-bundled"]',
        "enabled = true",
        "[mcp_servers.other]",
        'command = "node"',
      ].join("\n");
      for (const text of [desktop, '[mcp_servers.node_repl]\ncommand = "node"', "[node_repl"]) {
        yield* fs.writeFileString(config, text);
        const launch = yield* wrap({ command });
        const extra =
          text === desktop
            ? [
                "--config",
                "mcp_servers.node_repl.enabled=false",
                "--config",
                "plugins.computer-use@openai-bundled.enabled=false",
                "--config",
                "plugins.unified-computer-use@openai-bundled.enabled=false",
              ]
            : [];
        assert.deepEqual(srtWinParts(launch!.args).argv, [command, "app-server", ...extra]);
        assert.strictEqual(yield* fs.readFileString(config), text);
        yield* service.release("session-1");
      }
    }),
  ),
);

it.effect("does not reuse srt-win grants for recreated server files or account shares", () =>
  live(
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const baseDir = yield* files.realPath(yield* files.makeTempDirectoryScoped());
      const start = Effect.gen(function* () {
        const { wrap, service, recorded, home, fs, path } = yield* isolation({
          enabled: true,
          tools: [],
          platform: "win32",
          srtWin: { ready: true },
          baseDir,
        });
        const command = path.join(home, "bin", "codex.exe");
        yield* fs.makeDirectory(path.dirname(command), { recursive: true });
        yield* fs.writeFileString(command, "");
        const launch = yield* wrap({ command });
        const { launcher, env } = srtWinParts(launch!.args);
        const share = () => recorded.grants.at(-1)!.write.find((p) => path.basename(p) === "share");
        const first = share();
        assert.isDefined(first);
        const release = service.release("session-1");
        yield* release;
        assert.isFalse(yield* fs.exists(env.HOME!));
        const next = srtWinParts((yield* wrap({ command }))!.args);
        assert.strictEqual(next.launcher, launcher);
        assert.notStrictEqual(next.env.HOME, env.HOME);
        assert.notStrictEqual(next.env.TEMP, env.TEMP);
        assert.isDefined(share());
        assert.notStrictEqual(share(), first);
        // The first open's late release leaves the second's folders.
        yield* release;
        assert.isTrue(yield* fs.exists(next.env.HOME!));
        yield* service.release("session-1");
        assert.isFalse(yield* fs.exists(next.env.HOME!));
        return launcher;
      }).pipe(Effect.scoped);
      const previous = yield* start;
      assert.notStrictEqual(yield* start, previous);
    }),
  ),
);

it.effect(
  "retries only srt-win initialization lock contention, with the same holder, until it clears",
  () =>
    live(
      Effect.gen(function* () {
        const busy =
          "srt-win: error: init lock C:\\sandbox\\.acl-init.lock not acquired within 60000ms";
        for (const grantErrors of [
          [busy],
          [busy, busy, busy, busy],
          ["file_id changed since prior grant"],
        ]) {
          const { wrap, service, home, fs, path, recorded } = yield* isolation({
            enabled: true,
            tools: [],
            platform: "win32",
            srtWin: { ready: true, grantErrors },
          });
          const command = path.join(home, "bin", "codex.exe");
          yield* fs.makeDirectory(path.dirname(command), { recursive: true });
          yield* fs.writeFileString(command, "");
          if (grantErrors[0] === busy) {
            assert.strictEqual((yield* wrap({ command }))?.backend, "srt");
            assert.strictEqual(recorded.grants.length, grantErrors.length + 1);
            for (const grant of recorded.grants) assert.deepEqual(grant, recorded.grants[0]);
          } else {
            const error = yield* Effect.flip(wrap({ command }));
            assert.include(error.message, grantErrors[0]!);
            assert.strictEqual(recorded.grants.length, grantErrors.length);
          }
          assert.strictEqual(recorded.holders.length, 1);
          yield* service.release("session-1");
        }
      }),
    ),
);

it.effect("gives a Windows sandbox a linked file alone, and starts without a refused one", () =>
  live(
    Effect.gen(function* () {
      for (const refused of [false, true]) {
        const { wrap, service, home, fs, path, recorded } = yield* isolation({
          enabled: true,
          tools: [],
          platform: "win32",
          srtWin: { ready: true, grantErrors: refused ? ["", "access denied"] : [] },
        });
        const command = path.join(home, "bin", "codex.exe");
        yield* fs.makeDirectory(path.dirname(command), { recursive: true });
        yield* fs.writeFileString(command, "");
        const folder = path.join(home, "notes");
        const linked = path.join(folder, "names");
        yield* fs.makeDirectory(folder);
        yield* fs.writeFileString(linked, "one");
        yield* fs.writeFileString(path.join(folder, "private"), "two");
        const start = wrap({ command, folders: [linked] });
        assert.strictEqual((yield* start)?.backend, "srt");
        assert.lengthOf(recorded.grants, 2);
        assert.deepEqual(recorded.grants[1], { ...recorded.grants[1]!, read: [linked], write: [] });
        assert.isFalse(
          recorded.grants
            .flatMap(({ read, write }) => [...read, ...write])
            .some((entry) => entry !== linked && linked.startsWith(entry)),
        );
        if (refused) continue;
        // As git replaces a file: another one at the same path, which srt-win refuses.
        yield* fs.writeFileString(`${linked}-new`, "three");
        yield* fs.rename(`${linked}-new`, linked);
        yield* service.release("session-1");
        yield* start;
        assert.deepEqual(
          recorded.commands.filter((line) => line[2] === "/grant:r").map((line) => line.slice(1)),
          [[linked, "/grant:r", "*S-1-5-21-1-2-3-1001:(RX)", "/Q"]],
        );
      }
    }),
  ),
);

it.effect("starts one srt-win holder for two launches of one key at once", () =>
  live(
    Effect.gen(function* () {
      let release = () => {};
      let started = () => {};
      const holdStarted = new Promise<void>((resolve) => (started = resolve));
      const firstHold = {
        started: () => started(),
        answer: new Promise<void>((resolve) => (release = resolve)),
      };
      const { claude, recorded, home, cwd, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
        firstHold,
      });
      const claudeExe = path.join(home, ".local", "bin", "claude.exe");
      yield* fs.makeDirectory(path.dirname(claudeExe), { recursive: true });
      yield* fs.writeFileString(claudeExe, "");
      const first = yield* claude({ command: claudeExe, key: "k" }).pipe(Effect.forkChild);
      yield* Effect.promise(() => holdStarted);
      // The key's holder is still starting when its second launch comes.
      const second = yield* claude({ command: claudeExe, key: "k" }).pipe(Effect.forkChild);
      release();
      yield* Fiber.join(first);
      yield* Fiber.join(second);
      assert.strictEqual(recorded.holders.length, 1);
      const pids = recorded.commands.filter((line) => line[2] === "grant").map((line) => line[4]);
      assert.deepEqual([...new Set(pids)], [String(recorded.holders[0]!.pid)]);
      // What the key has already is not granted again: srt-win would rewrite every file's access.
      const before = recorded.grants.length;
      yield* claude({ command: claudeExe, key: "k" });
      for (const grant of recorded.grants.slice(before)) {
        assert.notInclude(grant.write, cwd);
        assert.notInclude(grant.write, path.join(cwd, ".git"));
      }
      // Nor a folder in it that was made again: it has what the folder around it gives.
      const git = path.join(cwd, ".git");
      yield* fs.rename(git, `${git}-old`);
      yield* fs.copy(`${git}-old`, git);
      const made = recorded.grants.length;
      yield* claude({ command: claudeExe, key: "k" });
      assert.lengthOf(recorded.grants, made);
    }),
  ),
);

/** A Windows harness with a Claude to start, and what icacls did to one path. */
const windowsClaude = (options: Partial<Parameters<typeof isolation>[0]> = {}) =>
  Effect.gen(function* () {
    const harness = yield* isolation({
      enabled: true,
      tools: [],
      platform: "win32",
      srtWin: { ready: true },
      ...options,
    });
    const { home, fs, path, recorded } = harness;
    const command = path.join(home, ".local", "bin", "claude.exe");
    yield* fs.makeDirectory(path.dirname(command), { recursive: true });
    yield* fs.writeFileString(command, "");
    // Before the folders go: a guard would still run the stand-in while its own are removed.
    const system = options.environment?.SystemRoot;
    if (system !== undefined)
      yield* Effect.addFinalizer(() =>
        fs.remove(`${system}\\System32\\icacls.exe`, { force: true }).pipe(Effect.ignore),
      );
    const denials = (entry: string) =>
      recorded.commands
        .filter((line) => line[1] === entry && line[2] === "/remove:d")
        .map((line) => line[5]?.slice(line[5].indexOf(":") + 1));
    return {
      ...harness,
      command,
      denials,
      start: (key: string, thread: string | undefined, cwd = harness.cwd) =>
        harness.claude({ command, key, thread, cwd }),
    };
  });

it.effect("denies a folder on Windows by its own entry, never through srt-win's exec", () =>
  live(
    Effect.gen(function* () {
      // Hooks kept in the checkout, as a repository with a tracked hooks folder has them.
      const { start, denials, recorded, service, cwd, path } = yield* windowsClaude({
        hooks: "agents/git-hooks",
      });
      const held = ["hooks", "info", "modules"].map((name) => path.join(cwd, ".git", name));
      held.push(path.join(cwd, "agents"));
      yield* start("first", "thread-1");
      yield* service.release("first");
      yield* start("second", "thread-1");
      for (const wrapped of recorded.wraps) {
        if (wrapped.command === "") assert.deepEqual(paths(wrapped.filesystem.denyWrite), []);
      }
      // At every start: a file moved in since, or a denial cut short, is reached by the next.
      for (const folder of held) {
        assert.deepEqual(denials(folder), [SRT_WIN_FOLDER_DENY, SRT_WIN_FOLDER_DENY]);
      }
    }),
  ),
);

it.effect("gives a running Windows sandbox the folders its thread's choices gain", () =>
  live(
    Effect.gen(function* () {
      const { shared } = yield* ownerFolders;
      const { start, recorded, service, settings, stateDir, fs, path } = yield* windowsClaude({
        streamsSettings: true,
      });
      yield* fs.makeDirectory(path.join(shared, ".git", "hooks"), { recursive: true });
      yield* start("first", "thread-1");
      const before = recorded.grants.length;
      const own = (choices: ThreadIsolationOverride) =>
        settings.updateSettings({ threadIsolationOverrides: byThread({ "thread-1": choices }) });
      yield* own({ writableFolders: [shared] });
      yield* settles(() => recorded.grants.length > before);
      // One grant of only what is new; nothing starts again.
      const added = recorded.grants.slice(before);
      assert.lengthOf(added, 1);
      assert.include(added[0]!.write, shared);
      assert.isTrue(added[0]!.write.every((folder) => folder.startsWith(shared)));
      // What git runs there is denied first: the agent works on while the grant is made.
      const hooks = path.join(shared, ".git", "hooks");
      const given = recorded.commands.findIndex(
        (line) => recorded.grantedBy.get(line)?.includes(shared) === true,
      );
      assert.isTrue(
        recorded.commands
          .slice(0, given)
          .some((line) => line[1] === hooks && line.includes("/deny")),
      );
      // The variables a start hands over in a file are not written out for it once more.
      const files = yield* fs.readDirectory(stateDir, { recursive: true });
      assert.lengthOf(
        files.filter((file) => /^launch-.*\.json$/.test(path.basename(file))),
        1,
      );
      assert.lengthOf(recorded.holders, 1);
      // The next session has them already.
      yield* service.release("first");
      yield* start("second", "thread-1");
      assert.lengthOf(
        recorded.grants.filter((grant) => grant.write.includes(shared)),
        1,
      );
    }),
  ),
);

it.effect("knows which running Windows sandbox has a folder its choices lost", () =>
  live(
    Effect.gen(function* () {
      const { shared } = yield* ownerFolders;
      const grantErrors: Array<string> = [];
      const { start, recorded, service, settings, home, fs, path } = yield* windowsClaude({
        streamsSettings: true,
        srtWin: { ready: true, grantErrors },
      });
      const [other, third] = ["other", "third"].map((name) => path.join(home, name)) as [
        string,
        string,
      ];
      for (const folder of [other, third]) yield* fs.makeDirectory(folder);
      const own = (writableFolders: ReadonlyArray<string>, more: ThreadIsolationOverride = {}) =>
        settings.updateSettings({
          threadIsolationOverrides: byThread({ "thread-1": { ...more, writableFolders } }),
        });
      const grantsOf = (folder: string) =>
        recorded.grants.filter((grant) => grant.write.includes(folder)).length;
      yield* start("first", "thread-1");
      yield* start("beside", "thread-2");
      // A grant that failed gave nothing, and the next edit tries it again.
      grantErrors[recorded.grants.length] = "cut short";
      yield* own([shared]);
      yield* settles(() => grantsOf(shared) === 1);
      yield* own([shared], { hosts: ["example.com:443"] });
      yield* settles(() => grantsOf(shared) === 2);
      yield* own([shared, other]);
      yield* settles(() => grantsOf(other) === 1);
      assert.isFalse(yield* service.outgrown!("thread-1"));
      yield* own([other]);
      assert.isTrue(yield* service.outgrown!("thread-1"));
      assert.isFalse(yield* service.outgrown!("thread-2"));
      // What it may still write is not granted anew for a folder it is to read or for another.
      yield* own([third], { readableFolders: [other] });
      yield* settles(() => grantsOf(third) === 1);
      assert.isFalse(recorded.grants.some((grant) => grant.read.includes(other)));
      yield* own([other]);
      // Its end takes it back, and the thread's next session has only what is named.
      yield* service.release("first");
      yield* start("second", "thread-1");
      assert.isFalse(yield* service.outgrown!("thread-1"));
      yield* settles(() =>
        recorded.commands.some((line) => line[1] === shared && line[2] === "/remove:g"),
      );
      assert.strictEqual(grantsOf(shared), 2);
    }),
  ),
);

it.effect("gives a running Windows sandbox no folder its start's denials do not cover", () =>
  live(
    Effect.gen(function* () {
      const { shared } = yield* ownerFolders;
      const { start, claude, command, recorded, settings, service, home, fs, path } =
        yield* windowsClaude({ streamsSettings: true });
      const [kept, later, last] = ["kept", "later", "last"].map((name) => path.join(home, name));
      for (const folder of [kept!, later!, last!]) yield* fs.makeDirectory(folder);
      yield* settings.updateSettings({ threadIsolationPolicy: { keptFolders: [kept!] } });
      yield* start("first", "thread-1");
      const granted = (folder: string) =>
        recorded.grants.some((grant) => [...grant.write, ...grant.read].includes(folder));
      const keeps = () =>
        recorded.commands.filter((line) => line[1] === kept && line[2] === "/grant").length;
      const before = keeps();
      // Access kept until now is not given back by the edit that ends it.
      yield* settings.updateSettings({
        threadIsolationPolicy: { keptFolders: [], writableFolders: [later!] },
      });
      yield* settles(() => granted(later!));
      assert.strictEqual(keeps(), before);
      assert.isFalse(granted(kept!));
      yield* settings.updateSettings({
        threadIsolationPolicy: { deniedPaths: [shared], writableFolders: [later!, last!] },
      });
      // Another thread's whole start: time enough for the edit to have reached the first.
      yield* claude({ command, key: "other", thread: "thread-2" });
      yield* service.release("first");
      const holders = holderCommands(recorded).filter(({ folders }) => folders.includes(last!));
      assert.deepEqual(
        holders.map(({ pid }) => pid),
        [String(recorded.holders[1]!.pid)],
      );
    }),
  ),
);

it.effect("ends a Windows session only once a folder its choices gained is given", () =>
  live(
    Effect.gen(function* () {
      const { shared } = yield* ownerFolders;
      let started = () => {};
      let answer = () => {};
      const giving = new Promise<void>((resolve) => (started = resolve));
      const { start, recorded, service, settings } = yield* windowsClaude({
        streamsSettings: true,
        waits: {
          text: JSON.stringify(shared),
          started: () => started(),
          answer: new Promise<void>((resolve) => (answer = resolve)),
        },
      });
      yield* start("first", "thread-1");
      yield* settings.updateSettings({
        threadIsolationOverrides: byThread({ "thread-1": { writableFolders: [shared] } }),
      });
      yield* Effect.promise(() => giving);
      let ended = false;
      const release = yield* service.release("first").pipe(
        Effect.tap(() => Effect.sync(() => (ended = true))),
        Effect.forkChild,
      );
      // Another thread's start as far as its own grant: time enough for a release that waits for
      // nothing.
      const other = yield* start("other", "thread-2").pipe(Effect.forkChild);
      yield* settles(() => recorded.holders.length === 2);
      assert.isFalse(ended);
      answer();
      yield* Fiber.join(release);
      yield* Fiber.join(other);
      // The holder kept for the thread's next session has the folder, so it is not given again.
      yield* start("second", "thread-1");
      assert.lengthOf(
        recorded.grants.filter((grant) => grant.write.includes(shared)),
        1,
      );
    }),
  ),
);

/** Thread 1 runs and gains `shared` while thread 2's start is in its grant, until `finish`. */
const queuedBehindAnother = (
  shared: string,
  settings: Parameters<typeof ServerSettings.layerTest>[0] = {},
) =>
  Effect.gen(function* () {
    const other = yield* Effect.flatMap(FileSystem.FileSystem, (fs) =>
      Effect.flatMap(fs.makeTempDirectoryScoped(), fs.realPath),
    );
    let started = () => {};
    let answer = () => {};
    const giving = new Promise<void>((resolve) => (started = resolve));
    const harness = yield* windowsClaude({
      streamsSettings: true,
      settings,
      waits: {
        text: JSON.stringify(other),
        started: () => started(),
        answer: new Promise<void>((resolve) => (answer = resolve)),
      },
    });
    yield* harness.start("first", "thread-1");
    const second = yield* harness.start("second", "thread-2", other).pipe(Effect.forkChild);
    yield* Effect.promise(() => giving);
    const spec = NodeFS.readdirSync(harness.stateDir, { recursive: true, encoding: "utf8" }).find(
      (file) => /launch-.*\.json$/.test(file),
    )!;
    const [, id, port] = /http:\/\/([^:@]+):x@127\.0\.0\.1:(\d+)/.exec(
      NodeFS.readFileSync(harness.path.join(harness.stateDir, spec), "utf8"),
    )!;
    const proxy = `127.0.0.1:${port}`;
    const request = `CONNECT ${proxy} HTTP/1.1\r\nHost: ${proxy}\r\nProxy-Authorization: ${basic(id!)}\r\n\r\n`;
    // The hosts of an edit apply just before its folders ask for their turn: once those of a
    // second apply too, the first has asked.
    for (const [hosts, answer] of [
      [[proxy], /^HTTP\/1\.1 200/],
      [[], /^HTTP\/1\.1 403/],
    ] as const) {
      yield* harness.settings.updateSettings({
        threadIsolationOverrides: byThread({ "thread-1": { writableFolders: [shared], hosts } }),
      });
      yield* Effect.promise(() =>
        expect
          .poll(() => exchanged(Number(port), request, "\r\n\r\n"), { timeout: 5_000, interval: 5 })
          .toMatch(answer),
      );
    }
    return {
      ...harness,
      /** Ends thread 2's grant; a start after it takes its turn behind thread 1's. */
      finish: Effect.sync(() => answer()).pipe(
        Effect.andThen(Fiber.join(second)),
        Effect.andThen(harness.start("third", "thread-3", other)),
      ),
      given: () => harness.recorded.grants.filter((grant) => grant.write.includes(shared)).length,
    };
  });

it.effect("ends a Windows session while its new folder waits for another thread's grant", () =>
  live(
    Effect.gen(function* () {
      const { shared } = yield* ownerFolders;
      const { service, finish, given, denials, fs, path } = yield* queuedBehindAnother(shared);
      const hooks = path.join(shared, ".git", "hooks");
      yield* fs.makeDirectory(hooks, { recursive: true });
      yield* service.release("first");
      yield* finish;
      assert.strictEqual(given(), 0);
      assert.deepEqual(denials(hooks), []);
    }),
  ),
);

it.effect("denies on Windows git's hooks made in a new folder while it waited to be given", () =>
  live(
    Effect.gen(function* () {
      const { shared } = yield* ownerFolders;
      const { finish, given, recorded, fs, path } = yield* queuedBehindAnother(shared);
      const hooks = path.join(shared, ".git", "hooks");
      yield* fs.makeDirectory(hooks, { recursive: true });
      yield* finish;
      assert.strictEqual(given(), 1);
      const at = recorded.commands.findIndex(
        (line) => recorded.grantedBy.get(line)?.includes(shared) === true,
      );
      const denied = recorded.commands.findIndex(
        (line) => line[1] === hooks && line.includes("/deny"),
      );
      assert.isTrue(denied >= 0 && denied < at);
    }),
  ),
);

it.effect.each(["made", "made again"])(
  "gives a running Windows sandbox no folder with a blocked path %s since its start",
  (how) =>
    live(
      Effect.gen(function* () {
        const { shared } = yield* ownerFolders;
        const fs = yield* FileSystem.FileSystem;
        const secret = `${shared}/secret`;
        if (how === "made again") yield* fs.makeDirectory(secret);
        const { start, service, finish, given, recorded } = yield* queuedBehindAnother(shared, {
          threadIsolationPolicy: { deniedPaths: [secret] },
        });
        // Beside the old one, for another file ID.
        yield* fs.makeDirectory(`${secret}-new`);
        if (how === "made again") yield* fs.rename(secret, `${secret}-old`);
        yield* fs.rename(`${secret}-new`, secret);
        yield* finish;
        assert.strictEqual(given(), 0);
        // The thread's next start denies the path and gives the folder.
        yield* service.release("first");
        yield* start("again", "thread-1");
        assert.strictEqual(given(), 1);
        assert.include(paths(lastWrap(recorded).denyWrite), secret);
      }),
    ),
);

it.effect("gives a Windows sandbox a folder its thread gained while it was starting", () =>
  live(
    Effect.gen(function* () {
      const { shared } = yield* ownerFolders;
      const { start, recorded, settings } = yield* windowsClaude();
      yield* start("first", "thread-1").pipe(
        // Told once the start has read the settings.
        Effect.provideService(AgentStartup, () =>
          settings
            .updateSettings({ threadIsolationPolicy: { writableFolders: [shared] } })
            .pipe(Effect.orDie, Effect.asVoid),
        ),
      );
      yield* settles(() => recorded.grants.some((grant) => grant.write.includes(shared)));
      assert.lengthOf(recorded.holders, 1);
    }),
  ),
);

it.effect("takes back on Windows a folder its choices lost while it was being given", () =>
  live(
    Effect.gen(function* () {
      const { shared } = yield* ownerFolders;
      let started = () => {};
      let answer = () => {};
      const giving = new Promise<void>((resolve) => (started = resolve));
      const { start, recorded, service, settings } = yield* windowsClaude({
        streamsSettings: true,
        waits: {
          text: JSON.stringify(shared),
          started: () => started(),
          answer: new Promise<void>((resolve) => (answer = resolve)),
        },
      });
      const own = (writableFolders: ReadonlyArray<string>) =>
        settings.updateSettings({
          threadIsolationOverrides: byThread({ "thread-1": { writableFolders } }),
        });
      yield* start("first", "thread-1");
      yield* own([shared]);
      yield* Effect.promise(() => giving);
      const release = yield* service.release("first").pipe(Effect.forkChild);
      yield* own([]);
      // Another thread's start as far as its own grant: time enough for the edit to arrive.
      const other = yield* start("other", "thread-2").pipe(Effect.forkChild);
      yield* settles(() => recorded.holders.length === 2);
      answer();
      yield* Fiber.join(release);
      yield* Fiber.join(other);
      yield* settles(() =>
        recorded.commands.some((line) => line[1] === shared && line[2] === "/remove:g"),
      );
    }),
  ),
);

it.effect("keeps protected folders on Windows where every user may delete what lies beside", () =>
  live(
    Effect.gen(function* () {
      const openToAll = new Set<string>();
      const { start, denials, recorded, service, cwd, path } = yield* windowsClaude({ openToAll });
      const git = path.join(cwd, ".git");
      openToAll.add(git).add(cwd);
      yield* start("first", "thread-1");
      assert.deepEqual([...paths(lastWrap(recorded).denyWrite)], []);
      assert.deepEqual(denials(git), ["(DE,DC)"]);
      assert.deepEqual(denials(cwd), ["(DC)"]);
      // Written again only once a grant dropped it: icacls walks every file below.
      yield* service.release("first");
      yield* start("second", "thread-1");
      assert.lengthOf(denials(git), 1);
      assert.lengthOf(denials(cwd), 1);
    }),
  ),
);

it.effect("keeps on Windows the folders above what git reads in their place", () =>
  live(
    Effect.gen(function* () {
      const { start, denials, own, common, cwd, path } = yield* twoWorktrees();
      yield* start("first", "thread-1");
      for (const folder of [common, path.join(common, "worktrees"), own])
        assert.deepEqual(denials(folder), ["(DE)"]);
      assert.deepEqual(denials(cwd), []);
    }),
  ),
);

it.effect("keeps a missing .git's place on Windows where every user may delete it", () =>
  live(
    Effect.gen(function* () {
      const openToAll = new Set<string>();
      const { start, denials, recorded, cwd } = yield* windowsClaude({ openToAll, git: "none" });
      openToAll.add(cwd);
      yield* start("first", "thread-1");
      assert.deepEqual([...paths(lastWrap(recorded).denyWrite)], []);
      assert.deepEqual(denials(cwd), ["(DC)"]);
    }),
  ),
);

/** Each srt-win grant and revoke, as the holder's pid and the folders a grant names. */
const holderCommands = (recorded: Recorded) =>
  recorded.commands
    .filter((line) => line[1] === "acl" && (line[2] === "grant" || line[2] === "revoke"))
    .map((line) => ({
      kind: line[2],
      pid: line[line.indexOf("--holder-pid") + 1],
      folders: recorded.grantedBy.get(line) ?? [],
    }));

it.effect("keeps on Windows the grants of a run without a thread while a thread uses them", () =>
  live(
    Effect.gen(function* () {
      const { start, service, claude, command, recorded, cwd } = yield* windowsClaude();
      yield* claude({ command, key: "run", thread: undefined });
      yield* start("first", "thread-1");
      yield* service.release("run");
      const kinds = () =>
        holderCommands(recorded)
          .filter(({ kind, folders }) => kind === "revoke" || folders.includes(cwd))
          .map(({ kind }) => kind);
      assert.deepEqual(kinds(), ["grant"]);
      // The thread's next session, which has them too, starts at once.
      yield* service.release("first");
      yield* start("second", "thread-1");
      assert.deepEqual(kinds(), ["grant"]);
      yield* service.release("second");
      yield* claude({ command, key: "other", thread: undefined });
      yield* service.release("other");
      assert.deepEqual(kinds(), ["grant", "revoke"]);
    }),
  ),
);

it.effect("takes writing back on Windows from a thread that now only reads, lent or not", () =>
  live(
    Effect.gen(function* () {
      const { claude, command, recorded, home, fs, path } = yield* windowsClaude();
      const folder = path.join(home, "extra");
      yield* fs.makeDirectory(folder);
      yield* claude({ command, key: "second", thread: "thread-2", readable: [folder] });
      yield* claude({ command, key: "first", thread: "thread-1", writable: [folder] });
      const before = recorded.grants.length;
      yield* claude({ command, key: "first", thread: "thread-1", readable: [folder] });
      assert.include(recorded.grants.slice(before).at(-1)!.read, folder);
    }),
  ),
);

it.effect("starts a thread on Windows with the grants another thread's holder has", () =>
  live(
    Effect.gen(function* () {
      const { claude, command, start, recorded, service, denials, cwd, home, fs, path } =
        yield* windowsClaude();
      const [elsewhere, dropped] = ["elsewhere", "dropped"].map((name) => path.join(home, name));
      for (const folder of [elsewhere!, dropped!]) yield* fs.makeDirectory(folder);
      yield* claude({ command, key: "first", thread: "thread-1", writable: [dropped!] });
      yield* start("second", "thread-2");
      yield* service.release("first");
      const grants = () => holderCommands(recorded).filter(({ folders }) => folders.includes(cwd));
      const revokes = () => holderCommands(recorded).filter(({ kind }) => kind === "revoke");
      // The lender's thread moves on while another works there: srt-win's revoke or a new grant
      // would drop what keeps its .git in place, so only what nobody uses is taken back now.
      const inPlace = denials(path.join(cwd, ".git")).length;
      yield* start("fourth", "thread-1", elsewhere!);
      assert.deepEqual(revokes(), []);
      const takenBack = recorded.commands
        .filter((line) => line[2] === "/remove:g")
        .map((line) => line[1]);
      assert.include(takenBack, dropped);
      assert.notInclude(takenBack, cwd);
      assert.lengthOf(denials(path.join(cwd, ".git")), inPlace);
      // What it still gives serves others too; what was taken back is granted again.
      yield* start("fifth", "thread-4");
      assert.lengthOf(grants(), 1);
      yield* claude({ command, key: "sixth", thread: "thread-5", writable: [dropped!] });
      // By an entry of its own: srt-win counts it as given still, and would give all it once gave.
      assert.isTrue(
        recorded.commands.some(
          (line) => line[1] === dropped && line[2] === "/grant:r" && line[3]!.endsWith("(M)"),
        ),
      );
      assert.lengthOf(grants(), 1);
      // Until the last threads there move on too.
      const taken = () =>
        recorded.commands.some((line) => line[1] === cwd && line[2] === "/remove:g");
      for (const [key, thread] of [
        ["second", "thread-2"],
        ["fifth", "thread-4"],
        ["sixth", "thread-5"],
      ] as const) {
        assert.isFalse(taken());
        yield* service.release(key);
        yield* start(`${key}-elsewhere`, thread, elsewhere!);
      }
      assert.isTrue(taken());
    }),
  ),
);

it.effect("starts Windows threads in a worktree made again while another uses its repository", () =>
  live(
    Effect.gen(function* () {
      const { start, service, recorded, stateDir, home, cwd, second, fs, path } =
        yield* twoWorktrees();
      yield* start("first", "thread-1");
      yield* start("second", "thread-2", second);
      yield* service.release("first");
      const pointer = yield* fs.readFileString(path.join(cwd, ".git"));
      yield* fs.makeDirectory(`${cwd}-new`);
      yield* fs.writeFileString(path.join(`${cwd}-new`, ".git"), pointer);
      yield* fs.remove(cwd, { recursive: true });
      yield* fs.rename(`${cwd}-new`, cwd);
      const given = () =>
        recorded.commands.filter((line) => line[1] === cwd && line[2] === "/grant:r");
      yield* start("again", "thread-1");
      assert.deepEqual(
        given().map((line) => line[3]),
        ["*S-1-5-21-1-2-3-1001:(OI)(CI)(M)"],
      );
      // Like any other access, it serves other threads and goes with its last user. A record
      // names it for the next server, should this one be killed.
      yield* start("beside", "thread-3");
      assert.lengthOf(given(), 1);
      const kept = path.join(stateDir, "isolation-kept");
      const records = yield* fs.readDirectory(kept);
      const named = yield* Effect.forEach(records, (name) =>
        fs.readFileString(path.join(kept, name)),
      );
      assert.isTrue(named.some((record) => record.endsWith(`\n${cwd}`)));
      const elsewhere = path.join(home, "elsewhere");
      yield* fs.makeDirectory(elsewhere);
      const taken = () =>
        recorded.commands.some((line) => line[1] === cwd && line[2] === "/remove:g");
      for (const [key, thread] of [
        ["again", "thread-1"],
        ["beside", "thread-3"],
      ] as const) {
        assert.isFalse(taken());
        yield* service.release(key);
        yield* start(`${key}-elsewhere`, thread, elsewhere);
      }
      assert.isTrue(taken());
    }),
  ),
);

it.effect("asks Windows nothing about the private folders of a thread's past sessions", () =>
  live(
    Effect.gen(function* () {
      const { start, service, recorded, home, fs, path } = yield* windowsClaude();
      for (const key of ["one", "two", "three"]) {
        yield* start(key, "thread-1");
        yield* service.release(key);
      }
      // Has the project by the idle thread's grant, which so cannot go as a whole.
      yield* start("beside", "thread-2");
      const elsewhere = path.join(home, "elsewhere");
      yield* fs.makeDirectory(elsewhere);
      yield* start("moved", "thread-1", elsewhere);
      const taken = recorded.commands.flatMap((line) =>
        line[2] === "/remove:g" ? [line[1]!] : [],
      );
      assert.isFalse(holderCommands(recorded).some(({ kind }) => kind === "revoke"));
      assert.deepEqual(yield* Effect.filter(taken, (folder) => fs.exists(folder)), taken);
    }),
  ),
);

it.effect("closes a Windows session while another thread's grant runs", () =>
  live(
    Effect.gen(function* () {
      let answer = () => {};
      let started = () => {};
      const granting = new Promise<void>((resolve) => (started = resolve));
      const answered = new Promise<void>((resolve) => (answer = resolve));
      const harness = yield* windowsClaude({
        waits: { text: "/slow", started: () => started(), answer: answered },
      });
      const { start, claude, command, service, recorded, home, cwd, fs, path } = harness;
      const slow = path.join(home, "slow");
      yield* fs.makeDirectory(slow);
      yield* claude({ command, key: "run", thread: undefined });
      const waiting = yield* start("other", "thread-2", slow).pipe(Effect.forkChild);
      yield* Effect.promise(() => granting);
      yield* service.release("run");
      const taken = () =>
        recorded.commands.some((line) => line[1] === cwd && line[2] === "/remove:g");
      assert.isFalse(taken());
      answer();
      yield* Fiber.join(waiting);
      yield* settles(taken);
    }),
  ),
);

it.effect("lends on Windows what a session has while it still hands its files back", () =>
  live(
    Effect.gen(function* () {
      let answer = () => {};
      let started = () => {};
      const handing = new Promise<void>((resolve) => (started = resolve));
      const answered = new Promise<void>((resolve) => (answer = resolve));
      const { start, service, recorded, cwd, home, fs, path } = yield* windowsClaude({
        waits: { text: "hand-back", started: () => started(), answer: answered },
      });
      yield* start("first", "thread-1");
      const release = yield* service.release("first").pipe(Effect.forkChild);
      yield* Effect.promise(() => handing);
      yield* start("second", "thread-2");
      // Its own thread takes nothing over that is still in use, and has it all the same.
      yield* start("again", "thread-1");
      assert.lengthOf(
        recorded.grants.filter((grant) => grant.write.includes(cwd)),
        1,
      );
      assert.lengthOf(recorded.holders, 3);
      // Nor is it taken back meanwhile, with everyone gone elsewhere.
      const elsewhere = path.join(home, "elsewhere");
      yield* fs.makeDirectory(elsewhere);
      for (const [key, thread] of [
        ["second", "thread-2"],
        ["again", "thread-1"],
      ] as const) {
        yield* service.release(key);
        yield* start(`${key}-elsewhere`, thread, elsewhere);
      }
      // The end of a run without a thread lets go of what nobody uses.
      yield* start("run", undefined, elsewhere);
      yield* service.release("run");
      const taken = () =>
        recorded.commands.some((line) => line[1] === cwd && line[2] === "/remove:g");
      assert.isFalse(taken());
      answer();
      yield* Fiber.join(release);
      yield* settles(taken);
    }),
  ),
);

it.effect("keeps denying on Windows what git reads while a thread is idle", () =>
  live(
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const system = yield* files.makeTempDirectoryScoped();
      const answers = yield* files.makeTempDirectoryScoped();
      yield* files.writeFileString(
        `${system}\\System32\\icacls.exe`,
        `#!/bin/sh\necho "$1" >> "${answers}/denied"\n`,
        { mode: 0o755 },
      );
      const { start, service, cwd, fs, path } = yield* windowsClaude({
        environment: { SystemRoot: system },
      });
      const denied = () => {
        const file = path.join(answers, "denied");
        return NodeFS.existsSync(file) ? NodeFS.readFileSync(file, "utf8").split("\n") : [];
      };
      const hooks = path.join(cwd, ".git", "hooks");
      yield* start("first", "thread-1");
      yield* service.release("first");
      yield* fs.rename(hooks, `${hooks}-old`);
      yield* settles(() => denied().includes(hooks));
      // Its next session watches in its place, once for each.
      yield* start("second", "thread-1");
      const inGit = (name: string) => path.join(cwd, ".git", name);
      const replace = Effect.fn("replace")(function* (name: string) {
        yield* fs.rename(inGit(name), `${inGit(name)}-old`);
        yield* fs.makeDirectory(inGit(name));
      });
      yield* replace("modules");
      yield* replace("info");
      yield* settles(() => denied().includes(inGit("info")));
      // Its private home went with its session, unwatched by then.
      assert.isTrue(denied().every((entry) => entry === "" || entry.startsWith(cwd)));
      assert.lengthOf(
        denied().filter((entry) => entry === inGit("modules")),
        // Moved away and made again.
        2,
      );
      yield* service.release("second");
      // Windows moves no folder in which something is watched: a removal ends that first.
      const before = denied().filter((entry) => entry === inGit("modules")).length;
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* leaveIsolatedFolder(cwd);
          yield* replace("modules");
          yield* start("third", "thread-1");
          const seen = denied().filter((entry) => entry === inGit("info")).length;
          yield* replace("info");
          yield* settles(() => denied().filter((entry) => entry === inGit("info")).length > seen);
          assert.lengthOf(
            denied().filter((entry) => entry === inGit("modules")),
            before,
          );
        }),
      );
    }),
  ),
);

it.effect("keeps denying on Windows what git reads after a start failed to take over", () =>
  live(
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const system = yield* files.makeTempDirectoryScoped();
      const answers = yield* files.makeTempDirectoryScoped();
      yield* files.writeFileString(
        `${system}\\System32\\icacls.exe`,
        `#!/bin/sh\necho "$1" >> "${answers}/denied"\n`,
        { mode: 0o755 },
      );
      const { start, claude, command, service, cwd, home, fs, path } = yield* windowsClaude({
        environment: { SystemRoot: system },
        srtWin: { ready: true, grantErrors: ["", "cut short"] },
      });
      const extra = path.join(home, "extra");
      yield* fs.makeDirectory(extra);
      yield* start("first", "thread-1");
      yield* service.release("first");
      yield* Effect.flip(claude({ command, key: "second", thread: "thread-1", writable: [extra] }));
      yield* service.release("second");
      const hooks = path.join(cwd, ".git", "hooks");
      yield* fs.rename(hooks, `${hooks}-old`);
      const denied = path.join(answers, "denied");
      yield* settles(
        () => NodeFS.existsSync(denied) && NodeFS.readFileSync(denied, "utf8").includes(hooks),
      );
    }),
  ),
);

it.effect(
  "leaves on Windows only reading of a folder the settings no longer let threads write",
  () =>
    live(
      Effect.gen(function* () {
        const { start, service, settings, recorded, home, fs, path } = yield* windowsClaude({
          streamsSettings: true,
        });
        const folder = path.join(home, "extra");
        yield* fs.makeDirectory(folder);
        yield* settings.updateSettings({ threadIsolationPolicy: { writableFolders: [folder] } });
        yield* start("first", "thread-1");
        yield* service.release("first");
        yield* settings.updateSettings({
          threadIsolationPolicy: { writableFolders: [], readableFolders: [folder] },
        });
        yield* settles(() =>
          recorded.commands.some(
            (line) => line[1] === folder && line[2] === "/grant:r" && line[3]!.endsWith("(RX)"),
          ),
        );
      }),
    ),
);

it.effect("leaves on Windows a kept folder to a thread that is being started with it", () =>
  live(
    Effect.gen(function* () {
      let answer = () => {};
      let started = () => {};
      const keeping = new Promise<void>((resolve) => (started = resolve));
      const answered = new Promise<void>((resolve) => (answer = resolve));
      const harness = yield* windowsClaude({
        waits: { text: "(OI)(CI)(M)", started: () => started(), answer: answered },
      });
      const { start, claude, command, service, settings, recorded, home, fs, path } = harness;
      const folder = path.join(home, "caches");
      yield* fs.makeDirectory(folder);
      yield* claude({ command, key: "run", thread: undefined, writable: [folder] });
      yield* settings.updateSettings({ threadIsolationPolicy: { keptFolders: [folder] } });
      const starting = yield* start("first", "thread-1").pipe(Effect.forkChild);
      yield* Effect.promise(() => keeping);
      yield* service.release("run");
      answer();
      yield* Fiber.join(starting);
      assert.isFalse(
        recorded.commands.some((line) => line[1] === folder && line[2] === "/remove:g"),
      );
      assert.isFalse(holderCommands(recorded).some(({ kind }) => kind === "revoke"));
    }),
  ),
);

it.effect("resumes on Windows in a folder without git without granting it again", () =>
  live(
    Effect.gen(function* () {
      const { start, service, recorded, denials, home, fs, path } = yield* windowsClaude();
      const [plain, other] = ["plain", "other"].map((name) => path.join(home, name)) as [
        string,
        string,
      ];
      for (const folder of [plain, other]) yield* fs.makeDirectory(folder);
      const git = path.join(plain, ".git");
      const kinds = () =>
        holderCommands(recorded).flatMap(({ kind, folders }) =>
          kind === "revoke" || folders.includes(plain) ? [kind] : [],
        );
      yield* start("first", "thread-1", plain);
      yield* service.release("first");
      // With no sandbox left the owner's own `git init` works there.
      assert.isFalse(yield* fs.exists(git));
      yield* start("second", "thread-1", plain);
      assert.deepEqual(kinds(), ["grant"]);
      assert.isTrue(yield* fs.exists(git));
      yield* service.release("second");
      // Another sandbox could write there: the empty .git is back, denied, while it runs.
      const denied = denials(git).length;
      yield* start("third", "thread-2", other);
      assert.isTrue(yield* fs.exists(git));
      assert.lengthOf(denials(git), denied + 1);
      yield* service.release("third");
      assert.isFalse(yield* fs.exists(git));
      // Made a repository meanwhile, nothing guards it: its access goes before another starts.
      yield* fs.makeDirectory(git);
      const taken = () =>
        recorded.commands.some((line) => line[1] === plain && line[2] === "/remove:g");
      assert.isFalse(taken());
      yield* start("fourth", undefined, other);
      assert.isTrue(taken());
      assert.isTrue(yield* fs.exists(git));
    }),
  ),
);

it.effect("takes back on Windows a folder the settings dropped while its thread ran", () =>
  live(
    Effect.gen(function* () {
      const { start, service, settings, recorded, home, fs, path } = yield* windowsClaude({
        streamsSettings: true,
      });
      const [folder, marker] = ["extra", "marker"].map((name) => path.join(home, name)) as [
        string,
        string,
      ];
      for (const made of [folder, marker]) yield* fs.makeDirectory(made);
      yield* settings.updateSettings({ threadIsolationPolicy: { writableFolders: [folder] } });
      yield* start("first", "thread-1");
      // An idle thread's own marker says when the stream has seen the change.
      const own = (writableFolders: ReadonlyArray<string>) =>
        byThread({ "thread-2": { writableFolders } });
      yield* settings.updateSettings({ threadIsolationOverrides: own([marker]) });
      yield* start("second", "thread-2");
      yield* service.release("second");
      yield* settings.updateSettings({
        threadIsolationPolicy: { writableFolders: [] },
        threadIsolationOverrides: own([]),
      });
      const taken = (name: string) =>
        recorded.commands.some((line) => line[1] === name && line[2] === "/remove:g");
      yield* settles(() => taken(marker));
      assert.isFalse(taken(folder));
      // The provider may start its command again under the same session, now without the folder.
      yield* start("first", "thread-1");
      assert.isTrue(yield* service.outgrown!("thread-1"));
      yield* service.release("first");
      yield* settles(() => taken(folder));
    }),
  ),
);

it.effect.each([
  ["whose thread ends first", ["lender", "borrower"], []],
  ["whose thread ends last", ["borrower", "lender"], []],
  ["whose thread was idle", ["borrower"], ["lender"]],
] as const)("takes back on Windows a dropped folder two threads used, %s", ([, ends, idle]) =>
  live(
    Effect.gen(function* () {
      const { start, service, settings, recorded, home, fs, path } = yield* windowsClaude({
        streamsSettings: true,
      });
      const [folder, marker] = ["extra", "marker"].map((name) => path.join(home, name)) as [
        string,
        string,
      ];
      for (const made of [folder, marker]) yield* fs.makeDirectory(made);
      const taken = (name: string) =>
        recorded.commands.some((line) => line[1] === name && line[2] === "/remove:g");
      // An idle thread's own marker says when the stream has seen the change.
      const own = (writableFolders: ReadonlyArray<string>) =>
        settings.updateSettings({
          threadIsolationOverrides: byThread({ "thread-3": { writableFolders } }),
        });
      yield* own([marker]);
      yield* start("marker", "thread-3");
      yield* service.release("marker");
      yield* settings.updateSettings({ threadIsolationPolicy: { writableFolders: [folder] } });
      yield* start("lender", "thread-1");
      yield* start("borrower", "thread-2");
      assert.lengthOf(
        recorded.grants.filter((grant) => grant.write.includes(folder)),
        1,
      );
      for (const key of idle) yield* service.release(key);
      yield* settings.updateSettings({
        threadIsolationPolicy: { writableFolders: [] },
        threadIsolationOverrides: byThread({ "thread-3": { writableFolders: [] } }),
      });
      yield* settles(() => taken(marker));
      for (const key of ends) {
        assert.isFalse(taken(folder));
        yield* service.release(key);
      }
      yield* settles(() => taken(folder));
    }),
  ),
);

it.effect("grants on Windows a folder of its own that takes nothing from the one around it", () =>
  live(
    Effect.gen(function* () {
      const closed = new Set<string>();
      const { claude, start, command, recorded, cwd, fs, path } = yield* windowsClaude({ closed });
      const [open, shut] = ["open", "shut"].map((name) => path.join(cwd, name)) as [string, string];
      for (const folder of [open, shut]) yield* fs.makeDirectory(folder);
      closed.add(shut);
      yield* start("first", "thread-1");
      yield* claude({ command, key: "second", thread: "thread-2", writable: [open, shut] });
      const given = recorded.grants.flatMap(({ write }) => write);
      assert.include(given, shut);
      assert.notInclude(given, open);
    }),
  ),
);

it.effect("runs one icacls on Windows for a file that many idle threads guard", () =>
  live(
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const system = yield* files.makeTempDirectoryScoped();
      const answers = yield* files.makeTempDirectoryScoped();
      yield* files.writeFileString(
        `${system}\\System32\\icacls.exe`,
        `#!/bin/sh\necho "$1" >> "${answers}/denied"\n`,
        { mode: 0o755 },
      );
      const { start, service, cwd, fs, path } = yield* windowsClaude({
        environment: { SystemRoot: system },
      });
      for (const thread of ["thread-1", "thread-2", "thread-3"]) {
        yield* start(thread, thread);
        yield* service.release(thread);
      }
      const said = path.join(answers, "denied");
      const runs = (file: string) =>
        NodeFS.existsSync(said)
          ? NodeFS.readFileSync(said, "utf8")
              .split("\n")
              .filter((line) => line === file).length
          : 0;
      const git = path.join(cwd, ".git");
      // The second file's answer comes after every one of the first's.
      for (const name of ["config", "config.worktree"]) {
        const file = path.join(git, name);
        yield* fs.writeFileString(`${file}.lock`, "");
        yield* fs.rename(`${file}.lock`, file);
        yield* settles(() => runs(file) > 0);
      }
      assert.strictEqual(runs(path.join(git, "config")), 1);
    }),
  ),
);

it.effect("keeps on Windows what another thread needs denied on a folder that both hold", () =>
  live(
    Effect.gen(function* () {
      const openToAll = new Set<string>();
      const { start, denials, cwd, fs, path } = yield* windowsClaude({
        openToAll,
        hooks: "pkg/inner/hooks",
      });
      const inner = path.join(cwd, "pkg", "inner");
      yield* fs.makeDirectory(path.join(inner, "hooks"), { recursive: true });
      for (const folder of [cwd, path.join(cwd, "pkg"), inner]) openToAll.add(folder);
      yield* start("first", "thread-1");
      const needed = denials(path.join(cwd, "pkg")).at(-1);
      assert.isDefined(needed);
      yield* start("second", "thread-2", path.join(cwd, "pkg"));
      assert.strictEqual(denials(path.join(cwd, "pkg")).at(-1), needed);
    }),
  ),
);

it.effect("leaves no Windows access to a session closed after isolation was turned off", () =>
  live(
    Effect.gen(function* () {
      const { start, service, settings, recorded } = yield* windowsClaude();
      yield* start("first", "thread-1");
      yield* settings.updateSettings({ threadIsolation: false });
      assert.isFalse(yield* service.canRelayCommands!("thread-1"));
      assert.isTrue(yield* service.canRelayCommands!("thread-2"));
      yield* service.release("first");
      assert.isTrue(yield* service.canRelayCommands!("thread-1"));
      assert.strictEqual(holderCommands(recorded).at(-1)?.kind, "revoke");
    }),
  ),
);

it.effect("starts on Windows without a sandbox while another thread's folders are given", () =>
  live(
    Effect.gen(function* () {
      const { shared } = yield* ownerFolders;
      let started = () => {};
      let answer = () => {};
      const giving = new Promise<void>((resolve) => (started = resolve));
      const { start, service, settings, recorded, cwd } = yield* windowsClaude({
        waits: {
          text: JSON.stringify(shared),
          started: () => started(),
          answer: new Promise<void>((resolve) => (answer = resolve)),
        },
      });
      yield* start("first", "thread-1");
      yield* service.release("first");
      const other = yield* start("other", "thread-2", shared).pipe(Effect.forkChild);
      yield* Effect.promise(() => giving);
      yield* settings.updateSettings({
        threadIsolationOverrides: byThread({ "thread-1": { disabled: true } }),
      });
      yield* start("off", "thread-1");
      const taken = () =>
        recorded.commands.some((line) => line[1] === cwd && line[2] === "/remove:g");
      assert.isFalse(taken());
      answer();
      yield* Fiber.join(other);
      yield* settles(taken);
    }),
  ),
);

it.effect("takes a folder around an idle thread's back on Windows once nobody runs in it", () =>
  live(
    Effect.gen(function* () {
      const { start, service, recorded, home, fs, path } = yield* windowsClaude();
      const outer = path.join(home, "repos");
      const [inner, elsewhere] = [path.join(outer, "inner"), path.join(home, "elsewhere")];
      for (const folder of [path.join(outer, ".git"), path.join(inner, ".git"), elsewhere])
        yield* fs.makeDirectory(folder, { recursive: true });
      yield* start("outer", "thread-1", outer);
      yield* start("inner", "thread-2", inner);
      yield* service.release("outer");
      const taken = () =>
        recorded.commands.some((line) => line[1] === outer && line[2] === "/remove:g");
      yield* start("moved", "thread-1", elsewhere);
      assert.isFalse(taken());
      yield* service.release("inner");
      assert.isTrue(taken());
      yield* start("inner-again", "thread-2", inner);
      assert.include(recorded.grants.at(-1)!.write, inner);
    }),
  ),
);

it.effect("keeps a worktree made during a start on Windows from that start's thread", () =>
  live(
    Effect.gen(function* () {
      let answer = () => {};
      let started = () => {};
      const granting = new Promise<void>((resolve) => (started = resolve));
      const answered = new Promise<void>((resolve) => (answer = resolve));
      const { start, recorded, common, home, fs, path } = yield* twoWorktrees({
        waits: { text: "acl grant", started: () => started(), answer: answered },
      });
      // It listed the worktrees there were, then waits for its grant.
      const starting = yield* start("first", "thread-1").pipe(Effect.forkChild);
      yield* Effect.promise(() => granting);
      const [gitDir, worktree] = [path.join(common, "worktrees", "new"), path.join(home, "new")];
      for (const folder of [gitDir, worktree]) yield* fs.makeDirectory(folder);
      yield* fs.writeFileString(path.join(gitDir, "commondir"), "../..\n");
      yield* fs.writeFileString(path.join(worktree, ".git"), `gitdir: ${gitDir}\n`);
      assert.isTrue(yield* holdNewWorktree(worktree));
      const before = recorded.holders.length;
      const own = yield* start("own", "thread-2", worktree).pipe(Effect.forkChild);
      yield* settles(() => recorded.holders.length > before);
      answer();
      yield* Fiber.join(starting);
      yield* Fiber.join(own);
      // Its own start alone lifts the denial, once what git reads there has one.
      const lifted = recorded.commands.flatMap((line, at) =>
        line[1] === gitDir && line[2] === "/remove:d" && !line.at(-1)!.endsWith(SRT_WIN_FOLDER_DENY)
          ? [at]
          : [],
      );
      const denied = recorded.commands.findIndex(
        (line) => line[1] === path.join(gitDir, "commondir") && line.includes("/deny"),
      );
      assert.isAbove(lifted[0]!, denied);
      assert.isAbove(denied, 0);
    }),
  ),
);

it.effect("denies on Windows a new worktree's git folder to the sandboxes that run", () =>
  live(
    Effect.gen(function* () {
      const { start, denials, common, home, fs, path } = yield* twoWorktrees();
      yield* start("first", "thread-1");
      assert.isTrue(yield* holdsNewWorktrees);
      const made = Effect.fn("made")(function* (name: string, points: string) {
        const gitDir = path.join(common, "worktrees", name);
        const worktree = path.join(home, name);
        yield* fs.makeDirectory(gitDir);
        yield* fs.makeDirectory(worktree);
        yield* fs.writeFileString(path.join(gitDir, "commondir"), points);
        yield* fs.writeFileString(path.join(worktree, ".git"), `gitdir: ${gitDir}\n`);
        return { gitDir, worktree };
      });
      const { gitDir, worktree } = yield* made("third", "../..\n");
      const open = NodeFS.openSync(path.join(gitDir, "commondir"), "r+");
      assert.isTrue(yield* holdNewWorktree(worktree));
      // What a sandbox opened before the denial is no longer the file git reads.
      NodeFS.writeSync(open, "/planted", 0);
      NodeFS.closeSync(open);
      assert.strictEqual(yield* fs.readFileString(path.join(gitDir, "commondir")), "../..\n");
      assert.deepEqual(denials(gitDir), [SRT_WIN_FOLDER_DENY]);
      // Its own thread may write there, and no other.
      yield* start("third", "thread-3", worktree);
      assert.notStrictEqual(denials(gitDir).at(-1), SRT_WIN_FOLDER_DENY);
      // One that a sandbox pointed elsewhere before the denial is not used.
      const led = yield* made("fourth", `${home}/planted`);
      assert.isFalse(yield* holdNewWorktree(led.worktree));
      // Nor one it gave configuration the repository has not got; Git copies what it has.
      yield* fs.writeFileString(path.join(common, "config.worktree"), "[core]\n\tbare = true\n");
      const copied = yield* made("fifth", "../..\n");
      const config = path.join(copied.gitDir, "config.worktree");
      yield* fs.writeFileString(config, "[core]\n");
      assert.isTrue(yield* holdNewWorktree(copied.worktree));
      yield* fs.writeFileString(config, '[filter "x"]\n\tclean = planted\n');
      assert.isFalse(yield* holdNewWorktree(copied.worktree));
      // Nor one whose configuration is there but cannot be read.
      yield* fs.remove(config);
      yield* fs.makeDirectory(config);
      assert.isFalse(yield* holdNewWorktree(copied.worktree));
      yield* fs.remove(config, { recursive: true });
      assert.isTrue(yield* holdNewWorktree(copied.worktree));
    }),
  ),
);

it.effect("leaves on Windows a folder in one that a live thread works in out of grants", () =>
  live(
    Effect.gen(function* () {
      const { start, recorded, denials, home, common } = yield* twoWorktrees();
      // The main checkout first: its .git is kept in place while the worktree's thread starts.
      yield* start("main", "thread-1", NodePath.join(home, "main"));
      const inPlace = denials(common).length;
      yield* start("worktree", "thread-2");
      assert.isFalse(recorded.grants.some((grant) => grant.write.includes(common)));
      assert.lengthOf(denials(common), inPlace);
    }),
  ),
);

it.effect("denies on Windows what git runs before a grant while another agent runs", () =>
  live(
    Effect.gen(function* () {
      const { start, recorded, home, fs, path } = yield* windowsClaude();
      const project = path.join(home, "beside");
      const hooks = path.join(project, ".git", "hooks");
      yield* fs.makeDirectory(hooks, { recursive: true });
      yield* start("first", "thread-1");
      yield* start("second", "thread-2", project);
      const given = recorded.commands.findIndex(
        (line) => recorded.grantedBy.get(line)?.includes(project) === true,
      );
      assert.isTrue(
        recorded.commands
          .slice(0, given)
          .some((line) => line[1] === hooks && line.includes("/deny")),
      );
    }),
  ),
);

it.effect("takes back on Windows a folder whose grant did not finish", () =>
  live(
    Effect.gen(function* () {
      const { claude, command, start, recorded, service, home, fs, path } = yield* windowsClaude({
        srtWin: { ready: true, grantErrors: ["", "cut short"] },
      });
      const folder = path.join(home, "extra");
      yield* fs.makeDirectory(folder);
      yield* start("first", "thread-1");
      yield* service.release("first");
      const { pid } = holderCommands(recorded)[0]!;
      yield* Effect.flip(
        claude({ command, key: "second", thread: "thread-1", writable: [folder] }),
      );
      yield* service.release("second");
      yield* start("third", "thread-1");
      const takes = recorded.commands.filter(
        (line) => line[1] === folder && line[2] === "/remove:g",
      );
      assert.lengthOf(takes, 1);
      assert.isFalse(
        holderCommands(recorded).some((line) => line.kind === "revoke" && line.pid === pid),
      );
    }),
  ),
);

it.effect("leaves only reading on Windows to a thread whose folder another no longer writes", () =>
  live(
    Effect.gen(function* () {
      const { claude, command, recorded, service, home, fs, path } = yield* windowsClaude();
      const folder = path.join(home, "extra");
      yield* fs.makeDirectory(folder);
      const start = (key: string, thread: string, access: "writable" | "readable") =>
        claude({ command, key, thread, [access]: [folder] });
      const narrowed = () =>
        recorded.commands.filter((line) => line[1] === folder && line[2] === "/grant:r");
      yield* start("first", "thread-1", "writable");
      yield* start("writer", "thread-2", "writable");
      yield* service.release("first");
      yield* start("second", "thread-1", "readable");
      assert.deepEqual(narrowed(), []);
      yield* service.release("writer");
      yield* start("reader", "thread-2", "readable");
      assert.deepEqual(
        narrowed().map((line) => line[3]),
        ["*S-1-5-21-1-2-3-1001:(OI)(CI)(RX)"],
      );
    }),
  ),
);

it.effect("leaves a new Windows worktree to its thread's start behind another's long grant", () =>
  live(
    Effect.gen(function* () {
      let answer = () => {};
      let started = () => {};
      const granting = new Promise<void>((resolve) => (started = resolve));
      const answered = new Promise<void>((resolve) => (answer = resolve));
      const { start, service, recorded, home, fs, path } = yield* windowsClaude({
        waits: { text: "acl grant", started: () => started(), answer: answered },
      });
      yield* service.status;
      const starting = yield* start("first", "thread-1").pipe(Effect.forkChild);
      yield* Effect.promise(() => granting);
      const fresh = path.join(home, "fresh");
      yield* fs.makeDirectory(fresh);
      yield* fs.writeFileString(path.join(fresh, ".git"), "gitdir: elsewhere\n");
      const clock = yield* Clock.Clock;
      const impatient: Clock.Clock = Object.create(clock, { sleep: { value: () => Effect.void } });
      yield* prepareIsolatedFolder(fresh, "thread-2").pipe(
        Effect.provideService(Clock.Clock, impatient),
      );
      assert.isFalse(recorded.grants.some(({ write }) => write.includes(fresh)));
      answer();
      yield* Fiber.join(starting);
      yield* start("second", "thread-2", fresh);
      assert.isTrue(recorded.grants.some(({ write }) => write.includes(fresh)));
    }),
  ),
);

it.effect("gives a Windows thread its new worktree before Git fills it", () =>
  live(
    Effect.gen(function* () {
      const openToAll = new Set<string>();
      const { start, recorded, service, settings, denials, home, path, fs } = yield* windowsClaude({
        openToAll,
      });
      yield* service.status;
      const grantsOf = (folder: string) =>
        recorded.grants.filter((grant) => grant.write.includes(folder)).length;
      const [fresh, open] = ["fresh", "open"].map((name) => path.join(home, name));
      openToAll.add(open!);
      for (const folder of [fresh!, open!]) {
        yield* fs.makeDirectory(folder);
        yield* fs.writeFileString(path.join(folder, ".git"), "gitdir: elsewhere\n");
      }
      assert.isTrue(yield* preparesIsolatedFolder("thread-1"));
      yield* prepareIsolatedFolder(fresh!, "thread-1");
      // Another sandboxed thread could write there from now on, but not where git's folder is.
      const commands = recorded.commands.map((line) => [line[1], line.at(-1)].join(" "));
      assert.isBelow(
        commands.indexOf(`${path.join(fresh!, ".git")} ${denials(path.join(fresh!, ".git"))}`),
        recorded.commands.findIndex((line) => recorded.grantedBy.get(line)?.includes(fresh!)),
      );
      assert.lengthOf(denials(path.join(fresh!, ".git")), 1);
      assert.isNotEmpty(yield* isolatedGitConfig(fresh!));
      const holders = recorded.holders.length;
      yield* start("first", "thread-1", fresh!);
      assert.strictEqual(grantsOf(fresh!), 1);
      assert.lengthOf(recorded.holders, holders);
      // Where every user may delete what a folder holds, a denial does not keep .git.
      yield* prepareIsolatedFolder(open!, "thread-2");
      assert.strictEqual(grantsOf(open!), 0);
      // Not for a thread that runs without the sandbox, by its own choice or the setting.
      yield* settings.updateSettings({
        threadIsolationOverrides: byThread({ "thread-3": { disabled: true } }),
      });
      assert.isFalse(yield* preparesIsolatedFolder("thread-3"));
      yield* settings.updateSettings({ threadIsolation: false });
      assert.isFalse(yield* preparesIsolatedFolder("thread-4"));
    }),
  ),
);

/** A repository with two worktrees: the thread's, whose folder is the harness's, and `second`. */
const twoWorktrees = (options: Partial<Parameters<typeof isolation>[0]> = {}) =>
  Effect.gen(function* () {
    const harness = yield* windowsClaude({ git: "worktree", ...options });
    const { home, fs, path } = harness;
    const other = path.join(home, "main", ".git", "worktrees", "other");
    const second = path.join(home, "second");
    yield* fs.makeDirectory(second);
    yield* fs.writeFileString(path.join(other, "commondir"), "../..");
    yield* fs.writeFileString(path.join(second, ".git"), `gitdir: ${other}\n`);
    const common = path.join(home, "main", ".git");
    return { ...harness, other, second, common, own: path.join(common, "worktrees", "project") };
  });

it.effect("keeps on Windows a running thread's watch while another's worktree is removed", () =>
  live(
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const system = yield* files.makeTempDirectoryScoped();
      const said = `${yield* files.makeTempDirectoryScoped()}/denied`;
      yield* files.writeFileString(
        `${system}\\System32\\icacls.exe`,
        `#!/bin/sh\necho "$1" >> "${said}"\n`,
        { mode: 0o755 },
      );
      let started = () => {};
      let answer = () => {};
      const handing = new Promise<void>((resolve) => (started = resolve));
      const { start, service, second, common, fs, path } = yield* twoWorktrees({
        environment: { SystemRoot: system },
        waits: {
          text: "hand-back",
          started: () => started(),
          answer: new Promise<void>((resolve) => (answer = resolve)),
        },
      });
      yield* start("works", "thread-1");
      yield* start("ends", "thread-2", second);
      const release = yield* service.release("ends").pipe(Effect.forkChild);
      yield* Effect.promise(() => handing);
      yield* Effect.scoped(leaveIsolatedFolder(second));
      answer();
      yield* Fiber.join(release);
      // The end of a run without a thread lets go of what nobody uses.
      yield* start("run", undefined);
      yield* service.release("run");
      const info = path.join(common, "info");
      yield* fs.rename(info, `${info}-old`);
      yield* fs.makeDirectory(info);
      yield* settles(
        () => NodeFS.existsSync(said) && NodeFS.readFileSync(said, "utf8").includes(info),
      );
    }),
  ),
);

it.effect("grants a folder again on Windows each time a relaunch changes its kind of access", () =>
  live(
    Effect.gen(function* () {
      const { claude, command, recorded, home, fs, path } = yield* windowsClaude();
      const folder = path.join(home, "extra");
      yield* fs.makeDirectory(folder);
      for (const kind of ["writable", "readable", "writable"] as const) {
        const before = recorded.grants.length;
        yield* claude({ command, key: "k", [kind]: [folder] });
        const grant = recorded.grants.slice(before).at(-1)!;
        assert.include(kind === "writable" ? grant.write : grant.read, folder);
      }
    }),
  ),
);

it.effect("denies a worktree's git folder again after a start in it failed", () =>
  live(
    Effect.gen(function* () {
      const { start, denials, service, other, second } = yield* twoWorktrees({
        srtWin: { ready: true, grantErrors: ["", "no such folder"] },
      });
      yield* start("first", "thread-1");
      const before = denials(other).length;
      yield* Effect.flip(start("second", "thread-2", second));
      yield* service.release("second");
      assert.strictEqual(denials(other).at(-1), SRT_WIN_FOLDER_DENY);
      assert.isAbove(denials(other).length, before);
    }),
  ),
);

it.effect("denies a kept worktree's git folder again after a run without a thread", () =>
  live(
    Effect.gen(function* () {
      const { start, claude, command, denials, service, settings, home, other, second, path } =
        yield* twoWorktrees();
      yield* settings.updateSettings({
        threadIsolationPolicy: { keptFolders: [path.join(home, "main")] },
      });
      yield* start("first", "thread-1");
      yield* claude({ command, key: "run", thread: undefined, cwd: second });
      assert.strictEqual(denials(other).at(-1), "(DE)");
      yield* service.release("run");
      assert.strictEqual(denials(other).at(-1), SRT_WIN_FOLDER_DENY);
    }),
  ),
);

it.effect("records on Windows the project folders it denies, none of its own", () =>
  live(
    Effect.gen(function* () {
      const { start, service, stateDir, cwd, fs, path } = yield* windowsClaude();
      const records = path.join(stateDir, "isolation-denials");
      const recordedFolders = Effect.gen(function* () {
        const names = yield* fs.readDirectory(records);
        return yield* Effect.forEach(names, (name) => fs.readFileString(path.join(records, name)));
      });
      yield* fs.makeDirectory(records, { recursive: true });
      yield* fs.writeFileString(path.join(records, "gone"), path.join(stateDir, "gone"));
      for (const key of ["first", "second"]) {
        yield* start(key, "thread-1");
        yield* service.release(key);
        assert.sameMembers(
          yield* recordedFolders,
          ["hooks", "info", "modules"].map((name) => path.join(cwd, ".git", name)),
        );
      }
    }),
  ),
);

it.effect("denies a folder again on Windows once it was replaced", () =>
  live(
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const system = yield* files.makeTempDirectoryScoped();
      const answers = yield* files.makeTempDirectoryScoped();
      // A stand-in for icacls.exe, at the path the server builds, that says what it was given.
      yield* files.writeFileString(
        `${system}\\System32\\icacls.exe`,
        `#!/bin/sh\necho "$@" > "${answers}/new" && mv "${answers}/new" "${answers}/args"\n`,
        { mode: 0o755 },
      );
      const { start, cwd, fs, path } = yield* windowsClaude({
        environment: { SystemRoot: system },
      });
      const hooks = path.join(cwd, ".git", "hooks");
      yield* start("first", "thread-1");
      const answered = new Promise<void>((resolve) => {
        const watch = NodeFS.watch(answers, (_event, name) => {
          if (name !== "args") return;
          watch.close();
          resolve();
        });
      });
      yield* fs.rename(hooks, `${hooks}-old`);
      yield* Effect.promise(() => answered);
      const args = yield* fs.readFileString(path.join(answers, "args"));
      assert.isTrue(args.startsWith(`${hooks} /remove:d`));
      assert.isTrue(args.trim().endsWith(SRT_WIN_FOLDER_DENY));
    }),
  ),
);

it.effect("leaves on Windows a checkout's index to its own thread, whatever worktrees deny", () =>
  live(
    Effect.gen(function* () {
      const files = yield* FileSystem.FileSystem;
      const system = yield* files.makeTempDirectoryScoped();
      const answers = yield* files.makeTempDirectoryScoped();
      // What a guard runs. It says so at once, and ends once nothing named `hold` is there.
      yield* files.writeFileString(
        `${system}\\System32\\icacls.exe`,
        `#!/bin/sh\necho "$@" >> "${answers}/icacls"\nwhile [ -e "${answers}/hold" ]; do sleep 0.02; done\n`,
        { mode: 0o755 },
      );
      const { start, denials, service, home, fs, path } = yield* twoWorktrees({
        environment: { SystemRoot: system },
      });
      const main = path.join(home, "main");
      const [index, head, config] = ["index", "HEAD", "config"].map((name) =>
        path.join(main, ".git", name),
      ) as [string, string, string];
      const said = path.join(answers, "icacls");
      const lines = () => (NodeFS.existsSync(said) ? NodeFS.readFileSync(said, "utf8") : "");
      const says = (text: string) =>
        Effect.promise(() => expect.poll(lines, { timeout: 5_000 }).toContain(text));
      const replace = (file: string) =>
        fs
          .writeFileString(`${file}.lock`, "")
          .pipe(Effect.andThen(fs.rename(`${file}.lock`, file)));

      // Ended whoever left it: an older version kept no note of it.
      yield* start("main", "thread-2", main);
      for (const state of [index, head]) assert.deepEqual(denials(state), [undefined]);
      assert.isDefined(denials(config).at(-1));
      // Nor does a worktree's thread deny it now, at its start or once git has put another there.
      yield* start("worktree", "thread-1");
      assert.lengthOf(denials(index), 1);
      yield* replace(index);
      yield* replace(config);
      yield* says(config);
      assert.notInclude(lines(), index);
      // Once its own threads have left, the worktree's is denied it again.
      yield* start("beside", "thread-3", main);
      yield* service.release("main");
      assert.isUndefined(denials(index).at(-1));
      yield* service.release("beside");
      for (const state of [index, head]) assert.isDefined(denials(state).at(-1));
      // A guard that denies the next one while a thread starts there takes that back.
      yield* fs.writeFileString(path.join(answers, "hold"), "");
      yield* replace(index);
      yield* says(`${index} /remove:d`);
      yield* start("back", "thread-2", main);
      assert.isUndefined(denials(index).at(-1));
      yield* fs.remove(path.join(answers, "hold"));
      yield* Effect.promise(() =>
        expect
          .poll(() => lines().trim().split("\n").at(-1), { timeout: 5_000 })
          .toMatch(/index \/remove:d \S+$/),
      );
    }),
  ),
);

it.effect("ends on Windows a denial no live launch holds, in a folder the thread may write", () =>
  live(
    Effect.gen(function* () {
      const { start, denials, stateDir, home, cwd, fs, path } = yield* windowsClaude();
      const records = path.join(stateDir, "isolation-denials");
      yield* fs.makeDirectory(records, { recursive: true });
      const [left, elsewhere] = [path.join(cwd, ".opencode"), path.join(home, "other")];
      for (const [index, folder] of [left, elsewhere].entries()) {
        yield* fs.makeDirectory(folder);
        yield* fs.writeFileString(path.join(records, String(index)), folder);
      }
      yield* start("first", "thread-1");
      assert.deepEqual(denials(left), [undefined]);
      assert.deepEqual(denials(elsewhere), []);
      assert.isFalse(yield* fs.exists(path.join(records, "0")));
      // What a live launch holds stays denied when another starts beside it.
      yield* start("second", "thread-2");
      assert.notInclude(denials(path.join(cwd, ".git", "hooks")), undefined);
    }),
  ),
);

it.effect("refuses a Windows start whose folder could not be denied", () =>
  live(
    Effect.gen(function* () {
      const { start } = yield* windowsClaude({ timesOut: ["hooks /remove:d"] });
      const refusal = yield* Effect.flip(start("first", "thread-1"));
      assert.match(refusal.message, /could not keep the sandbox from writing .*hooks/);
    }),
  ),
);

it.effect(
  "denies on Windows other worktrees' git folders, but not one a live thread works in",
  () =>
    live(
      Effect.gen(function* () {
        const { start, denials, service, home, cwd, fs, path } = yield* windowsClaude({
          git: "worktree",
        });
        const worktrees = path.join(home, "main", ".git", "worktrees");
        const [own, other, idle] = ["project", "other", "idle"].map((n) => path.join(worktrees, n));
        const second = path.join(home, "second");
        yield* fs.makeDirectory(second);
        yield* fs.makeDirectory(idle!);
        yield* fs.writeFileString(path.join(other!, "commondir"), "../..");
        yield* fs.writeFileString(path.join(second, ".git"), `gitdir: ${other}\n`);
        yield* start("first", "thread-1");
        assert.deepEqual(denials(own!), ["(DE)"]);
        assert.deepEqual(denials(other!), [SRT_WIN_FOLDER_DENY]);
        // The thread of the denied worktree gets its folder back, and leaves the first's alone.
        yield* start("second", "thread-2", second);
        assert.deepEqual(denials(other!).slice(1), ["(DE)"]);
        assert.deepEqual(denials(own!), ["(DE)"]);
        // Another start beside it does not take it again.
        const before = denials(other!).length;
        yield* start("third", "thread-1", cwd);
        assert.lengthOf(denials(other!), before);
        // Its release does at once, for the threads still running, unless another works there too.
        yield* start("beside", "thread-3", second);
        const beside = denials(other!).length;
        yield* service.release("second");
        assert.lengthOf(denials(other!), beside);
        yield* service.release("beside");
        assert.deepEqual(denials(other!).slice(beside), [SRT_WIN_FOLDER_DENY]);
        assert.notInclude(denials(idle!), undefined);
      }),
    ),
);

it.effect("knows a live worktree's git folder on Windows by another spelling of its path", () =>
  live(
    Effect.gen(function* () {
      const { start, denials, home, cwd, fs, path } = yield* windowsClaude({ git: "worktree" });
      const other = path.join(home, "main", ".git", "worktrees", "other");
      const second = path.join(home, "second");
      yield* fs.makeDirectory(second);
      yield* fs.symlink(path.join(home, "main"), path.join(home, "alias"));
      yield* fs.writeFileString(path.join(other, "commondir"), "../..");
      yield* fs.writeFileString(
        path.join(second, ".git"),
        `gitdir: ${path.join(home, "alias", ".git", "worktrees", "other")}\n`,
      );
      yield* start("first", "thread-2", second);
      yield* start("second", "thread-1", cwd);
      assert.deepEqual(denials(other), []);
    }),
  ),
);

it.effect(
  "grants a kept worktree's git folder itself where a denial above outranks the kept one",
  () =>
    live(
      Effect.gen(function* () {
        const { start, recorded, settings, home, cwd, fs, path } = yield* windowsClaude({
          git: "separate",
        });
        // A submodule's checkout: its git folder lies in the repository's own .git/modules.
        const modules = path.join(home, "super", ".git", "modules");
        const gitDir = path.join(modules, "sub");
        yield* fs.makeDirectory(gitDir, { recursive: true });
        yield* fs.writeFileString(path.join(gitDir, "config"), "");
        yield* fs.writeFileString(path.join(cwd, ".git"), `gitdir: ${gitDir}\n`);
        yield* settings.updateSettings({
          threadIsolationPolicy: { keptFolders: [cwd, path.join(home, "super")] },
        });
        yield* start("first", "thread-1");
        // The repository's own protection, kept as well, denies its .git/modules.
        assert.include(recorded.grants.at(-1)!.write, gitDir);
        assert.notInclude(recorded.grants.at(-1)!.write, cwd);
      }),
    ),
);

it.effect(
  "holds the .git of a Windows folder without git by an empty file, gone with its last use",
  () =>
    live(
      Effect.gen(function* () {
        const { start, denials, recorded, service, stateDir, cwd, fs, path } = yield* windowsClaude(
          {
            git: "none",
          },
        );
        const dotGit = path.join(cwd, ".git");
        yield* start("first", "thread-1");
        yield* start("second", "thread-2");
        assert.strictEqual(yield* fs.readFileString(dotGit), "");
        assert.lengthOf(denials(dotGit), 2);
        assert.deepEqual(paths(lastWrap(recorded).denyWrite), []);
        yield* service.release("first");
        assert.isTrue(yield* fs.exists(dotGit));
        yield* service.release("second");
        assert.isFalse(yield* fs.exists(dotGit));
        assert.deepEqual(
          yield* fs.readDirectory(path.join(stateDir, "isolation-placeholders")),
          [],
        );
      }),
    ),
);

it.effect(
  "keeps on Windows an empty .git it did not make, and leaves one it cannot to srt-win",
  () =>
    live(
      Effect.gen(function* () {
        const { start, recorded, service, stateDir, home, cwd, fs, path } = yield* windowsClaude({
          git: "none",
        });
        const dotGit = path.join(cwd, ".git");
        yield* fs.writeFileString(dotGit, "");
        yield* start("first", "thread-1");
        yield* service.release("first");
        assert.isTrue(yield* fs.exists(dotGit));
        const bare = path.join(home, "bare");
        yield* fs.makeDirectory(bare);
        yield* fs.writeFileString(path.join(stateDir, "isolation-placeholders"), "");
        yield* start("second", "thread-2", bare);
        assert.deepEqual([...paths(lastWrap(recorded).denyWrite)], [path.join(bare, ".git")]);
      }),
    ),
);

it.effect(
  "clears at the next Windows start the empty .git a killed server left, never a real one",
  () =>
    live(
      Effect.gen(function* () {
        const files = yield* FileSystem.FileSystem;
        const base = yield* files.realPath(yield* files.makeTempDirectoryScoped());
        const [left, real] = [NodePath.join(base, "left"), NodePath.join(base, "real")];
        yield* files.makeDirectory(left);
        yield* files.makeDirectory(real);
        yield* files.writeFileString(NodePath.join(left, ".git"), "");
        yield* files.writeFileString(NodePath.join(real, ".git"), "gitdir: elsewhere\n");
        const records = NodePath.join(base, "userdata", "isolation-placeholders");
        yield* files.makeDirectory(records, { recursive: true });
        yield* files.writeFileString(NodePath.join(records, "a"), NodePath.join(left, ".git"));
        yield* files.writeFileString(NodePath.join(records, "b"), NodePath.join(real, ".git"));
        const { start, stateDir } = yield* windowsClaude({ baseDir: base });
        assert.strictEqual(NodePath.join(stateDir, "isolation-placeholders"), records);
        yield* start("first", "thread-1");
        assert.isFalse(yield* files.exists(NodePath.join(left, ".git")));
        assert.isTrue(yield* files.exists(NodePath.join(real, ".git")));
      }),
    ),
);

it.effect("notices srt-win removed while the server runs, and offers Set up again", () =>
  live(
    Effect.gen(function* () {
      const srtWin = { ready: true };
      const { service, recorded } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin,
      });
      assert.strictEqual((yield* service.status)?.backend, "srt");
      srtWin.ready = false;
      const changes = yield* service.subscribeChanges;
      const changed = yield* Stream.runHead(changes).pipe(Effect.forkChild);
      // The answer stands until it is looked at again in the background.
      yield* TestClock.adjust("6 minutes");
      assert.strictEqual((yield* service.status)?.backend, "srt");
      yield* Fiber.join(changed);
      const status = yield* service.status;
      assert.strictEqual(status?.backend, null);
      assert.isTrue(status?.canSetUp);
      assert.strictEqual(recorded.resets, 1);
    }),
  ),
);

it.effect("keeps one idle Windows sign-in only while isolation is on and installed", () =>
  live(
    Effect.gen(function* () {
      let active = 0;
      let started = 0;
      const firstStop = Promise.withResolvers<void>();
      const restarted = Promise.withResolvers<void>();
      const prompt = Promise.withResolvers<void>();
      const cancel = Promise.withResolvers<void>();
      const srtWin = {
        ready: true,
        uninstall: "cancel" as "ok" | "cancel",
        keepSignedIn: Effect.callback<void>(() => {
          active++;
          started++;
          if (started === 2) restarted.resolve();
          return Effect.sync(() => {
            active--;
            firstStop.resolve();
          });
        }),
      };
      const { service, settings } = yield* isolation({
        enabled: true,
        streamsSettings: true,
        tools: [],
        platform: "win32",
        srtWin,
        waits: { text: "uninstall", started: prompt.resolve, answer: cancel.promise },
      });
      yield* service.status;
      yield* service.status;
      yield* turns;
      assert.strictEqual(active, 1);
      assert.strictEqual(started, 1);
      yield* settings.updateSettings({ threadIsolation: false });
      yield* Effect.promise(() => firstStop.promise);
      assert.strictEqual(active, 0);
      yield* settings.updateSettings({ threadIsolation: true });
      yield* Effect.promise(() => restarted.promise);
      assert.strictEqual(active, 1);
      const removing = yield* service.remove.pipe(Effect.forkChild);
      yield* Effect.promise(() => prompt.promise);
      // A settings change during the administrator prompt must not start another reader.
      yield* settings.updateSettings({ threadIsolation: false });
      yield* settings.updateSettings({ threadIsolation: true });
      yield* turns;
      assert.strictEqual(active, 0);
      assert.strictEqual(started, 2);
      cancel.resolve();
      assert.strictEqual(yield* Fiber.join(removing), "cancelled");
      yield* turns;
      assert.strictEqual(active, 1);
      assert.strictEqual(started, 3);
      srtWin.uninstall = "ok";
      assert.strictEqual(yield* service.remove, "done");
      assert.strictEqual(active, 0);
    }),
  ),
);

it.effect("removes srt-win from the app, the way out of setting it up", () =>
  live(
    Effect.gen(function* () {
      const srtWin = { ready: true, uninstall: "cancel" as "ok" | "cancel" | "fail" };
      const { service, recorded, srtWinProgram } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin,
      });
      const before = yield* service.status;
      assert.isTrue(before?.canRemove);
      assert.strictEqual(yield* service.remove, "cancelled");
      assert.deepEqual(yield* service.status, before);
      srtWin.uninstall = "fail";
      assert.include((yield* Effect.flip(service.remove)).message, "access denied");
      srtWin.uninstall = "ok";
      assert.strictEqual(yield* service.remove, "done");
      assert.deepInclude(recorded.commands, [srtWinProgram, "uninstall"]);
      const after = yield* service.status;
      assert.strictEqual(after?.backend, null);
      assert.isTrue(after?.canSetUp);
      assert.isUndefined(after?.canRemove);
      assert.strictEqual(recorded.resets, 1);
    }),
  ),
);

it.effect("sets srt up on Windows from the app, and looks again at what runs", () =>
  live(
    Effect.gen(function* () {
      const srtWin = { ready: false, install: "cancel" as "ok" | "cancel" | "fail" };
      const { service, recorded, stateDir, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin,
      });
      // The bridge prepared before runs threads meanwhile, and setting srt up is offered.
      yield* preparedWindows(fs, path, stateDir);
      const before = yield* service.status;
      assert.strictEqual(before?.backend, "srt");
      assert.isTrue(before?.canSetUp);
      // Nothing of srt-win's is there to remove while the bridge runs threads.
      assert.isUndefined(before?.canRemove);
      // Dismissing the administrator prompt changes nothing.
      assert.strictEqual(yield* service.setUp, "cancelled");
      assert.deepEqual(yield* service.status, before);
      srtWin.install = "fail";
      assert.include((yield* Effect.flip(service.setUp)).message, "srt-win install timed out");
      srtWin.install = "ok";
      assert.strictEqual(yield* service.setUp, "done");
      assert.strictEqual(recorded.installs, 3);
      const after = yield* service.status;
      assert.strictEqual(after?.backend, "srt");
      assert.isUndefined(after?.canSetUp);
      assert.strictEqual(recorded.initialized.length, 1);
    }),
  ),
);

it.effect("runs every other provider on Windows under srt-win too, its own folder writable", () =>
  live(
    Effect.gen(function* () {
      const { service, wrap, recorded, home, bin, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
        environment: { GITHUB_TOKEN: "server's own" },
      });
      const grokExe = path.join(home, ".local", "bin", "grok.exe");
      const own = path.join(home, ".grok");
      yield* fs.makeDirectory(path.dirname(grokExe), { recursive: true });
      yield* fs.makeDirectory(own);
      yield* fs.writeFileString(grokExe, "");
      const launch = yield* wrap({
        provider: "grok",
        command: grokExe,
        args: ["acp"],
        env: { PATH: bin, GITHUB_TOKEN: "server's own", PROVIDER_API_KEY: "set for this provider" },
        key: "grok-1",
      });
      assert.strictEqual(launch?.backend, "srt");
      const parts = srtWinParts(launch!.args);
      assert.deepEqual(parts.argv, [grokExe, "acp"]);
      assert.notStrictEqual(parts.env.HOME, home);
      assert.isUndefined(parts.env.GITHUB_TOKEN);
      assert.strictEqual(parts.env.PROVIDER_API_KEY, "set for this provider");
      const grant = recorded.grants.at(-1)!;
      assert.include(grant.write, own);
      assert.notInclude([...grant.read, ...grant.write], home);
      assert.isUndefined((yield* service.status)?.threads);
      yield* service.release("grok-1");
      const reopened = yield* wrap({
        provider: "grok",
        command: grokExe,
        args: ["acp"],
        key: "grok-1",
      });
      assert.notStrictEqual(srtWinParts(reopened!.args).env.HOME, parts.env.HOME);
    }),
  ),
);

it.effect(
  "runs OpenCode's server on Windows under srt-win, reaching a model served on this machine",
  () =>
    live(
      Effect.gen(function* () {
        const port = yield* localModel;
        const at = `127.0.0.1:${port}`;
        const files = yield* FileSystem.FileSystem;
        const data = yield* files.realPath(yield* files.makeTempDirectoryScoped());
        // What the server holds too and passes on: the launch's all the same.
        const shared = { OPENCODE_SERVER_PASSWORD: "p", XDG_DATA_HOME: data };
        const { service, wrap, recorded, home, bin, stateDir, cwd, fs, path } = yield* isolation({
          enabled: true,
          tools: [],
          platform: "win32",
          srtWin: { ready: true },
          environment: shared,
        });
        const configDir = path.join(home, "opencode-config");
        yield* fs.makeDirectory(configDir);
        yield* fs.writeFileString(path.join(cwd, "opencode.json"), "{}");
        // Its server is started sandboxed, so its session is admitted unmarked.
        yield* service.check({
          driver: opencode,
          thread: "thread-1",
          key: "opencode-0",
          session: "opencode-session",
        });
        assert.isUndefined((yield* service.status)?.threads);
        const exe = path.join(home, ".local", "bin", "opencode.exe");
        yield* fs.makeDirectory(path.dirname(exe), { recursive: true });
        yield* fs.writeFileString(exe, "");
        const serve = (key: string, env: Record<string, string>) =>
          wrap({
            provider: "opencode",
            command: exe,
            args: ["serve"],
            env: {
              PATH: bin,
              ...shared,
              OPENCODE_CONFIG_DIR: configDir,
              OPENCODE_CONFIG_CONTENT: JSON.stringify({
                provider: { local: { options: { baseURL: `http://${at}/v1` } } },
              }),
              ...env,
            },
            hosts: [at],
            key,
          });
        const launch = yield* serve("opencode-1", {});
        assert.strictEqual(launch?.backend, "srt");
        assert.strictEqual(launch?.thisMachine, THIS_MACHINE);
        const { env } = srtWinParts(launch!.args);
        assert.strictEqual(env.OPENCODE_SERVER_PASSWORD, "p");
        // OpenCode sends none of this machine's addresses through its proxy: it is told the name.
        assert.include(env.OPENCODE_CONFIG_CONTENT, `http://${THIS_MACHINE}:${port}/v1`);
        assert.notInclude(env.OPENCODE_CONFIG_CONTENT, at);
        const proxy = /^http:\/\/([^:@]+):x@127\.0\.0\.1:(\d+)$/.exec(env.HTTP_PROXY!)!;
        assert.match(
          yield* proxyGet(Number(proxy[2]), `${THIS_MACHINE}:${port}`, proxy[1]!),
          /^HTTP\/1\.1 200[^]*model says hello/,
        );
        // An XDG folder the launch moves is its own where it is; the others, made if missing, are
        // linked from the home folder.
        const config = path.join(home, ".config", "opencode");
        assert.strictEqual(env.XDG_DATA_HOME, data);
        assert.isUndefined(env.XDG_CONFIG_HOME);
        assert.strictEqual(yield* fs.readLink(path.join(env.HOME!, ".config", "opencode")), config);
        const grant = recorded.grants.at(-1)!;
        assert.includeMembers(grant.write, [
          path.join(data, "opencode"),
          path.join(home, ".local", "state", "opencode"),
          path.join(home, ".cache", "opencode"),
        ]);
        assert.notInclude(grant.write, path.join(home, ".local", "share", "opencode"));
        // A launch takes the hosts it may reach from its configuration: the sandbox only reads it.
        assert.strictEqual(env.OPENCODE_CONFIG_DIR, configDir);
        assert.includeMembers(grant.read, [config, configDir]);
        assert.notIncludeMembers(grant.write, [config, configDir]);
        // T3 Code asks an OpenCode outside any sandbox about this folder too, which loads the
        // project's configuration: the thread does not rewrite it. None is made where none is.
        // The file is denied by its own entry, not by srt-win.
        const denied = recorded.commands
          .filter((line) => line.includes("/deny"))
          .map((line) => line[1]);
        assert.include(denied, path.join(cwd, "opencode.json"));
        assert.notInclude(denied, path.join(cwd, ".opencode"));
        assert.notInclude(paths(lastWrap(recorded).denyWrite), path.join(cwd, ".opencode"));
        // srt-win's account resolves those links, so it examines the folders above them too.
        const examined = recorded.commands.find((line) =>
          line.some((part) => part.endsWith("srt-win-examine.ps1")),
        );
        assert.includeMembers(examined as Array<string>, [
          path.join(home, ".config"),
          path.join(home, ".local", "state"),
          path.join(home, ".local"),
        ]);
        // An XDG folder is the owner's input, held to the rules of any folder they name.
        const inData = path.join(stateDir, "xdg");
        assert.include(
          (yield* Effect.flip(serve("opencode-2", { XDG_DATA_HOME: inData }))).message,
          `XDG_DATA_HOME (${inData}): it holds or lies in T3 Code's own data`,
        );
      }),
    ),
);

it.effect("runs srt on macOS with the Mac's own system folders, and no Docker there", () =>
  live(
    Effect.gen(function* () {
      const { service, wrap, recorded } = yield* isolation({
        enabled: true,
        tools: ["docker", "socat"],
        platform: "darwin",
      });
      const status = yield* service.status;
      assert.strictEqual(status?.backend, "srt");
      assert.include(status?.docker.unavailable, "which macOS does not have");
      const launch = yield* wrap();
      assert.strictEqual(launch?.backend, "srt");
      const read = paths(lastWrap(recorded).allowRead);
      assert.includeMembers(read, ["/System", "/Library", "/private/etc"]);
      assert.notInclude(read, "/lib64");
      // Docker's command is never asked on a Mac.
      assert.isFalse(recorded.commands.some(([command]) => command?.endsWith("docker")));
    }),
  ),
);

/** Threads' own isolation choices, keyed by the thread ids the harness launches. */
const byThread = (entries: Record<string, ThreadIsolationOverride>) =>
  entries as Record<ThreadId, ThreadIsolationOverride>;

/** Folders the owner names for isolated threads, outside any thread's own. */
const ownerFolders = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
  const shared = path.join(root, "shared");
  const reference = path.join(root, "reference");
  yield* fs.makeDirectory(shared);
  yield* fs.makeDirectory(reference);
  return {
    shared,
    reference,
    settings: {
      threadIsolationPolicy: {
        writableFolders: [shared],
        readableFolders: [reference],
        environment: ["EXTRA_TOKEN"],
      },
      // The second thread narrows the global choices; what it leaves out it takes from them.
      threadIsolationOverrides: byThread({ "thread-2": { writableFolders: [], environment: [] } }),
    },
  };
});

it.effect("holds and records a writable repository's git as the thread's own folder's", () =>
  live(
    Effect.gen(function* () {
      const { shared, settings } = yield* ownerFolders;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const dotGit = path.join(shared, ".git");
      yield* fs.makeDirectory(dotGit);
      const { wrap, recorded } = yield* isolation({ enabled: true, tools: [], settings });
      assert.deepEqual(yield* isolatedGitConfig(shared), []);
      yield* wrap();
      const filesystem = lastWrap(recorded);
      assert.includeMembers(paths(filesystem.allowWrite), [shared, dotGit]);
      assert.includeMembers(
        paths(filesystem.denyWrite),
        ["config", "config.worktree", "commondir", "hooks", "info", "modules"].map((name) =>
          path.join(dotGit, name),
        ),
      );
      assert.deepInclude(yield* isolatedGitConfig(shared), ["core.fsmonitor", "false"]);
    }),
  ),
);

it.effect("leaves a worktree thread its own git folder when its main checkout is writable", () =>
  live(
    Effect.gen(function* () {
      const { wrap, recorded, settings, home, path } = yield* isolation({
        enabled: true,
        tools: [],
        git: "worktree",
      });
      const main = path.join(home, "main");
      yield* settings.updateSettings({ threadIsolationPolicy: { writableFolders: [main] } });
      yield* wrap();
      const denied = paths(lastWrap(recorded).denyWrite);
      const worktrees = path.join(main, ".git", "worktrees");
      assert.notInclude(denied, path.join(worktrees, "project"));
      assert.includeMembers(denied, [
        path.join(worktrees, "other"),
        path.join(main, ".git", "config"),
      ]);
    }),
  ),
);

it.effect("mounts a worktree thread's git folders once when its main checkout is writable", () =>
  live(
    Effect.gen(function* () {
      const { wrap, settings, home, path, bin } = yield* isolation({
        enabled: true,
        srtRuns: { ok: false },
        tools: ["docker", "socat"],
        git: "worktree",
      });
      const main = path.join(home, "main");
      yield* settings.updateSettings({ threadIsolationPolicy: { writableFolders: [main] } });
      const linked = path.join(main, "names.txt");
      yield* (yield* FileSystem.FileSystem).writeFileString(linked, "names");
      const launch = yield* wrap({ env: { PATH: bin }, folders: [linked] });
      assert.strictEqual(launch?.backend, "docker");
      // Docker refuses a container whose folder is mounted twice.
      const targets = launch!.args.flatMap((arg) => /(?:^|,)dst=([^,]+)/.exec(arg)?.[1] ?? []);
      assert.include(targets, path.join(main, ".git"));
      assert.include(targets, main);
      assert.notInclude(targets, linked);
      assert.deepStrictEqual(
        targets.filter((target, index) => targets.indexOf(target) !== index),
        [],
      );
    }),
  ),
);

it.effect("gives srt threads the owner's folders and variables, and a thread its own choice", () =>
  live(
    Effect.gen(function* () {
      const { shared, reference, settings } = yield* ownerFolders;
      const { wrap, recorded, bin } = yield* isolation({ enabled: true, tools: [], settings });
      const env = { PATH: bin, OPENAI_API_KEY: "o", GITHUB_TOKEN: "g", EXTRA_TOKEN: "x" };
      const first = yield* wrap({ env });
      const filesystem = lastWrap(recorded);
      assert.include(paths(filesystem.allowWrite), shared);
      assert.include(paths(filesystem.allowRead), reference);
      assert.notInclude(paths(filesystem.allowWrite), reference);
      assert.strictEqual(first?.env.EXTRA_TOKEN, "x");
      // A variable nobody named stays out, as before any policy.
      assert.isUndefined(first?.env.GITHUB_TOKEN);
      const second = yield* wrap({ env, key: "session-2", thread: "thread-2" });
      const narrowed = lastWrap(recorded);
      assert.notInclude(paths(narrowed.allowWrite), shared);
      assert.notInclude(paths(narrowed.allowRead), shared);
      assert.include(paths(narrowed.allowRead), reference);
      assert.isUndefined(second?.env.EXTRA_TOKEN);
    }),
  ),
);

const group = (allows: Partial<ThreadIsolationGroup>): ThreadIsolationGroup => ({
  name: "Mobile",
  hosts: [],
  sharedPorts: [],
  readableFolders: [],
  writableFolders: [],
  environment: [],
  ...allows,
});

it("adds a thread's groups to its policy, and nothing for a group that is gone", () => {
  const { threadIsolationPolicy, threadIsolationOverrides } = DEFAULT_SERVER_SETTINGS;
  const settings = {
    threadIsolationPolicy: {
      ...threadIsolationPolicy,
      groups: ["a"],
      hosts: ["base.example:443"],
      readableFolders: ["/both"],
      keptFolders: ["/kept"],
      deniedPaths: ["/secret"],
    },
    threadIsolationOverrides: {
      ...threadIsolationOverrides,
      ...byThread({
        own: { groups: ["b", "gone"], hosts: [] },
        none: { groups: ["gone"] },
        valued: { groups: ["b"], environment: ["sdk=/mine", "JAVA_HOME"] },
      }),
    },
    threadIsolationGroups: {
      a: group({ hosts: ["a.example:443", "base.example:443"], sharedPorts: ["5037", "8081"] }),
      b: group({
        readableFolders: ["/kept", "/sdk"],
        writableFolders: ["/both", "/absent"],
        environment: ["SDK=/sdk", "ABSENT=/absent", "JAVA_HOME"],
      }),
    },
  };
  const inherited = effectivePolicy(settings, ["child"]).policy;
  assert.deepEqual(inherited.hosts, ["base.example:443", "a.example:443"]);
  assert.deepEqual(inherited.sharedPorts, ["5037", "9222", "8081"]);
  // An administrator's lock on the shared ports holds against a group anyone may edit.
  for (const [locked, ports] of [
    [["threadIsolationPolicy.sharedPorts"], ["5037", "9222"]],
    [["threadIsolationPolicy"], ["5037", "9222"]],
    [
      ["threadIsolationPolicy.sharedPorts", "threadIsolationGroups"],
      ["5037", "9222", "8081"],
    ],
    [["threadIsolationPolicy.hosts"], ["5037", "9222", "8081"]],
  ] as const) {
    const { policy } = effectivePolicy(settings, ["child"], undefined, { lockedSettings: locked });
    assert.deepEqual(policy.sharedPorts, ports);
    assert.deepEqual(policy.hosts, ["base.example:443", "a.example:443"]);
  }
  // A thread's own groups replace the global ones, as its other lists do.
  const own = effectivePolicy(settings, ["child", "own"], new Set(["/absent"])).policy;
  assert.deepEqual(own.hosts, []);
  assert.deepEqual(own.sharedPorts, ["5037", "9222"]);
  // Each folder is given once, with its widest access.
  assert.deepEqual(own.writableFolders, ["/both"]);
  assert.deepEqual(own.readableFolders, ["/sdk"]);
  assert.deepEqual(own.environment, ["SDK=/sdk", "JAVA_HOME"]);
  assert.deepEqual(own.deniedPaths, ["/secret"]);
  // The thread's own variable wins over its group's of that name.
  assert.deepEqual(effectivePolicy(settings, ["valued"]).policy.environment, [
    "sdk=/mine",
    "JAVA_HOME",
    "ABSENT=/absent",
  ]);
  assert.deepEqual(effectivePolicy(settings, ["none"]).policy, {
    ...settings.threadIsolationPolicy,
    groups: [],
  });
});

it.effect(
  "starts a thread with its group's allows, makes a writable folder, blocks still win",
  () =>
    live(
      Effect.gen(function* () {
        const { shared, reference } = yield* ownerFolders;
        const path = yield* Path.Path;
        const made = path.join(shared, "made");
        const orphan = path.join(shared, "none", "orphan");
        const unread = path.join(shared, "unread");
        const { wrap, recorded, bin, fs } = yield* isolation({
          enabled: true,
          tools: [],
          settings: {
            threadIsolationPolicy: { deniedPaths: [reference] },
            threadIsolationGroups: {
              mobile: group({
                readableFolders: [reference, unread],
                writableFolders: [made, orphan],
                environment: ["SDK=/srv/My Sdk=1", `MADE=${made}`, `GONE=${orphan}`, "EXTRA_TOKEN"],
              }),
            },
            threadIsolationOverrides: byThread({
              "thread-1": { groups: ["mobile"], environment: [] },
              "thread-2": { writableFolders: ["/not/on/this/machine"] },
              "thread-3": { groups: ["mobile"], environment: ["A-B=1"] },
              "thread-4": { groups: ["mobile"], disabled: true },
            }),
          },
        });
        const env = { PATH: bin, OPENAI_API_KEY: "o", EXTRA_TOKEN: "x" };
        yield* wrap({ env, key: "session-4", thread: "thread-4" });
        assert.isFalse(yield* fs.exists(made));
        const launch = yield* wrap({ env, thread: "thread-1" });
        const filesystem = lastWrap(recorded);
        assert.isTrue(yield* fs.exists(made));
        assert.include(paths(filesystem.allowWrite), made);
        assert.strictEqual(launch?.env.MADE, made);
        assert.isFalse(yield* fs.exists(path.dirname(orphan)));
        assert.notInclude(paths(filesystem.allowWrite), orphan);
        assert.isFalse(yield* fs.exists(unread));
        assert.notInclude(paths(filesystem.allowRead), unread);
        assert.notInclude(paths(filesystem.allowRead), reference);
        assert.include(paths(filesystem.denyRead), reference);
        assert.strictEqual(launch?.env.SDK, "/srv/My Sdk=1");
        assert.strictEqual(launch?.env.EXTRA_TOKEN, "x");
        assert.isUndefined(launch?.env.GONE);
        // A folder the thread itself names is still refused when missing.
        assert.include(
          (yield* Effect.flip(wrap({ env, key: "session-2", thread: "thread-2" }))).message,
          "it must be an existing absolute path",
        );
        assert.include(
          (yield* Effect.flip(wrap({ env, key: "session-3", thread: "thread-3" }))).message,
          `"A-B" is not an environment variable name. Correct it in this thread's Isolation choices, in its menu, or its groups, in Settings.`,
        );
      }),
    ),
);

it.effect("gives Docker threads the owner's folders as mounts and variables by name", () =>
  live(
    Effect.gen(function* () {
      const { shared, reference, settings } = yield* ownerFolders;
      const { wrap, bin } = yield* isolation({
        enabled: true,
        srtRuns: { ok: false },
        tools: ["docker", "socat"],
        settings,
      });
      const env = { PATH: bin, OPENAI_API_KEY: "o", GITHUB_TOKEN: "g", EXTRA_TOKEN: "x" };
      const first = yield* wrap({ env });
      assert.strictEqual(first?.backend, "docker");
      assert.include([...first!.args], `type=bind,src=${shared},dst=${shared}`);
      assert.include([...first!.args], `type=bind,src=${reference},dst=${reference},readonly`);
      assert.include(first?.args.join(" "), "--env EXTRA_TOKEN ");
      assert.strictEqual(first?.env.EXTRA_TOKEN, "x");
      assert.notInclude(first?.args.join(" "), "--env GITHUB_TOKEN");
      const second = yield* wrap({ env, key: "session-2", thread: "thread-2" });
      assert.notInclude(second?.args.join(" "), `src=${shared},`);
      assert.include([...second!.args], `type=bind,src=${reference},dst=${reference},readonly`);
      assert.notInclude(second?.args.join(" "), "--env EXTRA_TOKEN");
    }),
  ),
);

it.effect.each(["srt", "docker"] as const)(
  "tunnels each %s thread only as far as its network access",
  (backend) =>
    live(
      Effect.gen(function* () {
        const listen = () =>
          Effect.gen(function* () {
            const server = NodeNet.createServer((socket) => socket.end("hello"));
            yield* Effect.promise(
              () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
            );
            yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
            return `127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
          });
        // One stand-in for the provider (named by the launch), one for a host the owner lists.
        const providerAt = yield* listen();
        const listedAt = yield* listen();
        const { claude, bin, recorded, mcp, proxyPort, proxyIdOf } = yield* isolation({
          enabled: true,
          ...(backend === "docker"
            ? { srtRuns: { ok: false }, tools: ["docker", "socat"] }
            : { tools: [] }),
          settings: {
            threadIsolationPolicy: { hosts: [listedAt] },
            threadIsolationOverrides: byThread({
              "thread-2": { network: "provider" },
              "thread-3": { network: "any" },
            }),
          },
        });
        const env = { PATH: bin, ANTHROPIC_BASE_URL: `http://${providerAt}` };
        // srt's bridge reaches the proxy's port, a container its socket.
        let proxyAt: number | string = 0;
        const idOf = (thread: string) =>
          Effect.gen(function* () {
            const launch = yield* claude({ env, key: `session-${thread}`, thread });
            if (backend === "srt") {
              proxyAt = proxyPort();
              return proxyIdOf(recorded.wraps.at(-1)!.command);
            }
            const args = launch!.args;
            proxyAt = /src=([^,]+),dst=\/run\/t3code-proxy\.sock/.exec(args.join(" "))![1]!;
            return /HTTPS_PROXY=http:\/\/([^:@]+):x@/.exec(args.join(" "))![1]!;
          });
        const connect = (target: string, id: string) =>
          exchange(
            proxyAt,
            `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: ${basic(id)}\r\n\r\n`,
            "hello",
          );
        const listed = yield* idOf("thread-1");
        assert.match(yield* connect(listedAt, listed), /^HTTP\/1\.1 200[^]*hello/);
        assert.match(yield* connect(providerAt, listed), /^HTTP\/1\.1 200/);
        const provider = yield* idOf("thread-2");
        assert.match(yield* connect(providerAt, provider), /^HTTP\/1\.1 200[^]*hello/);
        assert.match(yield* connect(listedAt, provider), /^HTTP\/1\.1 403/);
        assert.match(yield* connect("github.com:443", provider), /^HTTP\/1\.1 403/);
        // Any host is every host but this machine, however its address is written.
        const any = yield* idOf("thread-3");
        const port = listedAt.split(":")[1]!;
        for (const target of [listedAt, `localhost:${port}`, `2130706433:${port}`, mcp!]) {
          assert.match(yield* connect(target, any), /^HTTP\/1\.1 403/, target);
        }
      }),
    ),
);

it.effect.each([{ hosts: [] }, { network: "provider" as const }])(
  "gives a sandbox the network access and hosts edited while it was starting: %j",
  (edited) =>
    live(
      Effect.gen(function* () {
        const { claude, bin, recorded, proxyPort, proxyIdOf, settings } = yield* isolation({
          enabled: true,
          tools: [],
          settings: { threadIsolationPolicy: { hosts: ["127.0.0.1:9"] } },
        });
        yield* claude({ env: { PATH: bin } }).pipe(
          // Told once the start has read the settings.
          Effect.provideService(AgentStartup, () =>
            settings
              .updateSettings({ threadIsolationPolicy: edited })
              .pipe(Effect.orDie, Effect.asVoid),
          ),
        );
        const id = proxyIdOf(recorded.wraps.at(-1)!.command);
        const request = `CONNECT 127.0.0.1:9 HTTP/1.1\r\nHost: 127.0.0.1:9\r\nProxy-Authorization: ${basic(id)}\r\n\r\n`;
        assert.match(yield* exchange(proxyPort(), request, "\r\n\r\n"), /^HTTP\/1\.1 403/);
      }),
    ),
);

it.effect(
  "ends a plain request in progress to a host taken off, also where isolation is required",
  () =>
    live(
      Effect.gen(function* () {
        const server = NodeNet.createServer((socket) => {
          socket.on("error", () => undefined);
          socket.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n");
        });
        yield* Effect.promise(
          () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
        );
        yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
        const at = `127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
        // Isolation the organisation requires: the thread's own "off" does not count.
        const { claude, bin, recorded, proxyPort, proxyIdOf, settings } = yield* isolation({
          enabled: true,
          tools: [],
          streamsSettings: true,
          managedPolicy: { organization: "Example", lockedSettings: ["threadIsolation"] },
          settings: {
            threadIsolationOverrides: byThread({ "thread-1": { disabled: true, hosts: [at] } }),
          },
        });
        yield* claude({ env: { PATH: bin }, key: "session-1", thread: "thread-1" });
        const id = proxyIdOf(recorded.wraps.at(-1)!.command);
        let heard = "";
        let ended = false;
        const open = NodeNet.connect(proxyPort(), "127.0.0.1");
        open.on("data", (chunk) => (heard += chunk.toString("latin1")));
        open.on("error", () => undefined).on("close", () => (ended = true));
        open.write(
          `GET http://${at}/ HTTP/1.1\r\nHost: ${at}\r\nProxy-Authorization: ${basic(id)}\r\n\r\n`,
        );
        yield* settles(() => heard.includes("hello"));
        yield* settings.updateSettings({
          threadIsolationOverrides: byThread({ "thread-1": { disabled: true, hosts: [] } }),
        });
        yield* settles(() => ended);
      }),
    ),
);

it.effect("applies an edited list of hosts to the sandbox that runs, its open tunnels too", () =>
  live(
    Effect.gen(function* () {
      // Holds each connection open, as a provider's stream is.
      const server = NodeNet.createServer((socket) => {
        socket.on("error", () => undefined);
        socket.write("hello");
      });
      yield* Effect.promise(
        () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => server.close()));
      const at = `127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}`;
      const { claude, bin, recorded, proxyPort, proxyIdOf, settings } = yield* isolation({
        enabled: true,
        tools: [],
        streamsSettings: true,
      });
      yield* claude({ env: { PATH: bin }, key: "session-1", thread: "thread-1" });
      const id = proxyIdOf(recorded.wraps.at(-1)!.command);
      const request = `CONNECT ${at} HTTP/1.1\r\nHost: ${at}\r\nProxy-Authorization: ${basic(id)}\r\n\r\n`;
      const own = (hosts: ReadonlyArray<string>, more: ThreadIsolationOverride = {}) =>
        settings.updateSettings({
          threadIsolationOverrides: byThread({ "thread-1": { ...more, hosts } }),
        });
      const answers = (pattern: RegExp) =>
        Effect.promise(() =>
          expect
            .poll(() => exchanged(proxyPort(), request, "\r\n\r\n"), {
              timeout: 5_000,
              interval: 5,
            })
            .toMatch(pattern),
        );
      yield* answers(/^HTTP\/1\.1 403/);
      yield* own([at]);
      yield* answers(/^HTTP\/1\.1 200/);
      const open = NodeNet.connect(proxyPort(), "127.0.0.1");
      let heard = "";
      let ended = false;
      open.on("data", (chunk) => (heard += chunk.toString("latin1")));
      open.on("error", () => undefined).on("close", () => (ended = true));
      open.write(request);
      yield* settles(() => heard.includes("hello"));
      // An edit that leaves the host in keeps the tunnel, one that takes it off ends it.
      yield* own([at, "example.com:443"]);
      yield* answers(/^HTTP\/1\.1 200/);
      assert.isFalse(ended);
      yield* own([]);
      yield* settles(() => ended);
      yield* answers(/^HTTP\/1\.1 403/);
      // The network access choice counts at once too, both ways.
      yield* own([at]);
      yield* answers(/^HTTP\/1\.1 200/);
      yield* own([at], { network: "provider" });
      yield* answers(/^HTTP\/1\.1 403/);
      yield* own([at], { network: "listed" });
      yield* answers(/^HTTP\/1\.1 200/);
      yield* own([]);
      yield* answers(/^HTTP\/1\.1 403/);
      // A group the thread takes, and an edit of that group, count as its own hosts do.
      const group = (hosts: ReadonlyArray<string>) =>
        settings.updateSettings({
          threadIsolationGroups: {
            mobile: {
              name: "Mobile",
              hosts,
              sharedPorts: [],
              readableFolders: [],
              writableFolders: [],
              environment: [],
            },
          },
        });
      yield* settings.updateSettings({ threadIsolationPolicy: { groups: ["mobile"] } });
      yield* group([at]);
      yield* answers(/^HTTP\/1\.1 200/);
      yield* group([]);
      yield* answers(/^HTTP\/1\.1 403/);
      assert.strictEqual(proxyIdOf(recorded.wraps.at(-1)!.command), id);
    }),
  ),
);

it.effect.each(["srt", "docker"] as const)(
  "lets every %s thread reach a shared port of this machine at its own, whatever its network",
  (backend) =>
    live(
      Effect.gen(function* () {
        const program = NodeNet.createServer((socket) => socket.end("adb says hello"));
        yield* Effect.promise(
          () => new Promise<void>((resolve) => program.listen(0, "127.0.0.1", resolve)),
        );
        yield* Effect.addFinalizer(() => Effect.sync(() => program.close()));
        const port = (program.address() as NodeNet.AddressInfo).port;
        const { claude, bin, recorded, mcp, proxyPort, proxyIdOf } = yield* isolation({
          enabled: true,
          ...(backend === "docker"
            ? { srtRuns: { ok: false }, tools: ["docker", "socat"] }
            : { tools: [] }),
          settings: {
            threadIsolationPolicy: { sharedPorts: [String(port)] },
            // A thread's own list cannot narrow what Settings shares with all.
            threadIsolationOverrides: byThread({
              "thread-1": { network: "provider" },
              "thread-2": { network: "any", sharedPorts: [] },
            }),
          },
        });
        let proxyAt: number | string = 0;
        const launchOf = (thread: string) =>
          Effect.gen(function* () {
            const launch = (yield* claude({
              env: { PATH: bin },
              key: `session-${thread}`,
              thread,
            }))!;
            if (backend === "srt") {
              proxyAt = proxyPort();
              const command = recorded.wraps.at(-1)!.command;
              return { id: proxyIdOf(command), command, env: launch.env };
            }
            const command = launch.args.join(" ");
            proxyAt = /src=([^,]+),dst=\/run\/t3code-proxy\.sock/.exec(command)![1]!;
            return {
              id: /HTTPS_PROXY=http:\/\/([^:@]+):x@/.exec(command)![1]!,
              command,
              env: launch.env,
            };
          });
        const connect = (id: string) =>
          exchange(
            proxyAt,
            `CONNECT 127.0.0.1:${port} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nProxy-Authorization: ${basic(id)}\r\n\r\n`,
            "hello",
          );
        const sharing = yield* launchOf("thread-1");
        assert.match(yield* connect(sharing.id), /^HTTP\/1\.1 200[^]*adb says hello/);
        // Inside, a listener on the same port carries adb's own connection through the proxy.
        assert.include(
          sharing.command,
          `socat TCP-LISTEN:${port},bind=127.0.0.1,reuseaddr,fork PROXY:${backend === "srt" ? "localhost" : "127.0.0.1"}:127.0.0.1:${port},proxyport=3128,proxyauth=${sharing.id}:x &`,
        );
        assert.strictEqual(sharing.env[`T3CODE_SHARED_PORT_${port}`], String(port));
        const other = yield* launchOf("thread-2");
        assert.match(yield* connect(other.id), /^HTTP\/1\.1 200[^]*adb says hello/);
        // A thread that may reach any host still reaches no port of this machine not shared.
        const unshared = `127.0.0.1:${Number(port) === 65_535 ? port - 1 : port + 1}`;
        assert.match(
          yield* exchange(
            proxyAt,
            `CONNECT ${unshared} HTTP/1.1\r\nHost: ${unshared}\r\nProxy-Authorization: ${basic(other.id)}\r\n\r\n`,
          ),
          /^HTTP\/1\.1 403/,
        );
        // Sharing is no way to this server.
        assert.match(
          yield* exchange(
            proxyAt,
            `CONNECT ${mcp} HTTP/1.1\r\nHost: ${mcp}\r\nProxy-Authorization: ${basic(sharing.id)}\r\n\r\n`,
          ),
          /^HTTP\/1\.1 403/,
        );
      }),
    ),
);

it.effect("refuses a shared port that is not a port number, or this server's own", () =>
  live(
    Effect.gen(function* () {
      const { claude, settings, mcp } = yield* isolation({
        enabled: true,
        tools: [],
        settings: { threadIsolationPolicy: { sharedPorts: ["99999"] } },
      });
      assert.include((yield* Effect.flip(claude())).message, "not written as PORT");
      yield* settings.updateSettings({
        threadIsolationPolicy: { sharedPorts: [mcp!.split(":").at(-1)!] },
      });
      assert.include((yield* Effect.flip(claude())).message, "cannot be shared");
    }),
  ),
);

it.effect(
  "starts a thread without its group's shared ports where an administrator locked them",
  () =>
    live(
      Effect.gen(function* () {
        const { claude } = yield* isolation({
          enabled: true,
          tools: [],
          managedPolicy: {
            organization: "Example",
            lockedSettings: ["threadIsolationPolicy.sharedPorts"],
          },
          settings: {
            threadIsolationPolicy: { groups: ["a"] },
            threadIsolationGroups: { a: group({ sharedPorts: ["99999"] }) },
          },
        });
        // Not even checked, as they would be unlocked.
        assert.isDefined(yield* claude());
      }),
    ),
);

it.effect("shares no port on macOS, whose sandbox reaches only its proxy", () =>
  live(
    Effect.gen(function* () {
      const { claude, recorded } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "darwin",
      });
      const launch = (yield* claude())!;
      assert.notInclude(recorded.wraps.at(-1)!.command, "proxyauth=");
      assert.isUndefined(launch.env.T3CODE_SHARED_PORT_5037);
    }),
  ),
);

it.effect("forwards a shared port on Windows from a port srt-win's fence opens, while held", () =>
  live(
    Effect.gen(function* () {
      const program = NodeNet.createServer((socket) => socket.end("adb says hello"));
      yield* Effect.promise(
        () => new Promise<void>((resolve) => program.listen(0, "127.0.0.1", resolve)),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => program.close()));
      const port = (program.address() as NodeNet.AddressInfo).port;
      const { claude, service, home, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
        settings: {
          threadIsolationPolicy: { sharedPorts: [String(port), "5037", "11434", "1234"] },
        },
      });
      const claudeExe = path.join(home, ".local", "bin", "claude.exe");
      yield* fs.makeDirectory(path.dirname(claudeExe), { recursive: true });
      yield* fs.writeFileString(claudeExe, "");
      const launch = (yield* claude({ command: claudeExe }))!;
      const spec = JSON.parse(yield* fs.readFileString(launch.args.at(-1)!)) as {
        readonly env: Record<string, string>;
      };
      const inside = Number(spec.env[`T3CODE_SHARED_PORT_${port}`]);
      assert.include(SRT_WIN_PROXY_PORTS, inside);
      assert.strictEqual(spec.env.ANDROID_ADB_SERVER_PORT, spec.env.T3CODE_SHARED_PORT_5037);
      assert.match(spec.env.T3CODE_SHARED_PORT_1234!, /^\d+$/);
      assert.strictEqual(
        spec.env.LM_STUDIO_BASE_URL,
        `http://127.0.0.1:${spec.env.T3CODE_SHARED_PORT_1234}/v1`,
      );
      assert.match(spec.env.T3CODE_SHARED_PORT_11434!, /^\d+$/);
      assert.strictEqual(
        spec.env.OLLAMA_HOST,
        `http://127.0.0.1:${spec.env.T3CODE_SHARED_PORT_11434}`,
      );
      assert.notStrictEqual(spec.env.T3CODE_SHARED_PORT_5037, String(inside));
      assert.match(yield* exchange(inside, ""), /adb says hello/);
      yield* service.release("session-1");
      const refused = yield* Effect.promise(
        () =>
          new Promise<boolean>((resolve) =>
            NodeNet.connect(inside, "127.0.0.1")
              .on("connect", () => resolve(false))
              .on("error", () => resolve(true)),
          ),
      );
      assert.isTrue(refused);
    }),
  ),
);

it.effect("starts a Windows thread without a shared port no spare fence port can forward", () =>
  live(
    Effect.gen(function* () {
      const { claude, service, home, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
      });
      const claudeExe = path.join(home, ".local", "bin", "claude.exe");
      yield* fs.makeDirectory(path.dirname(claudeExe), { recursive: true });
      yield* fs.writeFileString(claudeExe, "");
      // The proxy takes its fence port at the first launch, and keeps it.
      yield* claude({ command: claudeExe, key: "first" });
      yield* service.release("first");
      // Every other fence port is taken, as Hyper-V or WSL2 may reserve them.
      const taken: Array<NodeNet.Server> = [];
      for (const port of SRT_WIN_PROXY_PORTS) {
        const server = NodeNet.createServer();
        const bound = yield* Effect.promise(
          () =>
            new Promise<boolean>((resolve) =>
              server
                .once("error", () => resolve(false))
                .listen(port, "127.0.0.1", () => resolve(true)),
            ),
        );
        if (bound) taken.push(server);
      }
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => taken.forEach((server) => server.close())),
      );
      assert.isNotEmpty(taken);
      const launch = (yield* claude({ command: claudeExe }))!;
      assert.strictEqual(launch.backend, "srt");
      const spec = JSON.parse(yield* fs.readFileString(launch.args.at(-1)!)) as {
        readonly env: Record<string, string>;
      };
      assert.isUndefined(spec.env.OLLAMA_HOST);
      assert.isUndefined(spec.env.LM_STUDIO_BASE_URL);
      assert.isUndefined(spec.env.T3CODE_SHARED_PORT_5037);
      assert.isUndefined(spec.env.ANDROID_ADB_SERVER_PORT);
    }),
  ),
);

it("reads a shared port as PORT or PORT=VARIABLE/path, with variables for known local servers", () => {
  assert.deepEqual(sharedPortEntry("8080"), { port: 8080, variable: undefined });
  assert.deepEqual(sharedPortEntry("8080=LLAMA_URL/v1"), {
    port: 8080,
    variable: ["LLAMA_URL", "/v1"],
  });
  assert.deepEqual(sharedPortEntry("11434"), { port: 11434, variable: ["OLLAMA_HOST", ""] });
  assert.deepEqual(sharedPortEntry("1234=MY_LM"), { port: 1234, variable: ["MY_LM", ""] });
  for (const entry of ["99999", "0", "8080=", "8080=1X", "8080 = X", "x"]) {
    assert.isUndefined(sharedPortEntry(entry), entry);
  }
});

it("answers Git sign-in only for the listed hosts, dropping this machine's helper first", () => {
  assert.deepEqual(gitSignInVariables([]), {});
  const env = gitSignInVariables([
    { host: "github.com", username: "me", password: "fixture-token" },
    { host: "git.example:8443", username: "x-access-token", password: "fixture-two" },
  ]);
  assert.strictEqual(env.GIT_CONFIG_COUNT, "4");
  assert.strictEqual(env.GIT_CONFIG_KEY_0, "credential.https://github.com.helper");
  assert.strictEqual(env.GIT_CONFIG_VALUE_0, "");
  assert.include(env.GIT_CONFIG_VALUE_1, "$T3CODE_GIT_PASSWORD_0");
  assert.notInclude(env.GIT_CONFIG_VALUE_1, "fixture-token");
  assert.strictEqual(env.GIT_CONFIG_KEY_2, "credential.https://git.example:8443.helper");
  assert.strictEqual(env.T3CODE_GIT_PASSWORD_1, "fixture-two");
  assert.strictEqual(env.GH_TOKEN, "fixture-token");
});

it("names where a sandbox reaches each shared port, and adb's server by its own variable", () => {
  assert.deepEqual(
    sharedPortVariables(
      new Map([
        [9222, 9222],
        [5037, 60081],
      ]),
    ),
    {
      T3CODE_SHARED_PORT_9222: "9222",
      T3CODE_SHARED_PORT_5037: "60081",
      ANDROID_ADB_SERVER_PORT: "60081",
    },
  );
  assert.isFalse(refusesTunnel("127.0.0.1:5037", "any", "127.0.0.1:3773", ["127.0.0.1:5037"]));
  assert.isTrue(refusesTunnel("127.0.0.1:3773", "any", "127.0.0.1:3773", ["127.0.0.1:3773"]));
  assert.isTrue(refusesTunnel("127.0.0.1:5038", [], "127.0.0.1:3773", ["127.0.0.1:5037"]));
});

it("denies a blocked path over every grant, in srt and in a container", () => {
  const blocked = { ...policy, denied: ["/home/ada/worktrees/feature/.env", "/home/ada/secrets"] };
  const { filesystem } = srtSettings(blocked);
  assert.deepEqual(paths(filesystem.denyRead), ["/", ...blocked.denied]);
  assert.includeMembers(paths(filesystem.denyWrite), blocked.denied);
  const { args } = dockerCommand({
    docker: "/usr/bin/docker",
    policy: blocked,
    system: [],
    home: "/srv/t3/isolation/abc/home",
    tmp: "/srv/t3/isolation/abc/tmp",
    proxySocket: "/srv/t3/isolation/server/proxy.sock",
    server: "0123456789abcdef",
    proxyId: "id1",
    uid: 1000,
    gid: 1000,
    name: "t3code-isolation-x",
    env: [],
    command: "/opt/codex",
    args: [],
    deniedFiles: new Set([blocked.denied[0]!]),
  });
  const mounts = args.flatMap((arg, index) => (args[index - 1] === "--mount" ? [arg] : []));
  // After the folders they lie in, so they cover them; only the proxy's socket follows.
  assert.deepEqual(mounts.slice(-3, -1), [
    "type=bind,src=/dev/null,dst=/home/ada/worktrees/feature/.env,readonly",
    "type=tmpfs,dst=/home/ada/secrets,tmpfs-mode=0000",
  ]);
});

it("drops every grant at or below a blocked path, which would show it again", () => {
  const blocked = withoutDenied({
    ...policy,
    writable: ["/home/ada/secrets/out", "/srv/t3/isolation/abc/home"],
    readable: ["/home/ada/Secrets", "/home/ada"],
    protected: ["/home/ada/secrets"],
    denied: ["/home/ada/secrets"],
  });
  assert.deepEqual(blocked.writable, ["/srv/t3/isolation/abc/home"]);
  // A folder holding the blocked one keeps its grant; Linux names differ by case.
  assert.deepEqual(blocked.readable, ["/home/ada/Secrets", "/home/ada"]);
  assert.deepEqual(blocked.protected, []);
  assert.deepEqual(
    withoutDenied(
      { ...policy, readable: ["C:\\Users\\ada\\Secrets\\x"], denied: ["c:\\users\\ada\\secrets"] },
      "win32",
    ).readable,
    [],
  );
});

it.effect(
  "blocks Settings' paths in every thread, a relative one inside each thread's folder",
  () =>
    live(
      Effect.gen(function* () {
        const { wrap, recorded, settings, home, fs, path, cwd } = yield* isolation({
          enabled: true,
          tools: [],
        });
        const secrets = path.join(home, "secrets");
        yield* fs.makeDirectory(secrets, { recursive: true });
        yield* fs.writeFileString(path.join(cwd, ".env"), "TOKEN=1");
        yield* settings.updateSettings({
          threadIsolationPolicy: { deniedPaths: [".env", secrets, "absent.txt"] },
          // A thread's own list does not lift Settings' blocks.
          threadIsolationOverrides: byThread({ "thread-1": { deniedPaths: [] } }),
        });
        yield* wrap({ thread: "thread-1" });
        const { denyRead, denyWrite } = lastWrap(recorded);
        const blocked = [path.join(cwd, ".env"), secrets];
        assert.includeMembers(paths(denyRead), blocked);
        assert.includeMembers(paths(denyWrite), blocked);
        assert.notInclude(paths(denyRead), path.join(cwd, "absent.txt"));
        // A shared folder inside a blocked one is not granted, and a link names what it points at.
        const out = path.join(secrets, "out");
        yield* fs.makeDirectory(out);
        const link = path.join(home, "secrets-link");
        yield* fs.symlink(secrets, link);
        yield* settings.updateSettings({
          threadIsolationPolicy: { deniedPaths: [link], writableFolders: [out] },
        });
        yield* wrap({ key: "linked" });
        assert.include(paths(lastWrap(recorded).denyRead), secrets);
        assert.notInclude(paths(lastWrap(recorded).allowWrite), out);
        yield* settings.updateSettings({ threadIsolationPolicy: { deniedPaths: [home] } });
        assert.include((yield* Effect.flip(wrap({ key: "held" }))).message, "Blocked paths");
      }),
    ),
);

it.effect("blocks on Windows a folder through srt-win and a file by its own deny", () =>
  live(
    Effect.gen(function* () {
      const { claude, recorded, settings, home, fs, path, cwd } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
      });
      const claudeExe = path.join(home, ".local", "bin", "claude.exe");
      yield* fs.makeDirectory(path.dirname(claudeExe), { recursive: true });
      yield* fs.writeFileString(claudeExe, "");
      const secrets = path.join(cwd, "secrets");
      yield* fs.makeDirectory(secrets);
      yield* fs.writeFileString(path.join(cwd, ".env"), "TOKEN=1");
      yield* settings.updateSettings({
        threadIsolationPolicy: { deniedPaths: ["secrets", ".env"] },
      });
      yield* claude({ command: claudeExe });
      const { denyRead, denyWrite } = lastWrap(recorded);
      assert.deepEqual(paths(denyRead), [secrets]);
      assert.include(paths(denyWrite), secrets);
      assert.notInclude(paths(denyWrite), path.join(cwd, ".env"));
      const icacls = recorded.commands.find(
        (line) => line[0]!.endsWith("icacls.exe") && line[1] === path.join(cwd, ".env"),
      );
      assert.include(icacls?.at(-1), ":(F)");
    }),
  ),
);

it("decides network access: the list, the provider alone, or every host but this machine", () => {
  const signIn = ["gateway.example:443"];
  const codexHosts = ["api.openai.com:443", "chatgpt.com:443", "auth.openai.com:443"];
  const policy = (network: "listed" | "provider" | "any") => ({
    backend: "automatic" as const,
    refuseUnisolated: false,
    network,
    hosts: ["extra.example:8443"],
    environment: [],
    deniedPaths: [],
    sharedPorts: [],
    writableFolders: [],
    readableFolders: [],
    keptFolders: [],
    gitCredentialHosts: [],
    groups: [],
  });
  assert.includeMembers(reachableHosts(policy("listed"), codexHosts, signIn) as Array<string>, [
    ...ISOLATED_HOSTS,
    ...signIn,
    "extra.example:8443",
  ]);
  assert.deepEqual(reachableHosts(policy("provider"), codexHosts, signIn), [
    ...codexHosts,
    ...signIn,
  ]);
  assert.strictEqual(reachableHosts(policy("any"), codexHosts, []), "any");
  assert.isFalse(refusesTunnel("example.org:443", "any", "127.0.0.1:3773"));
  for (const target of [
    "127.0.0.1:443",
    "127.9.9.9:443",
    "0x7f.1:443",
    "[::1]:443",
    "[::ffff:127.0.0.1]:443",
    "0.0.0.0:443",
    "app.localhost:443",
    "not a host",
  ]) {
    assert.isTrue(refusesTunnel(target, "any", undefined), target);
  }
  // A tunnel to this server's port would carry any request to it: no launch's list opens one.
  const own = "127.0.0.1:3773";
  const listed = [own, "localhost:3773", "localhost.:3773", "127.0.0.1:8080"];
  for (const target of [
    own,
    "localhost:3773",
    "localhost.:3773",
    namedTarget(`${THIS_MACHINE}:3773`, listed),
  ]) {
    assert.isTrue(refusesTunnel(target, listed, own), target);
  }
  assert.isFalse(refusesTunnel("127.0.0.1:8080", listed, own));
});

it.effect("refuses a name that resolves to this machine at the tunnel's own lookup", () =>
  Effect.promise(
    () =>
      new Promise<void>((resolve, reject) =>
        lookupElsewhere("localhost", { all: false }, (error) =>
          error?.message.includes("resolves to this machine") ? resolve() : reject(error),
        ),
      ),
  ),
);

it.effect(
  "refuses to start a thread under a policy it cannot apply, and names where to correct it",
  () =>
    live(
      Effect.gen(function* () {
        const { wrap, settings, stateDir, home, fs, path } = yield* isolation({
          enabled: true,
          tools: [],
          homeLink: true,
        });
        const thread = ThreadId.make("thread-1");
        const refusal = (policy: ThreadIsolationOverride, where: "thread" | "global" = "thread") =>
          Effect.gen(function* () {
            yield* settings.updateSettings(
              where === "thread"
                ? { threadIsolationOverrides: { [thread]: policy } }
                : { threadIsolationPolicy: policy, threadIsolationOverrides: { [thread]: null } },
            );
            const message = (yield* Effect.flip(wrap())).message;
            yield* settings.updateSettings({
              threadIsolationPolicy: { hosts: [], environment: [], writableFolders: [] },
              threadIsolationOverrides: { [thread]: null },
            });
            return message;
          });
        const inThread = "Correct it in this thread's Isolation choices, in its menu.";
        assert.include(
          yield* refusal({ hosts: ["github.com"] }),
          `host "github.com" is not written as host:port. ${inThread}`,
        );
        assert.include(
          yield* refusal({ hosts: ["github.com"] }, "global"),
          "host:port. Correct it in Settings.",
        );
        assert.include(
          yield* refusal({ environment: ["HOME"] }),
          "HOME is set by thread isolation itself",
        );
        // Every one this launch sets; srt-win's and another provider's own are the owner's here.
        for (const name of ["HTTPS_PROXY", "ALL_PROXY", "all_proxy"]) {
          assert.include(
            yield* refusal({ environment: [name] }),
            `${name} is set by thread isolation itself`,
          );
        }
        yield* settings.updateSettings({
          threadIsolationOverrides: { [thread]: { environment: ["TEMP", "GEMINI_HOME"] } },
        });
        assert.strictEqual((yield* wrap())?.backend, "srt");
        yield* settings.updateSettings({
          threadIsolationOverrides: { [thread]: { environment: ["GEMINI_HOME"] } },
        });
        assert.include(
          (yield* Effect.flip(wrap({ provider: "antigravity", command: "antigravity" }))).message,
          "GEMINI_HOME is set by thread isolation itself",
        );
        yield* settings.updateSettings({ threadIsolationOverrides: { [thread]: null } });
        assert.include(
          yield* refusal({ environment: ["A-B"] }),
          "not an environment variable name",
        );
        // The launcher outside the sandbox gets the value too: each of these made it run a file.
        const launcher = "would also apply to the program that starts the sandbox, outside it";
        for (const name of [
          "PATH",
          "Bash_Env",
          "LD_PRELOAD",
          "DYLD_INSERT_LIBRARIES",
          "DOCKER_CONFIG",
          "GCONV_PATH",
          "DBUS_SESSION_BUS_ADDRESS",
          "XDG_RUNTIME_DIR",
        ]) {
          assert.include(yield* refusal({ environment: [`${name}=/x`] }), launcher);
        }
        yield* settings.updateSettings({
          threadIsolationOverrides: { [thread]: { environment: ["PATH", "LD_LIBRARY_PATH"] } },
        });
        assert.strictEqual((yield* wrap())?.backend, "srt");
        assert.include(yield* refusal({ sharedPorts: ["8080=BASH_ENV/x"] }, "global"), launcher);
        yield* settings.updateSettings({ threadIsolationPolicy: { sharedPorts: [] } });
        const missing = path.join(stateDir, "..", "missing");
        for (const folder of ["relative/folder", missing]) {
          assert.include(
            yield* refusal({ writableFolders: [folder] }),
            `the folder ${folder}: it must be an existing absolute path. ${inThread}`,
          );
        }
        // The home folder however it is named, and any folder holding it.
        for (const folder of [yield* fs.realPath(home), "/"]) {
          assert.include(
            yield* refusal({ readableFolders: [folder] }, "global"),
            `the folder ${folder}: it is your home folder or holds it. Correct it in Settings.`,
          );
        }
        // T3 Code's own data: settings, secrets and other threads' sign-ins.
        const isolationState = path.join(stateDir, "isolation");
        yield* fs.makeDirectory(isolationState, { recursive: true });
        for (const folder of [stateDir, isolationState, path.dirname(stateDir)]) {
          assert.include(
            yield* refusal({ writableFolders: [folder] }),
            `the folder ${folder}: it holds or lies in T3 Code's own data`,
          );
        }
      }),
    ),
);

it.effect(
  "refuses on Windows a policy its sandbox cannot apply, and keeps its launch otherwise",
  () =>
    live(
      Effect.gen(function* () {
        const { wrap, stateDir, fs, path } = yield* isolation({
          enabled: true,
          tools: [],
          platform: "win32",
          settings: {
            threadIsolationPolicy: { network: "any" },
            threadIsolationOverrides: byThread({
              "thread-2": { environment: ["EXTRA_TOKEN"] },
              "thread-4": { environment: ["TEMP"] },
              // Choices equal to the defaults leave the launch as it was.
              "thread-3": { network: "listed", hosts: [] },
            }),
          },
        });
        yield* preparedWindows(fs, path, stateDir);
        const refused = yield* Effect.flip(wrap({ key: "s2", thread: "thread-2" }));
        assert.include(refused.message, "cannot apply your network access, environment variables");
        assert.strictEqual((yield* wrap({ key: "s3", thread: "thread-3" }))?.backend, "windows");
        assert.include(
          (yield* Effect.flip(wrap({ key: "s4", thread: "thread-4" }))).message,
          "TEMP is set by thread isolation itself",
        );
        // A title or commit-message run is not sandboxed by the bridge, so it is not refused.
        assert.isUndefined(yield* wrap({ key: "titles", thread: undefined }));
      }),
    ),
);

/** Every local provider besides Claude and Codex, as its package starts it. */
const profiled: ReadonlyArray<{
  readonly provider: string;
  readonly command: string;
  /** Its own folder under home, from its profile. */
  readonly folder?: string;
  /** A variable naming its own folder instead. */
  readonly variable?: string;
}> = [
  { provider: "antigravity", command: "antigravity", variable: "GEMINI_HOME" },
  { provider: "grok", command: "grok", folder: ".grok" },
  { provider: "kiro", command: "kiro-cli", folder: ".kiro" },
  { provider: "fx", command: "fx", folder: ".fx" },
  { provider: "pi", command: "pi", folder: ".pi" },
  { provider: "muse", command: "muse" },
  { provider: "acpRegistry", command: "registry-agent" },
];

it.effect.each(
  (["srt", "docker"] as const).flatMap((backend) =>
    profiled.map((entry) => ({ backend, entry, name: `${entry.provider} under ${backend}` })),
  ),
)("isolates $name: its own folder, nothing else", ({ backend, entry }) =>
  live(
    Effect.gen(function* () {
      const { service, bin, tools, home, fs, path, recorded, stateDir } = yield* isolation({
        enabled: true,
        tools: [entry.command, ...(backend === "docker" ? ["docker", "socat"] : [])],
        ...(backend === "docker" ? { srtRuns: { ok: false } } : {}),
        environment: { GITHUB_TOKEN: "server's own" },
      });
      // The folder T3 Code's own code gives the provider, where it does: Antigravity's profile.
      const own = entry.variable
        ? (yield* resolveAntigravityInstanceDirectories(
            stateDir,
            ProviderInstanceId.make("antigravity"),
          ).pipe(Effect.provide(EffectNodeCrypto.layer))).profile
        : entry.folder
          ? path.join(home, entry.folder)
          : undefined;
      if (own !== undefined) yield* fs.makeDirectory(own, { recursive: true });
      const launch = yield* service.wrap({
        provider: entry.provider,
        command: entry.command,
        args: ["acp"],
        cwd: path.join(home, "project"),
        env: {
          PATH: bin,
          GITHUB_TOKEN: "server's own",
          PROVIDER_API_KEY: "set for this provider",
          ...(entry.variable ? { [entry.variable]: own } : {}),
        },
        key: `${entry.provider}-1`,
        thread: "thread-1",
      });
      assert.strictEqual(launch?.backend, backend);
      // Only what its launch set or the policy names reaches it: not the server's own.
      assert.isUndefined(launch?.env.GITHUB_TOKEN);
      assert.strictEqual(launch?.env.PROVIDER_API_KEY, "set for this provider");
      // A private home: the container's own for Docker, whose client keeps the server's.
      const privateHome =
        backend === "srt"
          ? launch?.env.HOME
          : launch?.args.find((arg) => arg.startsWith("HOME="))?.slice("HOME=".length);
      assert.isString(privateHome);
      assert.notStrictEqual(privateHome, home);
      const exposed =
        backend === "srt"
          ? {
              write: paths(lastWrap(recorded).allowWrite),
              read: paths(lastWrap(recorded).allowRead),
            }
          : {
              write: launch!.args.filter((arg) => !arg.endsWith(",readonly")),
              read: launch!.args,
            };
      const has = (list: ReadonlyArray<string>, folder: string) =>
        list.some((item) => item === folder || item.includes(`src=${folder},`));
      if (own !== undefined) assert.isTrue(has(exposed.write, own), "its folder is writable");
      assert.isFalse(has(exposed.read, home), "the home folder stays hidden");
      assert.isFalse(has(exposed.read, path.join(home, ".codex")));
      // A file it is sent, such as an attachment, reaches it as a copy it reads but cannot change.
      const attachment = path.join(stateDir, "attachments", "a.pdf");
      yield* fs.makeDirectory(path.dirname(attachment), { recursive: true });
      yield* fs.writeFileString(attachment, "pdf");
      const shared = yield* service.share(`${entry.provider}-1`, attachment);
      assert.notStrictEqual(shared, attachment);
      assert.strictEqual(yield* fs.readFileString(shared), "pdf");
      assert.isTrue(has(exposed.read, path.dirname(shared)), "its copies are readable");
      assert.isFalse(has(exposed.write, path.dirname(shared)), "and not writable");
      if (backend === "srt") {
        assert.include(
          recorded.wraps.at(-1)!.command,
          `'${path.join(tools, entry.command)}' 'acp'`,
        );
      } else {
        assert.deepEqual(launch!.args.slice(-2), [path.join(tools, entry.command), "acp"]);
      }
    }),
  ),
);

it.effect("refuses Cursor, and OpenCode where the sandbox closes the way to its server", () =>
  live(
    Effect.gen(function* () {
      const { service, wrap } = yield* isolation({ enabled: true, tools: [] });
      assert.include(
        (yield* Effect.flip(wrap({ provider: "cursor", key: "c" }))).message,
        "inside T3 Code's own process",
      );
      assert.include(
        (yield* Effect.flip(wrap({ provider: "opencode", key: "o" }))).message,
        "which this system's sandbox closes",
      );
      const status = yield* service.status;
      assert.include(status?.srt.notIsolated.cursor, "inside T3 Code's own process");
      assert.include(status?.srt.notIsolated.opencode, "which this system's sandbox closes");
    }),
  ),
);

it('names each provider\'s own hosts, all it reaches with network access "provider only"', () => {
  assert.includeMembers(PROVIDER_PROFILES.grok!.hosts as Array<string>, [
    "cli-chat-proxy.grok.com:443",
    "auth.x.ai:443",
  ]);
  assert.include(PROVIDER_PROFILES.antigravity!.hosts, "cloudcode-pa.googleapis.com:443");
  // Hosts its own code does not name are the owner's to list: none are guessed.
  for (const provider of ["kiro", "fx", "pi"]) {
    assert.deepEqual(PROVIDER_PROFILES[provider]!.hosts, []);
  }
});

it.effect('reaches a provider\'s configured host under "provider only", and no other', () =>
  live(
    Effect.gen(function* () {
      const gateway = NodeNet.createServer((socket) => socket.end("hello"));
      yield* Effect.promise(
        () => new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve)),
      );
      yield* Effect.addFinalizer(() => Effect.sync(() => gateway.close()));
      const at = `127.0.0.1:${(gateway.address() as NodeNet.AddressInfo).port}`;
      const { service, bin, home, path, recorded, proxyPort, proxyIdOf } = yield* isolation({
        enabled: true,
        tools: ["grok"],
        settings: { threadIsolationPolicy: { network: "provider" } },
      });
      yield* service.wrap({
        provider: "grok",
        command: "grok",
        args: [],
        cwd: path.join(home, "project"),
        env: { PATH: bin, GROK_CLI_CHAT_PROXY_BASE_URL: `http://${at}/v1` },
        key: "grok-1",
        thread: "thread-1",
      });
      const id = proxyIdOf(recorded.wraps.at(-1)!.command);
      const connect = (target: string) =>
        exchange(
          proxyPort(),
          `CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\nProxy-Authorization: ${basic(id)}\r\n\r\n`,
          "hello",
        );
      assert.match(yield* connect(at), /^HTTP\/1\.1 200[^]*hello/);
      assert.match(yield* connect("github.com:443"), /^HTTP\/1\.1 403/);
    }),
  ),
);

it.effect("marks a thread started with its sandbox off until that launch is released", () =>
  live(
    Effect.gen(function* () {
      const { service, wrap } = yield* isolation({
        enabled: true,
        tools: [],
        settings: { threadIsolationOverrides: byThread({ "thread-1": { disabled: true } }) },
      });
      const changes = yield* service.subscribeChanges;
      const changed = yield* Stream.runHead(changes).pipe(Effect.forkChild);
      assert.isUndefined(yield* wrap({ key: "off-1" }));
      yield* Fiber.join(changed);
      assert.include((yield* service.status)?.threads?.["thread-1"], "sandbox disabled");
      yield* service.release("off-1");
      assert.isUndefined((yield* service.status)?.threads);
    }),
  ),
);

it.effect("refuses a thread whose agent is a Windows command script", () =>
  live(
    Effect.gen(function* () {
      const { wrap, bin, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
      });
      // As an ACP provider's configured command arrives: a script cmd would parse.
      const script = path.join(bin, "agent.cmd");
      yield* fs.writeFileString(script, "@echo off\r\nnode agent.js %*\r\n");
      const refused = yield* Effect.flip(wrap({ provider: "acpRegistry", command: script }));
      assert.include(refused.message, "Windows command script");
    }),
  ),
);

it.effect("refuses a thread it cannot sandbox with that reason, not its policy's", () =>
  live(
    Effect.gen(function* () {
      const settings = { threadIsolationPolicy: { hosts: ["github.com"] } };
      const windows = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        settings,
      });
      yield* preparedWindows(windows.fs, windows.path, windows.stateDir);
      const grok = yield* Effect.flip(
        windows.wrap({ provider: "grok", command: "grok", key: "g" }),
      );
      assert.include(grok.message, "older Windows sandbox");
      assert.notInclude(grok.message, "host:port");
      const none = yield* isolation({ enabled: true, srt: false, tools: [], settings });
      const refused = yield* Effect.flip(none.wrap());
      assert.include(refused.message, "cannot sandbox this thread");
      assert.notInclude(refused.message, "host:port");
      // Where it would be isolated, the same policy stops it with the reason.
      const linux = yield* isolation({ enabled: true, tools: [], settings });
      assert.include((yield* Effect.flip(linux.wrap())).message, "not written as host:port");
    }),
  ),
);

it.effect(
  "gives a provider no folder its settings name that the owner's folders could not be",
  () =>
    live(
      Effect.gen(function* () {
        const { service, bin, home, stateDir, path } = yield* isolation({
          enabled: true,
          tools: ["grok"],
        });
        const launch = (value: string) =>
          service.wrap({
            provider: "grok",
            command: "grok",
            args: [],
            cwd: path.join(home, "project"),
            env: { PATH: bin, GROK_HOME: value },
            key: `grok-${value}`,
            thread: "thread-1",
          });
        for (const [value, reason] of [
          [home, "it is your home folder or holds it"],
          [stateDir, "it holds or lies in T3 Code's own data"],
          ["/usr", "it is a system folder"],
        ] as const) {
          assert.include(
            (yield* Effect.flip(launch(value))).message,
            `GROK_HOME (${value}): ${reason}`,
          );
        }
      }),
    ),
);

it("opens to Antigravity only the skill folders of ~/.gemini that T3 Code links in", () => {
  const posix = { join: (...parts: Array<string>) => parts.join("/") } as Path.Path;
  assert.deepEqual(
    PROVIDER_PROFILES.antigravity!.readHomeFolders,
    antigravityUserSkillDirectories(posix, ".gemini"),
  );
});

it.effect("says which providers' own folders or hosts T3 Code's code does not name", () =>
  live(
    Effect.gen(function* () {
      const { service } = yield* isolation({ enabled: true, tools: [] });
      const partly = (yield* service.status)?.partlyKnown;
      assert.strictEqual(partly?.muse, "folders and hosts");
      assert.strictEqual(partly?.acpRegistry, "folders and hosts");
      assert.strictEqual(partly?.kiro, "hosts");
      assert.isUndefined(partly?.grok);
      assert.isUndefined(partly?.claudeAgent);
    }),
  ),
);

/** Each way a thread cannot be sandboxed, as the harness sets it up. */
const notIsolatedCauses: ReadonlyArray<{
  readonly name: string;
  readonly reason: string;
  readonly harness: Omit<Parameters<typeof isolation>[0], "enabled" | "settings">;
  readonly backend?: "docker";
  readonly input?: Partial<WrapInput>;
  /** A driver that starts no process: decided when its session is admitted, never in wrap. */
  readonly admitted?: ProviderDriverKind;
  /** What only the session's opener knows keeps it from a sandbox. */
  readonly known?: string;
  readonly prepare?: (harness: Effect.Success<ReturnType<typeof isolation>>) => Effect.Effect<void>;
}> = [
  {
    name: "Cursor",
    reason: "inside T3 Code's own process",
    harness: { tools: [] },
    admitted: cursor,
  },
  {
    name: "OpenCode",
    reason: "over the network, which this system's sandbox closes",
    harness: { tools: [] },
    admitted: opencode,
  },
  {
    name: "OpenCode on Windows with no sandbox",
    reason: WINDOWS_NOT_SET_UP,
    harness: { tools: [], platform: "win32" },
    admitted: opencode,
  },
  {
    name: "OpenCode on a server T3 Code did not start",
    reason: "its server was started outside T3 Code",
    harness: { tools: [], platform: "win32", srtWin: { ready: true } },
    admitted: opencode,
    known: "its server was started outside T3 Code",
  },
  {
    name: "Cursor with no sandbox here",
    reason: "neither srt nor Docker can be used here",
    harness: { tools: [], srt: false },
    admitted: cursor,
  },
  {
    name: "no sandbox here",
    reason: "neither srt nor Docker can be used here",
    harness: { tools: [], srt: false },
  },
  {
    name: "the chosen sandbox missing",
    reason: "Docker cannot be used here",
    harness: { tools: [] },
    backend: "docker",
  },
  {
    name: "a third provider on the older Windows sandbox",
    reason:
      "the older Windows sandbox runs only Claude and Codex threads; set srt up in Settings to sandbox this provider",
    harness: { tools: [], platform: "win32" },
    input: { provider: "grok", command: "grok" },
    prepare: (harness) =>
      preparedWindows(harness.fs, harness.path, harness.stateDir).pipe(Effect.orDie),
  },
  {
    name: "Docker on a folder without Git",
    reason: "needs the thread's folder to be a Git repository",
    harness: { tools: ["docker", "socat"], srt: false, git: "none" },
  },
  {
    name: "Codex's custom model providers",
    reason: "Codex's custom model providers",
    harness: { tools: [] },
    prepare: (harness) =>
      harness.fs
        .writeFileString(
          harness.path.join(harness.realCodex, "config.toml"),
          '[model_providers.azure]\nbase_url = "https://x"\n',
        )
        .pipe(Effect.orDie),
  },
];

// Isolation is on or off: an older stored "Prefer" (refuseUnisolated: false) refuses too.
it.effect.each(notIsolatedCauses)(
  "refuses a thread it cannot sandbox, an older Prefer stored: $name",
  (cause) =>
    live(
      Effect.gen(function* () {
        const harness = yield* isolation({
          enabled: true,
          ...cause.harness,
          settings: {
            threadIsolationPolicy: {
              refuseUnisolated: false,
              ...(cause.backend ? { backend: cause.backend } : {}),
            },
          },
        });
        if (cause.prepare) yield* cause.prepare(harness);
        const launch =
          cause.admitted === undefined
            ? harness.wrap({ key: "cause", ...cause.input })
            : harness.service
                .check({
                  driver: cause.admitted,
                  thread: "thread-1",
                  key: "cause",
                  reason: cause.known,
                  session: "session-1",
                })
                .pipe(Effect.as(undefined));
        const refused = (yield* Effect.flip(launch)).message;
        assert.include(refused, cause.reason);
        assert.include(refused, "Choose another sandbox");
        assert.include(refused, "turn isolation off for this thread");
        assert.isUndefined((yield* harness.service.status)?.threads);
      }),
    ),
);

it("refuses a provider folder that is the same file as home, data or the system's, however named", () => {
  // Chains name each folder by its file, nearest first: on a case-insensitive mount /Users/Me
  // and /users/me are one file, and /etc on a Mac is the file /private/etc is.
  const home = ["home", "users", "root"];
  const data = [["t3", "home", "users", "root"]];
  const system = [["etc", "root"]];
  const refusal = (folder: Array<string>) => folderRefusalReason({ folder, home, data, system });
  assert.strictEqual(refusal(["home", "users", "root"]), "it is your home folder or holds it");
  assert.strictEqual(refusal(["users", "root"]), "it is your home folder or holds it");
  assert.strictEqual(
    refusal(["userdata", "t3", "home", "users", "root"]),
    "it holds or lies in T3 Code's own data",
  );
  assert.strictEqual(refusal(["x", "etc", "root"]), "it is a system folder");
  assert.isUndefined(refusal(["grok", "work", "home", "users", "root"]));
});

it.effect("refuses a folder named ..x inside T3 Code's data as lying in it", () =>
  live(
    Effect.gen(function* () {
      const { wrap, fs, path, stateDir, settings } = yield* isolation({ enabled: true, tools: [] });
      const dotted = path.join(stateDir, "..x");
      yield* fs.makeDirectory(dotted, { recursive: true });
      yield* settings.updateSettings({ threadIsolationPolicy: { readableFolders: [dotted] } });
      assert.include((yield* Effect.flip(wrap())).message, "holds or lies in T3 Code's own data");
    }),
  ),
);

it.effect(
  "starts a run outside any thread as before, though threads it cannot sandbox are refused",
  () =>
    live(
      Effect.gen(function* () {
        const { wrap } = yield* isolation({
          enabled: true,
          srt: false,
          tools: [],
        });
        assert.isUndefined(yield* wrap({ key: "codex-text:1", thread: undefined }));
        assert.include((yield* Effect.flip(wrap())).message, "cannot sandbox this thread");
      }),
    ),
);

it.effect("leaves a provider T3 Code always starts itself to its launch, when admitted", () =>
  live(
    Effect.gen(function* () {
      const { service } = yield* isolation({
        enabled: true,
        srt: false,
        tools: [],
      });
      yield* service.check({
        driver: ProviderDriverKind.make("grok"),
        thread: "thread-1",
        key: "grok-0",
        session: "grok-session",
      });
      assert.isUndefined((yield* service.status)?.threads);
    }),
  ),
);

it.effect("starts only the opted-out thread without a sandbox", () =>
  live(
    Effect.gen(function* () {
      const { service, wrap } = yield* isolation({
        enabled: true,
        srt: false,
        tools: [],
        settings: {
          threadIsolationOverrides: byThread({ "thread-1": { disabled: true } }),
        },
      });
      assert.isUndefined(yield* wrap({ thread: "thread-1", key: "opted-out" }));
      assert.equal(
        (yield* service.status)?.threads?.["thread-1"],
        "sandbox disabled for this thread",
      );
      assert.include(
        (yield* Effect.flip(wrap({ thread: "thread-2", key: "other" }))).message,
        "cannot sandbox this thread",
      );
    }),
  ),
);

it.effect("says a thread's provider starts sandboxed exactly where its launch would be", () =>
  live(
    Effect.gen(function* () {
      const thread1 = { driver: "opencode", thread: "thread-1" };
      const windows = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
        settings: { threadIsolationOverrides: byThread({ "thread-2": { backend: "docker" } }) },
      });
      assert.isTrue(yield* windows.service.isolates!(thread1));
      // A thread's own choice of sandbox decides for it: Docker runs none on Windows.
      assert.isFalse(yield* windows.service.isolates!({ ...thread1, thread: "thread-2" }));
      const linux = yield* isolation({ enabled: true, tools: [] });
      assert.isFalse(yield* linux.service.isolates!(thread1));
      assert.isTrue(yield* linux.service.isolates!({ ...thread1, driver: "grok" }));
      const notSetUp = yield* isolation({ enabled: true, tools: [], platform: "win32" });
      assert.isFalse(yield* notSetUp.service.isolates!(thread1));
      const off = yield* isolation({
        enabled: false,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
      });
      assert.isFalse(yield* off.service.isolates!(thread1));
    }),
  ),
);

it.effect("starts a delegated child without a sandbox when its parent opted out", () =>
  live(
    Effect.gen(function* () {
      const { service, wrap } = yield* isolation({
        enabled: true,
        srt: false,
        tools: [],
        settings: {
          threadIsolationOverrides: byThread({
            parent: { disabled: true },
            "own-choice": { network: "any" },
          }),
        },
      });
      yield* service.check({
        driver: ProviderDriverKind.make("antigravity"),
        thread: "child",
        lineage: ["parent"],
        key: "child-open",
        session: "child-session",
      });
      assert.isUndefined(yield* wrap({ thread: "child", key: "child-session" }));
      assert.equal((yield* service.status)?.threads?.["child"], "sandbox disabled for this thread");
      // A child's own choices outrank its parent's.
      yield* service.check({
        driver: ProviderDriverKind.make("codex"),
        thread: "own-choice",
        lineage: ["parent"],
        key: "own-open",
        session: "own-session",
      });
      assert.include(
        (yield* Effect.flip(wrap({ thread: "own-choice", key: "own-session" }))).message,
        "cannot sandbox this thread",
      );
    }),
  ),
);

it.effect("marks only threads with a launch running unsandboxed while the setting is on", () =>
  live(
    Effect.gen(function* () {
      const off = { disabled: true } as const;
      const overrides = (thread2: { readonly hosts: Array<string> } | typeof off) =>
        byThread({ "thread-1": off, "thread-2": thread2, "thread-3": off, "thread-4": off });
      const { service, wrap, settings } = yield* isolation({
        enabled: true,
        tools: [],
        settings: { threadIsolationOverrides: overrides({ hosts: ["bad"] }) },
      });
      const marked = Effect.map(service.status, (status) => Object.keys(status?.threads ?? {}));
      const unsandboxed = (thread: string, key: string) => wrap({ thread, key });
      yield* unsandboxed("thread-1", "c1");
      yield* unsandboxed("thread-3", "c3");
      assert.deepEqual(yield* marked, ["thread-1", "thread-3"]);
      // Its session released: the thread is no longer running unsandboxed.
      yield* service.release("c1");
      assert.deepEqual(yield* marked, ["thread-3"]);
      // A launch that fails on its policy is not one without isolation, nor clears another's.
      assert.include((yield* Effect.flip(wrap({ thread: "thread-2", key: "x2" }))).message, "bad");
      assert.deepEqual(yield* marked, ["thread-3"]);
      yield* settings.updateSettings({ threadIsolationOverrides: overrides(off) });
      yield* unsandboxed("thread-2", "c2");
      yield* settings.updateSettings({ threadIsolationOverrides: overrides({ hosts: ["bad"] }) });
      yield* Effect.flip(wrap({ thread: "thread-2", key: "x2" }));
      assert.deepEqual(yield* marked, ["thread-3", "thread-2"]);
      // Off, nothing is marked, and on again nothing stale comes back.
      yield* settings.updateSettings({ threadIsolation: false });
      assert.isUndefined(yield* service.status);
      assert.isUndefined(yield* unsandboxed("thread-4", "c4"));
      yield* settings.updateSettings({ threadIsolation: true });
      assert.deepEqual(yield* marked, []);
    }),
  ),
);

it.effect(
  "keeps a thread marked while any of its launches runs unsandboxed, clearing by launch",
  () =>
    live(
      Effect.gen(function* () {
        const own = (choice: { readonly hosts: Array<string> } | { readonly disabled: true }) =>
          byThread({ "thread-1": choice });
        const { service, wrap, settings } = yield* isolation({
          enabled: true,
          tools: [],
          settings: { threadIsolationOverrides: own({ disabled: true }) },
        });
        const threads = Effect.map(service.status, (status) => status?.threads ?? {});
        const published: Array<void> = [];
        const changes = yield* service.subscribeChanges;
        yield* Stream.runForEach(changes, (change) =>
          Effect.sync(() => published.push(change)),
        ).pipe(Effect.forkChild);
        // An unsandboxed launch, then, its sandbox on again, another that comes up sandboxed.
        assert.isUndefined(yield* wrap({ key: "k1" }));
        assert.isUndefined(yield* wrap({ key: "k1" }));
        yield* settings.updateSettings({ threadIsolationOverrides: own({ hosts: [] }) });
        assert.strictEqual((yield* wrap({ key: "k2" }))?.backend, "srt");
        assert.include((yield* threads)["thread-1"], "sandbox disabled");
        // A launch of the thread that fails clears only itself.
        yield* Effect.flip(wrap({ key: "k3", command: "missing-cli" }));
        assert.include((yield* threads)["thread-1"], "sandbox disabled");
        yield* service.release("k2");
        assert.include((yield* threads)["thread-1"], "sandbox disabled");
        yield* service.release("k1");
        assert.deepEqual(yield* threads, {});
        // A wrap arriving after its key's release marks nothing.
        yield* settings.updateSettings({ threadIsolationOverrides: own({ disabled: true }) });
        assert.isUndefined(yield* wrap({ key: "k1" }));
        assert.deepEqual(yield* threads, {});
        yield* Effect.yieldNow;
        // Published when the marked set changed only: on, then off.
        assert.strictEqual(published.length, 2);
      }),
    ),
);

it.effect("refuses a folder above T3 Code's data where its data folder is a link", () =>
  live(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      // T3 Code's data folder is a link into another disk's folder.
      const disk = path.join(root, "mnt", "data");
      yield* fs.makeDirectory(path.join(disk, "t3"), { recursive: true });
      yield* fs.symlink(path.join(disk, "t3"), path.join(root, "t3-link"));
      const { wrap } = yield* isolation({
        enabled: true,
        tools: [],
        baseDir: path.join(root, "t3-link"),
        settings: { threadIsolationPolicy: { readableFolders: [disk] } },
      });
      assert.include((yield* Effect.flip(wrap())).message, "holds or lies in T3 Code's own data");
    }),
  ),
);

it.effect("ends a Windows start whose folder grant ran out of time, srt's placeholders too", () =>
  live(
    Effect.gen(function* () {
      const { claude, recorded, home, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
        timesOut: ["acl grant"],
      });
      const claudeExe = path.join(home, ".local", "bin", "claude.exe");
      yield* fs.makeDirectory(path.dirname(claudeExe), { recursive: true });
      yield* fs.writeFileString(claudeExe, "");
      const refusal = yield* claude({ command: claudeExe }).pipe(Effect.flip);
      assert.include(refusal.message, "could not give the sandbox this thread's folders");
      // The empty .git srt holds in a folder without git would otherwise stay and break git there.
      assert.strictEqual(recorded.cleanups, 1);
    }),
  ),
);

it.effect("gives the Windows sandbox account a kept folder once, and takes it back unlisted", () =>
  live(
    Effect.gen(function* () {
      const { claude, recorded, settings, home, cwd, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
      });
      const claudeExe = path.join(home, ".local", "bin", "claude.exe");
      yield* fs.makeDirectory(path.dirname(claudeExe), { recursive: true });
      yield* fs.writeFileString(claudeExe, "");
      const kept = cwd;
      yield* settings.updateSettings({ threadIsolationPolicy: { keptFolders: [kept] } });
      const about = (verb: string) =>
        recorded.commands.filter((line) => line[1] === kept && line[2] === verb);
      yield* claude({ command: claudeExe, key: "first" });
      yield* claude({ command: claudeExe, key: "second" });
      assert.deepEqual(about("/grant"), [
        [about("/grant")[0]![0]!, kept, "/grant", "*S-1-5-21-1-2-3-1001:(OI)(CI)(M)", "/Q"],
      ]);
      // srt-win neither grants nor revokes a kept folder, here the thread's own.
      for (const grant of recorded.grants) assert.notInclude(grant.write, cwd);
      yield* settings.updateSettings({ threadIsolationPolicy: { keptFolders: [] } });
      yield* claude({ command: claudeExe, key: "third" });
      assert.lengthOf(about("/remove:g"), 1);
      assert.include(recorded.grants.at(-1)!.write, cwd);
      // Taken back once: the record of it is gone.
      yield* claude({ command: claudeExe, key: "fourth" });
      assert.lengthOf(about("/remove:g"), 1);
      // Kept again, then lost to something else, as to the revoke of a thread that held the
      // folder before it was kept: the folder's own list is asked, and it is given again.
      yield* settings.updateSettings({ threadIsolationPolicy: { keptFolders: [kept] } });
      yield* claude({ command: claudeExe, key: "fifth" });
      assert.lengthOf(about("/grant"), 2);
      recorded.commands.push(["elsewhere", kept, "/remove:g"]);
      yield* claude({ command: claudeExe, key: "sixth" });
      assert.lengthOf(about("/grant"), 3);
    }),
  ),
);

it.effect("tries again to take back a kept folder whose removal failed", () =>
  live(
    Effect.gen(function* () {
      const { claude, recorded, settings, home, cwd, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
        timesOut: ["/remove:g"],
      });
      const claudeExe = path.join(home, ".local", "bin", "claude.exe");
      yield* fs.makeDirectory(path.dirname(claudeExe), { recursive: true });
      yield* fs.writeFileString(claudeExe, "");
      yield* settings.updateSettings({ threadIsolationPolicy: { keptFolders: [cwd] } });
      yield* claude({ command: claudeExe, key: "first" });
      yield* settings.updateSettings({ threadIsolationPolicy: { keptFolders: [] } });
      const removals = () => recorded.commands.filter((line) => line[2] === "/remove:g");
      // The thread starts all the same, with srt-win's own grant; the record stays for the retry.
      yield* claude({ command: claudeExe, key: "second" });
      yield* claude({ command: claudeExe, key: "third" });
      assert.lengthOf(removals(), 2);
      assert.isTrue(recorded.grants.some((grant) => grant.write.includes(cwd)));
    }),
  ),
);

it.effect("takes a kept folder's access back when it leaves the list, without another start", () =>
  live(
    Effect.gen(function* () {
      let removed = () => {};
      const removal = new Promise<void>((resolve) => (removed = resolve));
      const { claude, recorded, settings, home, cwd, fs, path } = yield* isolation({
        enabled: true,
        tools: [],
        platform: "win32",
        srtWin: { ready: true },
        streamsSettings: true,
        onCommand: (line) => (line[2] === "/remove:g" ? removed() : undefined),
      });
      const claudeExe = path.join(home, ".local", "bin", "claude.exe");
      yield* fs.makeDirectory(path.dirname(claudeExe), { recursive: true });
      yield* fs.writeFileString(claudeExe, "");
      const gone = path.join(home, "gone");
      yield* fs.makeDirectory(gone);
      yield* settings.updateSettings({ threadIsolationPolicy: { keptFolders: [cwd, gone] } });
      yield* claude({ command: claudeExe, key: "first" });
      // A kept folder deleted since holds nothing to take back: its record goes, icacls is not run.
      yield* fs.remove(gone, { recursive: true });
      yield* settings.updateSettings({ threadIsolationPolicy: { keptFolders: [] } });
      yield* Effect.promise(() => removal);
      const removals = () => recorded.commands.filter((line) => line[2] === "/remove:g");
      // The next start waits for the removal to end, and finds no record left to take back.
      yield* claude({ command: claudeExe, key: "second" });
      assert.deepEqual(
        removals().map((line) => line[1]),
        [cwd],
      );
    }),
  ),
);
