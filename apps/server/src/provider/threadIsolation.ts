// oxlint-disable effecttsgo/node-builtin-import -- The Docker proxy is a raw CONNECT server on a Unix socket; credential copies need O_NOFOLLOW reads; srt-win's grants need a holder's pid.
import { AgentStartup } from "@t3tools/shared/AgentScope";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeDns from "node:dns";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSea from "node:sea";
import * as NodeURL from "node:url";

import type { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import {
  isManagedSettingPath,
  isThreadIsolationRequired,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ThreadIsolationStatus } from "@t3tools/contracts/server";
import {
  DEFAULT_SHARED_PORTS,
  type ThreadIsolationBackendChoice,
  type ThreadIsolationGroup,
  type ThreadIsolationOverride,
  type ThreadIsolationPolicy,
} from "@t3tools/contracts/settings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { checkDrives, driveRoots } from "@t3tools/shared/windowsDriveProtection";
import {
  npmShimExecutable,
  resolveCommandPath,
  resolveWindowsPathExtensions,
} from "@t3tools/shared/shell";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FiberHandle from "effect/FiberHandle";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as HttpServer from "effect/http/HttpServer";
import { parse as parseToml } from "smol-toml";

import * as ServerConfig from "../config.ts";
import { localMcpAuthority } from "../mcp/localMcpAuthority.ts";
import * as ProcessRunner from "../processRunner.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  npmNodeShimScript,
  resolveWindowsSandboxLaunch,
  SRT_WIN_PROXY_PORTS,
  NODE_KEEPS_PATHS,
  SRT_WIN_LAUNCH_COMMAND,
  SRT_WIN_EXAMINE,
  SRT_WIN_LAUNCHER,
  deletesChildren,
  deniesOnly,
  examines,
  foldersHolding,
  inheritsAccess,
  inheritsFolderDeny,
  SRT_WIN_FOLDER_DENY,
  srtWinHandBack,
  srtWinKept,
  SRT_WIN_VARIABLES,
  srtWinEnvironment,
  srtWinLaunch,
  srtWinStdin,
  unpackedPath,
  windowsSandboxProblem,
} from "./windowsSandbox.ts";
import { keepWindowsSandboxSignedIn } from "./windowsSandboxSignIn.ts";
import {
  addIsolatedFolder,
  setFolderPreparation,
  setIsolationActive,
} from "../vcs/isolatedFolders.ts";
import * as Generation from "../hot/Generation.ts";

/**
 * The hosts an agent needs (its provider, GitHub, PyPI, npm), plus the hosts Claude uses
 * to refresh its sign-in and read feature flags. Port 443 only, on both backends.
 */
export const ISOLATED_HOSTS = [
  "api.anthropic.com",
  "claude.ai",
  "platform.claude.com",
  "api.openai.com",
  "chatgpt.com",
  "auth.openai.com",
  "github.com",
  "api.github.com",
  "objects.githubusercontent.com",
  "raw.githubusercontent.com",
  "codeload.github.com",
  "pypi.org",
  "files.pythonhosted.org",
  "registry.npmjs.org",
  "console.anthropic.com",
  "statsig.anthropic.com",
].map((host) => `${host}:443`);

/** Each provider's own hosts: all a thread reaches when its network is "provider". */
const PROVIDER_HOSTS: Readonly<Record<IsolatedProvider, ReadonlyArray<string>>> = {
  claude: [
    "api.anthropic.com",
    "claude.ai",
    "platform.claude.com",
    "console.anthropic.com",
    "statsig.anthropic.com",
  ].map((host) => `${host}:443`),
  codex: ["api.openai.com", "chatgpt.com", "auth.openai.com"].map((host) => `${host}:443`),
};

const DEFAULT_POLICY: ThreadIsolationPolicy = {
  backend: "automatic",
  refuseUnisolated: false,
  network: "listed",
  hosts: [],
  environment: [],
  deniedPaths: [],
  sharedPorts: [...DEFAULT_SHARED_PORTS],
  writableFolders: [],
  readableFolders: [],
  gitCredentialHosts: [],
  keptFolders: [],
  groups: [],
};

/**
 * A thread's policy: the global one, with whatever its own choices replace, plus what its groups
 * allow. A thread with no choices of its own, such as a delegated child, takes its nearest
 * ancestor's. A group's folder in `missing` is left out, and a variable set to it or named by
 * the thread or the global policy itself.
 */
export function effectivePolicy(
  settings:
    | {
        readonly threadIsolationPolicy: ThreadIsolationPolicy;
        readonly threadIsolationOverrides: Readonly<Record<string, ThreadIsolationOverride>>;
        readonly threadIsolationGroups: Readonly<Record<string, ThreadIsolationGroup>>;
      }
    | undefined,
  threads: ReadonlyArray<string>,
  missing: ReadonlySet<string> = new Set(),
  managed?: Pick<ManagedPolicySummary, "lockedSettings">,
): {
  readonly policy: ThreadIsolationPolicy;
  readonly own: ThreadIsolationOverride | undefined;
  readonly groups: ReadonlyArray<ThreadIsolationGroup>;
} {
  if (settings === undefined) return { policy: DEFAULT_POLICY, own: undefined, groups: [] };
  const owner = threads.find((thread) => settings.threadIsolationOverrides[thread] !== undefined);
  const own = owner === undefined ? undefined : settings.threadIsolationOverrides[owner];
  const { keptFolders, deniedPaths, sharedPorts } = settings.threadIsolationPolicy;
  const base = { ...settings.threadIsolationPolicy, ...own, keptFolders, deniedPaths, sharedPorts };
  const groups = base.groups.flatMap((id) => settings.threadIsolationGroups[id] ?? []);
  // Windows reads a variable's name in any case.
  const named = new Set(base.environment.map((entry) => variable(entry)[0].toUpperCase()));
  // An administrator's lock on the shared ports holds, unless the groups are the administrator's.
  const portsHeld =
    isManagedSettingPath(managed, "threadIsolationPolicy.sharedPorts") &&
    !managed?.lockedSettings.includes("threadIsolationGroups");
  const adds = (field: keyof ThreadIsolationGroup, entry: string) => {
    if (field === "sharedPorts") return !portsHeld;
    if (field !== "environment") return !missing.has(entry);
    const [name, value] = variable(entry);
    return !missing.has(value) && !named.has(name.toUpperCase());
  };
  const plus = (field: Exclude<keyof ThreadIsolationGroup, "name">) => [
    ...new Set([
      ...base[field],
      ...groups.flatMap((group) => group[field]).filter((entry) => adds(field, entry)),
    ]),
  ];
  // Docker refuses a folder mounted twice, so each keeps its widest access.
  const writableFolders = plus("writableFolders").filter((entry) => !keptFolders.includes(entry));
  const wider = new Set([...writableFolders, ...keptFolders]);
  return {
    policy: {
      ...base,
      groups: [],
      hosts: plus("hosts"),
      environment: plus("environment"),
      sharedPorts: plus("sharedPorts"),
      writableFolders,
      readableFolders: plus("readableFolders").filter((entry) => !wider.has(entry)),
    },
    own,
    groups,
  };
}

/** A variable entry's name, and its value where the entry is `NAME=value`. */
const variable = (entry: string): readonly [name: string, value: string] => {
  const at = entry.indexOf("=");
  return at === -1 ? [entry, ""] : [entry.slice(0, at), entry.slice(at + 1)];
};
const variablesOf = (entries: ReadonlyArray<string>, env: NodeJS.ProcessEnv) =>
  Object.fromEntries(
    entries.flatMap((entry) => {
      const [name, value] = entry.includes("=") ? variable(entry) : [entry, env[entry]];
      return value === undefined ? [] : [[name, value]];
    }),
  );

const policyFolders = (policy: ThreadIsolationPolicy) => [
  ...policy.writableFolders.map((folder) => `write:${folder}`),
  ...policy.readableFolders.map((folder) => `read:${folder}`),
];

/** The dimensions of a policy that differ from thread isolation's defaults. */
function changedDimensions(policy: ThreadIsolationPolicy): ReadonlyArray<string> {
  return [
    ...(policy.network !== "listed" ? ["network access"] : []),
    ...(policy.hosts.length > 0 ? ["allowed hosts"] : []),
    ...(policy.environment.length > 0 ? ["environment variables"] : []),
    ...(policy.writableFolders.length > 0 ? ["writable folders"] : []),
    ...(policy.readableFolders.length > 0 ? ["readable folders"] : []),
    ...(policy.keptFolders.length > 0 ? ["kept folders"] : []),
    ...(policy.deniedPaths.length > 0 ? ["blocked paths"] : []),
    ...(policy.gitCredentialHosts.length > 0 ? ["Git sign-in"] : []),
  ];
}

/** What a launch may reach: a list of `host:port`, or every host but this server. */
export function reachableHosts(
  policy: ThreadIsolationPolicy,
  providerHosts: ReadonlyArray<string>,
  signInHosts: ReadonlyArray<string>,
): ReadonlyArray<string> | "any" {
  switch (policy.network) {
    case "any":
      return "any";
    case "provider":
      return [...new Set([...providerHosts, ...signInHosts])];
    case "listed":
      return [...new Set([...ISOLATED_HOSTS, ...providerHosts, ...signInHosts, ...policy.hosts])];
  }
}

/**
 * Variables the host-side programs of a launch act on: the shells and the dynamic linker, glibc's
 * converters, systemd-run (which runs what a D-Bus `unixexec:` address names) and Docker's client.
 * They get the thread's variables too, so a value could run a file a thread wrote unsandboxed.
 */
const LAUNCHER_VARIABLES =
  /^(?:PATH|BASH_ENV|ENV|SHELLOPTS|BASHOPTS|PS4|GCONV_PATH|XDG_RUNTIME_DIR|(?:LD|DYLD|DBUS|DOCKER)_.*)$/i;
const launcherProblem = (name: string) =>
  `${name} cannot be given a value, which would also apply to the program that starts the sandbox, outside it`;

/** Why a policy cannot be applied as written, if it cannot. */
type PolicyField = Exclude<keyof ThreadIsolationPolicy, "deniedPaths">;

/** Whether an allowed host is written as `host:port`. */
export const isHostEntry = (entry: string) =>
  /^[A-Za-z0-9.-]+:\d{1,5}$|^\[[0-9A-Fa-f:]+\]:\d{1,5}$/.test(entry);

/** Why a policy cannot be applied as written, if it cannot, and which of its fields says so. */
function policyProblem(
  policy: ThreadIsolationPolicy,
  setHere: ReadonlySet<string>,
): { readonly field: PolicyField; readonly detail: string } | undefined {
  const host = policy.hosts.find((entry) => !isHostEntry(entry));
  if (host !== undefined) {
    return { field: "hosts", detail: `the allowed host "${host}" is not written as host:port` };
  }
  const port = policy.sharedPorts.find((entry) => sharedPort(entry) === undefined);
  if (port !== undefined) {
    return {
      field: "sharedPorts",
      detail: `the shared port "${port}" is not written as PORT or PORT=VARIABLE`,
    };
  }
  const portVariable = policy.sharedPorts
    .flatMap((entry) => sharedPortEntry(entry)?.variable?.[0] ?? [])
    .find((name) => LAUNCHER_VARIABLES.test(name));
  if (portVariable !== undefined) {
    return { field: "sharedPorts", detail: launcherProblem(portVariable) };
  }
  const gitHost = policy.gitCredentialHosts.find(
    (entry) => !/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(entry),
  );
  if (gitHost !== undefined) {
    return { field: "gitCredentialHosts", detail: `"${gitHost}" is not a host name` };
  }
  const names = policy.environment.map((entry) => variable(entry)[0]);
  const name = names.find((entry) => !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry));
  if (name !== undefined) {
    return { field: "environment", detail: `"${name}" is not an environment variable name` };
  }
  const fixed = names.find((entry) => setHere.has(entry));
  if (fixed !== undefined) {
    return { field: "environment", detail: `${fixed} is set by thread isolation itself` };
  }
  const valued = policy.environment
    .filter((entry) => entry.includes("="))
    .map((entry) => variable(entry)[0])
    .find((entry) => LAUNCHER_VARIABLES.test(entry));
  if (valued !== undefined) {
    return {
      field: "environment",
      detail: `${launcherProblem(valued)}; ${valued} alone passes the server's value`,
    };
  }
  return undefined;
}

/** Bare shared ports that keep the variable their clients read, as `PORT=VARIABLE/path` sets. */
const SHARED_PORT_VARIABLES: ReadonlyMap<number, readonly [string, string]> = new Map([
  [11434, ["OLLAMA_HOST", ""]],
  [1234, ["LM_STUDIO_BASE_URL", "/v1"]],
]);

/** A shared port entry: `PORT`, or `PORT=VARIABLE` with an optional `/path` after it. */
export const sharedPortEntry = (entry: string) => {
  const match = /^(\d{1,5})(?:=([A-Za-z_][A-Za-z0-9_]*)(\/\S*)?)?$/.exec(entry);
  const port = match === null ? 0 : Number(match[1]);
  if (match === null || port < 1 || port > 65_535) return undefined;
  const variable =
    match[2] === undefined
      ? SHARED_PORT_VARIABLES.get(port)
      : ([match[2], match[3] ?? ""] as const);
  return { port, variable };
};
const sharedPort = (entry: string) => sharedPortEntry(entry)?.port;

export interface GitSignIn {
  readonly host: string;
  readonly username: string;
  readonly password: string;
}

/** Git config, through the environment, that answers these sign-ins and only these. */
export function gitSignInVariables(signIns: ReadonlyArray<GitSignIn>): Record<string, string> {
  const env: Record<string, string> = {};
  let count = 0;
  for (const [index, { host, username, password }] of signIns.entries()) {
    env[`T3CODE_GIT_USERNAME_${index}`] = username;
    env[`T3CODE_GIT_PASSWORD_${index}`] = password;
    // The empty helper drops this machine's, which would try its store and its global config.
    for (const value of [
      "",
      `!f() { test "$1" = get && echo "username=$T3CODE_GIT_USERNAME_${index}" && echo "password=$T3CODE_GIT_PASSWORD_${index}"; }; f`,
    ]) {
      env[`GIT_CONFIG_KEY_${count}`] = `credential.https://${host}.helper`;
      env[`GIT_CONFIG_VALUE_${count}`] = value;
      count += 1;
    }
    if (host === "github.com") env.GH_TOKEN ??= password;
  }
  if (count > 0) env.GIT_CONFIG_COUNT = String(count);
  return env;
}

/** Where a sandboxed program may listen so its own clients reach it: srt-win's free fence ports. */
const SANDBOX_LISTEN_PORTS_VARIABLE = "T3CODE_SANDBOX_LISTEN_PORTS";

/** Where a sandbox reaches a shared port of this machine: through the proxy, at this address. */
const sharedTarget = (port: number) => `127.0.0.1:${port}`;

/**
 * The variables naming where a sandbox reaches each shared port, which on Windows is another
 * port: srt-win's fence opens only its own range. adb takes its server's port from its own.
 */
export function sharedPortVariables(ports: ReadonlyMap<number, number>): Record<string, string> {
  return Object.fromEntries(
    [...ports].flatMap(([port, inside]) => [
      [`T3CODE_SHARED_PORT_${port}`, String(inside)],
      ...(port === ADB_SERVER_PORT ? [["ANDROID_ADB_SERVER_PORT", String(inside)]] : []),
    ]),
  );
}
const ADB_SERVER_PORT = 5037;

/** Host folders holding the toolchain agents run; no user data. */
const SYSTEM_FOLDERS = ["/usr", "/bin", "/sbin", "/lib", "/lib32", "/lib64", "/libx32"];
/** The parts of /etc a CLI, TLS, DNS and git need. */
const SYSTEM_FILES = [
  "/etc/ssl",
  "/etc/ca-certificates",
  "/etc/pki",
  "/etc/alternatives",
  "/etc/ld.so.cache",
  "/etc/ld.so.conf",
  "/etc/ld.so.conf.d",
  "/etc/localtime",
  "/etc/nsswitch.conf",
  "/etc/passwd",
  "/etc/group",
  "/etc/gitconfig",
  "/etc/resolv.conf",
  "/etc/hosts",
  // Managed policy and configuration for the providers.
  "/etc/claude-code",
  "/etc/codex",
];
// Docker writes these itself.
const DOCKER_OWNED_FILES = new Set(["/etc/resolv.conf", "/etc/hosts"]);

export type IsolatedProvider = "claude" | "codex";

/** Claude and Codex have their own sign-in handling; every other provider has a profile. */
const ownProvider = (provider: string): IsolatedProvider | undefined =>
  provider === "claude" || provider === "claudeAgent"
    ? "claude"
    : provider === "codex"
      ? "codex"
      : undefined;

/**
 * What a provider other than Claude and Codex needs in its sandbox, as T3 Code's own code for it
 * names it. Its folders hold its sign-in and settings and are writable, so it signs in and
 * refreshes as usual; the rest of the home folder stays hidden. A provider without a profile
 * (an ACP registry agent) gets the folder and network its thread's policy gives.
 */
export interface ProviderProfile {
  /** Its own folders under the home folder. */
  readonly homeFolders: ReadonlyArray<string>;
  /** Variables naming a folder or file of its own, set in the owner's provider settings. */
  readonly pathVariables: ReadonlyArray<string>;
  /** As `pathVariables`, for folders and files the provider only reads. */
  readonly readPathVariables: ReadonlyArray<string>;
  /**
   * In the thread's folder and those above it in its worktree, kept read-only though the folder
   * is the thread's: configuration and plugins the provider also loads outside a sandbox, where
   * T3 Code asks it about the same folder.
   */
  readonly projectFiles: ReadonlyArray<string>;
  /**
   * Variables T3 Code's own code sets to a folder it creates for the provider, whatever the
   * settings say; not the owner's input, so not held to the owner's folder rules.
   */
  readonly assignedVariables: ReadonlyArray<string>;
  /** Folders under the home folder it reads but does not own. */
  readonly readHomeFolders: ReadonlyArray<string>;
  /** Its hosts: all it reaches, with its sign-in's, when network access is "provider only". */
  readonly hosts: ReadonlyArray<string>;
  /** Variables whose URL names another host it reaches. */
  readonly urlVariables: ReadonlyArray<string>;
  /** Variables T3 Code's launch sets that are no folder: kept though the server holds the same. */
  readonly variables: ReadonlyArray<string>;
  /**
   * Its name in the XDG folders (data, config, state, cache), which are its own: under the home
   * folder, or where the XDG variables of its launch put them. Made if missing, as it would.
   */
  readonly xdgName?: string;
}

/** The XDG base folders: the variable that moves each, and where it is under a home folder. */
const XDG_FOLDERS = [
  ["XDG_DATA_HOME", ".local/share"],
  ["XDG_CONFIG_HOME", ".config"],
  ["XDG_STATE_HOME", ".local/state"],
  ["XDG_CACHE_HOME", ".cache"],
] as const;
/** Read, never written: a launch takes the hosts it may reach from the configuration there. */
const XDG_READ = "XDG_CONFIG_HOME";

const profile = (entry: Partial<ProviderProfile>): ProviderProfile => ({
  homeFolders: [],
  pathVariables: [],
  readPathVariables: [],
  projectFiles: [],
  assignedVariables: [],
  readHomeFolders: [],
  urlVariables: [],
  variables: [],
  ...entry,
  hosts: (entry.hosts ?? []).map((host) => `${host}:443`),
});

export const PROVIDER_PROFILES: Readonly<Record<string, ProviderProfile>> = {
  // T3 Code gives Antigravity a private GEMINI_HOME, linking in only the skill folders of
  // ~/.gemini (antigravityUserSkillDirectories); the rest of it, the Gemini CLI's sign-in
  // included, stays hidden.
  antigravity: profile({
    // antigravityEnvironment sets GEMINI_HOME to its profile folder under T3 Code's state.
    assignedVariables: ["GEMINI_HOME"],
    readHomeFolders: [".gemini/config/skills", ".gemini/antigravity-cli/skills"],
    hosts: [
      "cloudcode-pa.googleapis.com",
      "daily-cloudcode-pa.googleapis.com",
      "oauth2.googleapis.com",
      "accounts.google.com",
      "www.googleapis.com",
    ],
  }),
  grok: profile({
    homeFolders: [".grok"],
    pathVariables: ["GROK_HOME", "GROK_CONFIG_PATH"],
    hosts: ["cli-chat-proxy.grok.com", "auth.x.ai", "accounts.x.ai"],
    urlVariables: ["GROK_CLI_CHAT_PROXY_BASE_URL", "GROK_MODELS_BASE_URL"],
  }),
  kiro: profile({ homeFolders: [".kiro"] }),
  fx: profile({ homeFolders: [".fx"] }),
  pi: profile({
    homeFolders: [".pi"],
    pathVariables: ["PI_CODING_AGENT_DIR", "PI_CODING_AGENT_SESSION_DIR"],
  }),
  // OpenCode keeps to the XDG folders on every system, Windows included. Its models' hosts are
  // the owner's: those of its configured providers, which its launch names.
  opencode: profile({
    xdgName: "opencode",
    readPathVariables: ["OPENCODE_CONFIG_DIR", "OPENCODE_CONFIG"],
    projectFiles: ["opencode.json", "opencode.jsonc", ".opencode"],
    hosts: ["opencode.ai", "models.opencode.ai", "models.dev"],
    variables: ["OPENCODE_SERVER_PASSWORD", "OPENCODE_PASSWORD", "OPENCODE_CONFIG_CONTENT"],
  }),
};
const GENERIC_PROFILE = profile({});

/** Providers T3 Code does not start as a process of their own for a thread. */
const NOT_SPAWNED: Readonly<Record<string, string>> = {
  cursor: "it runs inside T3 Code's own process, which a sandbox cannot hold",
};

/**
 * Providers T3 Code speaks to over this machine's network, with why a sandbox that gives its
 * process a network of its own, or lets it listen on none, cannot hold them. srt on Windows
 * fences only what its account connects to, so a server inside it is still reached.
 */
const NOT_REACHED: Readonly<Record<string, string>> = {
  opencode: "T3 Code reaches its server over the network, which this system's sandbox closes",
};

/** Every provider T3 Code runs locally, for the status each backend reports. */
const LOCAL_DRIVERS = [
  "claudeAgent",
  "codex",
  ...Object.keys(PROVIDER_PROFILES),
  "muse",
  "acpRegistry",
  ...Object.keys(NOT_SPAWNED),
];

export type SandboxRuntime = Pick<
  typeof SandboxManager,
  | "isSupportedPlatform"
  | "checkDependencies"
  | "initialize"
  | "reset"
  | "getLinuxHttpSocketPath"
  | "getLinuxSocksSocketPath"
  | "wrapWithSandboxArgv"
  | "cleanupAfterCommand"
>;

/**
 * How long a backend choice and Docker's image check stand before they are made again in the
 * background, so a backend that appears or goes away (Docker started, bwrap installed) is
 * noticed without a launch waiting for it. A dead srt is found at each launch instead.
 */
const RECHECK_MILLIS = 5 * 60 * 1000;

/** How long a client's settings wait for the first probe before they are sent without its answer. */
const FIRST_ANSWER_MILLIS = 2_000;

const TURN_OFF = "or turn off Thread isolation in Settings → Threads";

export class ThreadIsolationError extends Schema.TaggedError<ThreadIsolationError>()(
  "ThreadIsolationError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

/** A launch this provider, machine or folder cannot isolate: it starts as without isolation. */
class NotIsolated extends Schema.TaggedError<NotIsolated>()("NotIsolated", {
  reason: Schema.String,
}) {}

// A single-executable resolves file-backed packages only through createRequire, not import().
const requireSandboxRuntime = NodeModule.createRequire(import.meta.url);

const attempt = <A>(detail: string, run: () => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: () => new ThreadIsolationError({ detail }) });
/** As `attempt`, with what went wrong after the detail. */
const attemptSaying = <A>(detail: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new ThreadIsolationError({
        detail: `${detail}: ${cause instanceof Error ? cause.message : String(cause)}`,
      }),
  });

export const WINDOWS_FENCE_INACTIVE =
  "srt-win's network fence is not active: press Set up to restore it (Windows asks once for an administrator's approval)";
export const WINDOWS_NOT_SET_UP =
  "srt is not set up on this machine yet: press Set up (Windows asks once for an administrator's approval)";

/** srt's Windows calls that only Windows can run; tests stand in for them. */
export interface WindowsSandboxRuntime {
  /** The srt-win program T3 Code ships. */
  readonly program: string;
  /** What runs the launcher inside the sandbox: this server's Node, Electron as Node, or the
   * Windows CLI's single executable, which has a command for it. */
  readonly node: ReadonlyArray<string>;
  /** Why srt-win cannot sandbox here, if it cannot: usually that it is not set up. */
  readonly problem: () => Promise<string | undefined>;
  /** The one-time machine setup: the sandbox account and its network fence. */
  readonly install: () => Promise<{ readonly cancelled: boolean }>;
  /** The sandbox account's SID, which srt-win's grants name. */
  readonly account: () => Promise<string | undefined>;
  /** An idle restricted process. A launch never depends on its success. */
  readonly keepSignedIn?: Effect.Effect<void>;
  /** A process whose life one launch's grants follow: srt-win drops them once it is gone. */
  readonly hold: () => Promise<{ readonly pid: number; readonly release: () => void }>;
}

/** Where the sandbox runtime comes from; tests stand in for it. */
export const SandboxRuntimeSource = Context.Reference<
  Effect.Effect<
    {
      readonly manager: SandboxRuntime;
      readonly packageRoot: string;
      readonly windows: WindowsSandboxRuntime;
    },
    ThreadIsolationError
  >
>("@t3tools/server/ThreadIsolation/SandboxRuntimeSource", {
  defaultValue: () =>
    attempt(
      "the sandbox runtime could not be loaded",
      async () =>
        requireSandboxRuntime(
          "@anthropic-ai/sandbox-runtime",
        ) as typeof import("@anthropic-ai/sandbox-runtime"),
    ).pipe(
      Effect.map((module) => {
        const program = unpackedPath(module.VENDORED_SRT_WIN_EXE);
        const srtWin = () => module.resolveSrtWin({ path: program });
        return {
          manager: module.SandboxManager,
          packageRoot: NodeURL.fileURLToPath(
            new URL(
              "..",
              NodeURL.pathToFileURL(requireSandboxRuntime.resolve("@anthropic-ai/sandbox-runtime")),
            ),
          ),
          windows: {
            program,
            keepSignedIn: keepWindowsSandboxSignedIn(
              program,
              process.env.SystemRoot ?? "C:\\Windows",
            ),
            node: NodeSea.isSea()
              ? [process.execPath, SRT_WIN_LAUNCH_COMMAND]
              : [process.execPath, ...NODE_KEEPS_PATHS],
            problem: async () => {
              const { errors } = await module.checkWindowsDependenciesAsync({ srtWin: srtWin() });
              return errors.length === 0 ? undefined : WINDOWS_NOT_SET_UP;
            },
            install: async () => ({
              cancelled:
                (await module.installWindowsSandboxAsync({ srtWin: srtWin() })).cancelled === true,
            }),
            account: async () =>
              (await module.getWindowsSandboxUserStatusAsync({ srtWin: srtWin() })).sid,
            // cmd waits on its input and ends when the server's end of it closes. Named in
            // full, as a name alone is looked for in the server's folder first.
            hold: () =>
              new Promise((resolve, reject) => {
                const cmd = `${process.env.SystemRoot ?? "C:\\Windows"}\\System32\\cmd.exe`;
                const child = NodeChildProcess.spawn(cmd, ["/d", "/q", "/k"], {
                  stdio: ["pipe", "ignore", "ignore"],
                  windowsHide: true,
                });
                child.once("error", reject);
                child.once("spawn", () =>
                  resolve({
                    pid: child.pid!,
                    release: () => {
                      child.stdin?.end();
                      child.kill();
                    },
                  }),
                );
              }),
          },
        };
      }),
    ),
});

export type BackendState =
  | {
      readonly ok: true;
      readonly command?: string | undefined;
      /** On Windows: srt-win is not set up, and the bridge prepared before runs threads instead. */
      readonly bridge?: true;
    }
  | { readonly ok: false; readonly reason: string };

/** Whether each backend can run on this machine: srt (on Windows, srt-win or the bridge) and Docker. */
export interface Backends {
  readonly srt: BackendState;
  readonly docker: BackendState;
  /** On Windows: srt-win is not set up, which setting it up from the app fixes. */
  readonly canSetUp?: true;
  /** On Windows: srt-win is set up, working or not, and removing it from the app is the way out. */
  readonly canRemove?: true;
}

export type Detection =
  | { readonly backend: "srt" }
  | { readonly backend: "docker"; readonly command: string; readonly srtReason?: string }
  | { readonly backend: "windows" }
  | { readonly backend: null; readonly reason: string };

const OS_NAMES: Readonly<Partial<Record<NodeJS.Platform, string>>> = {
  darwin: "macOS",
  win32: "Windows",
};

/** What clients are shown until the first probe answers. */
const STILL_CHECKING: Backends = {
  srt: { ok: false, reason: "Still being checked" },
  docker: { ok: false, reason: "Still being checked" },
};

/** What each backend can do here, from what was found on this machine. */
export function probeBackends(probe: {
  readonly platform: NodeJS.Platform;
  /** On Windows: why the bridge prepared before srt-win cannot run here, if it cannot. */
  readonly windowsProblem?: string | undefined;
  /** On Windows: srt-win's own check found it set up, even if starting it then failed. */
  readonly srtWinInstalled?: boolean;
  /** Why the sandbox runtime cannot isolate a command here, if it cannot. */
  readonly srtReason: string | undefined;
  readonly docker: string | null;
  readonly dockerRunning: boolean;
  /** `docker info` ran out of time, which is not the same as Docker being down. */
  readonly dockerTimedOut?: boolean;
  /** Docker threads reach the proxy through socat on the host. */
  readonly socat: boolean;
}): Backends {
  const os = OS_NAMES[probe.platform] ?? probe.platform;
  const srt: BackendState =
    probe.srtReason === undefined
      ? { ok: true }
      : probe.platform === "win32" && probe.windowsProblem === undefined
        ? { ok: true, bridge: true }
        : { ok: false, reason: probe.srtReason };
  // The container runs the provider from this machine's own system folders, mounted read-only.
  const dockerReason =
    probe.platform !== "linux"
      ? `Docker isolation runs the provider with this machine's own Linux system folders, which ${os} does not have`
      : probe.docker === null
        ? "Docker is not installed"
        : probe.dockerTimedOut
          ? "Docker did not answer in time"
          : !probe.dockerRunning
            ? "Docker is not running"
            : probe.socat
              ? undefined
              : "Docker isolation needs socat, which is not installed";
  const docker: BackendState =
    dockerReason === undefined && probe.docker !== null
      ? { ok: true, command: probe.docker }
      : { ok: false, reason: dockerReason ?? "Docker is not installed" };
  return {
    srt,
    docker,
    // Setting srt-win up fixes its absence or a lost fence, and nothing else that can go wrong.
    ...(probe.platform === "win32" &&
    (probe.srtReason === WINDOWS_NOT_SET_UP || probe.srtReason === WINDOWS_FENCE_INACTIVE)
      ? { canSetUp: true }
      : {}),
    ...(probe.platform === "win32" && probe.srtWinInstalled ? { canRemove: true } : {}),
  };
}

/**
 * The backend a launch uses: automatic takes srt, then Docker where srt cannot run; a named
 * backend is used exactly, or none is and the thread starts without isolation.
 */
export function chooseBackend(
  backends: Backends,
  platform: NodeJS.Platform,
  choice: ThreadIsolationBackendChoice,
): Detection {
  const { srt: srtState, docker } = backends;
  if (choice !== "docker" && srtState.ok) {
    return srtState.bridge ? { backend: "windows" } : { backend: "srt" };
  }
  if (choice !== "srt" && docker.ok) {
    return {
      backend: "docker",
      command: docker.command ?? "docker",
      ...(srtState.ok ? {} : { srtReason: srtState.reason }),
    };
  }
  const reasonOf = (state: BackendState) => (state.ok ? "" : state.reason);
  if (choice === "srt") {
    return { backend: null, reason: `srt cannot be used here: ${reasonOf(srtState)}` };
  }
  if (choice === "docker") {
    return { backend: null, reason: `Docker cannot be used here: ${reasonOf(docker)}` };
  }
  return {
    backend: null,
    reason: `neither srt nor Docker can be used here: ${reasonOf(srtState)}, and ${reasonOf(docker)}`,
  };
}

/** Why a provider starts without isolation under this backend here, if it does. */
function notIsolatedReason(
  driver: string,
  backend: "srt" | "docker" | "windows",
  platform: NodeJS.Platform,
): string | undefined {
  if (NOT_SPAWNED[driver] !== undefined) return NOT_SPAWNED[driver];
  if (backend === "windows") {
    return ownProvider(driver) === undefined
      ? "the older Windows sandbox runs only Claude and Codex threads; set srt up in Settings to sandbox this provider"
      : undefined;
  }
  return backend === "srt" && platform === "win32" ? undefined : NOT_REACHED[driver];
}

export function statusOf(
  backends: Backends,
  platform: NodeJS.Platform,
  choice: ThreadIsolationBackendChoice,
): ThreadIsolationStatus {
  const detection = chooseBackend(backends, platform, choice);
  const of = (backend: "srt" | "docker") => {
    const state = backends[backend];
    return {
      ...(state.ok ? {} : { unavailable: state.reason }),
      notIsolated: Object.fromEntries(
        LOCAL_DRIVERS.flatMap((driver) => {
          const reason = notIsolatedReason(
            driver,
            backend === "srt" && state.ok && "bridge" in state && state.bridge
              ? "windows"
              : backend,
            platform,
          );
          return reason === undefined ? [] : [[driver, reason]];
        }),
      ),
    };
  };
  return {
    backend: detection.backend === null ? null : detection.backend === "docker" ? "docker" : "srt",
    detail:
      detection.backend === null
        ? detection.reason
        : detection.backend === "docker"
          ? (detection.srtReason ?? "")
          : "",
    srt: of("srt"),
    docker: of("docker"),
    ...(backends.canSetUp ? { canSetUp: true } : {}),
    ...(backends.canRemove ? { canRemove: true } : {}),
    ...(detection.backend === "windows" ? { bridge: true } : {}),
    partlyKnown: Object.fromEntries(
      LOCAL_DRIVERS.flatMap((driver) => {
        if (ownProvider(driver) !== undefined || NOT_SPAWNED[driver] !== undefined) return [];
        const known = PROVIDER_PROFILES[driver] ?? GENERIC_PROFILE;
        const missing = [
          ...(known.homeFolders.length +
            known.pathVariables.length +
            known.assignedVariables.length ===
            0 && known.xdgName === undefined
            ? ["folders"]
            : []),
          ...(known.hosts.length + known.urlVariables.length === 0 ? ["hosts"] : []),
        ];
        return missing.length === 0 ? [] : [[driver, missing.join(" and ")]];
      }),
    ),
  };
}

const SHARED_VARIABLES = [
  "PATH",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "LC_COLLATE",
  "LC_MESSAGES",
  "LC_NUMERIC",
  "LC_TIME",
  "TERM",
  "COLORTERM",
  "TZ",
  "USER",
  "LOGNAME",
  "NO_COLOR",
  "FORCE_COLOR",
  "DO_NOT_TRACK",
  "T3CODE_THREAD_ID",
  "T3CODE_PORT_DISCOVERY",
];
const PROVIDER_VARIABLES: Readonly<Record<IsolatedProvider, ReadonlyArray<string>>> = {
  claude: [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "ANTHROPIC_CUSTOM_HEADERS",
    "ANTHROPIC_MODEL",
    "ANTHROPIC_SMALL_FAST_MODEL",
    "ANTHROPIC_DEFAULT_OPUS_MODEL",
    "ANTHROPIC_DEFAULT_SONNET_MODEL",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_ENTRYPOINT",
    "CLAUDE_AGENT_SDK_VERSION",
    "CLAUDE_CODE_PROMPT_CACHE_TTL",
    "CLAUDE_CODE_IDE_SKIP_AUTO_INSTALL",
    "CLAUDE_CODE_AUTO_CONNECT_IDE",
    "CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY",
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
    "CLAUDE_CODE_MAX_OUTPUT_TOKENS",
    "CLAUDE_CODE_TASK_LIST_ID",
    "MAX_THINKING_TOKENS",
    "DISABLE_TELEMETRY",
    "DISABLE_ERROR_REPORTING",
    "DISABLE_AUTOUPDATER",
    "MCP_TIMEOUT",
    "MCP_TOOL_TIMEOUT",
  ],
  codex: ["OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_INTERNAL_ORIGINATOR_OVERRIDE"],
};
const BEDROCK_VARIABLES = [
  "CLAUDE_CODE_USE_BEDROCK",
  "CLAUDE_CODE_SKIP_BEDROCK_AUTH",
  "ANTHROPIC_BEDROCK_BASE_URL",
  "AWS_REGION",
  "AWS_DEFAULT_REGION",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_BEARER_TOKEN_BEDROCK",
  "AWS_PROFILE",
  "AWS_CONFIG_FILE",
  "AWS_SHARED_CREDENTIALS_FILE",
];
const VERTEX_VARIABLES = [
  "CLAUDE_CODE_USE_VERTEX",
  "CLAUDE_CODE_SKIP_VERTEX_AUTH",
  "ANTHROPIC_VERTEX_BASE_URL",
  "ANTHROPIC_VERTEX_PROJECT_ID",
  "CLOUD_ML_REGION",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "CLOUDSDK_CONFIG",
];

const urlAuthority = (value: string | undefined) => {
  const url = value === undefined ? null : URL.parse(value);
  if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) return [];
  return [`${url.hostname}:${url.port || (url.protocol === "https:" ? 443 : 80)}`];
};

/**
 * What one provider process may see and reach: exact variable names for its sign-in mode,
 * and the hosts and files that mode uses. `configured` holds the variables Claude's own
 * settings.json sets, which decide the mode and hosts but are applied by Claude itself.
 */
export function providerAccess(
  provider: IsolatedProvider,
  env: NodeJS.ProcessEnv,
  home: string,
  configured: Readonly<Record<string, string>> = {},
  platform: NodeJS.Platform = "linux",
) {
  const effective = { ...env, ...configured };
  const bedrock = provider === "claude" && Boolean(effective.CLAUDE_CODE_USE_BEDROCK);
  const vertex = provider === "claude" && Boolean(effective.CLAUDE_CODE_USE_VERTEX);
  const names = [
    ...SHARED_VARIABLES,
    ...PROVIDER_VARIABLES[provider],
    ...(bedrock ? BEDROCK_VARIABLES : []),
    ...(vertex ? VERTEX_VARIABLES : []),
  ];
  const kept: Record<string, string> = {};
  for (const name of names) {
    const value = env[name];
    if (value !== undefined) kept[name] = value;
  }
  const region = effective.AWS_REGION ?? effective.AWS_DEFAULT_REGION ?? "us-east-1";
  const vertexRegion = effective.CLOUD_ML_REGION ?? "us-east5";
  const hosts = [
    ...(provider === "claude" ? urlAuthority(effective.ANTHROPIC_BASE_URL) : []),
    ...(provider === "codex" ? urlAuthority(effective.OPENAI_BASE_URL) : []),
    ...(bedrock
      ? [
          ...urlAuthority(effective.ANTHROPIC_BEDROCK_BASE_URL),
          `bedrock-runtime.${region}.amazonaws.com:443`,
          `bedrock.${region}.amazonaws.com:443`,
          `sts.${region}.amazonaws.com:443`,
          `portal.sso.${region}.amazonaws.com:443`,
          `oidc.${region}.amazonaws.com:443`,
        ]
      : []),
    ...(vertex
      ? [
          ...urlAuthority(effective.ANTHROPIC_VERTEX_BASE_URL),
          vertexRegion === "global"
            ? "aiplatform.googleapis.com:443"
            : `${vertexRegion}-aiplatform.googleapis.com:443`,
          "oauth2.googleapis.com:443",
          "sts.googleapis.com:443",
        ]
      : []),
  ];
  // Sign-in that lives in files: AWS profiles and SSO, Google application credentials. Where
  // no variable names them, the SDKs look under HOME, which is private: those folders are
  // linked into it, read-only.
  const named = (names: ReadonlyArray<string>) =>
    names.flatMap((name) => (effective[name] ? [effective[name]] : []));
  const readable = [
    ...(bedrock ? named(["AWS_CONFIG_FILE", "AWS_SHARED_CREDENTIALS_FILE"]) : []),
    ...(vertex ? named(["GOOGLE_APPLICATION_CREDENTIALS", "CLOUDSDK_CONFIG"]) : []),
  ];
  // On Windows gcloud keeps its sign-in in %APPDATA%, which a thread's points into HOME.
  const gcloud: ReadonlyArray<readonly [string, string]> =
    platform !== "win32"
      ? [[".config/gcloud", `${home}/.config/gcloud`]]
      : env.APPDATA
        ? [["AppData/Roaming/gcloud", `${env.APPDATA}/gcloud`]]
        : [];
  const homeLinks: Array<readonly [string, string]> = [
    ...(bedrock ? [[".aws", `${home}/.aws`] as const] : []),
    ...(vertex && !effective.CLOUDSDK_CONFIG ? gcloud : []),
  ];
  return { env: kept, hosts, readable, homeLinks };
}

export interface IsolationPolicy {
  readonly blockedDrives?: readonly string[];
  /** The thread's working folder: the only project folder it may write. */
  readonly cwd: string;
  /** Where the command starts, inside cwd, when not cwd itself: a package of the worktree. */
  readonly workdir?: string;
  /** Besides cwd: private HOME, TMPDIR and provider folder, and what a commit writes. */
  readonly writable: ReadonlyArray<string>;
  /** Install folders, git metadata, the owner's provider settings and git identity. */
  readonly readable: ReadonlyArray<string>;
  /** Of `readable`, what the thread was given. srt-win: a launch goes without a refused file. */
  readonly given?: ReadonlyArray<string>;
  /** Inside writable folders, kept read-only: everything git reads as configuration. */
  readonly protected: ReadonlyArray<string>;
  /** Neither readable nor writable, over every other entry: the owner's denied paths. */
  readonly denied?: ReadonlyArray<string>;
  /**
   * srt-win: folders the provider resolves from the drive down besides cwd (OpenCode does its
   * home and the folders linked there), so the account may examine those above them.
   */
  readonly examine?: ReadonlyArray<string>;
  /** srt-win: writable folders whose access the account keeps, granted once (keptFolders). */
  readonly kept?: ReadonlyArray<string>;
}

const literal = (path: string) => ({ path, literal: true as const });
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const ClaudeState = Schema.Struct({
  mcpServers: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
  projects: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
const ClaudeSettings = Schema.Struct({
  env: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  apiKeyHelper: Schema.optional(Schema.String),
  awsAuthRefresh: Schema.optional(Schema.String),
  awsCredentialExport: Schema.optional(Schema.String),
  gcpAuthRefresh: Schema.optional(Schema.String),
});
const decodeClaudeSettings = Schema.decodeOption(Schema.fromJsonString(ClaudeSettings));
const decodeClaudeState = Schema.decodeOption(Schema.fromJsonString(ClaudeState));

/** Of this server's own HTTP port, only its MCP endpoint. */
const isMcpPath = (pathname: string) => pathname === "/mcp" || pathname.startsWith("/mcp/");

/**
 * The sandbox runtime's settings for the whole server. Its sandboxes reach the network only
 * through this server's own proxy, which both backends share: srt's allow list cannot tell a
 * plain request for /mcp from a tunnel to the same port, the proxy can.
 */
export function srtNetwork(proxyPort: number) {
  return {
    enableWeakerNestedSandbox: false,
    allowNestedUserNamespaces: false,
    network: {
      httpProxyPort: proxyPort,
      // SOCKS lands on the HTTP proxy, which refuses it: every tunnel is a CONNECT it checks.
      socksProxyPort: proxyPort,
      allowedDomains: [],
      deniedDomains: [],
      allowLocalBinding: false,
    },
    filesystem: { denyRead: [], allowWrite: [], denyWrite: [] },
  };
}

/** srt's filesystem settings per thread: nothing on the host is readable unless named. */
/**
 * What a macOS program reads of the system. Not run on a Mac by T3 Code's tests: the list follows
 * macOS's layout (with /etc and /var under /private) and Homebrew's prefix.
 */
const MACOS_SYSTEM = [
  "/usr",
  "/bin",
  "/sbin",
  "/System",
  "/Library",
  "/opt/homebrew",
  "/etc",
  "/private/etc",
  "/private/var/db/timezone",
  "/dev",
];

/** Folders no provider setting may make writable: the system's own. */
const systemFoldersOf = (platform: NodeJS.Platform) =>
  platform === "darwin" ? [...MACOS_SYSTEM, "/private/var"] : [...SYSTEM_FOLDERS, "/etc"];

/**
 * A path and each folder above it, nearest first, named by the file each is (its device and
 * inode) where it exists and by its NFC name where it does not. Containment is then the same
 * file in both chains, so case-insensitive or aliased mounts, Unicode forms and names such as
 * "..x" cannot make a folder look outside one that holds it.
 */
export type PathChain = ReadonlyArray<string>;

/** Why a folder cannot be given to a thread: home or above, T3 Code's data, or the system's. */
export function folderRefusalReason(input: {
  readonly folder: PathChain;
  readonly home: PathChain;
  readonly data: ReadonlyArray<PathChain>;
  readonly system: ReadonlyArray<PathChain>;
}): string | undefined {
  const within = (inner: PathChain, outer: PathChain) =>
    outer.length > 0 && inner.includes(outer[0]!);
  if (within(input.home, input.folder)) return "it is your home folder or holds it";
  if (input.data.some((entry) => within(entry, input.folder) || within(input.folder, entry))) {
    return "it holds or lies in T3 Code's own data";
  }
  if (input.system.some((entry) => within(input.folder, entry))) return "it is a system folder";
  return undefined;
}

/** Whether a path is a denied one or lies in it; Windows and macOS compare names in any case. */
function deniedHolds(denied: string, file: string, platform: NodeJS.Platform = "linux"): boolean {
  const paths = platform === "win32" ? NodePath.win32 : NodePath.posix;
  const fold = (name: string) => (platform === "linux" ? name : name.toLowerCase());
  const relative = paths.relative(fold(denied), fold(file));
  return relative === "" || (!relative.startsWith("..") && !paths.isAbsolute(relative));
}

/**
 * A policy whose grants stop short of its denied paths. srt, macOS's sandbox and srt-win let an
 * allow at or below a denied folder show it again, and Docker refuses a folder mounted twice.
 */
export function withoutDenied(
  policy: IsolationPolicy,
  platform: NodeJS.Platform = "linux",
): IsolationPolicy {
  const denied = policy.denied ?? [];
  if (denied.length === 0) return policy;
  const allowed = (file: string) => !denied.some((entry) => deniedHolds(entry, file, platform));
  return {
    ...policy,
    writable: policy.writable.filter(allowed),
    readable: policy.readable.filter(allowed),
    protected: policy.protected.filter(allowed),
    ...(policy.examine === undefined ? {} : { examine: policy.examine.filter(allowed) }),
    ...(policy.kept === undefined ? {} : { kept: policy.kept.filter(allowed) }),
  };
}

export function srtSettings(given: IsolationPolicy, platform: NodeJS.Platform = "linux") {
  const policy = withoutDenied(given, platform);
  const denied = policy.denied ?? [];
  return {
    filesystem: {
      denyRead: ["/", ...denied].map(literal),
      allowRead: [
        ...(platform === "darwin" ? MACOS_SYSTEM : [...SYSTEM_FOLDERS, ...SYSTEM_FILES]),
        policy.cwd,
        ...policy.writable,
        ...policy.readable,
      ].map(literal),
      allowWrite: [policy.cwd, ...policy.writable].map(literal),
      denyWrite: [...policy.protected, ...denied].map(literal),
      // The server runs git in this folder, so a written hook or config would run on the host.
      allowGitConfig: false,
    },
  };
}

const shellQuote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

/** Arguments a caller adds after wrapping, carried into the sandbox shell-quoted. */
const ISOLATED_ARGS_VARIABLE = "T3CODE_ISOLATED_ARGS";
const quoteArguments = (args: ReadonlyArray<string>) => args.map(shellQuote).join(" ");

/** The command line the sandbox runtime wraps for one provider process. */
export function srtCommandLine(input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly tmp: string;
  /** Sent as the proxy user name: it selects this launch's allowed hosts. */
  readonly proxyId: string;
  /** Ports of this machine the sandbox reaches at the same port of its own loopback. */
  readonly sharedPorts?: ReadonlyArray<number>;
}): string {
  // srt runs this through `bash -c`, so arguments appended to its command line never reach it.
  return [
    `eval "set -- \${${ISOLATED_ARGS_VARIABLE}-}"; unset ${ISOLATED_ARGS_VARIABLE};`,
    // srt's own relay serves its proxy at localhost:3128 inside.
    ...sharedForwarders(input.sharedPorts ?? [], "localhost", input.proxyId),
    `proxy="http://${input.proxyId}:x@\${HTTP_PROXY#http://}";`,
    "exec",
    // srt exempts loopback from its proxy, but the sandbox's loopback is empty: only through
    // the proxy does the allowed MCP endpoint answer, and no other local port does.
    "/usr/bin/env",
    "-u",
    "NO_PROXY",
    "-u",
    "no_proxy",
    ...PROXY_VARIABLES.map((name) => `${name}="$proxy"`),
    'ALL_PROXY="$proxy"',
    'all_proxy="$proxy"',
    `TMPDIR=${shellQuote(input.tmp)}`,
    ...[input.command, ...input.args].map(shellQuote),
    '"$@"',
  ].join(" ");
}

export const DOCKER_IMAGE = "t3code-isolation:1";
const DOCKER_LABEL = "t3code-isolation";
const CONTAINER_PROXY_SOCKET = "/run/t3code-proxy.sock";
// socat bridges the container's own loopback to the host proxy's Unix socket: the container
// has no network, so nothing on the host but that socket is reachable.
const CONTAINER_ENTRY = `/usr/bin/socat TCP-LISTEN:3128,bind=127.0.0.1,reuseaddr,fork UNIX-CONNECT:${CONTAINER_PROXY_SOCKET} & exec "$@"`;

/**
 * socat listeners on the sandbox's own loopback, one per shared port, each tunnelling through the
 * proxy (as this launch's proxy user) to the same port of this machine: adb, a browser's DevTools
 * and the like connect directly, never through a proxy. They end with the sandbox.
 */
function sharedForwarders(
  ports: ReadonlyArray<number>,
  proxyHost: string,
  proxyId: string,
): ReadonlyArray<string> {
  return ports.map(
    (port) =>
      `socat TCP-LISTEN:${port},bind=127.0.0.1,reuseaddr,fork PROXY:${proxyHost}:127.0.0.1:${port},proxyport=3128,proxyauth=${proxyId}:x &`,
  );
}

// Docker reads --mount as one CSV record.
const csvField = (field: string) =>
  /[",\n]/.test(field) ? `"${field.replaceAll('"', '""')}"` : field;
const bindMount = (source: string, readonly: boolean, target = source) => [
  "--mount",
  ["type=bind", `src=${source}`, `dst=${target}`, ...(readonly ? ["readonly"] : [])]
    .map(csvField)
    .join(","),
];

const PROXY_VARIABLES = ["HTTPS_PROXY", "HTTP_PROXY", "https_proxy", "http_proxy"];
const FIXED_VARIABLES = new Set([
  "HOME",
  "TMPDIR",
  "PWD",
  "NO_PROXY",
  "no_proxy",
  ...PROXY_VARIABLES,
]);
/** Variables each launch sets for itself, which a policy cannot hand a thread from the host. */
const LAUNCH_VARIABLES = new Set([
  ...FIXED_VARIABLES,
  ISOLATED_ARGS_VARIABLE,
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_COUNT",
  SANDBOX_LISTEN_PORTS_VARIABLE,
  "CLAUDE_CONFIG_DIR",
  "CODEX_HOME",
]);
/** Variables a launch of this provider here sets, which a policy cannot hand a thread. */
const setByLaunch = (platform: NodeJS.Platform, provider: string): ReadonlySet<string> =>
  new Set([
    ...LAUNCH_VARIABLES,
    "ALL_PROXY",
    "all_proxy",
    ...(platform === "win32" ? SRT_WIN_VARIABLES : []),
    ...(PROVIDER_PROFILES[provider]?.assignedVariables ?? []),
  ]);

/** A hardened container over named host folders. */
export function dockerCommand(input: {
  readonly docker: string;
  readonly policy: IsolationPolicy;
  /** Host system folders and files the container sees read-only at the same paths. */
  readonly system: ReadonlyArray<string>;
  readonly home: string;
  readonly tmp: string;
  readonly proxySocket: string;
  /** Names this server, so its start-up sweep removes only its own containers. */
  readonly server: string;
  /** Sent as the proxy user name: it selects this launch's allowed hosts. */
  readonly proxyId: string;
  readonly uid: number;
  readonly gid: number;
  readonly name: string;
  /** Variables the container takes from the launching environment, by name only. */
  readonly env: ReadonlyArray<string>;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** Which of the policy's denied paths are files; the rest are folders. */
  readonly deniedFiles?: ReadonlySet<string>;
  /** Ports of this machine the container reaches at the same port of its own loopback. */
  readonly sharedPorts?: ReadonlyArray<number>;
}) {
  const policy = withoutDenied(input.policy);
  const proxy = `http://${input.proxyId}:x@127.0.0.1:3128`;
  return {
    command: input.docker,
    args: [
      "run",
      "--rm",
      "--interactive",
      "--init",
      "--name",
      input.name,
      "--label",
      `${DOCKER_LABEL}=${input.server}`,
      "--read-only",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges=true",
      "--ipc",
      "private",
      "--cgroupns",
      "private",
      "--pull",
      "never",
      // A core dump would write the process's memory, its sign-in included, to disk.
      "--ulimit",
      "core=0:0",
      "--network",
      "none",
      "--user",
      `${input.uid}:${input.gid}`,
      "--workdir",
      policy.workdir ?? policy.cwd,
      ...input.system.flatMap((path) => bindMount(path, true)),
      ...bindMount(policy.cwd, false),
      ...policy.writable.flatMap((path) => bindMount(path, false)),
      ...bindMount(input.tmp, false, "/tmp"),
      // Docker refuses a path mounted twice, as a linked file listed here in another way would be.
      ...[...new Set(policy.readable)]
        .filter((path) => !policy.writable.includes(path) && !policy.protected.includes(path))
        // Linking a file in a writable checkout must not make it read-only.
        .filter(
          (path) =>
            !policy.given?.includes(path) ||
            !policy.writable.some((root) => path.startsWith(root + "/")),
        )
        .flatMap((path) => bindMount(path, true)),
      ...policy.protected.flatMap((path) => bindMount(path, true)),
      // Over every mount above: an empty file, or a folder no one in the container may open.
      ...(policy.denied ?? []).flatMap((path) =>
        input.deniedFiles?.has(path)
          ? bindMount("/dev/null", true, path)
          : ["--mount", ["type=tmpfs", `dst=${path}`, "tmpfs-mode=0000"].map(csvField).join(",")],
      ),
      ...bindMount(input.proxySocket, true, CONTAINER_PROXY_SOCKET),
      "--env",
      `HOME=${input.home}`,
      "--env",
      "TMPDIR=/tmp",
      ...PROXY_VARIABLES.flatMap((name) => ["--env", `${name}=${proxy}`]),
      ...input.env.flatMap((name) =>
        FIXED_VARIABLES.has(name) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? [] : ["--env", name],
      ),
      DOCKER_IMAGE,
      "/bin/sh",
      "-c",
      [
        ...sharedForwarders(input.sharedPorts ?? [], "127.0.0.1", input.proxyId),
        CONTAINER_ENTRY,
      ].join(" "),
      "t3code-isolation",
      input.command,
      ...input.args,
    ],
  };
}

/**
 * Whether a tunnel is refused: one outside the launch's list, or, for a launch that may reach
 * every host, one to this machine, which reaches this server only as plain HTTP to /mcp.
 */
export function refusesTunnel(
  target: string,
  reachable: ReadonlyArray<string> | "any",
  mcp: string | undefined,
  shared: ReadonlyArray<string> = [],
): boolean {
  if (isThisServer(target, mcp)) return true;
  if (allowsTarget(target, shared)) return false;
  if (reachable !== "any") return !allowsTarget(target, reachable);
  const split = splitTarget(target);
  return split === undefined || isThisMachine(split.host);
}

/** This server's own port, by any of this machine's addresses: a launch's list never opens it. */
function isThisServer(target: string, mcp: string | undefined): boolean {
  const split = splitTarget(target);
  const own = mcp === undefined ? undefined : splitTarget(mcp);
  return (
    own !== undefined &&
    split !== undefined &&
    (allowsTarget(target, [mcp!]) || (split.port === own.port && isThisMachine(split.host)))
  );
}

/**
 * This machine's name in a sandbox: a provider that sends none of this machine's addresses
 * through its proxy (OpenCode 2 exempts them itself) and may not connect to them directly
 * reaches, under this name, those its launch lists and this server's MCP endpoint.
 */
export const THIS_MACHINE = "this-machine.t3code.internal";

/** The listed address of this machine a target under its sandbox name stands for; else itself. */
export function namedTarget(target: string, listed: ReadonlyArray<string>): string {
  const split = splitTarget(target);
  if (split === undefined || split.host.toLowerCase() !== THIS_MACHINE) return target;
  return (
    listed.find((entry) => {
      const own = splitTarget(entry);
      return own !== undefined && own.port === split.port && isThisMachine(own.host);
    }) ?? target
  );
}

/** CONNECT only to an allowed `host:port`, matched exactly. */
export function allowsTarget(target: string, allowed: ReadonlyArray<string>): boolean {
  const lower = target.toLowerCase();
  return allowed.some((entry) => entry.toLowerCase() === lower);
}

const splitTarget = (target: string) => {
  const url = URL.parse(`http://${target}`);
  // The parsed host is the one connected to, so numeric spellings of 127.0.0.1 are caught too.
  return url === null
    ? undefined
    : { host: url.hostname.replace(/^\[|\]$/g, ""), port: Number(url.port || 80) };
};

const proxyUser = (header: string | string[] | undefined) => {
  const value = Array.isArray(header) ? header[0] : header;
  const match = /^Basic\s+(\S+)$/i.exec(value ?? "");
  return match === null ? "" : Buffer.from(match[1]!, "base64").toString("utf8").split(":")[0]!;
};

/** The proxy the server itself reaches the internet through, as srt chains to it. */
interface ParentProxy {
  readonly open: (host: string, port: number) => Promise<NodeNet.Socket> | undefined;
}
const loadParentProxy = attempt(
  "the sandbox runtime's proxy support could not be loaded",
  async () =>
    requireSandboxRuntime(
      "@anthropic-ai/sandbox-runtime/dist/sandbox/parent-proxy.js",
    ) as typeof import("@anthropic-ai/sandbox-runtime/dist/sandbox/parent-proxy.js"),
).pipe(
  Effect.map((module): ParentProxy | undefined => {
    const resolved = module.resolveParentProxy();
    if (resolved === undefined) return undefined;
    return {
      open: (host, port) => {
        const url = module.shouldBypassParentProxy(resolved, host)
          ? undefined
          : module.selectParentProxyUrl(resolved, { isHttps: true });
        return url === undefined ? undefined : module.connectViaParentProxy(url, host, port);
      },
    };
  }),
  Effect.orElseSucceed(() => undefined),
);

/**
 * This machine's own addresses reach this server and the host's own services, which isolation
 * keeps out even of a thread that may reach every other host.
 */
const isThisMachine = (address: string) => {
  const plain = address
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
  if (plain === "localhost" || plain.endsWith(".localhost")) return true;
  const family = NodeNet.isIP(plain.replace(/%.*$/, ""));
  if (family === 0) return false;
  const own = new NodeNet.BlockList();
  own.addSubnet("127.0.0.0", 8, "ipv4");
  own.addAddress("0.0.0.0", "ipv4");
  own.addAddress("::1", "ipv6");
  own.addAddress("::", "ipv6");
  for (const entry of Object.values(NodeOS.networkInterfaces()).flat()) {
    if (entry)
      own.addAddress(entry.address.replace(/%.*$/, ""), entry.family === "IPv6" ? "ipv6" : "ipv4");
  }
  return own.check(plain.replace(/%.*$/, ""), family === 6 ? "ipv6" : "ipv4");
};

/** A name that resolves to this machine is refused at the lookup the connection itself uses. */
export const lookupElsewhere: NodeNet.LookupFunction = (name, options, callback) =>
  NodeDns.lookup(name, { ...options, all: true }, (error, addresses) => {
    if (error) return callback(error, "", 4);
    const refused = addresses.some((entry) => isThisMachine(entry.address));
    if (refused) return callback(new Error(`${name} resolves to this machine`), "", 4);
    if (options.all) return (callback as (e: null, all: typeof addresses) => void)(null, addresses);
    callback(null, addresses[0]!.address, addresses[0]!.family);
  });

const connectDirectly = (host: string, port: number, elsewhere: boolean) =>
  new Promise<NodeNet.Socket>((resolve, reject) => {
    const socket = NodeNet.connect(
      { host, port, ...(elsewhere ? { lookup: lookupElsewhere } : {}) },
      () => resolve(socket),
    );
    socket.once("error", reject);
  });

/**
 * Listens on loopback at the first of `ports` free. Windows refuses a port Hyper-V, WSL2 or
 * Docker reserved with EACCES, not EADDRINUSE, so that moves on too, and says where to look.
 */
export function listenOnFirst(
  server: Pick<NodeNet.Server, "once" | "listen">,
  ports: ReadonlyArray<number>,
  failed: (cause: Error) => void,
  listening: () => void,
  index = 0,
): void {
  const taken = (cause: NodeJS.ErrnoException) =>
    cause.code === "EADDRINUSE" || (ports.length > 1 && cause.code === "EACCES");
  server.once("error", (cause: NodeJS.ErrnoException) =>
    taken(cause) && index + 1 < ports.length
      ? listenOnFirst(server, ports, failed, listening, index + 1)
      : failed(
          taken(cause)
            ? new Error(
                `ports ${ports[0]}-${ports.at(-1)} are all in use or reserved (see \`netsh int ipv4 show excludedportrange protocol=tcp\`)`,
              )
            : cause,
        ),
  );
  server.listen(ports[index], "127.0.0.1", listening);
}

/**
 * One proxy for every isolated thread: on a Unix socket Docker containers mount (none on
 * Windows), and on a loopback port srt's bridge reaches, the first of `ports` that is free.
 * Plain HTTP goes only to this server's /mcp; a tunnel only to a host:port the launch named by
 * its proxy user may reach, never this server.
 */
const startProxy = (
  socketPath: string | undefined,
  ports: ReadonlyArray<number>,
  allowedFor: (proxyId: string) => ReadonlyArray<string> | "any" | undefined,
  sharedFor: (proxyId: string) => ReadonlyArray<string> | undefined,
  mcp: string | undefined,
  parent: ParentProxy | undefined,
) =>
  Effect.acquireRelease(
    Effect.callback<
      {
        readonly servers: ReadonlyArray<NodeHttp.Server>;
        readonly port: number;
        /** Ends the open connections a launch may no longer have, after its hosts changed. */
        readonly recheck: () => void;
      },
      ThreadIsolationError
    >((resume) => {
      const open = new Map<NodeNet.Socket | NodeHttp.ServerResponse, () => boolean>();
      const recheck = () => {
        for (const [client, refused] of open) if (refused()) client.destroy();
      };
      const allowed = (request: NodeHttp.IncomingMessage) =>
        allowedFor(proxyUser(request.headers["proxy-authorization"])) ?? [];
      // Plain HTTP is this server's MCP endpoint, or a host the launch lists: a model served on
      // this machine speaks it, and a client sends it to a proxy whole, with no tunnel.
      const plainTarget = (url: URL | null, request: NodeHttp.IncomingMessage) => {
        const reachable = allowed(request);
        const shared = sharedFor(proxyUser(request.headers["proxy-authorization"])) ?? [];
        const target =
          url === null
            ? ""
            : namedTarget(`${url.hostname}:${url.port || 80}`, [
                ...(reachable === "any" ? [] : reachable),
                ...(mcp === undefined ? [] : [mcp]),
              ]);
        return url?.protocol === "http:" &&
          ((mcp !== undefined && allowsTarget(target, [mcp]) && isMcpPath(url.pathname)) ||
            (allowsTarget(target, shared) && !isThisServer(target, mcp)) ||
            (reachable !== "any" && allowsTarget(target, reachable) && !isThisServer(target, mcp)))
          ? target
          : undefined;
      };
      const onRequest = (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => {
        const url = URL.parse(request.url ?? "");
        const target = plainTarget(url, request);
        if (url === null || target === undefined) {
          response.writeHead(403).end();
          return;
        }
        const { host, port } = splitTarget(target)!;
        const headers = { ...request.headers };
        delete headers["proxy-authorization"];
        // Let Node build Host from the allowed destination. A loopback model server
        // can reject the sandbox alias, and a client cannot choose a different host.
        delete headers.host;
        const upstream = NodeHttp.request(
          { host, port, method: request.method, path: url.pathname + url.search, headers },
          (answer) => {
            response.writeHead(answer.statusCode ?? 502, answer.headers);
            answer.pipe(response);
          },
        );
        upstream.on("error", () => response.destroy());
        open.set(response, () => plainTarget(url, request) === undefined);
        response.on("close", () => {
          open.delete(response);
          if (!response.writableFinished) upstream.destroy();
        });
        request.pipe(upstream);
      };
      const onConnect = (
        request: NodeHttp.IncomingMessage,
        client: NodeNet.Socket,
        head: Buffer,
      ) => {
        client.on("error", () => client.destroy());
        // Git asks for a password for a user-only URL, then libcurl waits for a Basic challenge.
        if (request.headers["proxy-authorization"] === undefined) {
          client.end(
            'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="T3"\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
          );
          return;
        }
        const reachable = allowed(request);
        const sharedNow = () => sharedFor(proxyUser(request.headers["proxy-authorization"])) ?? [];
        const shared = sharedNow();
        const target = namedTarget(request.url ?? "", reachable === "any" ? [] : reachable);
        const split = splitTarget(target);
        if (split === undefined || refusesTunnel(target, reachable, mcp, shared)) {
          client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
          return;
        }
        open.set(client, () => refusesTunnel(target, allowed(request), mcp, sharedNow()));
        client.on("close", () => open.delete(client));
        const { host, port } = split;
        const elsewhere = reachable === "any" && !allowsTarget(target, shared);
        (parent?.open(host, port) ?? connectDirectly(host, port, elsewhere)).then(
          (upstream) => {
            if (client.destroyed) {
              upstream.destroy();
              return;
            }
            client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
            upstream.write(head);
            upstream.pipe(client);
            client.pipe(upstream);
            upstream.on("error", () => client.destroy());
            client.on("close", () => upstream.destroy());
          },
          () => client.destroy(),
        );
      };
      const failed = (cause: Error) =>
        resume(
          Effect.fail(
            new ThreadIsolationError({
              detail: `the isolation proxy could not start: ${cause.message}`,
            }),
          ),
        );
      const servers = (socketPath === undefined ? [0] : [0, 1]).map(() => {
        const server = NodeHttp.createServer(onRequest);
        server.on("connect", onConnect);
        return server;
      });
      const tcp = servers.at(-1)!;
      const listenOn = () =>
        listenOnFirst(tcp, ports, failed, () => {
          const address = tcp.address();
          resume(
            Effect.succeed({
              servers,
              recheck,
              port: typeof address === "object" && address !== null ? address.port : 0,
            }),
          );
        });
      if (socketPath === undefined) return listenOn();
      servers[0]!.once("error", failed);
      NodeFS.rmSync(socketPath, { force: true });
      servers[0]!.listen(socketPath, listenOn);
    }),
    ({ servers }) => Effect.sync(() => servers.forEach((server) => server.close())),
  );

/** Where a binary's own files live: its npm package, or its folder; never the home folder or above. */
export function installRoot(path: Path.Path, file: string, home: string): string | undefined {
  const parts = file.split(path.sep);
  const index = parts.lastIndexOf("node_modules");
  const end = parts[index + 1]?.startsWith("@") ? index + 3 : index + 2;
  const root = index === -1 ? path.dirname(file) : parts.slice(0, end).join(path.sep);
  const relative = path.relative(root, home);
  return root === path.parse(root).root || relative === "" || !relative.startsWith("..")
    ? undefined
    : root;
}

const isThreadIsolationError = Schema.is(ThreadIsolationError);
const decodeObject = Schema.decodeOption(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)),
);
const nonEmpty = (value: unknown) => typeof value === "string" && value !== "";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * A host sign-in as a thread gets it: complete, minus the refresh token, so only T3 Code renews
 * it. Each renewal retires the last refresh token, so a thread renewing its own copy signs the
 * host out. Undefined for anything else, so a signed-out host file never reaches a thread. An
 * API key has nothing to renew and passes as it is.
 */
export function threadCredential(provider: IsolatedProvider, text: string): string | undefined {
  const parsed = Option.getOrUndefined(decodeObject(text));
  if (parsed === undefined) return undefined;
  if (provider === "claude") {
    const oauth = parsed.claudeAiOauth;
    if (!isRecord(oauth) || !nonEmpty(oauth.accessToken) || !nonEmpty(oauth.refreshToken))
      return undefined;
    return JSON.stringify({ ...parsed, claudeAiOauth: { ...oauth, refreshToken: "" } });
  }
  const tokens = parsed.tokens;
  if (isRecord(tokens)) {
    return nonEmpty(tokens.access_token) && nonEmpty(tokens.refresh_token)
      ? JSON.stringify({ ...parsed, tokens: { ...tokens, refresh_token: "" } })
      : undefined;
  }
  return nonEmpty(parsed.OPENAI_API_KEY) ? text : undefined;
}

/** The id of a regular file, not followed through a link. */
export const fileId = (file: string): bigint | undefined => {
  try {
    const stat = NodeFS.lstatSync(file, { bigint: true });
    return stat.isFile() ? stat.ino : undefined;
  } catch {
    return undefined;
  }
};
/**
 * Rewrites a thread's copy through a handle, only if the handle is the file the server made:
 * a folder the thread turned into a link meanwhile leads to another file, which is left alone.
 */
export const writeInPlace = (file: string, id: bigint, text: string) => {
  let descriptor: number | undefined;
  try {
    descriptor = NodeFS.openSync(file, NodeFS.constants.O_RDWR);
    if (NodeFS.fstatSync(descriptor, { bigint: true }).ino !== id) return;
    if (NodeFS.readFileSync(descriptor, "utf8") === text) return;
    NodeFS.ftruncateSync(descriptor, 0);
    NodeFS.writeSync(descriptor, text, 0, "utf8");
  } catch {
    // A copy the thread removed or replaced gets the host's sign-in at its next launch.
  } finally {
    if (descriptor !== undefined) NodeFS.closeSync(descriptor);
  }
};

// Claude's CLI renews within 5 minutes of expiry. T3 Code renews first, so neither a thread's
// copy nor another program on the host reaches that window with the old token.
const CLAUDE_RENEW_AHEAD_MS = 10 * 60_000;
const claudeOauth = (text: string) => {
  const oauth = Option.getOrUndefined(decodeObject(text))?.claudeAiOauth;
  return isRecord(oauth) ? oauth : undefined;
};

/** Whether T3 Code renews this Claude sign-in now. */
export function claudeRenewalDue(text: string, now: number): boolean {
  const oauth = claudeOauth(text);
  return (
    oauth !== undefined &&
    nonEmpty(oauth.refreshToken) &&
    typeof oauth.expiresAt === "number" &&
    oauth.expiresAt - now < CLAUDE_RENEW_AHEAD_MS
  );
}

/** The sign-in with its expiry passed, so Claude's CLI renews it at once. */
export function expiredClaude(text: string): string {
  const parsed = Option.getOrUndefined(decodeObject(text)) ?? {};
  return JSON.stringify({ ...parsed, claudeAiOauth: { ...claudeOauth(text), expiresAt: 0 } });
}

/** The host's file with a renewal of its sign-in, or undefined if `renewed` is not one. */
export function withRenewedClaude(host: string, renewed: string): string | undefined {
  const before = claudeOauth(host);
  const after = claudeOauth(renewed);
  if (
    before === undefined ||
    after === undefined ||
    !nonEmpty(after.accessToken) ||
    !nonEmpty(after.refreshToken) ||
    after.refreshToken === before.refreshToken ||
    after.accountUuid !== before.accountUuid
  )
    return undefined;
  const parsed = Option.getOrUndefined(decodeObject(host)) ?? {};
  return JSON.stringify({ ...parsed, claudeAiOauth: after });
}

// Codex Desktop's REPLs need the interactive user's private control channel. Keep
// unrelated servers, including a separately installed node_repl, available.
function desktopMcpOverrides(config: string): string[] {
  if (!config.includes("node_repl") && !config.includes("computer-use@openai-bundled")) return [];
  try {
    const { mcp_servers: servers, plugins } = parseToml(config);
    const overrides: string[] = [];
    if (Predicate.isObject(servers) && Predicate.isObject(servers.node_repl)) {
      const command = servers.node_repl.command;
      if (
        typeof command === "string" &&
        /\/OpenAI\/Codex\/runtimes\/cua_node\/[^/]+\/bin\/node_repl\.exe$/i.test(
          command.replaceAll("\\", "/"),
        )
      )
        overrides.push("--config", "mcp_servers.node_repl.enabled=false");
    }
    if (Predicate.isObject(plugins)) {
      for (const id of ["computer-use@openai-bundled", "unified-computer-use@openai-bundled"]) {
        const plugin = plugins[id];
        if (Predicate.isObject(plugin) && plugin.enabled === true) {
          overrides.push("--config", "plugins." + id + ".enabled=false");
        }
      }
    }
    return overrides;
  } catch {
    // Leave invalid TOML for Codex's own diagnostic.
    return [];
  }
}

/**
 * Reads a file only if it is a regular file, never through a link. A file a thread can write
 * is read only up to `limit` bytes, so a thread cannot make the server load an endless file,
 * and is opened non-blocking, so a FIFO a thread left there is refused instead of stalling the
 * server.
 */
const readRegularFile = (file: string, limit?: number): string | undefined => {
  try {
    const descriptor = NodeFS.openSync(
      file,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
    );
    try {
      const stat = NodeFS.fstatSync(descriptor);
      if (!stat.isFile() || (limit !== undefined && stat.size > limit)) return undefined;
      return NodeFS.readFileSync(descriptor, "utf8");
    } finally {
      NodeFS.closeSync(descriptor);
    }
  } catch {
    return undefined;
  }
};

interface ProviderLayout {
  /** The provider's real state folder on the host. */
  readonly real: string;
  readonly variable: "CLAUDE_CONFIG_DIR" | "CODEX_HOME";
  readonly folder: string;
  readonly credential: string;
  /**
   * Entries of the real folder a thread does not see: history, transcripts, credentials, logs
   * and caches. Everything else is the owner's configuration, readable inside through links.
   */
  readonly private: (name: string) => boolean;
}

const CLAUDE_PRIVATE = new Set([
  ".credentials.json",
  ".claude.json",
  "projects",
  "todos",
  "tasks",
  "plans",
  "sessions",
  "session-env",
  "shell-snapshots",
  "history.jsonl",
  "file-history",
  "paste-cache",
  "debug",
  "logs",
  "ide",
  "statsig",
  "telemetry",
  "backups",
  "cache",
  "stats-cache.json",
]);
const CODEX_PRIVATE = new Set([
  "auth.json",
  "sessions",
  "archived_sessions",
  "thread-writer-locks",
  "history.jsonl",
  "log",
  "logs",
  "tmp",
  "shell_snapshots",
  "version.json",
  "models_cache.json",
  "internal_storage.json",
  // Codex writes its thread store and locks at every start; the real ones are read-only here.
  "sqlite",
  "thread-writer-locks",
  "project-metadata-locks",
]);

function providerLayout(
  path: Path.Path,
  provider: IsolatedProvider,
  env: NodeJS.ProcessEnv,
  home: string,
): ProviderLayout {
  return provider === "claude"
    ? {
        real: env.CLAUDE_CONFIG_DIR || path.join(home, ".claude"),
        variable: "CLAUDE_CONFIG_DIR",
        folder: ".claude",
        credential: ".credentials.json",
        private: (name) => CLAUDE_PRIVATE.has(name) || name.startsWith(".claude.json"),
      }
    : {
        real: env.CODEX_HOME || path.join(home, ".codex"),
        variable: "CODEX_HOME",
        folder: ".codex",
        credential: "auth.json",
        // The owner's databases and provisioning locks belong to its own process.
        private: (name) =>
          CODEX_PRIVATE.has(name) ||
          name.includes(".sqlite") ||
          (name.startsWith(".codex-provisioning-") && name.endsWith(".guard")),
      };
}

/**
 * What srt-win's account may read for a launch: of what it reads, what lies in a home folder
 * or T3 Code's data, which Windows keeps from other accounts (elsewhere every account reads
 * already); the launcher; and its Node's folder, never a home folder or above. The homes are
 * T3 Code's and the account's own profile, which may differ.
 */
export function srtWinReadGrants(
  path: Path.Path,
  input: {
    readonly readable: ReadonlyArray<string>;
    readonly launcher: string;
    readonly runtime: string;
    readonly homes: ReadonlyArray<string>;
    readonly data: ReadonlyArray<string>;
  },
): Array<string> {
  const runtime = input.homes.every((home) => installRoot(path, input.runtime, home) !== undefined)
    ? [path.dirname(input.runtime)]
    : [];
  const owned = (entry: string) =>
    [...input.homes, ...input.data].some(
      (folder) => entry === folder || entry.startsWith(`${folder}${path.sep}`),
    );
  return [...new Set([...input.readable, input.launcher, ...runtime])].filter(owned);
}

/**
 * The folders between a home folder and each of the folders in it. A program resolves a path
 * folder by folder, and Windows lets another account examine none of those, so srt-win's
 * account is let to: their attributes only, never what they hold.
 */
export function srtWinFoldersAbove(
  path: Path.Path,
  folders: ReadonlyArray<string>,
  homes: ReadonlyArray<string>,
): Array<string> {
  const above = new Set<string>();
  for (const folder of folders) {
    // The outermost, where one home is inside another (a profile T3 Code is given, in the owner's).
    const home = homes
      .filter((home) => folder.startsWith(`${home}${path.sep}`))
      .toSorted((a, b) => a.length - b.length)[0];
    if (home === undefined) continue;
    for (let at = path.dirname(folder); at.length > home.length; at = path.dirname(at)) {
      above.add(at);
    }
  }
  return [...above];
}

/** Claude's name for a folder's transcript directory. */
export const claudeProjectFolder = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

export interface WrapInput {
  /** The provider's driver kind ("claude" also names Claude's). */
  readonly provider: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string | null | undefined;
  readonly env: NodeJS.ProcessEnv;
  /** The provider session, or another name for work done outside one; released with it. */
  readonly key: string;
  /** The thread, whose Codex conversations outlive its sessions. */
  readonly thread?: string | undefined;
  /** Claude's session id (whose task list T3 Code reads), or the Codex thread being resumed. */
  readonly session?: string | undefined;
  /** The thread's project, attached folders and linked files, to read; refused ones are left out. */
  readonly folders?: ReadonlyArray<string> | undefined;
  /**
   * The worktree holding `cwd` when the thread works in a package inside it: the folder it may
   * write and where its git is. The command still starts in `cwd`.
   */
  readonly root?: string | undefined;
  /** Host files the command reads or writes besides its folder. */
  readonly readable?: ReadonlyArray<string> | undefined;
  readonly writable?: ReadonlyArray<string> | undefined;
  /**
   * More `host:port` it reaches, from the owner's settings of the provider (its models'
   * endpoints): this machine's too, where a local model is served.
   */
  readonly hosts?: ReadonlyArray<string> | undefined;
}

/** A launch of Claude or Codex, which have their own sign-in handling. */
type OwnInput = WrapInput & { readonly provider: IsolatedProvider };

export interface IsolatedLaunch {
  readonly backend: "srt" | "docker" | "windows";
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** The whole environment to start it with; nothing else from the server's is inherited. */
  readonly env: Record<string, string>;
  /** The Windows sandbox stops when this file is written, before its process is killed. */
  readonly stopPath?: string | undefined;
  /** The name this machine's listed addresses and this server's MCP endpoint are reached by. */
  readonly thisMachine?: string | undefined;
}

/**
 * Arguments a caller appends after the launch's first `own` ones, such as the Claude SDK's: srt
 * runs its command line through `bash -c`, which would drop them, so they go in the environment.
 * Only srt off Windows reads them there: srt-win and every other backend pass them on as given.
 */
export function carryArguments(
  backend: IsolatedLaunch["backend"],
  platform: NodeJS.Platform,
  args: ReadonlyArray<string>,
  own: number,
): { readonly args: Array<string>; readonly env: Record<string, string> } {
  return backend !== "srt" || platform === "win32" || args.length <= own
    ? { args: [...args], env: {} }
    : {
        args: args.slice(0, own),
        env: { [ISOLATED_ARGS_VARIABLE]: quoteArguments(args.slice(own)) },
      };
}

export interface ThreadIsolationShape {
  /** Finishes interrupted Windows permission updates ahead of the first launch. */
  readonly recoverWindowsGrants?: Effect.Effect<void>;
  readonly enabled: Effect.Effect<boolean>;
  /** Undefined while the setting is off. */
  readonly status: Effect.Effect<ThreadIsolationStatus | undefined>;
  /** Emits when the status changes other than through the settings: a thread's mark. */
  readonly subscribeChanges: Effect.Effect<Stream.Stream<void>, never, Scope.Scope>;
  /**
   * Admits a thread's session before it opens. A driver that starts no process of its own
   * never reaches `wrap`, so it is refused or marked here, under a key of that open's own.
   */
  readonly check: (input: {
    readonly driver: ProviderDriverKind;
    readonly thread: string;
    /** The thread's ancestors, nearest first, whose choices it takes when it has none. */
    readonly lineage?: ReadonlyArray<string> | undefined;
    readonly key: string;
    /** Why this open cannot be sandboxed, where only its caller knows: a server it did not start. */
    readonly reason?: string | undefined;
    /** The provider session this open (re)starts, whose own launches wrap under it. */
    readonly session: string;
  }) => Effect.Effect<void, ThreadIsolationError>;
  /**
   * Whether this thread's next turn is to start its session again: its sandbox was given folders
   * the settings no longer name, taken back once the session ends, or takes no edited hosts.
   * Absent on a server started before sandboxes took edits, which a live build keeps using.
   */
  readonly outgrown?: ((thread: string) => Effect.Effect<boolean>) | undefined;
  /**
   * Whether this thread's provider process would start sandboxed now: exactly when `check`
   * leaves the thread to `wrap`. Absent means no.
   */
  readonly isolates?: (input: {
    readonly driver: string;
    readonly thread: string;
  }) => Effect.Effect<boolean>;
  /** Older hosts cannot attest that a command is safe to start outside the provider. */
  readonly canRelayCommands?: (thread: string) => Effect.Effect<boolean>;
  /** The isolated launch of a provider process; undefined while the setting is off. */
  readonly wrap: (
    input: WrapInput,
  ) => Effect.Effect<IsolatedLaunch | undefined, ThreadIsolationError>;
  readonly validatePreparedWorkspace?: (key: string, cwd: string) => Effect.Effect<boolean>;
  /**
   * Ends a key's isolation (a provider session, or a run outside one): copies a refreshed
   * credential back and removes its private folder. Nothing happens for a key never wrapped.
   */
  readonly release: (key: string) => Effect.Effect<void>;
  /**
   * Hands the owner back what a thread's live sandboxes left private to their account, as a
   * release does: for a settled thread whose session is still open, before its folder is
   * cleaned up. Absent, or no live sandbox: nothing to hand back.
   */
  readonly handBack?: (thread: string) => Effect.Effect<void>;
  /**
   * Where a key's sandbox reads a host file it is sent, such as an attachment in T3 Code's own
   * data, which no sandbox reads: a copy in a folder of the key's private state. The file
   * itself where the key runs unconfined, or the copy cannot be made.
   */
  readonly share: (key: string, file: string) => Effect.Effect<string>;
  /**
   * Sets up srt on this machine (Windows: its sandbox account and network fence, after one
   * administrator prompt there), then looks again at what can run.
   */
  readonly setUp: Effect.Effect<"done" | "cancelled", ThreadIsolationError>;
  /** Removes what `setUp` made, after the same prompt, then looks again at what can run. */
  readonly remove: Effect.Effect<"done" | "cancelled", ThreadIsolationError>;
}

export const ThreadIsolation = Context.Reference<ThreadIsolationShape>(
  "@t3tools/server/ThreadIsolation",
  {
    defaultValue: () => ({
      enabled: Effect.succeed(false),
      status: Effect.undefined,
      subscribeChanges: Effect.succeed(Stream.empty),
      check: () => Effect.void,
      wrap: () => Effect.undefined,
      release: () => Effect.void,
      share: (_key, file) => Effect.succeed(file),
      setUp: Effect.fail(new ThreadIsolationError({ detail: "Thread isolation is not running." })),
      remove: Effect.fail(new ThreadIsolationError({ detail: "Thread isolation is not running." })),
    }),
  },
);

/** The first probe, from server start: the first client's config snapshot does not wait for it. */
export const warm = Effect.flatMap(ThreadIsolation, (isolation) =>
  forkParked(
    Effect.flatMap(isolation.status, (status) =>
      status === undefined ? Effect.void : (isolation.recoverWindowsGrants ?? Effect.void),
    ),
  ),
);

const keyOf = (key: string) =>
  NodeCrypto.createHash("sha256").update(key).digest("hex").slice(0, 16);
const unguessable = () => NodeCrypto.randomBytes(18).toString("base64url");

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const runner = yield* ProcessRunner.ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const home = yield* HostProcess.HomeDirectory;
  const hostEnvironment = yield* HostProcess.Environment;
  const { stateDir, baseDir } = yield* ServerConfig.ServerConfig;
  const httpServer = yield* HttpServer.HttpServer;
  const layerScope = yield* Effect.scope;
  const sandboxSource = yield* SandboxRuntimeSource;
  const mcp = localMcpAuthority(httpServer.address);
  const root = path.join(stateDir, "isolation");
  const fail = (detail: string) => Effect.fail(new ThreadIsolationError({ detail }));
  const failWith = (detail: string) => () => new ThreadIsolationError({ detail });

  // Unreadable settings must not run a thread unconfined.
  const enabled = settings.getSettings.pipe(
    Effect.map((current) => current.threadIsolation),
    Effect.orElseSucceed(() => true),
  );

  const which = (command: string, env: NodeJS.ProcessEnv = hostEnvironment) =>
    resolveCommandPath(command, { env }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.provideService(HostProcess.Platform, platform),
      Effect.orElseSucceed(() => null),
    );

  const runIn = (cwd: string | undefined, command: string, args: ReadonlyArray<string>) =>
    runner.run({ command, args, timeoutBehavior: "timedOutResult", ...(cwd ? { cwd } : {}) }).pipe(
      Effect.map((result) => ({
        ok: result.code === 0 && !result.timedOut,
        stdout: result.stdout.trim(),
        timedOut: result.timedOut,
      })),
      Effect.orElseSucceed(() => ({ ok: false, stdout: "", timedOut: false })),
    );
  const run = (command: string, args: ReadonlyArray<string>) => runIn(undefined, command, args);

  const exists = (candidate: string) =>
    fs.exists(candidate).pipe(Effect.orElseSucceed(() => false));
  const existing = (paths: ReadonlyArray<string>) =>
    Effect.forEach(paths, (candidate) =>
      Effect.map(exists(candidate), (found) => (found ? [candidate] : [])),
    ).pipe(Effect.map((found) => found.flat()));
  const realPath = (file: string) => fs.realPath(file).pipe(Effect.orElseSucceed(() => file));
  const isLink = (file: string) =>
    fs.readLink(file).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );

  // Windows grants are tied to file IDs. A recreated folder must not reuse a stale grant.
  const generation = (name: string) => (platform === "win32" ? name + "-" + unguessable() : name);
  // Server-written files never go through a path the thread could have replaced: a fresh
  // file in the server's own folder, renamed over the target (a rename replaces a link).
  const serverFolder = path.join(root, generation("server"));
  const writeAtomically = Effect.fn("ThreadIsolation.writeAtomically")(function* (
    target: string,
    text: string,
  ) {
    yield* fs.makeDirectory(serverFolder, { recursive: true });
    const temporary = path.join(serverFolder, `${unguessable()}.tmp`);
    // A failed rename must not leave a credential behind in the server's folder.
    yield* fs.writeFileString(temporary, text, { mode: 0o600, flag: "wx" }).pipe(
      Effect.andThen(fs.rename(temporary, target)),
      Effect.onError(() => fs.remove(temporary, { force: true }).pipe(Effect.ignore)),
    );
  });

  const windowsLauncherLock = yield* Semaphore.make(1);
  const keptLock = yield* Semaphore.make(1);
  const keptRoot = path.join(stateDir, "isolation-kept");
  const icaclsProgram = `${hostEnvironment.SystemRoot ?? "C:\\Windows"}\\System32\\icacls.exe`;
  /** What icacls printed, or undefined when it failed. */
  const icacls = (args: ReadonlyArray<string>) =>
    runner
      .run({
        command: icaclsProgram,
        args,
        // Windows writes the access of every file below the folder: minutes for a large one.
        timeout: Duration.infinity,
        timeoutBehavior: "timedOutResult",
      })
      .pipe(
        Effect.map((result) => (result.code === 0 ? result.stdout : undefined)),
        Effect.orElseSucceed(() => undefined),
      );
  // Folders srt-win's account may already examine: each is asked for once a server.
  const examined = new Set<string>();
  /** Takes back all an account has on a folder by entries of its own, looking at it included. */
  const takeBack = (folder: string, account: string) => {
    examined.delete(folder);
    return icacls([folder, "/remove:g", `*${account}`, "/Q"]);
  };
  const isFile = (entry: string) =>
    fs.stat(entry).pipe(
      Effect.map((stat) => stat.type === "File"),
      Effect.orElseSucceed(() => false),
    );
  /** On a file icacls reports success for an entry that inherits, and adds none. */
  const accessEntry = (account: string, entry: string, rights: string) =>
    Effect.map(isFile(entry), (file) => `*${account}:${file ? "" : "(OI)(CI)"}(${rights})`);
  /** Folders that sandboxes in use have by an entry made here, not by srt-win. */
  const handGiven = new Set<string>();
  const noteAccess = (account: string, folder: string) =>
    fs
      .makeDirectory(keptRoot, { recursive: true })
      .pipe(
        Effect.andThen(
          writeAtomically(
            path.join(keptRoot, keyOf(`${account}\n${folder}`)),
            `${account}\n${folder}`,
          ),
        ),
      );
  /**
   * Takes back the sandbox account's access to every folder a record names that is no longer
   * kept. A removal that fails keeps its record, so the next change or start tries again.
   */
  const takeBackUnkept = Effect.fn("ThreadIsolation.takeBackUnkept")(function* (
    folders: ReadonlyArray<string>,
  ) {
    const held = yield* fs
      .readDirectory(keptRoot)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    for (const name of held) {
      const file = path.join(keptRoot, name);
      const [was, folder] = (yield* fs.readFileString(file)).split("\n");
      if (folder !== undefined && (folders.includes(folder) || handGiven.has(folder))) continue;
      // A record that names no folder, or one since deleted, holds nothing to take back.
      if (
        folder === undefined ||
        !(yield* exists(folder)) ||
        (yield* takeBack(folder, was!)) !== undefined
      ) {
        yield* fs.remove(file);
      } else {
        yield* Effect.logWarning(
          `Thread isolation could not take back the sandbox's access to ${folder}, which is no longer a kept folder; it tries again at the next start or change of the settings.`,
        );
      }
    }
    return held;
  });
  /** A folder's own access list, as icacls saves it; empty when it cannot be read. */
  const accessList = Effect.fn("ThreadIsolation.accessList")(function* (folder: string) {
    yield* fs.makeDirectory(serverFolder, { recursive: true }).pipe(Effect.ignore);
    const list = path.join(serverFolder, `${unguessable()}.acl`);
    const saved = yield* icacls([folder, "/save", list]);
    const text = yield* fs.readFile(list).pipe(
      Effect.map((bytes) => Buffer.from(bytes).toString("utf16le")),
      Effect.orElseSucceed(() => ""),
    );
    yield* fs.remove(list, { force: true }).pipe(Effect.ignore);
    return saved === undefined ? "" : text;
  });
  /** Whether the folder's own access list holds the kept grant itself, not any entry of the account. */
  const holdsKept = (account: string, folder: string) =>
    accessList(folder).pipe(
      Effect.map((text) =>
        text.toLowerCase().includes(`(a;oici;0x1301bf;;;${account.toLowerCase()})`),
      ),
    );
  /**
   * Gives the sandbox account the kept folders once and takes back the ones no longer listed.
   * A file here names each folder the account holds, so a removal finds it at a later start.
   */
  const keepAccess = <E, R>(
    account: string,
    folders: ReadonlyArray<string>,
    before: Effect.Effect<void, E, R>,
  ) =>
    keptLock.withPermits(1)(
      Effect.gen(function* () {
        const held = yield* takeBackUnkept(folders);
        for (const folder of folders) {
          const name = keyOf(`${account}\n${folder}`);
          // Asked of the folder itself at every start, not taken from the record: the revoke of
          // a thread that held the folder before it was kept takes the kept access with it.
          if (held.includes(name) && (yield* holdsKept(account, folder))) continue;
          yield* before;
          // Modify without deleting the folder's children by its own right: srt-win's write grant.
          if ((yield* icacls([folder, "/grant", `*${account}:(OI)(CI)(M)`, "/Q"])) === undefined) {
            return yield* fail(
              `Thread isolation could not keep the sandbox's access to ${folder}. Turn off Keep access for it in Settings → Threads, ${TURN_OFF}.`,
            );
          }
          yield* noteAccess(account, folder);
        }
      }).pipe(
        Effect.mapError((error) =>
          isThreadIsolationError(error)
            ? error
            : new ThreadIsolationError({
                detail: "Thread isolation could not record the folders the sandbox keeps.",
              }),
        ),
      ),
    );
  const server = keyOf(root);
  const proxyHosts = new Map<string, ReadonlyArray<string> | "any">();
  const proxyShared = new Map<string, ReadonlyArray<string>>();
  // On Windows a sandbox shares this machine's loopback, but srt-win's fence opens only its own
  // ports: a shared port is forwarded from a free one of those, while some launch holds it. Any
  // sandboxed thread running then reaches it, as they all run as one account.
  const sharedForwards = new Map<
    number,
    {
      readonly server: NodeNet.Server;
      readonly ready: Promise<number>;
      users: number;
      port?: number;
    }
  >();
  yield* Scope.addFinalizer(
    layerScope,
    Effect.sync(() => {
      for (const { server } of sharedForwards.values()) server.close();
      sharedForwards.clear();
    }),
  );
  const releaseSharedPort = (port: number) => {
    const held = sharedForwards.get(port);
    if (held === undefined || --held.users > 0) return;
    sharedForwards.delete(port);
    held.server.close();
  };
  const holdSharedPort = (port: number) =>
    Effect.suspend(() => {
      let held = sharedForwards.get(port);
      if (held === undefined) {
        const server = NodeNet.createServer((client) => {
          const upstream = NodeNet.connect({ host: "127.0.0.1", port });
          const end = () => {
            client.destroy();
            upstream.destroy();
          };
          for (const socket of [client, upstream]) socket.on("error", end).on("close", end);
          client.pipe(upstream);
          upstream.pipe(client);
        });
        const forward: {
          server: NodeNet.Server;
          ready: Promise<number>;
          users: number;
          port?: number;
        } = {
          server,
          ready: new Promise<number>((resolve, reject) =>
            listenOnFirst(server, SRT_WIN_PROXY_PORTS, reject, () => {
              const address = server.address();
              forward.port = typeof address === "object" && address !== null ? address.port : 0;
              resolve(forward.port);
            }),
          ),
          users: 0,
        };
        held = forward;
        sharedForwards.set(port, held);
      }
      held.users += 1;
      const { ready } = held;
      return attemptSaying(
        `Thread isolation could not share port ${port} with the sandbox`,
        () => ready,
      ).pipe(
        // Interrupted too: a hold that never reached its launch would keep a fence port to the end.
        Effect.onError(() => Effect.sync(() => releaseSharedPort(port))),
      );
    });
  // A thread's own servers listen on the fence ports nothing of the server holds at its launch.
  const freeFencePorts = () =>
    SRT_WIN_PROXY_PORTS.filter(
      (port) =>
        port !== proxy?.port &&
        ![...sharedForwards.values()].some((forward) => forward.port === port),
    );

  // Only for the hosts Settings lists: Git then asks a helper answering from the thread's
  // environment, instead of this machine's credential store, which the sandbox cannot reach.
  const gitCredentialVariables = Effect.fn("ThreadIsolation.gitCredentialVariables")(function* (
    hosts: ReadonlyArray<string>,
  ) {
    const signIns: Array<GitSignIn> = [];
    for (const host of hosts) {
      const result = yield* runner
        .run({
          command: "git",
          args: ["credential", "fill"],
          stdin: `protocol=https\nhost=${host}\n\n`,
          env: { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "never" },
          timeout: "10 seconds",
          timeoutBehavior: "timedOutResult",
        })
        .pipe(Effect.option);
      const fields = new Map(
        Option.isSome(result) && result.value.code === 0 && !result.value.timedOut
          ? result.value.stdout.split(/\r?\n/).flatMap((line) => {
              const at = line.indexOf("=");
              return at > 0 ? [[line.slice(0, at), line.slice(at + 1)] as const] : [];
            })
          : [],
      );
      const password = fields.get("password");
      if (!password) {
        yield* Effect.logWarning("Thread isolation found no Git sign-in for a listed host", {
          host,
        });
        continue;
      }
      signIns.push({ host, username: fields.get("username") || "x-access-token", password });
    }
    return gitSignInVariables(signIns);
  });

  const proxyLock = yield* Semaphore.make(1);
  let proxy:
    | {
        readonly socket: string | undefined;
        readonly port: number;
        readonly recheck: () => void;
      }
    | undefined;
  // A Unix socket path holds at most 107 bytes; a long state folder gets one in /tmp instead.
  const proxySocketPath = Effect.gen(function* () {
    const preferred = path.join(serverFolder, "proxy.sock");
    if (Buffer.byteLength(preferred) <= 107) {
      yield* fs.makeDirectory(serverFolder, { recursive: true });
      return preferred;
    }
    // A fresh name each time (mode 0700), so no other user can claim or block it.
    const folder = yield* fs.makeTempDirectory({ directory: "/tmp", prefix: "t3code-isolation-" });
    yield* fs.chmod(folder, 0o700);
    yield* Scope.addFinalizer(
      layerScope,
      fs.remove(folder, { recursive: true, force: true }).pipe(Effect.ignore),
    );
    return path.join(folder, "proxy.sock");
  });
  // Why the proxy could not start, as srt's status and a launch say it: a reserved port says so.
  const proxyProblem = (error: { readonly _tag: string; readonly detail?: string }) =>
    error._tag === "ThreadIsolationError" && error.detail !== undefined
      ? error.detail
      : "the isolation proxy could not start";
  const ensureProxy = proxyLock.withPermits(1)(
    Effect.gen(function* () {
      if (proxy !== undefined) return proxy;
      // Docker, the socket's only user, does not run on Windows; srt-win reaches only its ports.
      const socket = platform === "win32" ? undefined : yield* proxySocketPath;
      const { port, recheck } = yield* startProxy(
        socket,
        platform === "win32" ? SRT_WIN_PROXY_PORTS : [0],
        (id) => proxyHosts.get(id),
        (id) => proxyShared.get(id),
        mcp,
        yield* loadParentProxy,
      ).pipe(Effect.provideService(Scope.Scope, layerScope));
      proxy = { socket, port, recheck };
      return proxy;
    }),
  );

  // One sandbox runtime per server, loaded only once isolation is on: its bridges start once
  // and every launch only builds a bubblewrap command line. A restart holds the lock, so a
  // launch meanwhile waits for it instead of finding no runtime.
  const sandboxLock = yield* Semaphore.make(1);
  const idleSignIn = yield* FiberHandle.make<void, never>();
  const signInLock = yield* Semaphore.make(1);
  const signOut = signInLock.withPermits(1)(FiberHandle.clear(idleSignIn));
  let removingWindowsSandbox = false;
  const keepSignedIn = (windows: WindowsSandboxRuntime) =>
    signInLock.withPermits(1)(
      Effect.gen(function* () {
        if (windows.keepSignedIn && (yield* enabled) && !removingWindowsSandbox) {
          yield* FiberHandle.run(idleSignIn, windows.keepSignedIn, { onlyIfMissing: true });
        }
      }),
    );
  // A cold sign-in can still be finishing. Settings and status readers need not wait
  // for it. Check the latest switch inside the lock so rapid edits keep their order.
  const stopIfDisabled = signInLock.withPermits(1)(
    Effect.flatMap(enabled, (on) => (on ? Effect.void : FiberHandle.clear(idleSignIn))),
  );
  let sandbox:
    | {
        readonly manager: SandboxRuntime;
        readonly bridge: string | undefined;
        readonly readable: ReadonlyArray<string>;
        /** On Windows: srt-win, and the sandbox account its grants name. */
        readonly windows?: { readonly runtime: WindowsSandboxRuntime; readonly account: string };
      }
    | undefined;
  // Asks srt's own proxy, through its bridge, for a host it refuses: an answer proves the
  // sandbox starts and its network path is alive, without leaving the machine.
  const probeCommand = [
    'p="${HTTP_PROXY##*:}"; p="${p%%/*}";',
    'exec 3<>"/dev/tcp/127.0.0.1/$p" || exit 1;',
    "printf 'GET http://t3code-probe.invalid/ HTTP/1.0\\r\\n\\r\\n' >&3;",
    'read -r status <&3; case "$status" in HTTP/*) exit 0;; esac; exit 1',
  ].join(" ");
  const probeSandbox = (runtime: NonNullable<typeof sandbox>) =>
    attempt("srt did not wrap", () =>
      runtime.manager.wrapWithSandboxArgv(probeCommand, undefined, {
        filesystem: srtSettings(
          { cwd: serverFolder, writable: [], readable: runtime.readable, protected: [] },
          platform,
        ).filesystem,
      }),
    ).pipe(
      Effect.flatMap((probe) => run(probe.argv[0]!, probe.argv.slice(1))),
      Effect.map((result) => (result.timedOut ? ("timedOut" as const) : result.ok)),
      Effect.orElseSucceed(() => false),
    );
  // What srt-win's own check last found, whatever starting it then did.
  let srtWinInstalled = false;
  const windowsProblem = Effect.fn("ThreadIsolation.windowsProblem")(function* (
    windows: WindowsSandboxRuntime,
  ) {
    srtWinInstalled = false;
    if (!(yield* exists(windows.program))) return "srt-win is missing from this installation";
    const problem = yield* attemptSaying("srt-win cannot run", windows.problem).pipe(
      Effect.catch((error) => Effect.succeed(error.detail)),
    );
    srtWinInstalled = problem === undefined;
    return problem;
  });
  /**
   * srt checks at start that the fence holds: srt-win tries a loopback port
   * outside it as the sandbox account, whose sign-in took up to 38 s on one machine. srt checks
   * only once per process, so a fence lost since is found here. Our patch of srt keeps its own
   * check from blocking the server.
   */
  const verifyFence = (program: string) =>
    Effect.acquireUseRelease(
      Effect.callback<NodeNet.Server | undefined>((resume) => {
        const server = NodeNet.createServer();
        server.once("error", () => resume(Effect.undefined));
        server.listen(0, "127.0.0.1", () => resume(Effect.succeed(server)));
      }),
      (server) => {
        const address = server?.address();
        const port = typeof address === "object" && address !== null ? address.port : undefined;
        // A port inside the fence's own range passes it whether it holds or not.
        if (port === undefined || SRT_WIN_PROXY_PORTS.includes(port)) return Effect.undefined;
        return runner
          .run({
            command: program,
            args: ["wfp", "verify", "--target", `127.0.0.1:${port}`],
            timeout: "60 seconds",
            timeoutBehavior: "timedOutResult",
          })
          .pipe(
            Effect.map((result) => (result.code === 3 ? WINDOWS_FENCE_INACTIVE : undefined)),
            Effect.orElseSucceed(() => undefined),
          );
      },
      (server) => Effect.sync(() => server?.close()),
    );
  // srt-win checks at start that the sandbox account exists and its network fence holds.
  const startWindowsSandbox = Effect.fn("ThreadIsolation.startWindowsSandbox")(function* (
    manager: SandboxRuntime,
    windows: WindowsSandboxRuntime,
  ) {
    const problem = yield* windowsProblem(windows);
    if (problem !== undefined) return problem;
    const network = yield* ensureProxy.pipe(Effect.result);
    if (network._tag === "Failure") return proxyProblem(network.failure);
    const account = yield* attempt("", windows.account).pipe(Effect.orElseSucceed(() => undefined));
    if (account === undefined) return "srt cannot find its sandbox account on this machine";
    // The sandbox account runs srt-win itself, which a per-user install's folder does not let
    // it do, and an installer replaces the program along with any grant made before.
    yield* run(`${hostEnvironment.SystemRoot ?? "C:\\Windows"}\\System32\\icacls.exe`, [
      windows.program,
      "/grant",
      `*${account}:(RX)`,
    ]);
    // Share the cost of signing in with the fence probe. No provider runs until both
    // this probe and srt's own initialization have passed.
    yield* keepSignedIn(windows);
    const fence = yield* verifyFence(windows.program);
    if (fence !== undefined) {
      yield* signOut;
      return fence;
    }
    const started = yield* attemptSaying("srt cannot start a sandbox on this machine", () =>
      manager.initialize({
        ...srtNetwork(network.success.port),
        windows: { srtWin: { path: windows.program } },
      }),
    ).pipe(Effect.result);
    if (started._tag === "Failure") {
      yield* signOut;
      return started.failure.detail;
    }
    sandbox = {
      manager,
      bridge: undefined,
      readable: [],
      windows: { runtime: windows, account },
    };
    yield* Scope.addFinalizer(
      layerScope,
      attempt("srt did not stop", () => manager.reset()).pipe(Effect.ignore),
    );
    return undefined;
  });
  const startSandboxHeld = Effect.gen(function* () {
    if (sandbox?.windows !== undefined) {
      // srt-win keeps no bridge that could die, but it can be removed or broken meanwhile.
      const problem = yield* windowsProblem(sandbox.windows.runtime);
      if (problem === undefined) {
        yield* keepSignedIn(sandbox.windows.runtime);
        return undefined;
      }
      yield* signOut;
      const previous = sandbox;
      sandbox = undefined;
      yield* attempt("srt did not stop", () => previous.manager.reset()).pipe(Effect.ignore);
      return problem;
    }
    if (sandbox !== undefined) {
      if ((yield* probeSandbox(sandbox)) === true) return undefined;
      // A dead proxy or bridge: start srt again once before falling back.
      const previous = sandbox;
      sandbox = undefined;
      yield* attempt("srt did not stop", () => previous.manager.reset()).pipe(Effect.ignore);
    }
    const loaded = yield* sandboxSource.pipe(Effect.option);
    if (loaded._tag === "None") return "the sandbox runtime could not be loaded";
    const { manager, packageRoot } = loaded.value;
    if (platform === "win32") return yield* startWindowsSandbox(manager, loaded.value.windows);
    if (!manager.isSupportedPlatform()) return "srt does not support this system";
    const { errors } = manager.checkDependencies();
    if (errors.length > 0) return `srt cannot run: ${errors.join(", ")}`;
    const network = yield* ensureProxy.pipe(Effect.result);
    if (network._tag === "Failure") return proxyProblem(network.failure);
    const started = yield* attempt("srt did not start", () =>
      manager.initialize(srtNetwork(network.success.port)),
    ).pipe(Effect.option);
    if (started._tag === "None") return "srt cannot start a sandbox on this machine";
    const stop = attempt("srt did not stop", () => manager.reset()).pipe(Effect.ignore);
    yield* fs.makeDirectory(serverFolder, { recursive: true }).pipe(Effect.ignore);
    // Its seccomp helper and proxy bridge sockets are used from inside the sandbox.
    const runtime = {
      manager,
      bridge: manager.getLinuxHttpSocketPath(),
      readable: [
        packageRoot,
        ...[manager.getLinuxHttpSocketPath(), manager.getLinuxSocksSocketPath()].filter(
          (socket): socket is string => socket !== undefined,
        ),
      ],
    };
    const probed = yield* probeSandbox(runtime);
    if (probed !== true) {
      yield* stop;
      return probed === "timedOut"
        ? "srt's first sandbox did not finish in time"
        : "srt cannot start a sandbox on this machine";
    }
    sandbox = runtime;
    yield* Scope.addFinalizer(layerScope, stop);
    return undefined;
  });
  const startSandbox = sandboxLock.withPermits(1)(startSandboxHeld);

  /**
   * Whether srt's bridge still reaches this server's proxy: one local connection through its
   * socket, answered by the proxy in well under a millisecond. A second is a thousand times
   * that, so a bridge still silent then is stuck, not slow.
   */
  const bridgeAlive = (runtime: NonNullable<typeof sandbox>) =>
    Effect.callback<boolean>((resume) => {
      // On macOS and Windows srt has no bridge: the sandbox reaches this server's proxy port itself.
      if (runtime.bridge === undefined && platform !== "linux") {
        return resume(Effect.succeed(true));
      }
      const socket = runtime.bridge === undefined ? undefined : NodeNet.connect(runtime.bridge);
      if (socket === undefined) return resume(Effect.succeed(false));
      let answer = "";
      const done = (alive: boolean) => {
        socket.destroy();
        resume(Effect.succeed(alive));
      };
      socket.on("connect", () => socket.write("GET http://t3code-probe.invalid/ HTTP/1.0\r\n\r\n"));
      socket.on("data", (chunk) => {
        answer += chunk.toString("latin1");
        if (answer.startsWith("HTTP/")) done(true);
      });
      socket.on("error", () => done(false));
      socket.on("close", () => done(answer.startsWith("HTTP/")));
      return Effect.sync(() => socket.destroy());
    }).pipe(Effect.timeoutOrElse({ duration: "1 second", orElse: () => Effect.succeed(false) }));

  // What the last probe found, usable or not: the status shows it instead of probing again.
  let seen: Backends | undefined;
  let seenAt = 0;
  const detect = Effect.gen(function* () {
    yield* sweep;
    const srtReason =
      platform === "linux" || platform === "darwin" || platform === "win32"
        ? yield* startSandbox
        : `srt does not run on ${platform}`;
    if (platform === "win32") {
      return probeBackends({
        platform,
        // The bridge prepared before srt-win runs threads only while srt-win cannot.
        windowsProblem:
          srtReason === undefined
            ? undefined
            : yield* windowsSandboxProblem(baseDir).pipe(
                Effect.provideService(FileSystem.FileSystem, fs),
                Effect.provideService(Path.Path, path),
                Effect.provideService(HostProcess.Platform, platform),
              ),
        srtReason,
        srtWinInstalled,
        docker: null,
        dockerRunning: false,
        socat: false,
      });
    }
    if (platform !== "linux") {
      return probeBackends({
        platform,
        srtReason,
        docker: null,
        dockerRunning: false,
        socat: false,
      });
    }
    const docker = yield* which("docker");
    const info =
      docker === null ? undefined : yield* run(docker, ["info", "--format", "{{.ServerVersion}}"]);
    return probeBackends({
      platform,
      srtReason,
      docker,
      dockerRunning: info?.ok === true,
      dockerTimedOut: info?.timedOut === true,
      socat: (yield* which("socat")) !== null,
    });
  }).pipe(
    Effect.tap((backends) =>
      Effect.map(Clock.currentTimeMillis, (now) => {
        seen = backends;
        seenAt = now;
      }),
    ),
  );
  const usable = (backends: Backends) => backends.srt.ok || backends.docker.ok;

  // A launch never waits for a probe it already has an answer to: a stale answer is used while
  // one shared refresh runs in the background; only a first answer, or none, is awaited.
  let known: { readonly backends: Backends; readonly until: number } | undefined;
  const detectLock = yield* Semaphore.make(1);
  // A client was shown STILL_CHECKING, so the first answer is news to it.
  let owed = false;
  const refresh = detectLock.withPermits(1)(
    Effect.gen(function* () {
      const last = seen;
      const backends = yield* detect;
      const now = yield* Clock.currentTimeMillis;
      known = usable(backends) ? { backends, until: now + RECHECK_MILLIS } : undefined;
      // Clients hear of an answer that changed, such as srt-win removed meanwhile.
      if (owed || (last !== undefined && encodeJson(backends) !== encodeJson(last))) {
        owed = false;
        yield* PubSub.publish(changes, undefined);
      }
      return backends;
    }),
  );
  // A request cut off leaves its probe running: srt cannot be interrupted while it starts, and a
  // freed lock would let the next launch start it a second time.
  const refreshNow = Effect.flatMap(Effect.forkIn(refresh, layerScope), Fiber.join);
  let refreshing: Fiber.Fiber<Backends> | undefined;
  const refreshInBackground = Effect.suspend(() =>
    refreshing !== undefined
      ? Effect.succeed(refreshing)
      : Effect.tap(Effect.forkIn(refresh, layerScope), (fiber) =>
          Effect.sync(() => {
            refreshing = fiber;
            fiber.addObserver(() => (refreshing = undefined));
          }),
        ),
  );
  let prepared = false;
  const current = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (known !== undefined) {
      if (now >= known.until) yield* refreshInBackground;
      return known.backends;
    }
    // Shared with every launch and client that asks meanwhile, and a stopped launch leaves it
    // running: srt cannot be interrupted while it starts, nor started twice at once.
    return yield* Fiber.join(yield* refreshInBackground);
  });
  // A backend that failed a launch is looked at again before the next one.
  const forget = Effect.sync(() => {
    known = undefined;
  });

  /**
   * Git configuration the server would read when it runs git in this folder, outside the
   * sandbox, stays read-only, including files git would read that do not exist yet; they are
   * created (empty, or pointing at the repository itself) so they can be held. A commit,
   * branch, stash or rebase writes only the paths left writable.
   */
  const createIfMissing = (file: string, text: string) =>
    fs.writeFileString(file, text, { flag: "wx" }).pipe(Effect.ignore);
  const makeFolderIfMissing = (folder: string) => fs.makeDirectory(folder).pipe(Effect.ignore);
  const otherWorktrees = (gitFolder: string, own: string | undefined) =>
    fs.readDirectory(path.join(gitFolder, "worktrees")).pipe(
      Effect.map((names) =>
        names.map((name) => path.join(gitFolder, "worktrees", name)).filter((dir) => dir !== own),
      ),
      Effect.orElseSucceed((): Array<string> => []),
    );
  /**
   * A whole git folder (a repository's .git, or a separate one): writable for commits, branch
   * deletion, pack-refs and gc, with everything git reads as configuration or executes held.
   */
  const holdGitFolder = Effect.fn("ThreadIsolation.holdGitFolder")(function* (
    gitFolder: string,
    own: string | undefined,
  ) {
    for (const folder of ["hooks", "info", "modules"]) {
      yield* makeFolderIfMissing(path.join(gitFolder, folder));
    }
    yield* createIfMissing(path.join(gitFolder, "commondir"), ".\n");
    yield* createIfMissing(path.join(gitFolder, "config.worktree"), "");
    return [
      ...["config", "config.worktree", "commondir", "hooks", "info", "modules"].map((name) =>
        path.join(gitFolder, name),
      ),
      ...(yield* otherWorktrees(gitFolder, own)),
    ];
  });

  /** Whether the folder is a Git checkout as gitPolicy reads it; srt's empty .git is not one. */
  const isRepositoryFolder = (cwd: string) =>
    fs.stat(path.join(cwd, ".git")).pipe(
      Effect.map(
        (stat) => stat.type === "Directory" || (stat.type === "File" && Number(stat.size) > 0),
      ),
      Effect.orElseSucceed(() => false),
    );

  const gitPolicy = Effect.fn("ThreadIsolation.gitPolicy")(function* (cwd: string) {
    const dotGit = path.join(cwd, ".git");
    if (yield* isLink(dotGit)) {
      return yield* fail("Thread isolation refuses a .git that is a link.");
    }
    const stat = yield* fs.stat(dotGit).pipe(Effect.option);
    // An empty .git file is the placeholder srt holds in a folder without git.
    if (stat._tag === "None" || (stat.value.type === "File" && Number(stat.value.size) === 0)) {
      return {
        isRepository: false,
        writable: [] as Array<string>,
        readable: [] as Array<string>,
        protected: [dotGit],
      };
    }
    if (stat.value.type === "Directory") {
      return {
        isRepository: true,
        // Its own mount, so the thread cannot swap the whole folder for one of its own.
        writable: [dotGit],
        readable: [] as Array<string>,
        protected: [...(yield* holdGitFolder(dotGit, undefined))],
      };
    }
    const pointer = yield* fs.readFileString(dotGit).pipe(Effect.option);
    const match = pointer._tag === "Some" ? /^gitdir: (.+)$/m.exec(pointer.value) : null;
    if (match === null) return yield* fail("Thread isolation could not read this folder's .git.");
    const gitDir = path.resolve(cwd, match[1]!.trim());
    if (yield* isLink(gitDir)) {
      return yield* fail("Thread isolation refuses a gitdir that is a link.");
    }
    const commondir = yield* fs.readFileString(path.join(gitDir, "commondir")).pipe(Effect.option);
    // A submodule checkout or --separate-git-dir: its git folder is a whole repository's.
    if (commondir._tag === "None" || commondir.value.trim() === ".") {
      return {
        isRepository: true,
        writable: [gitDir],
        readable: [] as Array<string>,
        protected: [dotGit, ...(yield* holdGitFolder(gitDir, undefined))],
      };
    }
    const common = path.resolve(gitDir, commondir.value.trim());
    yield* createIfMissing(path.join(gitDir, "config.worktree"), "");
    return {
      isRepository: true,
      writable: [common, gitDir],
      readable: [] as Array<string>,
      protected: [
        dotGit,
        ...["commondir", "gitdir", "config.worktree"].map((name) => path.join(gitDir, name)),
        ...(yield* holdGitFolder(common, gitDir)),
        // The main checkout's own state.
        ...(yield* existing(["HEAD", "index"].map((name) => path.join(common, name)))),
      ],
    };
  });

  // Tools the host's own threads use (npm, pnpm, corepack, compilers): each folder on the
  // server's PATH, read-only, with the install folders its links point into. Found once.
  const toolRoots = yield* Effect.cached(
    Effect.gen(function* () {
      const roots = new Set<string>();
      const windowsExtensions =
        platform === "win32"
          ? new Set([...resolveWindowsPathExtensions(hostEnvironment), ".PS1"])
          : undefined;
      for (const folder of (hostEnvironment.PATH ?? "").split(platform === "win32" ? ";" : ":")) {
        if (!path.isAbsolute(folder) || folder === home || !(yield* exists(folder))) continue;
        if (SYSTEM_FOLDERS.some((system) => folder === system || folder.startsWith(`${system}/`))) {
          continue;
        }
        const names = yield* fs.readDirectory(folder).pipe(Effect.orElseSucceed(() => []));
        // Windows installs start tools through shims, not links: no folder there is read whole.
        // One with no program starts nothing, and srt-win's grant walks all it holds at every
        // launch, caches in store-only PATH entries included: 30 s for pnpm's home.
        if (windowsExtensions !== undefined) {
          if (names.some((name) => windowsExtensions.has(path.extname(name).toUpperCase()))) {
            roots.add(folder);
          }
          continue;
        }
        roots.add(folder);
        for (const name of names) {
          const entry = path.join(folder, name);
          if (!(yield* isLink(entry))) continue;
          const root = installRoot(path, yield* realPath(entry), home);
          if (root !== undefined) roots.add(root);
          // npm and its kind live at <prefix>/lib/node_modules beside <prefix>/bin.
          const prefix = path.dirname(folder);
          if (path.basename(folder) === "bin" && installRoot(path, folder, home) !== undefined) {
            const modules = path.join(prefix, "lib", "node_modules");
            if (yield* exists(modules)) roots.add(modules);
          }
        }
      }
      return [...roots];
    }),
  );

  // The server's git is hardened through GIT_CONFIG_COUNT, which an older Git ignores.
  const gitTooOld = yield* Effect.cachedWithTTL(
    run("git", ["--version"]).pipe(
      Effect.map(({ stdout }) => {
        const version = /(\d+)\.(\d+)/.exec(stdout);
        return version !== null && Number(version[1]) * 100 + Number(version[2]) < 231;
      }),
    ),
    RECHECK_MILLIS,
  );

  // Asked of git at each launch (one rev-parse), so a hooks path set a moment ago is held too.
  const hooksFolder = Effect.fn("ThreadIsolation.hooksFolder")(function* (cwd: string) {
    const found = yield* runIn(cwd, "git", ["rev-parse", "--git-path", "hooks"]);
    if (found.timedOut) {
      return yield* fail(
        `Thread isolation: git did not answer in time where this repository's hooks are, so it cannot keep them from the thread. Try again, ${TURN_OFF}.`,
      );
    }
    if (!found.ok || found.stdout === "") {
      return yield* fail(
        `Thread isolation could not ask git where this repository's hooks are, so it cannot keep them from the thread. Check that git works in this folder, ${TURN_OFF}.`,
      );
    }
    return path.resolve(cwd, found.stdout);
  });

  // Files the folder's git configuration includes, from any scope, whether they exist or not.
  const includedFiles = Effect.fn("ThreadIsolation.includedFiles")(function* (cwd: string) {
    const found = yield* runIn(cwd, "git", [
      "config",
      "-z",
      "--includes",
      "--show-origin",
      "--type=path",
      "--get-regexp",
      "^include(if\\..*)?\\.path$",
    ]);
    if (found.timedOut) {
      return yield* fail(
        `Thread isolation: git did not answer in time which files this repository's configuration includes, so it cannot keep them from the thread. Try again, ${TURN_OFF}.`,
      );
    }
    // Each entry is its origin, then the key and the value on two lines.
    const parts = found.stdout.split("\0");
    return parts.flatMap((origin, index) => {
      const entry = parts[index + 1];
      if (index % 2 === 1 || !origin.startsWith("file:") || entry === undefined) return [];
      const from = path.dirname(path.resolve(cwd, origin.slice("file:".length)));
      return [path.resolve(from, entry.slice(entry.indexOf("\n") + 1))];
    });
  });

  /**
   * Why a real path cannot be given to a thread: the home folder or one holding it, T3 Code's
   * own data (settings, secrets, other threads' sign-ins) inside or around it, and, for a path
   * a provider's settings name, a system folder.
   */
  const folderRefusal = Effect.fn("ThreadIsolation.folderRefusal")(function* (
    folder: string,
    system = true,
  ) {
    const chain = Effect.fn("ThreadIsolation.pathChain")(function* (entry: string) {
      const links: Array<string> = [];
      let current = entry;
      while (true) {
        const info = yield* fs.stat(current).pipe(Effect.option);
        links.push(
          info._tag === "Some" && Option.isSome(info.value.ino)
            ? `${info.value.dev}:${info.value.ino.value}`
            : `name:${current.normalize("NFC")}`,
        );
        const parent = path.dirname(current);
        if (parent === current) return links;
        current = parent;
      }
    });
    // A folder reached through a link has the folders above its target above it too.
    const chains = Effect.fn("ThreadIsolation.pathChains")(function* (entry: string) {
      const real = yield* fs.realPath(entry).pipe(Effect.orElseSucceed(() => entry));
      return [...new Set([...(yield* chain(real)), ...(yield* chain(entry))])];
    });
    return folderRefusalReason({
      folder: yield* chains(folder),
      home: yield* chains(home),
      data: [yield* chains(baseDir), yield* chains(stateDir)],
      system: system ? yield* Effect.forEach(systemFoldersOf(platform), chains) : [],
    });
  });

  /** What git reads as configuration or runs in a folder a thread may write, held from it. */
  const gitProtection = Effect.fn("ThreadIsolation.gitProtection")(function* (cwd: string) {
    const git = yield* gitPolicy(cwd);
    if (git.isRepository) {
      // Hooks run on the host for the owner's own git, and the server's once isolation is off.
      // The whole top-level entry holding them stays read-only (all of .husky for husky's
      // .husky/_), so neither their folder, a parent nor a script a hook runs from there can be
      // renamed, replaced or edited.
      const [hooksResult, includesResult] = yield* Effect.all(
        [Effect.result(hooksFolder(cwd)), Effect.result(includedFiles(cwd))],
        { concurrency: 2 },
      );
      const hooks = yield* Effect.fromResult(hooksResult);
      const ownerOf = (target: string) =>
        [cwd, ...git.writable]
          .filter((folder) => target === folder || target.startsWith(`${folder}${path.sep}`))
          .toSorted((a, b) => b.length - a.length)[0];
      // Whether the entry was not held before.
      const hold = Effect.fn("ThreadIsolation.holdEntry")(function* (
        owner: string,
        target: string,
        what: string,
      ) {
        const held = path.join(owner, path.relative(owner, target).split(path.sep)[0]!);
        if (
          git.protected.some((entry) => held === entry || held.startsWith(`${entry}${path.sep}`))
        ) {
          return false;
        }
        if (yield* isLink(held)) {
          return yield* fail(`Thread isolation refuses ${what} that is a link.`);
        }
        git.protected.push(held);
        return true;
      });
      const owner = ownerOf(hooks);
      if (owner !== undefined) {
        if (hooks === owner) {
          return yield* fail(
            `Thread isolation cannot keep hooks from the thread when they are its whole folder. Set core.hooksPath elsewhere, ${TURN_OFF}.`,
          );
        }
        if (yield* hold(owner, hooks, "a hooks folder")) {
          yield* fs.makeDirectory(hooks, { recursive: true }).pipe(Effect.ignore);
        }
      }
      // A file the configuration includes from the checkout (a shared, tracked one) is
      // configuration too: its gpg.program or filter would run on the host. Held like hooks.
      for (const file of yield* Effect.fromResult(includesResult)) {
        const from = ownerOf(file);
        if (from === undefined || from === file) continue;
        if (yield* hold(from, file, "an included Git configuration file")) {
          yield* fs.makeDirectory(path.dirname(file), { recursive: true }).pipe(Effect.ignore);
          yield* createIfMissing(file, "");
        }
      }
    }
    return git;
  });

  /**
   * The owner's extra folders, as real paths. Never the home folder or one holding it, nor
   * T3 Code's own data (settings, secrets, other threads' sign-ins), inside or around it.
   */
  const ownerFolders = Effect.fn("ThreadIsolation.ownerFolders")(function* (
    chosen: ThreadIsolationPolicy,
    place: (field: PolicyField) => string,
    /** The git folders of the thread's own checkout, which its own protection decides. */
    own: ReadonlyArray<string>,
  ) {
    if (
      chosen.writableFolders.length === 0 &&
      chosen.readableFolders.length === 0 &&
      chosen.keptFolders.length === 0
    ) {
      return { writable: [], readable: [], protected: [], kept: [] };
    }
    const resolve = (field: "writableFolders" | "readableFolders" | "keptFolders") =>
      Effect.fn("ThreadIsolation.ownerFolder")(function* (folder: string) {
        const refuse = (reason: string) =>
          fail(
            `Thread isolation cannot give this thread the folder ${folder}: ${reason}. Correct it in ${place(field)}.`,
          );
        const found = path.isAbsolute(folder)
          ? yield* fs.realPath(folder).pipe(Effect.option)
          : Option.none();
        if (found._tag === "None") return yield* refuse("it must be an existing absolute path");
        const refused = yield* folderRefusal(found.value, false);
        if (refused !== undefined) return yield* refuse(refused);
        return found.value;
      });
    const kept = yield* Effect.forEach(chosen.keptFolders, resolve("keptFolders"));
    const writable = [
      ...(yield* Effect.forEach(chosen.writableFolders, resolve("writableFolders"))),
      ...kept,
    ];
    // The server runs git in a repository among them as in the thread's own folder, so its
    // git is held and the folder recorded the same way.
    const git = yield* Effect.forEach(
      yield* Effect.filter(writable, isRepositoryFolder),
      gitProtection,
    ).pipe(
      Effect.tap(() => markFolder(writable)),
      Effect.mapError((error) =>
        error._tag === "ThreadIsolationError"
          ? error
          : new ThreadIsolationError({
              detail: `Thread isolation could not read the folders in ${place("writableFolders")}.`,
            }),
      ),
    );
    // The thread's own protection decides its own git folders and what lies in them; Docker
    // also refuses a folder mounted twice.
    const ownGit = (entry: string) =>
      own.some((folder) => entry === folder || entry.startsWith(`${folder}${path.sep}`));
    return {
      writable: [...writable, ...git.flatMap((entry) => entry.writable)].filter(
        (entry) => !ownGit(entry),
      ),
      readable: yield* Effect.forEach(chosen.readableFolders, resolve("readableFolders")),
      // Another checkout of the thread's own repository would hold the thread's own git
      // folder (a worktree's, its HEAD and index) as another checkout's.
      protected: git.flatMap((entry) => entry.protected).filter((entry) => !ownGit(entry)),
      kept,
    };
  });

  /**
   * What a thread may read besides its own folder, as real paths. One isolation must not
   * expose (the home folder, T3 Code's data such as every thread's attachments) is left out.
   */
  const threadFolders = Effect.fn("ThreadIsolation.threadFolders")(function* (
    folders: ReadonlyArray<string> | undefined,
    cwd: string,
  ) {
    const readable: Array<string> = [];
    for (const folder of new Set(folders ?? [])) {
      if (!path.isAbsolute(folder)) continue;
      const found = yield* fs.realPath(folder).pipe(Effect.option);
      if (found._tag === "None") continue;
      // Its own folder, or one in it, is the thread's already.
      const relative = path.relative(cwd, found.value);
      if (relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative))) continue;
      const refused = yield* folderRefusal(found.value, false);
      if (refused === undefined) readable.push(found.value);
      else
        yield* Effect.logDebug("Thread isolation leaves a thread folder out", { folder, refused });
    }
    return readable;
  });

  const policyFor = Effect.fn("ThreadIsolation.policyFor")(function* (
    input: WrapInput,
    executable: string,
    cwd: string,
  ) {
    const roots = [installRoot(path, executable, home)];
    if (
      executable.includes(`${path.sep}node_modules${path.sep}`) ||
      /\.[cm]?js$/.test(executable)
    ) {
      const node = yield* which("node", input.env.PATH ? input.env : hostEnvironment);
      if (node !== null) roots.push(installRoot(path, yield* realPath(node), home));
    }
    if (roots.includes(undefined)) {
      return yield* fail(
        `Thread isolation will not expose the folder holding ${input.command}, because it is your home folder or holds it. Install the CLI in its own folder, ${TURN_OFF}.`,
      );
    }
    const git = yield* gitProtection(cwd);
    return { roots: [...(roots as Array<string>), ...(yield* toolRoots)], git };
  });

  // The host's git identity, read-only, so commits work as they do outside.
  const gitIdentity = Effect.gen(function* () {
    const file = path.join(serverFolder, "gitconfig");
    const [nameResult, emailResult] = yield* Effect.all(
      [
        run("git", ["config", "--global", "user.name"]),
        run("git", ["config", "--global", "user.email"]),
      ],
      { concurrency: 2 },
    );
    const name = nameResult.stdout;
    const email = emailResult.stdout;
    const quote = (value: string) => `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
    yield* writeAtomically(
      file,
      name || email
        ? `[user]\n${name ? `\tname = ${quote(name)}\n` : ""}${email ? `\temail = ${quote(email)}\n` : ""}`
        : "",
    );
    return file;
  });
  const identity = yield* Effect.cached(gitIdentity.pipe(Effect.option));

  // What each key's launches left to undo; a key with no entry was never wrapped.
  /** On Windows: a process srt-win holds grants for. */
  interface Holder {
    readonly pid: number;
    readonly release: () => void;
    readonly program: string;
    readonly account: string;
    /**
     * Every folder it was to be given, which srt-win's revoke writes again: the identity it had,
     * whether it was given, the access that is left of that, and whether that is an entry of
     * T3 Code's own instead.
     */
    readonly rows: Map<
      string,
      {
        readonly access: "read" | "write" | "none";
        readonly id: string | undefined;
        readonly given: boolean;
        readonly byHand: boolean;
      }
    >;
  }
  interface Launched {
    readonly folderName: string;
    readonly proxyIds: Array<string>;
    /** On Windows: the shared ports whose forwarders this key holds open. */
    readonly sharedPorts: Array<number>;
    readonly containers: Array<string>;
    srtWraps: number;
    /** Sent files' copies: the server's, read-only to the sandbox, at the same path inside. */
    sent?: string;
    validateWorkspace?: (cwd: string) => Effect.Effect<boolean>;
    /** The shared sign-in this key uses, and the private path that links to it. */
    credential?: { readonly account: string; readonly copy: string };
    /** On Windows: the start of this key's srt-win holder, shared by its launches. */
    holding?: Promise<{ readonly pid: number; readonly release: () => void }> | undefined;
    /** On Windows: the process this key's srt-win grants are held by. */
    holder?: Holder;
    /** On Windows: the folders this key's sandbox has, whoever's grant or the kept access gives. */
    uses?: { readonly read: ReadonlyArray<string>; readonly write: ReadonlyArray<string> };
    /** On Windows: those the settings took meanwhile, across its launches: not kept for idle time. */
    lost?: NonNullable<Launched["uses"]>;
    /** On Windows: srt-win's command that hands the owner back what the sandbox left. */
    handBack?: { readonly argv: Array<string>; readonly cwd: string } | undefined;
    /** On Windows: by protected entry, the watch that denies it again when it is replaced. */
    guards?: Map<string, { readonly close: () => void }>;
    /** On Windows: those of the thread's last session, until this one's stand. */
    lastGuards?: ReadonlyMap<string, { readonly close: () => void }> | undefined;
    /** On Windows, by identity: its own worktrees' git folders, which no other launch denies. */
    worktreeGitDirs?: ReadonlyMap<string, string>;
    /** On Windows, by identity: git folders whose HEAD and index are this key's thread's own. */
    ownCheckouts?: ReadonlySet<string>;
    /** On Windows: the HEAD and index it must not write, by file, with their folder's identity. */
    otherCheckouts?: Map<string, string>;
    /** On Windows: ends this key's claim on them, denying them again to the sandboxes left. */
    leaveWorktrees?: Effect.Effect<void>;
    /** On Windows: the same for `ownCheckouts`. */
    leaveCheckouts?: Effect.Effect<void>;
    /** On Windows, by folder identity: what this key's sandbox must not do to the folder. */
    heldFolders?: ReadonlyMap<string, string>;
    /** On Windows: the empty .git files this key needs in folders without git. */
    placeholders?: Set<string>;
    thread?: string | undefined;
    /** By proxy user name: the hosts a launch may reach under a policy, for one edited live. */
    hostsUnder?: Map<string, (policy: ThreadIsolationPolicy) => ReadonlyArray<string> | "any">;
    /** On Windows: the folders its latest launch was given, and how it is given more. */
    folders?: {
      given: ReadonlySet<string>;
      /** Held from when a grant of its own begins, which the release of the launch waits for. */
      readonly lock: Semaphore.Semaphore;
      readonly give: (
        policy: ThreadIsolationPolicy,
      ) => Effect.Effect<unknown, ThreadIsolationError | NotIsolated>;
    };
  }
  const launches = new Map<string, Launched>();
  /** By key: the threads the Windows bridge runs, whose sandbox takes no edit. */
  const bridged = new Map<string, string>();

  /**
   * One sign-in copy per provider account, given to every live isolated session without its
   * refresh token: T3 Code alone renews, on the host, and sessions get each renewal.
   */
  interface Account {
    readonly provider: IsolatedProvider;
    readonly real: string;
    readonly folder: string;
    readonly file: string;
    /** What threads were last given. */
    given: string | undefined;
    /**
     * Live sessions' own copies on Windows, by the file id each had when the server made it: a
     * renewal goes only into that same file, so a link a thread puts in its place leads nowhere.
     */
    readonly copies: Map<string, bigint>;
    /** A renewal the host's file did not take yet; it is the only valid one, so it is kept. */
    pending: { readonly from: unknown; readonly renewed: string } | undefined;
    /** Claude's CLI from the latest launch, which renews the host's sign-in. */
    renewer: { readonly command: string; readonly env: NodeJS.ProcessEnv } | undefined;
    users: number;
  }
  const accounts = new Map<string, Account>();
  const credentialsRoot = path.join(root, "credentials");

  /** A thread may have put links in place of its folders: a copy goes only through real ones. */
  const writeCopy = Effect.fn("ThreadIsolation.writeCopy")(function* (
    target: string,
    text: string,
  ) {
    const folder = path.dirname(target);
    if ((yield* isLink(folder)) || (yield* isLink(path.dirname(folder)))) return;
    const stat = yield* fs.stat(target).pipe(Effect.option);
    if ((yield* isLink(target)) || (stat._tag === "Some" && stat.value.type !== "File")) {
      yield* fs.remove(target, { recursive: true, force: true });
    }
    yield* writeAtomically(target, text);
  });

  /**
   * Gives the account's sessions the host's sign-in, without its refresh token. It never fails:
   * one thread's damage must not stop another's launch.
   */
  const syncAccount = Effect.fn("ThreadIsolation.syncAccount")(
    function* (account: Account) {
      const real = readRegularFile(account.real);
      const given = real === undefined ? undefined : threadCredential(account.provider, real);
      // A signed-out host leaves threads what they have, which works until it expires.
      if (given === undefined) return;
      if (readRegularFile(account.file) !== given) {
        yield* writeCopy(account.file, given).pipe(Effect.ignore);
      }
      for (const [copy, id] of account.copies) writeInPlace(copy, id, given);
      account.given = given;
    },
    (effect) => Effect.ignore(effect),
  );

  /**
   * Renews a Claude sign-in ahead of its expiry, in a folder of the server's own, and writes it
   * to the host's file, from where every session gets it: no thread can renew.
   */
  const renewClaude = Effect.fn("ThreadIsolation.renewClaude")(
    function* (account: Account) {
      const host = readRegularFile(account.real);
      if (host === undefined) return;
      if (account.pending === undefined) {
        const renewer = account.renewer;
        const now = yield* Clock.currentTimeMillis;
        if (renewer === undefined || !claudeRenewalDue(host, now)) return;
        const scratch = path.join(account.folder, "renew");
        const file = path.join(scratch, ".credentials.json");
        const script = /\.(c|m)?js$/u.test(renewer.command);
        const renewed = yield* Effect.gen(function* () {
          yield* ownFolder(scratch);
          yield* writeAtomically(file, expiredClaude(host));
          yield* runner
            .run({
              command: script ? process.execPath : renewer.command,
              args: [...(script ? [renewer.command] : []), "auth", "status"],
              env: { ...renewer.env, CLAUDE_CONFIG_DIR: scratch },
              timeoutBehavior: "timedOutResult",
            })
            .pipe(Effect.ignore);
          return readRegularFile(file);
        }).pipe(
          Effect.ensuring(fs.remove(scratch, { recursive: true, force: true }).pipe(Effect.ignore)),
        );
        // The renewal retired the host's refresh token: from here it is the only valid sign-in.
        const next = renewed === undefined ? undefined : withRenewedClaude(host, renewed);
        if (next === undefined) return;
        account.pending = { from: claudeOauth(host)?.refreshToken, renewed: next };
      }
      // Into the host's file as it is now, unless its own CLI renewed meanwhile; a failed write
      // is tried again at the next round.
      const current = readRegularFile(account.real) ?? host;
      const next = withRenewedClaude(current, account.pending.renewed);
      if (next === undefined || claudeOauth(current)?.refreshToken !== account.pending.from) {
        account.pending = undefined;
        return;
      }
      yield* writeAtomically(account.real, next);
      account.pending = undefined;
    },
    (effect) => Effect.ignore(effect),
  );

  // First use and last release of an account happen one at a time, so two sessions starting
  // together share one entry and a live session's copy is never removed under it.
  const accountLock = yield* Semaphore.make(1);

  const useAccount = Effect.fn("ThreadIsolation.useAccount")(function* (
    provider: IsolatedProvider,
    real: string,
    name: string,
    renewer: NonNullable<Account["renewer"]>,
  ) {
    const key = keyOf(`${provider}:${real}`);
    let account = accounts.get(key);
    if (account === undefined) {
      const folder = path.join(credentialsRoot, generation(key));
      account = {
        provider,
        real,
        folder,
        file: path.join(folder, "share", name),
        given: undefined,
        copies: new Map(),
        pending: undefined,
        renewer: undefined,
        users: 0,
      };
      yield* fs.makeDirectory(path.join(folder, "share"), { recursive: true });
      accounts.set(key, account);
    }
    account.users += 1;
    if (provider === "claude") {
      account.renewer = renewer;
      // A sign-in that expired with no session live is renewed before this one gets it.
      yield* renewClaude(account);
    }
    yield* syncAccount(account);
    return key;
  }, accountLock.withPermits(1));

  /** A session ends; the last one out removes the account's folder. */
  const leaveAccount = Effect.fn("ThreadIsolation.leaveAccount")(function* (
    credential: NonNullable<Launched["credential"]>,
  ) {
    const account = accounts.get(credential.account);
    if (account === undefined) return;
    account.copies.delete(credential.copy);
    account.users -= 1;
    if (account.users <= 0) {
      accounts.delete(credential.account);
      yield* fs.remove(account.folder, { recursive: true, force: true }).pipe(Effect.ignore);
    } else {
      yield* syncAccount(account);
    }
  }, accountLock.withPermits(1));

  /**
   * A folder of the server's own in the private state: whatever the thread left there under
   * its name (a link, a file) is replaced, so the session starts again as usual.
   */
  const ownFolder = Effect.fn("ThreadIsolation.ownFolder")(function* (folder: string) {
    const stat = yield* fs.stat(folder).pipe(Effect.option);
    if ((yield* isLink(folder)) || (stat._tag === "Some" && stat.value.type !== "Directory")) {
      yield* fs.remove(folder, { recursive: true, force: true });
    }
    yield* fs.makeDirectory(folder, { recursive: true });
  });

  // Each minute, as the 10-minute renewal lead needs: a due Claude sign-in is renewed, and every
  // session gets what the host holds, renewed by T3 Code or by any program on the host.
  yield* Effect.suspend(() =>
    Effect.forEach(
      [...accounts.values()],
      (account) =>
        // Under the lock a launch renews under too: two renewals from one refresh token would
        // retire each other's.
        accountLock.withPermits(1)(
          (account.provider === "claude" ? renewClaude(account) : Effect.void).pipe(
            Effect.andThen(syncAccount(account)),
          ),
        ),
      { discard: true },
    ),
  ).pipe(Effect.repeat(Schedule.spaced(Duration.minutes(1))), Effect.forkIn(layerScope));

  /**
   * `link` names `target`. An ordinary Windows user can make a junction but no symbolic link,
   * so there a folder is a junction and a file a copy, made fresh where nothing is.
   */
  const linkTo = Effect.fn("ThreadIsolation.linkTo")(function* (target: string, link: string) {
    if (platform !== "win32") {
      yield* fs.symlink(target, link);
      return true;
    }
    const stat = yield* fs.stat(target).pipe(Effect.option);
    if (stat._tag === "None") return;
    yield* Effect.tryPromise({
      try: () =>
        stat.value.type === "Directory"
          ? NodeFS.promises.symlink(target, link, "junction")
          : NodeFS.promises.copyFile(target, link, NodeFS.constants.COPYFILE_EXCL),
      catch: failWith("Thread isolation could not link your settings into the thread's folder."),
    });
    return stat.value.type === "Directory";
  });

  /**
   * A link in the private HOME, which an earlier launch of the session has handed to the
   * thread: every folder on the way is the server's own, checked after it is made.
   */
  const linkInHome = Effect.fn("ThreadIsolation.linkInHome")(function* (
    privateHome: string,
    name: string,
    target: string,
  ) {
    let folder = privateHome;
    for (const part of path
      .dirname(name)
      .split(path.sep)
      .filter((part) => part !== "." && part !== "")) {
      folder = path.join(folder, part);
      yield* ownFolder(folder);
    }
    if (
      (yield* fs.realPath(folder)) !==
      path.join(yield* fs.realPath(privateHome), path.dirname(name))
    ) {
      return yield* fail("Thread isolation found a link where it makes your sign-in folder's.");
    }
    const link = path.join(folder, path.basename(name));
    yield* fs.remove(link, { recursive: true, force: true });
    yield* linkTo(target, link);
  });

  /** Links `name` in the private folder to the owner's real entry, and returns what it exposes. */
  const linkOwnerEntry = Effect.fn("ThreadIsolation.linkOwnerEntry")(function* (
    source: string,
    link: string,
  ) {
    const resolved = yield* realPath(source);
    yield* fs.remove(link, { recursive: true, force: true });
    // A copied file needs no host grant. Editors can replace its source while another holder lives.
    if (!(yield* linkTo(resolved, link))) return [];
    const exposed = [resolved];
    // Skills, commands and the like are often links to the owner's own checkouts.
    const stat = yield* fs.stat(resolved).pipe(Effect.option);
    // Windows copies files. A grant on the original blocks later launches if it is replaced.
    if (platform === "win32" && stat._tag === "Some" && stat.value.type === "File") return [];
    if (stat._tag === "Some" && stat.value.type === "Directory") {
      for (const name of yield* fs.readDirectory(resolved).pipe(Effect.orElseSucceed(() => []))) {
        const entry = path.join(resolved, name);
        if (yield* isLink(entry)) exposed.push(yield* realPath(entry));
      }
    }
    return exposed;
  });

  /** Owner files the provider's own settings name: helper scripts, and the variables it sets. */
  const claudeSettings = Effect.fn("ThreadIsolation.claudeSettings")(function* (real: string) {
    const text = yield* fs
      .readFileString(path.join(real, "settings.json"))
      .pipe(Effect.orElseSucceed(() => ""));
    const parsed = Option.getOrUndefined(decodeClaudeSettings(text));
    const commands = [
      parsed?.apiKeyHelper,
      parsed?.awsAuthRefresh,
      parsed?.awsCredentialExport,
      parsed?.gcpAuthRefresh,
    ];
    const scripts = commands.flatMap((command) =>
      (command ?? "").split(/\s+/).flatMap((word) => {
        const file = word.startsWith("~/") ? path.join(home, word.slice(2)) : word;
        return path.isAbsolute(file) ? [file] : [];
      }),
    );
    return { env: parsed?.env ?? {}, readable: yield* existing(scripts) };
  });

  // Codex keeps a thread's conversation in rollout files; a thread's own outlive its sessions,
  // beside the owner's, so it resumes after a close or a restart.
  const codexSessions = Effect.fn("ThreadIsolation.codexSessions")(function* (
    real: string,
    thread: string,
    resumed: string | undefined,
  ) {
    const folder = path.join(real, "sessions", "t3code-isolated", keyOf(thread));
    yield* fs.makeDirectory(folder, { recursive: true });
    if (resumed === undefined || !/^[0-9a-f-]{36}$/i.test(resumed)) return folder;
    const own = yield* fs
      .readDirectory(folder, { recursive: true })
      .pipe(Effect.orElseSucceed(() => []));
    if (own.some((name) => name.endsWith(`${resumed}.jsonl`))) return folder;
    // A conversation started before isolation moves in, so only one copy keeps growing.
    const sessions = path.join(real, "sessions");
    const dated = (folder: string) =>
      fs.readDirectory(folder).pipe(
        Effect.map((names) => names.filter((name) => /^\d+$/.test(name))),
        Effect.orElseSucceed((): Array<string> => []),
      );
    for (const year of yield* dated(sessions)) {
      for (const month of yield* dated(path.join(sessions, year))) {
        for (const day of yield* dated(path.join(sessions, year, month))) {
          const at = path.join(sessions, year, month, day);
          const names = yield* fs.readDirectory(at).pipe(Effect.orElseSucceed(() => []));
          const found = names.find((name) => name.endsWith(`${resumed}.jsonl`));
          if (found !== undefined) {
            yield* fs.rename(path.join(at, found), path.join(folder, found));
            return folder;
          }
        }
      }
    }
    return folder;
  });

  /** The thread's private HOME and provider folder; the server writes nothing a link could redirect. */
  const prepareState = Effect.fn("ThreadIsolation.prepareState")(function* (
    input: OwnInput,
    launched: Launched,
    stateKey: string,
    cwd: string,
  ) {
    const layout = providerLayout(path, input.provider, input.env, home);
    const state = path.join(root, stateKey);
    const privateHome = path.join(state, "home");
    const tmp = path.join(state, "tmp");
    const sent = path.join(state, "sent");
    const config = path.join(privateHome, layout.folder);
    for (const folder of [state, privateHome, tmp, sent, config]) yield* ownFolder(folder);
    const copyCredential = path.join(config, layout.credential);
    if (launched.credential === undefined) {
      const account = yield* useAccount(
        input.provider,
        path.join(layout.real, layout.credential),
        layout.credential,
        { command: input.command, env: input.env },
      );
      launched.credential = { account, copy: copyCredential };
    } else {
      yield* syncAccount(accounts.get(launched.credential.account)!);
    }
    const account = accounts.get(launched.credential.account)!;
    const shareFolder = path.dirname(account.file);
    yield* fs.remove(copyCredential, { force: true });
    yield* linkTo(path.join(shareFolder, layout.credential), copyCredential);
    // A copy on Windows, given each renewal through its own file id.
    const id = platform === "win32" ? fileId(copyCredential) : undefined;
    if (id === undefined) account.copies.delete(copyCredential);
    else account.copies.set(copyCredential, id);
    // The owner's configuration, through links to the real entries, read-only.
    const settingsRead: Array<string> = [];
    for (const name of yield* fs.readDirectory(layout.real).pipe(Effect.orElseSucceed(() => []))) {
      if (layout.private(name)) continue;
      settingsRead.push(
        ...(yield* linkOwnerEntry(path.join(layout.real, name), path.join(config, name))),
      );
    }
    const configured =
      input.provider === "claude"
        ? yield* claudeSettings(layout.real)
        : { env: {}, readable: [] as Array<string> };
    settingsRead.push(...configured.readable);
    if (input.provider === "claude") {
      // The owner's MCP servers and this folder's own entry (its local servers and approvals);
      // not the history of other projects.
      const real = Option.getOrUndefined(
        Option.flatMap(
          Option.fromNullishOr(
            readRegularFile(
              layout.real === path.join(home, ".claude")
                ? path.join(home, ".claude.json")
                : path.join(layout.real, ".claude.json"),
            ),
          ),
          decodeClaudeState,
        ),
      );
      const projects = Object.fromEntries(
        Object.entries(real?.projects ?? {}).filter(
          ([folder]) =>
            folder === cwd || folder === input.cwd || cwd.startsWith(`${folder}${path.sep}`),
        ),
      );
      yield* writeAtomically(
        path.join(config, ".claude.json"),
        encodeJson({
          hasCompletedOnboarding: true,
          ...(real?.mcpServers ? { mcpServers: real.mcpServers } : {}),
          projects,
        }),
      );
    }
    // T3 Code reads these from the real folder, so they stay there: this folder's transcripts
    // and this session's task list, or this thread's Codex conversations, nothing of other
    // projects. Their parent folders are read-only, so the thread cannot point them elsewhere.
    const shared: Array<string> = [];
    const sharedParents: Array<string> = [];
    const entries: Array<readonly [string, string, string]> = [];
    if (input.provider === "claude") {
      entries.push([
        "projects",
        claudeProjectFolder(cwd),
        path.join(layout.real, "projects", claudeProjectFolder(cwd)),
      ]);
      if (input.session) {
        const name = input.session.replace(/[^a-zA-Z0-9_-]/g, "-");
        entries.push(["tasks", name, path.join(layout.real, "tasks", name)]);
      }
    } else if (input.thread !== undefined) {
      // Runs outside a thread (titles, commit messages) are ephemeral and keep nothing.
      const folder = yield* codexSessions(layout.real, input.thread, input.session);
      entries.push(["", "sessions", folder]);
    }
    for (const [parent, name, target] of entries) {
      yield* fs.makeDirectory(target, { recursive: true });
      const parentFolder = path.join(config, parent);
      if (parent !== "") {
        yield* fs.remove(parentFolder, { recursive: true, force: true });
        yield* fs.makeDirectory(parentFolder);
        sharedParents.push(parentFolder);
      } else {
        yield* fs.remove(path.join(config, name), { recursive: true, force: true });
      }
      const resolved = yield* realPath(target);
      yield* linkTo(resolved, path.join(parentFolder, name));
      shared.push(resolved);
    }
    return {
      state,
      privateHome,
      tmp,
      sent,
      config,
      layout,
      shared: [...shared, shareFolder],
      sharedParents,
      settingsRead,
      configured: configured.env,
      cwd,
    };
  });

  const dockerLock = yield* Semaphore.make(1);
  let dockerChecked: { readonly system: ReadonlyArray<string>; readonly until: number } | undefined;

  const imageRoot = path.join(root, "rootfs");
  // An empty root that keeps the host's /usr-merge links; docker-init needs a real /sbin.
  const buildImage = Effect.fn("ThreadIsolation.buildImage")(function* (docker: string) {
    yield* fs.remove(imageRoot, { recursive: true, force: true });
    yield* fs.makeDirectory(path.join(imageRoot, "sbin"), { recursive: true });
    for (const name of ["bin", "lib", "lib32", "lib64", "libx32"]) {
      const target = yield* fs.readLink(path.join("/", name)).pipe(Effect.option);
      if (target._tag === "Some") yield* fs.symlink(target.value, path.join(imageRoot, name));
    }
    return yield* run("/bin/sh", [
      "-c",
      'tar -C "$1" -cf - . | "$2" import - "$3"',
      "t3code-isolation",
      imageRoot,
      docker,
      DOCKER_IMAGE,
    ]);
  });

  const prepareDocker = Effect.fn("ThreadIsolation.prepareDocker")(function* (docker: string) {
    const now = yield* Clock.currentTimeMillis;
    const { socket: proxySocket } = yield* ensureProxy;
    if (proxySocket === undefined) return yield* fail("Thread isolation runs no Docker here.");
    if (dockerChecked !== undefined && now < dockerChecked.until) {
      return { proxySocket, system: dockerChecked.system };
    }
    const image = yield* run(docker, ["image", "inspect", DOCKER_IMAGE]);
    if (image.timedOut) {
      return yield* fail(
        `Thread isolation: Docker did not answer in time. Try again, ${TURN_OFF}.`,
      );
    }
    if (!image.ok) {
      const built = yield* buildImage(docker).pipe(
        Effect.orElseSucceed(() => ({ ok: false, stdout: "", timedOut: false })),
      );
      if (built.timedOut) {
        return yield* fail(
          `Thread isolation: creating its Docker image did not finish in time. Try again, ${TURN_OFF}.`,
        );
      }
      if (!built.ok) return yield* fail("Thread isolation could not create its Docker image.");
    }
    const system: Array<string> = [];
    for (const name of SYSTEM_FOLDERS) {
      if (!(yield* isLink(name)) && (yield* exists(name))) system.push(name);
    }
    system.push(...(yield* existing(SYSTEM_FILES.filter((file) => !DOCKER_OWNED_FILES.has(file)))));
    dockerChecked = { system, until: now + RECHECK_MILLIS };
    return { proxySocket, system };
  });

  // Nothing survives a server's end: folders of earlier runs go, a sign-in a crashed run
  // refreshed goes back to the host first by the same rule, and so do this server's containers
  // Docker kept because their client died. Done on first use, so with the setting off nothing
  // looks.
  const foldersFile = path.join(root, "folders");
  const sweep = yield* Effect.cached(
    Effect.gen(function* () {
      if (!(yield* exists(root))) return;
      for (const entry of yield* fs.readDirectory(root).pipe(Effect.orElseSucceed(() => []))) {
        if (entry !== "rootfs" && entry !== "folders") {
          yield* fs
            .remove(path.join(root, entry), { recursive: true, force: true })
            .pipe(Effect.ignore);
        }
      }
      const docker = platform === "linux" ? yield* which("docker") : null;
      if (docker !== null) {
        yield* run("/bin/sh", [
          "-c",
          `"$1" ps -aq --filter label=${DOCKER_LABEL}=${server} | xargs -r "$1" rm -f`,
          "t3code-isolation",
          docker,
        ]).pipe(Effect.forkIn(layerScope));
      }
    }),
  );

  // While isolation is on, from server start, the server's own git calls in folders isolated
  // threads used are hardened. It is checked at each call, so switched off, git runs as
  // without isolation at once.
  const isolatedFolders = new Set<string>();
  let foldersLoaded = false;
  const loadFolders = Effect.gen(function* () {
    if (foldersLoaded) return;
    foldersLoaded = true;
    const text = yield* fs.readFileString(foldersFile).pipe(Effect.orElseSucceed(() => ""));
    for (const folder of text.split("\n").filter(Boolean)) {
      isolatedFolders.add(folder);
      addIsolatedFolder(folder);
    }
  });
  setIsolationActive(enabled.pipe(Effect.tap((on) => (on ? loadFolders : Effect.void))));
  yield* Scope.addFinalizer(
    layerScope,
    Effect.sync(() => setIsolationActive(Effect.succeed(false))),
  );
  if (yield* enabled) yield* loadFolders;
  const markFolder = Effect.fn("ThreadIsolation.markFolder")(function* (
    folders: ReadonlyArray<string>,
  ) {
    const added = folders.filter((folder) => !isolatedFolders.has(folder));
    if (added.length === 0) return;
    for (const folder of added) {
      isolatedFolders.add(folder);
      addIsolatedFolder(folder);
    }
    const known = yield* fs.readFileString(foldersFile).pipe(Effect.orElseSucceed(() => ""));
    const lines = new Set([...known.split("\n").filter(Boolean), ...isolatedFolders]);
    yield* writeAtomically(foldersFile, `${[...lines].join("\n")}\n`);
  });

  // The denies launches write on what git reads or runs, and the empty .git files they need,
  // are decided and written one launch at a time: another's release or start changes both.
  const denyLock = yield* Semaphore.make(1);
  /** Names each empty .git file made here, so one left by a killed server goes at the next start. */
  const placeholderRoot = path.join(stateDir, "isolation-placeholders");
  const placeholderRecord = (file: string) => path.join(placeholderRoot, keyOf(file));
  /**
   * Holds the place of the .git a folder has not got, so a thread cannot make one the server's
   * git would obey. srt-win can hold it too, but rewrites every file's access below the folder
   * to do so, at each start and exit. Whether the file is there.
   */
  const takePlaceholder = (launched: Launched, file: string) =>
    denyLock.withPermits(1)(
      Effect.gen(function* () {
        const record = placeholderRecord(file);
        if (!(yield* exists(file))) {
          yield* fs.makeDirectory(placeholderRoot, { recursive: true });
          yield* writeAtomically(record, file);
          yield* createIfMissing(file, "");
        }
        if (yield* exists(record)) (launched.placeholders ??= new Set()).add(file);
        return yield* exists(file);
      }).pipe(Effect.orElseSucceed(() => false)),
    );
  /**
   * An idle thread's folder without git stays open to every sandbox. While one runs, the empty
   * .git is there that keeps it from making one; once none does it is gone, for the owner's own
   * `git init`. A folder that has a .git of its own by now is let go: nothing guards that.
   */
  const holdIdlePlaceholders = (account: string) =>
    denyLock.withPermits(1)(
      Effect.gen(function* () {
        for (const [pid, { placeholders }] of lingering) {
          for (const file of placeholders ?? []) {
            const stat = yield* fs.stat(file).pipe(Effect.option);
            if (stat._tag === "Some" && stat.value.type === "File" && Number(stat.value.size) === 0)
              continue;
            const held =
              stat._tag === "None" &&
              (yield* fs.makeDirectory(placeholderRoot, { recursive: true }).pipe(
                Effect.andThen(writeAtomically(placeholderRecord(file), file)),
                Effect.andThen(createIfMissing(file, "")),
                Effect.andThen(icacls(denyWrites(account, file, FILE_DENY))),
                Effect.map((said) => said !== undefined),
                Effect.orElseSucceed(() => false),
              ));
            const entry = lingering.get(pid);
            if (!held && entry !== undefined) lingering.set(pid, { ...entry, ending: true });
          }
        }
      }),
    );
  const dropPlaceholders = (files: Iterable<string>) =>
    denyLock.withPermits(1)(
      Effect.forEach(
        files,
        (file) =>
          Effect.gen(function* () {
            const idle = [...lingering.values()].filter(({ ending }) => ending !== true);
            const needing = launches.size > 0 ? [...launches.values(), ...idle] : [];
            if (needing.some((other) => other.placeholders?.has(file))) return;
            const stat = yield* fs.stat(file).pipe(Effect.option);
            if (stat._tag === "Some" && stat.value.type === "File" && Number(stat.value.size) === 0)
              yield* fs.remove(file);
            yield* fs.remove(placeholderRecord(file), { force: true });
          }).pipe(Effect.ignore),
        { discard: true },
      ),
    );
  if (platform === "win32") {
    yield* fs.readDirectory(placeholderRoot).pipe(
      Effect.flatMap((names) =>
        Effect.forEach(names, (name) => fs.readFileString(path.join(placeholderRoot, name))),
      ),
      Effect.flatMap(dropPlaceholders),
      Effect.ignore,
      Effect.forkIn(layerScope),
    );
  }

  // Each folder's identity (volume and file ID), or undefined where it cannot be read.
  const folderIds = (folders: ReadonlyArray<string>) =>
    Effect.forEach(
      folders,
      (folder) =>
        fs.stat(folder).pipe(
          Effect.map((info): readonly [string, string | undefined] => [
            folder,
            Option.isSome(info.ino) ? `${info.dev}:${info.ino.value}` : undefined,
          ]),
          Effect.orElseSucceed((): readonly [string, string | undefined] => [folder, undefined]),
        ),
      { concurrency: 8 },
    ).pipe(Effect.map((pairs) => new Map(pairs)));
  /** Names each folder denied to the sandbox account, for a later launch that may write it. */
  const denialRoot = path.join(stateDir, "isolation-denials");
  const undeny = (account: string, entry: string) => [entry, "/remove:d", `*${account}`];
  // Its earlier denial is removed in the same command: icacls adds a second one otherwise.
  const FILE_DENY = "(WD,AD,WEA,WA,DE,WDAC,WO)";
  const denyWrites = (account: string, entry: string, rights = SRT_WIN_FOLDER_DENY) => [
    ...undeny(account, entry),
    "/deny",
    `*${account}:${rights}`,
  ];
  /** False once it was taken away, or the owner's `git init` came in its place. */
  const isEmptyFile = (file: string) => {
    try {
      const stat = NodeFS.statSync(file, { throwIfNoEntry: false });
      return stat !== undefined && stat.isFile() && stat.size === 0;
    } catch {
      return true;
    }
  };
  /** The watches that deny a protected entry again, with how many sessions need each. */
  const watches = new Map<string, { owners: number; close: () => void }>();
  const isWorktreeGitDir = (folder: string) => path.basename(path.dirname(folder)) === "worktrees";
  /** Whether a live launch works in this git folder: its denial would stop that thread's git. */
  const isWorkedIn = (identity: string) =>
    [...launches.values()].some((launched) => launched.worktreeGitDirs?.has(identity) === true);
  const checkoutState = (gitFolder: string) =>
    ["HEAD", "index"].map((name) => path.join(gitFolder, name));
  /** Whether a live launch works in the checkout of this git folder: its git replaces both. */
  const isCheckoutWorkedIn = (identity: string) =>
    [...launches.values()].some((launched) => launched.ownCheckouts?.has(identity) === true);
  /** Denies again, to the live sandboxes that must not write them, what ended launches had. */
  const denyCheckoutsAgain = Effect.fn("ThreadIsolation.denyCheckoutsAgain")(function* (
    account: string,
    left: ReadonlySet<string>,
  ) {
    const held = () =>
      [...launches.values()].flatMap(({ otherCheckouts }) =>
        [...(otherCheckouts ?? [])].flatMap(([file, identity]) =>
          left.has(identity) && !isCheckoutWorkedIn(identity) ? [file] : [],
        ),
      );
    // Nothing to deny waits for no other launch.
    if (held().length === 0) return;
    yield* denyLock.withPermits(1)(
      Effect.suspend(() =>
        Effect.forEach(
          new Set(held()),
          (file) =>
            Effect.gen(function* () {
              if ((yield* icacls(denyWrites(account, file, FILE_DENY))) === undefined)
                yield* Effect.logWarning("Thread isolation could not deny a file again", { file });
            }),
          { discard: true },
        ),
      ),
    );
  });
  const isHeld = (identity: string) => deniedRights(identity) !== undefined;
  /** The denial live launches need on a folder: all writing, unless one of them works in it. */
  const deniedRights = (identity: string) => {
    const held = [...launches.values()].flatMap(
      (launched) => launched.heldFolders?.get(identity) ?? [],
    );
    if (held.includes(SRT_WIN_FOLDER_DENY) && !isWorkedIn(identity)) return SRT_WIN_FOLDER_DENY;
    const inPlace = held.filter((rights) => rights !== SRT_WIN_FOLDER_DENY).join();
    const rights = ["DE", "DC"].filter((right) => inPlace.includes(right));
    return rights.length > 0 ? `(${rights.join(",")})` : undefined;
  };
  /**
   * Denies again what live sandboxes must not write among folders another launch had: none
   * denied a worktree in use.
   */
  const denyAgain = Effect.fn("ThreadIsolation.denyAgain")(function* (
    account: string,
    folders: Iterable<string>,
  ) {
    const held = [...(yield* folderIds([...folders]))].filter(([folder, id]) =>
      isHeld(id ?? folder),
    );
    // Nothing to deny waits for no other launch.
    if (held.length === 0) return;
    yield* denyLock.withPermits(1)(
      Effect.forEach(
        held,
        ([folder, id]) =>
          Effect.gen(function* () {
            const rights = deniedRights(id ?? folder);
            if (rights === undefined) return;
            if (
              rights !== SRT_WIN_FOLDER_DENY &&
              deniesOnly(yield* accessList(folder), account, rights)
            )
              return;
            if ((yield* icacls(denyWrites(account, folder, rights))) === undefined)
              yield* Effect.logWarning("Thread isolation could not deny a folder again", {
                folder,
              });
          }),
        { discard: true },
      ),
    );
  });

  /**
   * Ends the denials an earlier launch left on folders in these that no live launch holds: a
   * provider's own project folder is held only from that provider's threads.
   */
  const returnFolders = Effect.fn("ThreadIsolation.returnFolders")(function* (
    account: string,
    writable: ReadonlyArray<string>,
    ownWorktrees: Launched["worktreeGitDirs"],
  ) {
    const records = yield* fs.readDirectory(denialRoot).pipe(Effect.orElseSucceed(() => []));
    for (const name of records) {
      const record = path.join(denialRoot, name);
      const folder = yield* fs.readFileString(record).pipe(Effect.orElseSucceed(() => ""));
      const there = yield* exists(folder);
      if (there) {
        if (!writable.some((outer) => deniedHolds(outer, folder, platform))) continue;
        const identity = (yield* folderIds([folder])).get(folder) ?? folder;
        // A worktree's is lifted by its own thread's start alone, which has denied what git reads.
        if (isHeld(identity) || (isWorktreeGitDir(folder) && !ownWorktrees?.has(identity)))
          continue;
      }
      if (there && (yield* icacls(undeny(account, folder))) === undefined)
        yield* Effect.logWarning("Thread isolation could not end a folder's denial", { folder });
      else yield* fs.remove(record, { force: true }).pipe(Effect.ignore);
    }
  });

  // A released thread's srt-win holder lingers, its grants with it, until the thread's next
  // launch, which takes it over: srt-win writes every file's access on each grant and revoke,
  // held or not, so only a grant left in place spares a resume that walk. No timer (the owner,
  // 2026-12-17); isolation off or shutdown ends them all.
  const lingering = new Map<
    number,
    {
      readonly thread: string | undefined;
      readonly holder: Holder;
      readonly uses: NonNullable<Launched["uses"]>;
      /** The sandbox account keeps the folders, so what git reads there stays denied to it. */
      readonly guards?: Launched["guards"];
      readonly placeholders?: Launched["placeholders"];
      /** Its sandbox still hands back what it left: neither taken over nor let go. */
      readonly busy?: boolean;
      /** To be let go once nobody uses its folders. */
      readonly ending?: boolean;
      readonly lost?: Launched["lost"];
      /** The settings took folders from it: what nobody else uses is taken back. */
      readonly reduced?: boolean;
    }
  >();
  // One grant or revoke at a time, as srt-win itself does them: a start that chooses whose grants
  // serve it sees every other's finished.
  const grantLock = yield* Semaphore.make(1);
  const grantFolders = (
    holder: Holder,
    folders: { readonly read: ReadonlyArray<string>; readonly write: ReadonlyArray<string> },
  ) =>
    runner
      .run({
        command: holder.program,
        args: [
          "acl",
          "grant",
          "--holder-pid",
          String(holder.pid),
          "--sandbox-user-sid",
          holder.account,
        ],
        stdin: encodeJson(folders),
        // srt-win writes every file's access below a granted folder, so the time grows with the
        // project: a root of 460,000 files never finished inside a limit of 60 seconds, and no
        // thread in it started. The turn's own interruption ends it.
        timeout: Duration.infinity,
        timeoutBehavior: "timedOutResult",
      })
      .pipe(
        Effect.option,
        // Another grant can outlast srt-win's 60 s wait for its lock: nothing was applied yet.
        Effect.repeat({
          while: (result) =>
            result._tag === "Some" &&
            result.value.code !== 0 &&
            !result.value.timedOut &&
            result.value.stderr.includes(".acl-init.lock not acquired within"),
        }),
      );
  const isGranted = (result: Effect.Success<ReturnType<typeof grantFolders>>) =>
    result._tag === "Some" && result.value.code === 0 && !result.value.timedOut;
  /**
   * Grants a holder these folders and records them: at once as named, as given once they are.
   * Undefined once done, or why not.
   */
  const give = Effect.fn("ThreadIsolation.give")(function* (
    holder: Holder,
    folders: Parameters<typeof grantFolders>[1],
    ids: ReadonlyMap<string, string | undefined>,
  ) {
    // srt-win refuses a folder made again at its path while any holder has the one before, which
    // may be in use for long: such a folder gets the same entry without srt-win.
    const holders = [...launches.values(), ...lingering.values()].flatMap((other) =>
      other.holder === undefined ? [] : [other.holder],
    );
    const byHand = (folder: string) =>
      [...holders, holder].some(({ rows }) => {
        const row = rows.get(folder);
        return row !== undefined && (row.byHand || row.id !== ids.get(folder));
      });
    const wanted = (["read", "write"] as const).flatMap((access) =>
      folders[access].map((folder) => ({ folder, access, byHand: byHand(folder) })),
    );
    const record = (given: boolean) => {
      for (const { folder, ...row } of wanted)
        holder.rows.set(folder, { ...row, id: ids.get(folder), given });
    };
    record(false);
    const named = (kind: "read" | "write") =>
      wanted.flatMap(({ access, byHand, folder }) => (byHand || access !== kind ? [] : [folder]));
    const native = { read: named("read"), write: named("write") };
    if (native.read.length + native.write.length > 0) {
      const result = yield* grantFolders(holder, native);
      if (!isGranted(result)) return result._tag === "Some" ? result.value.stderr.trim() : "";
    }
    for (const { access, byHand, folder } of wanted) {
      if (!byHand) continue;
      // Recorded like a kept folder, so a server that was killed takes it back at a later start.
      handGiven.add(folder);
      const noted = yield* noteAccess(holder.account, folder).pipe(Effect.option);
      const rights = access === "write" ? "M" : "RX";
      const entry = yield* accessEntry(holder.account, folder, rights);
      if (noted._tag === "None" || (yield* icacls([folder, "/grant:r", entry, "/Q"])) === undefined)
        return folder;
    }
    record(true);
    return undefined;
  });
  const revokeHolder = (holder: Holder) => {
    for (const row of holder.rows.keys()) examined.delete(row);
    return runner
      .run({
        command: holder.program,
        args: [
          "acl",
          "revoke",
          "--holder-pid",
          String(holder.pid),
          "--sandbox-user-sid",
          holder.account,
          "--json",
        ],
        // As long as it takes, like the grant: cut short, the account keeps the folders.
        timeout: Duration.infinity,
        timeoutBehavior: "timedOutResult",
      })
      .pipe(Effect.ignore, Effect.ensuring(Effect.sync(() => holder.release())));
  };
  const holdsFolder = (outer: string, inner: string) => deniedHolds(outer, inner, platform);
  /**
   * Lets the holders that end go. While a sandbox uses a folder, no grant or revoke may name it,
   * one in it or one around it: for the length of its walk srt-win drops the entries that keep
   * .git in its place there, with an agent running. Until then a holder only loses what nobody
   * uses.
   */
  const closeGuards = (guards: Launched["lastGuards"]) => {
    for (const guard of guards?.values() ?? []) guard.close();
  };
  const letsGo = () =>
    [...lingering.values()].some(({ busy, ending, reduced }) => !busy && (ending || reduced));
  const letGoLocked = Effect.gen(function* () {
    for (const [pid, entry] of lingering) {
      const { busy, ending, guards, holder } = entry;
      if (busy || !(ending || entry.reduced)) continue;
      const users = [
        ...[...launches.values()].map(({ uses }) => ({ uses, idle: false })),
        ...[...lingering.values()].map(({ busy, ending, uses }) => ({
          uses: ending ? undefined : uses,
          idle: !busy,
        })),
      ].flatMap(({ uses, idle }) => (uses === undefined ? [] : [{ ...uses, idle }]));
      const used = users.flatMap(({ read, write }) => [...read, ...write]);
      const touches = (row: string) =>
        used.some((folder) => holdsFolder(row, folder) || holdsFolder(folder, row));
      if (ending && ![...holder.rows.keys()].some(touches)) {
        lingering.delete(pid);
        closeGuards(guards);
        for (const [row, { access, byHand }] of holder.rows) {
          if (!byHand || access === "none") continue;
          yield* takeBack(row, holder.account);
          handGiven.delete(row);
        }
        yield* revokeHolder(holder);
        yield* dropPlaceholders(entry.placeholders ?? []);
        continue;
      }
      // What only others still use goes once they end, whose own holders do not have it.
      let owes = false;
      for (const [row, had] of holder.rows) {
        const { access } = had;
        const neededBy = (some: typeof users) => {
          // One around an idle thread's folder goes too: its next session is granted its own.
          const needs = (kind: (user: (typeof users)[number]) => ReadonlyArray<string>) =>
            some.some((user) =>
              kind(user).some(
                (folder) => folder === row || (!user.idle && holdsFolder(row, folder)),
              ),
            );
          return needs(({ write }) => write)
            ? access
            : access !== "none" && needs(({ read, write }) => [...read, ...write])
              ? "read"
              : "none";
        };
        const left = neededBy(users);
        if (left !== neededBy([{ ...entry.uses, idle: true }])) owes = true;
        if (left === access) continue;
        const reduce =
          left === "read"
            ? icacls([row, "/grant:r", yield* accessEntry(holder.account, row, "RX"), "/Q"])
            : takeBack(row, holder.account);
        // A past session's own folders are gone: nothing to ask Windows for.
        if ((yield* exists(row)) && (yield* reduce) === undefined) {
          owes = true;
          yield* Effect.logWarning("Thread isolation could not take a folder back yet", {
            folder: row,
          });
        } else {
          // srt-win still counts it as given: a later grant of its own would give all back.
          holder.rows.set(row, { ...had, access: left, byHand: true });
          if (left === "none") handGiven.delete(row);
        }
      }
      if (lingering.get(pid) === entry) lingering.set(pid, { ...entry, reduced: owes });
    }
  });
  const letGo = Effect.suspend(() =>
    letsGo() ? grantLock.withPermits(1)(letGoLocked) : Effect.void,
  );
  const endLingering = (ends: (thread: string | undefined, holder: Holder) => boolean) =>
    Effect.suspend(() => {
      for (const [pid, entry] of lingering)
        if (ends(entry.thread, entry.holder)) lingering.set(pid, { ...entry, ending: true });
      return letGo;
    });
  const endLingeringOf = (thread: string | undefined) =>
    endLingering((other) => thread !== undefined && other === thread);
  // For a start that needs none of it: another thread's grant can take minutes.
  const endLingeringApart = (thread: string | undefined) =>
    endLingeringOf(thread).pipe(Effect.forkIn(layerScope, { startImmediately: true }));
  yield* Scope.addFinalizer(
    layerScope,
    // The threads that use them end with the server.
    Effect.suspend(() =>
      Effect.forEach([...lingering.values()], ({ holder }) => revokeHolder(holder), {
        discard: true,
      }),
    ),
  );

  /**
   * Keeps the sandboxes that may write a repository's .git from a worktree just made there: their
   * starts denied only the ones there were. Whether git's own file there is still as it wrote it;
   * a sandbox could have led git elsewhere before the denial.
   */
  const holdWorktree = Effect.fn("ThreadIsolation.holdWorktree")(function* (worktree: string) {
    const account = sandbox?.windows?.account;
    if (account === undefined) return true;
    const pointer = yield* fs
      .readFileString(path.join(worktree, ".git"))
      .pipe(Effect.orElseSucceed(() => ""));
    const written = /^gitdir: (.+)$/m.exec(pointer)?.[1]?.trim();
    if (written === undefined || !isWorktreeGitDir(written)) return true;
    const gitDir = yield* realPath(path.resolve(worktree, written));
    yield* fs.makeDirectory(denialRoot, { recursive: true });
    yield* createIfMissing(path.join(denialRoot, keyOf(gitDir)), gitDir);
    // Where Windows keeps no access lists, no sandbox can start either.
    if ((yield* icacls(denyWrites(account, gitDir))) === undefined) return true;
    // Null for one that is there and cannot be read: a sandbox may have closed it to others.
    const read = (file: string) =>
      fs
        .readFileString(file)
        .pipe(
          Effect.catch((error) =>
            Effect.succeed(error.reason._tag === "NotFound" ? undefined : null),
          ),
        );
    const lines = (text: string | null | undefined) =>
      (text ?? "").split("\n").map((line) => line.trim());
    const [commondir, config] = ["commondir", "config.worktree"].map((name) =>
      path.join(gitDir, name),
    ) as [string, string];
    const [common, own] = [yield* read(commondir), yield* read(config)];
    // Git copies the repository's own there, less what is only for its main checkout.
    const given = lines(yield* read(path.join(gitDir, "..", "..", "config.worktree")));
    if (
      common?.trim() !== "../.." ||
      own === null ||
      lines(own).some((line) => line !== "" && !given.includes(line))
    )
      return false;
    // Windows asks at the opening of a file only: a sandbox that has one of these open keeps the
    // file that was, not the one put in its place.
    const replace = (file: string, text: string) =>
      // Made beside it, so that it has the denial, and on the same drive.
      fs
        .writeFileString(`${file}.new`, text, { flag: "wx" })
        .pipe(Effect.andThen(fs.rename(`${file}.new`, file)));
    return yield* replace(commondir, common).pipe(
      Effect.andThen(own === undefined ? Effect.void : replace(config, own)),
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  });
  /**
   * Ends idle threads' claims on a worktree about to be removed: Windows moves no folder while
   * something in it is watched. Their access goes once the removal is over.
   */
  const leaveFolder = (removed: string) =>
    Effect.acquireRelease(
      Effect.map(realPath(removed), (folder) => {
        for (const [pid, entry] of lingering) {
          if (!entry.uses.write.some((used) => holdsFolder(folder, used))) continue;
          closeGuards(entry.guards);
          lingering.set(pid, { ...entry, guards: undefined, ending: true });
        }
      }),
      () => letGo.pipe(Effect.forkIn(layerScope)),
    );
  // A new worktree's grant lingers as if its thread had ended, for that thread to take over.
  const prepareFolder = Effect.fn("ThreadIsolation.prepareFolder")(function* (
    wanted: string,
    thread: string,
  ) {
    const windows = sandbox?.windows;
    if (windows === undefined) return;
    const folder = yield* realPath(wanted);
    if (deletesChildren(yield* accessList(folder), windows.account)) return;
    // Sandboxed threads can write there from now on, so the server's git there is hardened, and
    // what tells git where the repository is stays as git wrote it.
    yield* markFolder([folder]);
    const git = path.join(folder, ".git");
    if ((yield* icacls(denyWrites(windows.account, git, FILE_DENY))) === undefined) return;
    const holder: Holder = {
      ...(yield* attempt("", () => windows.runtime.hold())),
      program: windows.runtime.program,
      account: windows.account,
      rows: new Map(),
    };
    const uses = { read: [], write: [folder] };
    // Behind a large grant this would wait for minutes, which the thread's own start then does.
    yield* folderIds([folder]).pipe(
      Effect.flatMap((ids) => grantLock.withPermits(1)(give(holder, uses, ids))),
      Effect.timeoutOption("5 seconds"),
      Effect.map((failed) => Option.isSome(failed) && failed.value === undefined),
      Effect.tap((given) =>
        Effect.sync(() => {
          if (given) lingering.set(holder.pid, { thread, holder, uses });
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (!lingering.has(holder.pid)) holder.release();
        }),
      ),
    );
  });
  const preparesFolder = Effect.fn("ThreadIsolation.preparesFolder")(function* (thread: string) {
    if (sandbox?.windows === undefined) return false;
    const stored = yield* settings.getSettings;
    const { policy, own } = effectivePolicy(stored, threadsOf(thread));
    if (!stored.threadIsolation || (own?.disabled && !isolationRequired)) return false;
    return chooseBackend(yield* current, platform, policy.backend).backend === "srt";
  });
  if (platform === "win32") {
    setFolderPreparation({
      wanted: (thread) => preparesFolder(thread).pipe(Effect.orElseSucceed(() => false)),
      prepare: (folder, thread) => prepareFolder(folder, thread).pipe(Effect.ignore),
      holds: Effect.suspend(() =>
        sandbox?.windows === undefined ? Effect.succeed(false) : enabled,
      ),
      hold: (worktree) => holdWorktree(worktree).pipe(Effect.orElseSucceed(() => true)),
      leave: leaveFolder,
    });
    yield* Scope.addFinalizer(
      layerScope,
      Effect.sync(() => setFolderPreparation()),
    );
  }

  const handBackNow = (launched: Launched) =>
    launched.handBack === undefined || launched.holder === undefined
      ? Effect.void
      : runner
          .run({
            command: launched.handBack.argv[0]!,
            args: launched.handBack.argv.slice(1),
            // srt-win starts only in a folder its account may use.
            cwd: launched.handBack.cwd,
            timeout: "60 seconds",
            timeoutBehavior: "timedOutResult",
          })
          .pipe(Effect.ignore);

  const handBack: NonNullable<ThreadIsolationShape["handBack"]> = (thread) =>
    Effect.forEach(
      [...launches.values()].filter((launched) => launched.thread === thread),
      handBackNow,
      { discard: true },
    );

  /** What is left of a sandbox's folders once the settings took some. */
  const stillNamed = (
    { read, write }: NonNullable<Launched["uses"]>,
    lost: Launched["lost"],
  ): NonNullable<Launched["uses"]> => {
    const gone = (kind: "read" | "write") => (folder: string) =>
      lost?.[kind].some((outer) => holdsFolder(outer, folder)) === true;
    return {
      read: [...read, ...write.filter(gone("write"))].filter((folder) => !gone("read")(folder)),
      write: write.filter((folder) => !gone("write")(folder)),
    };
  };
  const releaseNow = Effect.fn("ThreadIsolation.release")(function* (
    stateKey: string,
    launched: Launched,
  ) {
    const isolates = yield* enabled;
    if (launches.get(stateKey) !== launched) return;
    launches.delete(stateKey);
    const { holder, thread, uses } = launched;
    // A start that ended before its own guards stood leaves the last session's.
    for (const [file, guard] of launched.lastGuards ?? [])
      if (launched.guards?.has(file)) guard.close();
      else (launched.guards ??= new Map()).set(file, guard);
    // Its private folder goes below, which Windows does not remove while something there is watched.
    for (const [file, guard] of launched.guards ?? []) {
      if (!holdsFolder(root, file)) continue;
      guard.close();
      launched.guards?.delete(file);
    }
    // In one step with the end of the launch: a start meanwhile must find what it holds.
    const entry = {
      thread,
      uses: stillNamed(uses ?? { read: [], write: [] }, launched.lost),
      guards: launched.guards,
      placeholders: launched.placeholders,
      lost: launched.lost,
      reduced: launched.lost !== undefined,
      ending: !isolates || thread === undefined || uses === undefined,
    };
    if (holder === undefined) closeGuards(entry.guards);
    else lingering.set(holder.pid, { ...entry, holder, busy: true });
    for (const id of launched.proxyIds) {
      proxyHosts.delete(id);
      proxyShared.delete(id);
    }
    for (const port of launched.sharedPorts) releaseSharedPort(port);
    launched.sharedPorts.length = 0;
    // srt removes the placeholders it made for absent protected paths once no sandbox runs.
    for (; launched.srtWraps > 0; launched.srtWraps -= 1) sandbox?.manager.cleanupAfterCommand();
    // A holder still starting when its key ends is let go once it has.
    if (holder === undefined && launched.holding !== undefined) {
      const holding = launched.holding;
      yield* attempt("", () => holding).pipe(
        Effect.map((held) => held.release()),
        Effect.ignore,
      );
    }
    if (holder !== undefined) {
      // A folder still being given counts among its own, with the guards that came with it.
      yield* (launched.folders?.lock.withPermits(1)(Effect.void) ?? Effect.void).pipe(
        // While the sandbox account still has its folders: it alone can open what it kept private.
        Effect.andThen(handBackNow(launched)),
        Effect.ensuring(
          Effect.sync(() => {
            const now = lingering.get(holder.pid);
            if (now === undefined) return;
            lingering.set(holder.pid, {
              ...now,
              guards: launched.guards,
              placeholders: launched.placeholders,
              uses: stillNamed(launched.uses ?? now.uses, now.lost),
              busy: false,
            });
          }),
        ),
      );
    }
    const settle = Effect.suspend(() => (letsGo() ? letGoLocked : Effect.void)).pipe(
      Effect.andThen(
        Effect.suspend(() =>
          dropPlaceholders(
            new Set(
              [launched, ...(launches.size === 0 ? lingering.values() : [])].flatMap(
                ({ placeholders }) => [...(placeholders ?? [])],
              ),
            ),
          ),
        ),
      ),
    );
    // This never waits for another thread's grant, which can take minutes.
    if (holder !== undefined || launched.placeholders !== undefined) {
      const settled = yield* grantLock.withPermitsIfAvailable(1)(settle);
      if (settled._tag === "None")
        yield* grantLock.withPermits(1)(settle).pipe(Effect.forkIn(layerScope));
    }
    // Also after a start that failed: others left these folders alone while it lasted.
    if (launched.leaveWorktrees !== undefined) yield* launched.leaveWorktrees;
    if (launched.leaveCheckouts !== undefined) yield* launched.leaveCheckouts;
    const docker = launched.containers.length > 0 ? yield* which("docker") : null;
    if (docker !== null) yield* run(docker, ["rm", "-f", ...launched.containers]);
    if (launched.credential !== undefined) yield* leaveAccount(launched.credential);
    yield* fs
      .remove(path.join(root, launched.folderName), { recursive: true, force: true })
      .pipe(Effect.ignore);
  });

  /**
   * Launches that started without isolation while the setting was on, by launch key. A thread
   * is marked while any of its live launches is. A mark is set only for a live key (wrapped and
   * not yet released) and removed only by its own key, so no launch clears another's and none
   * outlives its release. In memory: after a restart a thread is marked at its next launch.
   */
  const marks = new Map<string, { readonly thread: string; readonly reason: string }>();
  const live = new Set<string>();
  // A wrap arriving after its key's release marks nothing, until an open admits the key again.
  const released = new Set<string>();
  // Each marked thread with the reason of its latest marked launch.
  const markedThreads = () =>
    Object.fromEntries([...marks.values()].map((entry) => [entry.thread, entry.reason]));
  const changes = yield* PubSub.unbounded<void>();
  // Clients hear of a change only when what they show changes.
  const sameMarks = (a: Record<string, string>, b: Record<string, string>) =>
    Object.keys(a).length === Object.keys(b).length &&
    Object.entries(a).every(([thread, reason]) => b[thread] === reason);
  const changing = (change: () => void) =>
    Effect.suspend(() => {
      const before = markedThreads();
      change();
      return sameMarks(before, markedThreads())
        ? Effect.void
        : PubSub.publish(changes, undefined).pipe(Effect.asVoid);
    });
  const mark = (key: string, thread: string | undefined, reason: string | undefined) =>
    changing(() => {
      marks.delete(key);
      if (thread !== undefined && reason !== undefined && live.has(key)) {
        marks.set(key, { thread, reason });
      }
    });
  const isolationRequired = isThreadIsolationRequired(settings.managedPolicy);
  /** A thread's policy with the group folders this machine has, the writable ones made. */
  const policyHere = Effect.fn("ThreadIsolation.policyHere")(function* (
    stored: Parameters<typeof effectivePolicy>[0],
    threads: ReadonlyArray<string>,
  ) {
    const { groups } = effectivePolicy(stored, threads);
    const writable = groups.flatMap((group) => group.writableFolders);
    yield* Effect.forEach(writable.filter(path.isAbsolute), makeFolderIfMissing);
    const named = [...writable, ...groups.flatMap((group) => group.readableFolders)];
    const here = yield* existing(named);
    const missing = new Set(named.filter((folder) => !here.includes(folder)));
    return effectivePolicy(stored, threads, missing, settings.managedPolicy).policy;
  });

  /**
   * Applies an edited policy to the sandboxes that run: network access and hosts
   * everywhere, both ways, and on Windows the folders added. The rest, a folder taken off
   * included, waits for the next turn, which starts the session again (ProviderSessionManager's restartsForIsolation).
   */
  const policyNow = Effect.fn("ThreadIsolation.policyNow")(function* (launched: Launched) {
    const now = Option.getOrUndefined(yield* settings.getSettings.pipe(Effect.option));
    const threads = threadsOf(launched.thread);
    if (!now?.threadIsolation) return undefined;
    if (effectivePolicy(now, threads).own?.disabled && !isolationRequired) return undefined;
    return yield* policyHere(now, threads);
  });
  const outgrown = Effect.fn("ThreadIsolation.outgrown")(function* (thread: string) {
    // It started with the defaults alone, so the next start is to say what it cannot apply.
    if ([...bridged.values()].includes(thread)) {
      const now = Option.getOrUndefined(yield* settings.getSettings.pipe(Effect.option));
      const { policy } = effectivePolicy(now, threadsOf(thread));
      if (changedDimensions(policy).length > 0) return true;
    }
    for (const launched of launches.values()) {
      if (launched.thread !== thread || launched.folders === undefined) continue;
      const { holder, lost } = launched;
      // Its account has them until the session ends, whatever its last start was given.
      if (
        lost !== undefined &&
        [...(holder?.rows ?? [])].some(([folder, { access }]) =>
          [...(access === "none" ? [] : lost.read), ...(access === "write" ? lost.write : [])].some(
            (outer) => holdsFolder(outer, folder),
          ),
        )
      )
        return true;
      const policy = yield* policyNow(launched);
      if (policy === undefined) continue;
      const now = new Set(policyFolders(policy));
      if ([...launched.folders.given].some((entry) => !now.has(entry))) return true;
    }
    return false;
  });
  /** Gives a sandbox that runs the folders its settings gained, once no other grant runs. */
  const giveAdded = (launched: Launched) =>
    grantLock
      .withPermits(1)(
        // Its own lock only now: a release waits for a grant that has begun, not for its turn.
        Effect.suspend(() => {
          const { folders } = launched;
          if (folders === undefined) return Effect.void;
          return folders.lock.withPermits(1)(
            Effect.gen(function* () {
              const latest = yield* policyNow(launched);
              if (latest === undefined || ![...launches.values()].includes(launched)) return;
              const wanted = policyFolders(latest);
              const added = wanted.filter((entry) => !folders.given.has(entry));
              if (added.length === 0) return;
              // Counted before the grant is made: taken off meanwhile, it was given all the same.
              const before = folders.given;
              folders.given = new Set([...before, ...added]);
              yield* folders
                .give(latest)
                .pipe(Effect.tapError(() => Effect.sync(() => (folders.given = before))));
            }),
          );
        }),
      )
      .pipe(
        Effect.catch((error) =>
          Effect.logWarning("Thread isolation could not give a running sandbox its new folders", {
            detail: error._tag === "NotIsolated" ? error.reason : error.detail,
          }),
        ),
        // Apart from what asks for it: a grant writes the access of every file there is.
        Effect.forkIn(layerScope),
      );
  const applyLive = Effect.gen(function* () {
    for (const launched of launches.values()) {
      const policy = yield* policyNow(launched);
      if (policy === undefined) continue;
      for (const [id, hosts] of launched.hostsUnder ?? [])
        if (proxyHosts.has(id)) proxyHosts.set(id, hosts(policy));
      if (launched.folders !== undefined) yield* giveAdded(launched);
    }
    proxy?.recheck();
  });
  const foldersIn = (stored: Effect.Success<typeof settings.getSettings>) => {
    const policies = [
      [],
      ...Object.keys(stored.threadIsolationOverrides).map((thread) => [thread]),
    ].map((threads) => effectivePolicy(stored, threads).policy);
    return {
      read: policies.flatMap(({ readableFolders }) => readableFolders),
      write: policies.flatMap(({ keptFolders, writableFolders }) => [
        ...keptFolders,
        ...writableFolders,
      ]),
    };
  };
  let namedFolders = foldersIn(yield* settings.getSettings);
  // Turned off, no session is isolated, so none is marked; turned on again, none is stale. The
  // status read while it is off clears them too, for a server whose changes are not streamed.
  yield* settings.subscribeChanges.pipe(
    Effect.flatMap((stream) =>
      Stream.runForEach(stream, (current) =>
        Effect.gen(function* () {
          // Folders taken off the settings: an idle thread's claim must not keep them reachable.
          const named = foldersIn(current);
          const change = (kind: "read" | "write") => {
            const of = ({ read, write }: typeof named) =>
              kind === "write" ? write : [...read, ...write];
            const [before, now] = [of(namedFolders), of(named)];
            return Effect.all({
              gone: Effect.forEach(
                before.filter((folder) => !now.includes(folder)),
                realPath,
              ),
              back: Effect.forEach(
                now.filter((folder) => !before.includes(folder)),
                realPath,
              ),
            });
          };
          const took = { read: yield* change("read"), write: yield* change("write") };
          namedFolders = named;
          const lose = (lost: Launched["lost"]) => {
            const of = (kind: "read" | "write") => [
              ...(lost?.[kind] ?? []).filter(
                (folder) => !took[kind].back.some((outer) => holdsFolder(outer, folder)),
              ),
              ...took[kind].gone,
            ];
            return { read: of("read"), write: of("write") };
          };
          const less = took.read.gone.length + took.write.gone.length > 0;
          for (const [pid, entry] of lingering) {
            if (!less && entry.lost === undefined) continue;
            const lost = lose(entry.lost);
            const uses = stillNamed(entry.uses, lost);
            lingering.set(pid, { ...entry, lost, uses, reduced: less || entry.reduced === true });
          }
          for (const launched of launches.values())
            if (less || launched.lost !== undefined) launched.lost = lose(launched.lost);
          // Apart from this stream, whose other edits must not wait for a grant that runs.
          yield* letGo.pipe(Effect.forkIn(layerScope));
          if (!current.threadIsolation) {
            yield* changing(() => marks.clear());
            yield* endLingering(() => true).pipe(Effect.forkIn(layerScope));
          }
          yield* applyLive;
          if (platform === "win32") {
            // Returning grants and applying live restrictions never wait on a Windows logon.
            if (!current.threadIsolation) yield* stopIfDisabled.pipe(Effect.forkIn(layerScope));
            else if (sandbox?.windows)
              yield* keepSignedIn(sandbox.windows.runtime).pipe(Effect.forkIn(layerScope));
          }
          // A folder taken off the kept list loses the access now, not at some later start. The
          // list is read once the lock is held: a start may have been granting for minutes.
          yield* keptLock
            .withPermits(1)(
              Effect.gen(function* () {
                const now = yield* settings.getSettings;
                yield* takeBackUnkept(
                  yield* Effect.forEach(now.threadIsolationPolicy.keptFolders, realPath),
                );
              }),
            )
            .pipe(Effect.ignore, Effect.forkIn(layerScope));
        }),
      ),
    ),
    Effect.forkIn(layerScope),
    Effect.provideService(Scope.Scope, layerScope),
  );

  const release: ThreadIsolationShape["release"] = (key) => {
    const stateKey = keyOf(key);
    const launched = launches.get(stateKey);
    return changing(() => {
      if (launches.get(stateKey) !== launched) return;
      bridged.delete(key);
      live.delete(key);
      released.add(key);
      marks.delete(key);
    }).pipe(
      Effect.andThen(
        launched === undefined ? Effect.void : releaseNow(stateKey, launched).pipe(Effect.ignore),
      ),
    );
  };

  const share: ThreadIsolationShape["share"] = (key, file) => {
    const sent = launches.get(keyOf(key))?.sent;
    if (sent === undefined) return Effect.succeed(file);
    // Named by the file, which T3 Code names uniquely: a file sent again replaces its copy.
    const copy = path.join(sent, path.basename(file));
    return fs.copyFile(file, copy).pipe(
      Effect.as(copy),
      Effect.catch((cause) =>
        Effect.logWarning("Thread isolation could not share a file with the sandbox", {
          cause,
        }).pipe(Effect.as(file)),
      ),
      Effect.withSpan("ThreadIsolation.share"),
    );
  };

  // With no usable backend every launch probes again, but a client's snapshot and each settings
  // change must not: a probe can take a minute, and clients that gave up waiting and reconnected
  // started the next one. They show what the last probe found, one runs in the background when
  // that is old, and clients hear of an answer that changed.
  const shown = Effect.gen(function* () {
    if (known !== undefined) return yield* current;
    const now = yield* Clock.currentTimeMillis;
    if (seen !== undefined && !usable(seen) && now < seenAt + RECHECK_MILLIS) return seen;
    const probe = yield* refreshInBackground;
    if (seen !== undefined) return seen;
    if (owed) return STILL_CHECKING;
    return yield* Fiber.join(probe).pipe(
      Effect.timeoutOrElse({
        duration: FIRST_ANSWER_MILLIS,
        orElse: () =>
          Effect.sync(() => {
            if (seen !== undefined) return seen;
            owed = true;
            return STILL_CHECKING;
          }),
      }),
    );
  });

  const status = Effect.gen(function* () {
    const stored = yield* settings.getSettings.pipe(Effect.option);
    if (stored._tag === "Some" && !stored.value.threadIsolation) {
      if (platform === "win32") yield* stopIfDisabled.pipe(Effect.forkIn(layerScope));
      marks.clear();
      return undefined;
    }
    // A first launch otherwise waits for these (the PATH scan took 0.3 s); warm sees the setting on.
    // srt-win launches read neither the PATH's tools nor the git identity.
    if (!prepared) {
      prepared = true;
      const once = platform === "win32" ? [gitTooOld] : [toolRoots, identity, gitTooOld];
      yield* Effect.all(once, { concurrency: "unbounded" }).pipe(
        Effect.ignore,
        Effect.forkIn(layerScope),
      );
    }
    const choice = Option.match(stored, {
      onNone: () => "automatic" as const,
      onSome: (value) => value.threadIsolationPolicy.backend,
    });
    const backends = yield* shown;
    return {
      ...statusOf(backends, platform, choice),
      ...(backends === STILL_CHECKING
        ? { detail: "T3 Code is still checking whether the sandbox can run here" }
        : {}),
      supportsOptOut: true,
      supportsGroups: true,
      ...(marks.size === 0 ? {} : { threads: markedThreads() }),
    };
  });

  const recoverWindowsGrants = Effect.gen(function* () {
    // From server start the first probe may still be running.
    if (refreshing !== undefined) yield* Fiber.await(refreshing);
    const windows = sandbox?.windows;
    if (windows === undefined) return;
    // The native grant still runs recovery under its own lock if this attempt fails
    // or if another holder dies after startup.
    yield* Effect.all(
      [
        gitTooOld,
        runner
          .run({
            command: windows.runtime.program,
            args: ["acl", "recover", "--json"],
            timeout: "60 seconds",
            timeoutBehavior: "timedOutResult",
          })
          .pipe(Effect.ignore),
      ],
      { concurrency: 2, discard: true },
    );
  }).pipe(Effect.withSpan("ThreadIsolation.recoverWindowsGrants"));

  // Where the owner set the value a refusal names: the thread's own choices or Settings.
  const placeOf =
    (own: ThreadIsolationOverride | undefined, groups: ReadonlyArray<ThreadIsolationGroup>) =>
    (field: PolicyField) =>
      own?.[field] === undefined
        ? "Settings"
        : groups.length === 0
          ? "this thread's Isolation choices, in its menu"
          : "this thread's Isolation choices, in its menu, or its groups, in Settings";

  // Isolation is on or off (the owner, 2026-12-17): a thread it is on for runs sandboxed or not
  // at all, whatever an older `refuseUnisolated: false` says. Runs outside a thread (titles,
  // commit messages, probes) start as before.
  const notIsolated = (
    input: {
      readonly provider: string;
      readonly key: string;
      readonly thread?: string | undefined;
    },
    reason: string,
  ) =>
    input.thread !== undefined
      ? fail(
          `Thread isolation cannot sandbox this thread: ${reason}. Choose another sandbox, turn isolation off for this thread in its menu, ${TURN_OFF}.`,
        )
      : Effect.logWarning(`Thread isolation: this ${input.provider} run starts without isolation`, {
          reason,
          thread: input.thread,
        }).pipe(Effect.andThen(mark(input.key, input.thread, reason)), Effect.as(undefined));

  const disabledReason = "sandbox disabled for this thread";
  // Each admitted thread's ancestors, for its launches' wraps, which name only the thread.
  const lineages = new Map<string, ReadonlyArray<string>>();
  const threadsOf = (thread: string | undefined) =>
    thread === undefined ? [] : [thread, ...(lineages.get(thread) ?? [])];
  const check: ThreadIsolationShape["check"] = Effect.fn("ThreadIsolation.check")(function* ({
    driver,
    thread,
    lineage,
    key,
    reason: known,
    session,
  }) {
    released.delete(session);
    // A report with no lineage, as of a server not started here, keeps what the open recorded.
    if (lineage !== undefined) {
      if (lineage.length === 0) lineages.delete(thread);
      else lineages.set(thread, lineage);
    }
    const stored = yield* settings.getSettings.pipe(Effect.option);
    if (stored._tag === "Some" && !stored.value.threadIsolation) return;
    const { policy, own } = effectivePolicy(Option.getOrUndefined(stored), threadsOf(thread));
    const disabled = own?.disabled && !isolationRequired;
    // Has the backends found before a launch, which a thread with the sandbox off never needs.
    const backends = disabled ? undefined : yield* current;
    // A provider process T3 Code always starts itself is decided where it is launched, in wrap.
    if (
      known === undefined &&
      NOT_SPAWNED[driver] === undefined &&
      NOT_REACHED[driver] === undefined
    ) {
      return;
    }
    if (backends === undefined) {
      if (!released.has(key)) live.add(key);
      yield* mark(key, thread, disabledReason);
      return;
    }
    const detection = chooseBackend(backends, platform, policy.backend);
    const reason =
      detection.backend === null
        ? detection.reason
        : (known ?? notIsolatedReason(driver, detection.backend, platform));
    if (reason === undefined) return;
    if (!released.has(key)) live.add(key);
    yield* notIsolated({ provider: driver, key, thread }, reason);
  });

  const isolates: NonNullable<ThreadIsolationShape["isolates"]> = Effect.fn(
    "ThreadIsolation.isolates",
  )(function* ({ driver, thread }) {
    const stored = yield* settings.getSettings.pipe(Effect.option);
    if (stored._tag === "Some" && !stored.value.threadIsolation) return false;
    const { policy, own } = effectivePolicy(Option.getOrUndefined(stored), threadsOf(thread));
    if (own?.disabled && !isolationRequired) return false;
    const detection = chooseBackend(yield* current, platform, policy.backend);
    return (
      detection.backend !== null &&
      notIsolatedReason(driver, detection.backend, platform) === undefined
    );
  });

  const canRelayCommands = Effect.fn("ThreadIsolation.canRelayCommands")(function* (
    thread: string,
  ) {
    const stored = yield* settings.getSettings.pipe(Effect.option);
    if (Option.isNone(stored)) return false;
    // A busy session keeps its sandbox until it can restart under the new settings.
    for (const launch of launches.values()) {
      if (launch.thread === thread) return false;
    }
    if (!stored.value.threadIsolation) return true;
    return (
      !isolationRequired && effectivePolicy(stored.value, threadsOf(thread)).own?.disabled === true
    );
  });

  const wrap: ThreadIsolationShape["wrap"] = Effect.fn("ThreadIsolation.wrap")(function* (input) {
    // One read of the settings gives both the switch and this thread's policy.
    const current_ = yield* settings.getSettings.pipe(Effect.option);
    if (!released.has(input.key)) live.add(input.key);
    if (current_._tag === "Some" && !current_.value.threadIsolation) {
      yield* mark(input.key, undefined, undefined);
      return undefined;
    }
    const stored = Option.getOrUndefined(current_);
    const threads = threadsOf(input.thread);
    const { own, groups } = effectivePolicy(stored, threads);
    if (own?.disabled && !isolationRequired) {
      yield* endLingeringApart(input.thread);
      yield* mark(input.key, input.thread, disabledReason);
      return;
    }
    const policy = yield* policyHere(stored, threads);
    const place = placeOf(own, groups);
    const detection = chooseBackend(yield* current, platform, policy.backend);
    // Only a Windows srt launch takes a thread's lingering grants over; any other ends them.
    if (platform !== "win32" || detection.backend !== "srt") yield* endLingeringApart(input.thread);
    // Whole drives are held by Maintenance's drive protection, which only srt-win checks.
    const denied = driveRoots(policy.deniedPaths ?? []);
    if (denied.length && (platform !== "win32" || detection.backend !== "srt"))
      return yield* fail(
        "This sandbox cannot enforce the configured blocked paths. Check Settings → Maintenance.",
      );
    const launch = yield* launchOn(input, detection, policy, place).pipe(
      Effect.scoped,
      Effect.catchTags({
        NotIsolated: ({ reason }) => (denied.length ? fail(reason) : notIsolated(input, reason)),
      }),
      // A session that did not start, or started isolated, is not one without isolation.
      Effect.tapError(() => mark(input.key, undefined, undefined)),
    );
    if (launch !== undefined) yield* mark(input.key, undefined, undefined);
    return launch;
  });

  const launchOn = Effect.fn("ThreadIsolation.launchOn")(function* (
    input: WrapInput,
    detection: Detection,
    policy: ThreadIsolationPolicy,
    place: (field: PolicyField) => string,
  ) {
    // Whether the thread can be isolated at all is settled first: a policy it would not get
    // never stops it.
    if (detection.backend === null) return yield* new NotIsolated({ reason: detection.reason });
    const reason = notIsolatedReason(input.provider, detection.backend, platform);
    if (reason !== undefined) return yield* new NotIsolated({ reason });
    if (yield* gitTooOld) {
      return yield* new NotIsolated({
        reason:
          "Git here is older than 2.31, so T3 Code's own Git commands could not be kept from running what the thread writes",
      });
    }
    if (!input.cwd) return yield* fail("Thread isolation needs this thread's project folder.");
    const folder = input.root ?? input.cwd;
    if (detection.backend === "docker" && !(yield* isRepositoryFolder(folder))) {
      return yield* new NotIsolated({
        reason: "Docker isolation needs the thread's folder to be a Git repository",
      });
    }
    if (ownProvider(input.provider) === "codex" && detection.backend !== "windows") {
      const layout = providerLayout(path, "codex", input.env, home);
      const config = readRegularFile(path.join(layout.real, "config.toml")) ?? "";
      if (/^\s*\[model_providers\./m.test(config)) {
        return yield* new NotIsolated({
          reason: "thread isolation cannot carry Codex's custom model providers from config.toml",
        });
      }
    }
    const problem = policyProblem(policy, setByLaunch(platform, input.provider));
    if (problem !== undefined) {
      return yield* fail(
        `Thread isolation cannot start this thread: ${problem.detail}. Correct it in ${place(problem.field)}.`,
      );
    }
    const report = yield* AgentStartup;
    yield* Effect.addFinalizer(() => report(undefined));
    yield* report("sandbox");
    const provider = ownProvider(input.provider);
    const baseEnv = { ...hostEnvironment, ...input.env };
    if (detection.backend === "windows") {
      // The prepared bridge runs a thread's provider in its sandbox, exactly as T3 Code did with
      // its per-provider switch; runs outside a thread (titles, commit messages) ran outside it.
      if (input.thread === undefined || provider === undefined) return undefined;
      // The bridge takes one folder, its sandbox's workspace and start alike.
      if (folder !== input.cwd) {
        return yield* fail(
          `Thread isolation's srt on Windows cannot start a thread in a package of its worktree, ${TURN_OFF}.`,
        );
      }
      const changed = changedDimensions(policy);
      if (changed.length > 0) {
        return yield* fail(
          `Thread isolation's Windows bridge, prepared before srt, applies its own rules and cannot apply your ${changed.join(", ")}. Reset them for this thread or in Settings, ${TURN_OFF}.`,
        );
      }
      // Its changes return to the project, where the server's git then runs.
      yield* markFolder([folder]).pipe(
        Effect.mapError(failWith("Thread isolation could not record this thread's folder.")),
      );
      const launch = yield* resolveWindowsSandboxLaunch({
        provider,
        command: input.command,
        args: input.args,
        cwd: folder,
        threadId: input.thread,
        folder: baseDir,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(Path.Path, path),
        Effect.provideService(HostProcess.Platform, platform),
        Effect.mapError((error) => new NotIsolated({ reason: error.message })),
        Effect.tapError(() => forget),
      );
      bridged.set(input.key, input.thread);
      return {
        backend: "windows" as const,
        command: launch.command,
        args: launch.args,
        env: input.env as Record<string, string>,
        stopPath: launch.stopPath,
      };
    }
    const resolved = path.isAbsolute(input.command)
      ? input.command
      : yield* which(input.command, baseEnv);
    if (resolved === null) {
      return yield* fail(`Thread isolation could not find ${input.command} on this environment.`);
    }
    const found = yield* realPath(resolved);
    const start = platform === "win32" ? yield* windowsStart(found, baseEnv) : undefined;
    const executable = start?.entry ?? found;
    const workdir = yield* realPath(input.cwd);
    const cwd = yield* realPath(folder);
    if (cwd !== workdir && !workdir.startsWith(`${cwd}${path.sep}`)) {
      return yield* fail("Thread isolation needs the thread's folder to be inside its worktree.");
    }
    const stateKey = keyOf(input.key);
    const fresh = !launches.has(stateKey);
    const launched: Launched = launches.get(stateKey) ?? {
      folderName: platform === "win32" ? unguessable() : stateKey,
      proxyIds: [],
      sharedPorts: [],
      containers: [],
      srtWraps: 0,
      thread: input.thread,
    };
    launches.set(stateKey, launched);
    const common = {
      policy,
      place,
      baseEnv,
      detection,
      executable,
      start: start?.argv,
      cwd,
      workdir,
      stateKey: launched.folderName,
      launched,
    };
    // A key whose first launch fails leaves nothing behind.
    return yield* (
      provider === undefined
        ? launchGeneric(input, common).pipe(
            Effect.catchTags({
              PlatformError: () =>
                fail("Thread isolation could not prepare this thread's private folder."),
            }),
          )
        : launchIn(
            { ...input, provider },
            { ...common, layout: providerLayout(path, provider, input.env, home) },
          )
    ).pipe(
      Effect.tapError(() =>
        fresh ? releaseNow(stateKey, launched).pipe(Effect.ignore) : Effect.void,
      ),
    );
  });

  /**
   * A provider other than Claude and Codex: its own folders writable, the rest of the home
   * folder hidden behind a private one, and of the server's environment only what its launch
   * set for it (its configured variables and sign-in) and the policy names.
   */
  const launchGeneric = Effect.fn("ThreadIsolation.launchGeneric")(function* (
    input: WrapInput,
    {
      policy: chosen,
      place,
      baseEnv,
      detection,
      executable,
      start,
      cwd,
      workdir,
      stateKey,
      launched,
    }: {
      readonly policy: ThreadIsolationPolicy;
      readonly place: (field: PolicyField) => string;
      readonly baseEnv: NodeJS.ProcessEnv;
      readonly detection: Extract<Detection, { readonly backend: "srt" | "docker" }>;
      readonly executable: string;
      readonly start: ReadonlyArray<string> | undefined;
      readonly cwd: string;
      readonly workdir: string;
      readonly stateKey: string;
      readonly launched: Launched;
    },
  ) {
    const known = PROVIDER_PROFILES[input.provider] ?? GENERIC_PROFILE;
    yield* markFolder([...new Set([cwd, ...(input.cwd ? [input.cwd] : [])])]).pipe(
      Effect.mapError(failWith("Thread isolation could not record this thread's folder.")),
    );
    const state = path.join(root, stateKey);
    const privateHome = path.join(state, "home");
    const tmp = path.join(state, "tmp");
    const sent = path.join(state, "sent");
    for (const folder of [state, privateHome, tmp, sent]) yield* ownFolder(folder);
    const { roots, git } = yield* policyFor(input, executable, cwd).pipe(
      Effect.mapError((error) =>
        error._tag === "ThreadIsolationError"
          ? error
          : new ThreadIsolationError({
              detail: "Thread isolation could not read this thread's folders.",
            }),
      ),
    );
    const own: Array<string> = [];
    const read: Array<string> = [];
    const linkFrom = Effect.fn("ThreadIsolation.linkProviderFolder")(function* (
      name: string,
      into: Array<string>,
    ) {
      const target = path.join(home, name);
      if (!(yield* exists(target))) return;
      const resolved = yield* realPath(target);
      yield* linkInHome(privateHome, name, resolved).pipe(
        Effect.mapError(failWith("Thread isolation could not link this provider's folder.")),
      );
      into.push(resolved);
    });
    for (const name of known.homeFolders) yield* linkFrom(name, own);
    for (const name of known.readHomeFolders) yield* linkFrom(name, read);
    const xdg: Record<string, string> = {};
    for (const [variable, under] of known.xdgName === undefined ? [] : XDG_FOLDERS) {
      const moved = input.env[variable];
      const base = moved && path.isAbsolute(moved) ? moved : undefined;
      const folder = path.join(base ?? path.join(home, under), known.xdgName!);
      const into = variable === XDG_READ ? read : own;
      yield* fs.makeDirectory(folder, { recursive: true }).pipe(Effect.ignore);
      if (base === undefined) {
        yield* linkFrom(`${under}/${known.xdgName!}`, into);
      } else if (yield* exists(folder)) {
        const real = yield* realPath(folder);
        const refused = yield* folderRefusal(real);
        if (refused !== undefined) {
          return yield* fail(
            `Thread isolation cannot give this thread ${variable} (${moved}): ${refused}. Correct it in the provider's settings.`,
          );
        }
        into.push(real);
        xdg[variable] = base;
      }
    }
    for (const name of [
      ...known.assignedVariables,
      ...known.pathVariables,
      ...known.readPathVariables,
    ]) {
      const value = input.env[name];
      if (!value || !path.isAbsolute(value) || !(yield* exists(value))) continue;
      const real = yield* realPath(value);
      const refused = known.assignedVariables.includes(name)
        ? undefined
        : yield* folderRefusal(real);
      if (refused !== undefined) {
        return yield* fail(
          `Thread isolation cannot give this thread ${name} (${value}): ${refused}. Correct it in the provider's settings.`,
        );
      }
      (known.readPathVariables.includes(name) ? read : own).push(real);
    }
    const projectFiles: Array<string> = [];
    for (let folder = workdir; ; folder = path.dirname(folder)) {
      for (const name of known.projectFiles) projectFiles.push(path.join(folder, name));
      if (folder === cwd || path.dirname(folder) === folder) break;
    }
    const gitconfig = Option.getOrUndefined(yield* identity);
    const folders = yield* ownerFolders(chosen, place, git.writable);
    const given = yield* threadFolders(input.folders, cwd);
    const policy: IsolationPolicy = {
      blockedDrives: driveRoots(chosen.deniedPaths ?? []),
      cwd,
      ...(workdir === cwd ? {} : { workdir }),
      writable: [
        privateHome,
        tmp,
        ...git.writable,
        ...own,
        ...(input.writable ?? []),
        ...folders.writable,
      ],
      examine: [privateHome, ...own, ...read],
      kept: folders.kept,
      readable: [
        ...new Set([...roots, ...git.readable, ...read, ...(gitconfig ? [gitconfig] : [])]),
        sent,
        ...(input.readable ?? []),
        ...folders.readable,
        ...given,
      ],
      given,
      // Only what is there: srt holds an absent path with an empty file of that name, which
      // the provider would read and the thread could commit.
      protected: [...git.protected, ...folders.protected, ...(yield* existing(projectFiles))],
    };
    // What the server's own environment holds stays out; what the launch set differs from it.
    const kept = Object.entries(input.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        !LAUNCH_VARIABLES.has(entry[0]) &&
        (SHARED_VARIABLES.includes(entry[0]) ||
          known.pathVariables.includes(entry[0]) ||
          known.readPathVariables.includes(entry[0]) ||
          known.assignedVariables.includes(entry[0]) ||
          known.urlVariables.includes(entry[0]) ||
          known.variables.includes(entry[0]) ||
          hostEnvironment[entry[0]] !== entry[1]),
    );
    const local =
      detection.backend === "srt"
        ? (input.hosts ?? []).flatMap((host) => {
            const split = splitTarget(host);
            return split !== undefined && isThisMachine(split.host)
              ? [[`//${host}`, `//${THIS_MACHINE}:${split.port}`] as const]
              : [];
          })
        : [];
    const env = {
      ...Object.fromEntries(
        kept.map(([name, value]) => [
          name,
          known.variables.includes(name)
            ? local.reduce((text, [from, to]) => text.replaceAll(from, to), value)
            : value,
        ]),
      ),
      ...xdg,
      ...variablesOf(chosen.environment, baseEnv),
      HOME: privateHome,
      ...(gitconfig ? { GIT_CONFIG_GLOBAL: gitconfig } : {}),
    };
    const signIn = [
      ...known.urlVariables.flatMap((name) => urlAuthority(input.env[name])),
      ...(input.hosts ?? []),
    ];
    launched.sent = sent;
    const launch = yield* launchWith({
      detection,
      policy,
      env,
      chosen,
      hostsUnder: (now) => reachableHosts(now, known.hosts, signIn),
      foldersUnder: (now) => ownerFolders(now, place, git.writable),
      deniedPaths: chosen.deniedPaths,
      executable,
      start,
      args: input.args,
      tmp,
      privateHome,
      stateKey,
      launched,
      sharedPorts: chosen.sharedPorts,
      gitCredentialHosts: chosen.gitCredentialHosts,
    });
    return detection.backend === "srt" ? { ...launch, thisMachine: THIS_MACHINE } : launch;
  });

  const launchIn = Effect.fn("ThreadIsolation.launch")(function* (
    input: OwnInput,
    {
      policy: chosen,
      place,
      baseEnv,
      detection,
      executable,
      start,
      cwd,
      workdir,
      stateKey,
      layout,
      launched,
    }: {
      readonly policy: ThreadIsolationPolicy;
      readonly place: (field: PolicyField) => string;
      readonly baseEnv: NodeJS.ProcessEnv;
      readonly detection: Extract<Detection, { readonly backend: "srt" | "docker" }>;
      readonly executable: string;
      readonly start: ReadonlyArray<string> | undefined;
      readonly cwd: string;
      readonly workdir: string;
      readonly stateKey: string;
      readonly layout: ProviderLayout;
      readonly launched: Launched;
    },
  ) {
    yield* markFolder([...new Set([cwd, ...(input.cwd ? [input.cwd] : [])])]).pipe(
      Effect.mapError(failWith("Thread isolation could not record this thread's folder.")),
    );
    const [privateState, worktreePolicy, gitconfigResult] = yield* Effect.all(
      [
        prepareState(input, launched, stateKey, workdir).pipe(
          Effect.mapError(
            failWith("Thread isolation could not prepare this thread's private folder."),
          ),
          Effect.result,
        ),
        policyFor(input, executable, cwd).pipe(
          Effect.mapError((error) =>
            error._tag === "ThreadIsolationError"
              ? error
              : new ThreadIsolationError({
                  detail: "Thread isolation could not read this thread's folders.",
                }),
          ),
          Effect.result,
        ),
        identity,
      ],
      { concurrency: 3 },
    );
    const prepared = yield* Effect.fromResult(privateState);
    const { roots, git } = yield* Effect.fromResult(worktreePolicy);
    const access = providerAccess(input.provider, baseEnv, home, prepared.configured, platform);
    const linked: Array<string> = [];
    for (const [name, target] of access.homeLinks) {
      if (!(yield* exists(target))) continue;
      const resolved = yield* realPath(target);
      yield* linkInHome(prepared.privateHome, name, resolved).pipe(
        Effect.mapError(failWith("Thread isolation could not link your sign-in folder.")),
      );
      linked.push(resolved);
    }
    const gitconfig = Option.getOrUndefined(gitconfigResult);
    const folders = yield* ownerFolders(chosen, place, git.writable);
    launched.validateWorkspace = Effect.fn("ThreadIsolation.validatePreparedWorkspace")(
      function* (requestedCwd: string) {
        if ((yield* realPath(requestedCwd)) !== cwd) return false;
        const current = yield* gitProtection(cwd);
        if (encodeJson(current) !== encodeJson(git)) return false;
        return (
          encodeJson(yield* ownerFolders(chosen, place, current.writable)) === encodeJson(folders)
        );
      },
      Effect.orElseSucceed(() => false),
    );
    const given = yield* threadFolders(input.folders, cwd);
    const policy: IsolationPolicy = {
      blockedDrives: driveRoots(chosen.deniedPaths ?? []),
      cwd,
      ...(workdir === cwd ? {} : { workdir }),
      writable: [
        prepared.privateHome,
        prepared.config,
        prepared.tmp,
        ...prepared.shared,
        ...git.writable,
        ...(input.writable ?? []),
        ...folders.writable,
      ],
      readable: [
        ...new Set([
          ...roots,
          ...git.readable,
          ...prepared.settingsRead,
          ...access.readable,
          ...linked,
          prepared.sent,
          ...(gitconfig ? [gitconfig] : []),
        ]),
        ...(input.readable ?? []),
        ...folders.readable,
        ...given,
      ],
      given,
      protected: [...git.protected, ...prepared.sharedParents, ...folders.protected],
      kept: folders.kept,
    };
    const env = {
      ...access.env,
      ...variablesOf(chosen.environment, baseEnv),
      // A packaged T3 Code is Electron: what Codex starts of it (its token command)
      // runs as Node only with this, as it does outside a sandbox.
      ...(input.provider !== "codex" || baseEnv.ELECTRON_RUN_AS_NODE === undefined
        ? {}
        : { ELECTRON_RUN_AS_NODE: baseEnv.ELECTRON_RUN_AS_NODE }),
      HOME: prepared.privateHome,
      [layout.variable]: prepared.config,
      ...(gitconfig ? { GIT_CONFIG_GLOBAL: gitconfig } : {}),
    };
    launched.sent = prepared.sent;
    return yield* launchWith({
      detection,
      policy,
      env,
      chosen,
      hostsUnder: (now) => reachableHosts(now, PROVIDER_HOSTS[input.provider], access.hosts),
      foldersUnder: (now) => ownerFolders(now, place, git.writable),
      deniedPaths: chosen.deniedPaths,
      executable,
      start,
      // A managed home may link config.toml. Inspect only the private copy Codex will read.
      args:
        platform === "win32" && detection.backend === "srt" && input.provider === "codex"
          ? [
              ...input.args,
              ...desktopMcpOverrides(
                readRegularFile(path.join(prepared.config, "config.toml"), 1024 * 1024) ?? "",
              ),
            ]
          : input.args,
      tmp: prepared.tmp,
      privateHome: prepared.privateHome,
      stateKey,
      launched,
      sharedPorts: chosen.sharedPorts,
      gitCredentialHosts: chosen.gitCredentialHosts,
    });
  });

  /** How srt-win starts a provider: a program itself, or an npm shim's script with Node. */
  const windowsStart = Effect.fn("ThreadIsolation.windowsStart")(function* (
    executable: string,
    env: NodeJS.ProcessEnv,
  ) {
    if (/\.(exe|com)$/i.test(executable)) return { entry: executable, argv: [executable] };
    // npm's shim of a native program (OpenCode's) only starts it: the program is started itself.
    const program = npmShimExecutable(executable, (file) => readRegularFile(file, 64 * 1024));
    if (program !== undefined) {
      const real = yield* realPath(program);
      return { entry: real, argv: [real] };
    }
    const script = /\.cmd$/i.test(executable)
      ? npmNodeShimScript(readRegularFile(executable, 64 * 1024) ?? "")
      : undefined;
    if (script === undefined) {
      return yield* new NotIsolated({
        reason: "its command is a Windows command script, which a sandbox cannot start",
      });
    }
    const folder = path.dirname(executable);
    const entry = path.join(folder, ...script.split("\\"));
    const beside = path.join(folder, "node.exe");
    const node = (yield* exists(beside)) ? beside : yield* which("node", env);
    if (node === null) {
      return yield* new NotIsolated({ reason: "Node, which starts this provider, was not found" });
    }
    return {
      entry: yield* realPath(entry),
      argv: [yield* realPath(node), ...NODE_KEEPS_PATHS, yield* realPath(entry)],
    };
  });

  /**
   * srt-win's command for a launch, once the sandbox account may use its folders. Grants are
   * per launch key, under a process of its own, so a key's release revokes only its own. On
   * Windows a folder outside home and T3 Code's data is readable to every user already, and
   * the owner could not grant there.
   */
  const windowsCommand = Effect.fn("ThreadIsolation.windowsCommand")(function* (
    manager: SandboxRuntime,
    windows: { readonly runtime: WindowsSandboxRuntime; readonly account: string },
    input: {
      readonly policy: IsolationPolicy;
      readonly env: Record<string, string>;
      readonly argv: ReadonlyArray<string>;
      readonly tmp: string;
      readonly privateHome: string;
      readonly launched: Launched;
      readonly proxyId: string;
      /**
       * For a sandbox that runs already and gains folders, whose caller holds the grant lock:
       * asked right before the grant, whether it may still be made.
       */
      readonly recheck?: Effect.Effect<void, ThreadIsolationError>;
    },
  ) {
    const { policy, launched, recheck } = input;
    // First, so no launch from here on denies them; what an earlier one denied ends below.
    const ownGitDirs = policy.writable.filter(isWorktreeGitDir);
    if (ownGitDirs.length > 0) {
      launched.worktreeGitDirs = new Map([
        ...(launched.worktreeGitDirs ?? []),
        ...[...(yield* folderIds(ownGitDirs))].map(
          ([folder, id]) => [id ?? folder, folder] as const,
        ),
      ]);
      launched.leaveWorktrees = denyAgain(windows.account, launched.worktreeGitDirs.values());
    }
    // By any spelling: Windows does not tell letter cases apart.
    const denied = new Set(policy.protected.map((entry) => entry.toLowerCase()));
    const ownCheckouts = policy.writable.filter(
      (folder) =>
        !isWorktreeGitDir(folder) &&
        !checkoutState(folder).some((file) => denied.has(file.toLowerCase())),
    );
    launched.ownCheckouts = new Set([
      ...(launched.ownCheckouts ?? []),
      ...[...(yield* folderIds(ownCheckouts))].map(([folder, id]) => id ?? folder),
    ]);
    launched.leaveCheckouts = denyCheckoutsAgain(windows.account, launched.ownCheckouts);
    const blocked = policy.blockedDrives ?? [];
    if (blocked.length) {
      const grants = [
        policy.cwd,
        ...policy.readable,
        ...policy.writable,
        ...(policy.examine ?? []),
      ];
      if (grants.some((folder) => blocked.some((root) => folder.toUpperCase().startsWith(root))))
        return yield* fail("A sandbox grant overlaps a blocked drive.");
      yield* checkDrives(blocked, false, windows.account).pipe(
        Effect.provide(NodeServices.layer),
        Effect.mapError(
          (cause) =>
            new ThreadIsolationError({
              detail: "Drive protection failed. Check Settings → Maintenance. " + cause.message,
            }),
        ),
      );
    }
    // Denied below, each by its own entry, except a blocked folder. srt-win refuses a file that
    // was replaced under another command's denial, as git's are on every write. For a folder it
    // rewrites the access of every file under the folder's PARENT, at each start and exit: all
    // of .git, or the whole checkout where that holds the hooks.
    const protectedEntries: Array<string> = [];
    const deniedFiles: Array<string> = [];
    const execDenied: Array<string> = [];
    const isFolder = new Set<string>();
    for (const entry of policy.protected) {
      const stat = yield* fs.stat(entry).pipe(Effect.option);
      if (stat._tag === "Some" && stat.value.type !== "File") isFolder.add(entry);
      const empty = !isFolder.has(entry) && Number(Option.getOrUndefined(stat)?.size ?? 0) === 0;
      const held =
        empty && path.basename(entry) === ".git"
          ? yield* takePlaceholder(launched, entry)
          : stat._tag === "Some";
      if (held) protectedEntries.push(entry);
      // Another worktree removed meanwhile has nothing left to keep from the thread.
      else if (!isWorktreeGitDir(entry)) execDenied.push(entry);
    }
    // An entry's own denial does not keep the sandbox from moving a folder above it away and
    // putting its own there, a .git with other hooks: those folders stay in place too.
    const above = foldersHolding(path, protectedEntries, policy.cwd, policy.writable);
    // Nor from replacing it where every user may delete what the folder around it holds.
    const around = new Set([...protectedEntries, ...above].map((entry) => path.dirname(entry)));
    for (const entry of protectedEntries) around.delete(entry);
    const blockedFolders: Array<string> = [];
    for (const entry of policy.denied ?? []) {
      const stat = yield* fs.stat(entry).pipe(Effect.option);
      (stat._tag === "Some" && stat.value.type === "File" ? deniedFiles : blockedFolders).push(
        entry,
      );
    }
    const identities = yield* folderIds([...isFolder]);
    // Denying a blocked folder, srt-win drops the account's other entries on its parent.
    execDenied.push(
      ...protectedEntries.filter((entry) =>
        blockedFolders.some((folder) => path.dirname(folder) === entry),
      ),
      ...blockedFolders,
    );
    // Per-exec denies are what srt-win can hold for one command; grants are made below.
    const wrapped = yield* attempt("Thread isolation could not build the sandbox command.", () =>
      manager.wrapWithSandboxArgv(
        "",
        undefined,
        {
          filesystem: {
            denyRead: blockedFolders.map(literal),
            allowWrite: [],
            denyWrite: execDenied.map(literal),
          },
        },
        undefined,
        policy.workdir ?? policy.cwd,
      ),
    );
    // Counted here, not once the launch succeeds: a launch that failed after this left srt's
    // placeholder behind, an empty .git in a folder without git, which then broke git there.
    launched.srtWraps += 1;
    const appData = path.join(input.privateHome, "AppData", "Roaming");
    const localAppData = path.join(input.privateHome, "AppData", "Local");
    for (const folder of [appData, localAppData]) {
      yield* ownFolder(folder).pipe(
        Effect.mapError(
          failWith("Thread isolation could not prepare this thread's private folder."),
        ),
      );
    }
    const { port } = yield* ensureProxy.pipe(
      Effect.mapError(
        (error) =>
          new ThreadIsolationError({
            detail: `Thread isolation cannot start this thread: ${proxyProblem(error)}. Try again, ${TURN_OFF}.`,
          }),
      ),
    );
    const launcher = path.join(serverFolder, "srt-win-launcher.cjs");
    const spec = path.join(input.tmp, `launch-${unguessable()}.json`);
    const built = srtWinLaunch({
      wrapped: wrapped.argv,
      node: windows.runtime.node,
      launcher,
      spec,
      stdin: srtWinStdin(),
      env: srtWinEnvironment({
        env: input.env,
        home: input.privateHome,
        tmp: input.tmp,
        appData,
        localAppData,
        proxy: `http://${input.proxyId}:x@127.0.0.1:${port}`,
      }),
      argv: input.argv,
    });
    if (typeof built === "string") return yield* new NotIsolated({ reason: `srt-win: ${built}` });
    yield* windowsLauncherLock
      .withPermits(1)(
        Effect.gen(function* () {
          // srt-win binds each grant to a file ID while any holder is live.
          if (readRegularFile(launcher, Buffer.byteLength(SRT_WIN_LAUNCHER)) !== SRT_WIN_LAUNCHER) {
            yield* writeAtomically(launcher, SRT_WIN_LAUNCHER);
          }
        }),
      )
      .pipe(Effect.mapError(failWith("Thread isolation could not write its sandbox launcher.")));
    const homes = [home, ...(hostEnvironment.USERPROFILE ? [hostEnvironment.USERPROFILE] : [])];
    // A kept folder and what lies in it is the account's already: granting it again would
    // write every file's access once more, and the revoke would take the kept access with it.
    const kept = policy.kept ?? [];
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    // A blocked file is denied reading as well: generic all, over any grant.
    const blockedFiles = new Set(deniedFiles);
    const deny = (entry: string) =>
      denyWrites(
        windows.account,
        entry,
        blockedFiles.has(entry) ? "(F)" : isFolder.has(entry) ? SRT_WIN_FOLDER_DENY : FILE_DENY,
      );
    const holdBack = Effect.fn("ThreadIsolation.holdBack")(function* (entry: string) {
      const elsewhere = isWorktreeGitDir(entry);
      if (elsewhere && isWorkedIn(identities.get(entry) ?? entry)) return;
      // The main checkout's own state, denied to a worktree's thread.
      const checkout =
        !blockedFiles.has(entry) && checkoutState(path.dirname(entry)).includes(entry)
          ? ((yield* folderIds([path.dirname(entry)])).get(path.dirname(entry)) ??
            path.dirname(entry))
          : undefined;
      if (checkout !== undefined) (launched.otherCheckouts ??= new Map()).set(entry, checkout);
      const leave = () => checkout !== undefined && isCheckoutWorkedIn(checkout);
      // A folder of the launch's own private state goes with it.
      if (isFolder.has(entry) && !deniedHolds(root, entry, platform))
        yield* createIfMissing(path.join(denialRoot, keyOf(entry)), entry);
      // Written at every start: it reaches what was moved in since, or an earlier one cut short.
      if (!leave() && (yield* icacls(deny(entry))) === undefined) {
        if (elsewhere && !(yield* exists(entry))) return;
        return yield* fail(
          `Thread isolation could not keep the sandbox from ${blockedFiles.has(entry) ? "reaching" : "writing"} ${entry}. Try again, ${TURN_OFF}.`,
        );
      }
      if (elsewhere) return;
      // A replaced entry, as git's configuration is on every write, inherits its folder's access:
      // it is denied again as soon as its folder reports it, for as long as the sandbox lives.
      launched.guards ??= new Map();
      if (!launched.guards.has(entry)) {
        const name = path.basename(entry).toLowerCase();
        const unguarded = (cause: unknown) =>
          runFork(
            Effect.logWarning("Thread isolation could not deny a replaced file again", {
              file: entry,
              cause,
            }),
          );
        const placeholder = launched.placeholders?.has(entry) === true;
        const parent = path.dirname(entry);
        // One watch for all that need it, each icacls being the same: by the folder it watches,
        // which another may have replaced.
        const watched = [(yield* folderIds([parent])).get(parent), ...deny(entry)].join("\n");
        const watch = watches.get(watched) ?? { owners: 0, close: () => {} };
        // Only a rename puts another file there; the denial itself reports a change.
        const guard = watches.has(watched)
          ? undefined
          : NodeFS.watch(parent, (event, changed) => {
              if (event !== "rename" || changed?.toLowerCase() !== name || leave()) return;
              if (placeholder && !isEmptyFile(entry)) return;
              NodeChildProcess.execFile(
                icaclsProgram,
                deny(entry),
                { windowsHide: true },
                (error) => {
                  if (error) unguarded(error);
                  // A thread that began to work there meanwhile may have ended the denial before it stood.
                  else if (leave())
                    NodeChildProcess.execFile(icaclsProgram, undeny(windows.account, entry), {
                      windowsHide: true,
                    });
                },
              );
            });
        if (guard !== undefined) {
          watch.close = () => {
            if (watches.get(watched) === watch) watches.delete(watched);
            guard.close();
          };
          watches.set(watched, watch);
          guard.on("error", (error) => {
            unguarded(error);
            watch.close();
          });
          // The watch is the launches', not a reason for the server to stay up.
          guard.unref();
        }
        watch.owners += 1;
        let owns = true;
        launched.guards.set(entry, {
          // Once: a worktree's removal closes them while its session still ends.
          close: () => {
            if (owns && (watch.owners -= 1) === 0) watch.close();
            owns = false;
          },
        });
      }
    });
    const protect = (granting: ReadonlyArray<string> = []) =>
      denyLock.withPermits(1)(
        Effect.gen(function* () {
          const inPlace = yield* Effect.forEach(
            // The grant drops what a folder it is given has.
            [...new Set([...above, ...around])].filter((folder) => !granting.includes(folder)),
            (folder) =>
              Effect.map(accessList(folder), (list) => ({
                folder,
                list,
                rights: [
                  ...(above.has(folder) ? ["DE"] : []),
                  ...(around.has(folder) && deletesChildren(list, windows.account) ? ["DC"] : []),
                ].join(","),
              })),
            { concurrency: 8 },
          );
          const needed = inPlace.filter(({ rights }) => rights !== "");
          const neededIds = yield* folderIds(needed.map(({ folder }) => folder));
          launched.heldFolders = new Map([
            ...(launched.heldFolders ?? []),
            ...[...identities].map(([folder, id]) => [id ?? folder, SRT_WIN_FOLDER_DENY] as const),
            ...needed.map(
              ({ folder, rights }) => [neededIds.get(folder) ?? folder, `(${rights})`] as const,
            ),
          ]);
          yield* fs.makeDirectory(denialRoot, { recursive: true }).pipe(Effect.ignore);
          // Before the folders above, one of which may be a new worktree's, denied as a whole.
          yield* Effect.forEach(new Set([...protectedEntries, ...deniedFiles]), holdBack, {
            concurrency: 8,
            discard: true,
          });
          for (const { folder, list } of needed) {
            // One entry for all: another live launch may need more of it.
            const rights = deniedRights(neededIds.get(folder) ?? folder);
            // Left alone where it stands: icacls writes the access of every file below.
            if (rights === undefined || deniesOnly(list, windows.account, rights)) continue;
            if ((yield* icacls(denyWrites(windows.account, folder, rights))) === undefined)
              return yield* fail(
                `Thread isolation could not keep ${folder} in its place. Try again, ${TURN_OFF}.`,
              );
          }
          yield* returnFolders(
            windows.account,
            [policy.cwd, ...policy.writable],
            launched.worktreeGitDirs,
          );
        }),
      );
    // Whoever left it, an older version too: denied, neither can be replaced by git here.
    yield* denyLock.withPermits(1)(
      Effect.forEach(
        yield* existing(ownCheckouts.flatMap(checkoutState)),
        (file) =>
          Effect.gen(function* () {
            if ((yield* icacls(undeny(windows.account, file))) === undefined)
              yield* Effect.logWarning("Thread isolation could not end a file's denial", { file });
          }),
        { concurrency: 2, discard: true },
      ),
    );
    // Before any new access too: every sandbox is one account, so an agent that runs already could
    // write git's hooks until their denial came.
    const protectFirst = yield* Effect.cached(protect());
    const writable = yield* existing([policy.cwd, ...policy.writable]);
    const reads = yield* existing(
      srtWinReadGrants(path, {
        readable: policy.readable,
        launcher,
        runtime: windows.runtime.node[0]!,
        homes,
        data: [baseDir, stateDir],
      }),
    );
    // Before the kept access is asked for: from here on no other thread's end takes it back.
    const relaunched = launched.uses !== undefined;
    launched.uses = { read: reads, write: writable };
    if (recheck === undefined) yield* keepAccess(windows.account, kept, protectFirst);
    // A denial another thread's launch left on a folder above one of these (a repository's
    // .git/modules, above this submodule's) outranks the kept access: srt-win's own does not lose.
    const outranked = yield* Effect.filter(kept.length === 0 ? [] : writable, (folder) =>
      accessList(folder).pipe(Effect.map((list) => inheritsFolderDeny(list, windows.account))),
    );
    const {
      read,
      write: ungranted,
      returned,
    } = srtWinKept(path.sep, kept, { read: reads, writable });
    const write = [...new Set([...ungranted, ...outranked])];
    const handBack = srtWinHandBack({
      wrapped: wrapped.argv,
      node: windows.runtime.node,
      launcher,
      folders: returned,
    });
    launched.handBack =
      handBack === undefined ? undefined : { argv: handBack, cwd: policy.workdir ?? policy.cwd };
    const thread = launched.thread;
    const ids = yield* folderIds([...read, ...write]);
    // A resume takes over its thread's last holder, granting only what that lacks (this launch's
    // own folders), so the project's files are not written again. Only where all it had that
    // this launch is not given is gone: a folder the settings dropped must not stay reachable.
    if (thread !== undefined && launched.holder === undefined && launched.holding === undefined) {
      const reusable = [...lingering].find(
        ([, entry]) =>
          entry.thread === thread &&
          !entry.busy &&
          !entry.ending &&
          entry.holder.program === windows.runtime.program &&
          entry.holder.account === windows.account,
      );
      if (reusable !== undefined) {
        const [pid, entry] = reusable;
        const dropped = [...entry.holder.rows].flatMap(([folder, { access }]) =>
          access === "none" ||
          (access === "write" ? writable : [...reads, ...writable]).some((outer) =>
            holdsFolder(outer, folder),
          )
            ? []
            : [folder],
        );
        const stillThere = yield* Effect.forEach(dropped, (folder) =>
          fs.exists(folder).pipe(Effect.orElseSucceed(() => true)),
        );
        // Taken only once nothing above, awaited, let another launch of the thread take it first.
        if (!stillThere.includes(true) && lingering.get(pid) === entry) {
          lingering.delete(pid);
          launched.holder = entry.holder;
          launched.lastGuards = entry.guards;
        }
      }
    }
    // One holder per key: the first launch's start is the one every later launch of it waits
    // for, taken and kept in one step, so two launches of a key at once never start two.
    if (launched.holder === undefined) {
      launched.holding ??= windows.runtime.hold();
      const held = yield* Effect.tryPromise({
        try: () => launched.holding!,
        catch: failWith("Thread isolation could not start the process its folder grants need."),
      }).pipe(Effect.tapError(() => Effect.sync(() => (launched.holding = undefined))));
      launched.holder ??= {
        ...held,
        program: windows.runtime.program,
        account: windows.account,
        rows: new Map(),
      };
    }
    const holder = launched.holder;
    // What the thread's last session held and this one did not take over is let go before it
    // starts.
    if (recheck === undefined) {
      yield* holdIdlePlaceholders(windows.account);
      yield* endLingeringOf(thread);
    }
    yield* grantLock.withPermits(recheck === undefined ? 1 : 0)(
      Effect.gen(function* () {
        // What any holder has serves this thread too, the account being one, and in the folders
        // below it that inherit: srt-win would write every file's access once more.
        const wanted = [...read, ...write];
        const given = [...launches.values(), ...lingering.values()].flatMap((other) =>
          other.holder?.program === holder.program && other.holder.account === holder.account
            ? [...other.holder.rows].flatMap(([folder, { access, given, id }]) =>
                access !== "none" &&
                given &&
                id !== undefined &&
                wanted.some((inner) => holdsFolder(folder, inner))
                  ? [{ folder, id, writes: access === "write" }]
                  : [],
              )
            : [],
        );
        const now = yield* folderIds([...new Set(given.map(({ folder }) => folder))]);
        const standing = given.filter(({ folder, id }) => now.get(folder) === id);
        const inherits = new Set(
          yield* Effect.filter(
            wanted.filter((folder) =>
              [...write, ...standing.map((outer) => outer.folder)].some(
                (outer) => outer !== folder && holdsFolder(outer, folder),
              ),
            ),
            (folder) =>
              Effect.map(accessList(folder), (list) => inheritsAccess(list, windows.account)),
            { concurrency: 8 },
          ),
        );
        const gives = (outer: string, folder: string) =>
          outer === folder || (inherits.has(folder) && holdsFolder(outer, folder));
        const lacking = (folders: ReadonlyArray<string>, writes: boolean) =>
          folders.filter((folder) => {
            // A folder this launch also writes needs no grant of its own to be read, nor one in it.
            if (write.some((outer) => (outer !== folder || !writes) && gives(outer, folder)))
              return false;
            // Its own grant of the other kind is made again: writing before, only reading now.
            const own = holder.rows.get(folder);
            if (own !== undefined && (own.access === "write") !== writes) return true;
            return !standing.some(
              (other) => (other.writes || !writes) && gives(other.folder, folder),
            );
          });
        const toGrant = { read: lacking(read, false), write: lacking(write, true) };
        if (toGrant.read.length === 0 && toGrant.write.length === 0) return;
        // An agent runs meanwhile: this key's own, or another's.
        if (
          (relaunched || [...launches.values()].some((o) => o !== launched && o.uses)) &&
          toGrant.write.some((folder) => !holdsFolder(root, folder))
        )
          yield* protect(toGrant.write);
        if (recheck !== undefined) yield* recheck;
        // The owner may not be allowed to share a linked file, which must not stop the thread.
        const files = yield* Effect.filter(
          toGrant.read.filter((entry) => policy.given?.includes(entry)),
          isFile,
        );
        const needed = { ...toGrant, read: toGrant.read.filter((entry) => !files.includes(entry)) };
        if (needed.read.length > 0 || needed.write.length > 0) {
          const detail = yield* give(holder, needed, ids);
          if (detail !== undefined)
            return yield* fail(
              `Thread isolation could not give the sandbox this thread's folders${detail ? `: ${detail}` : ""}. Try again, ${TURN_OFF}.`,
            );
        }
        for (const file of files) {
          const detail = yield* give(holder, { read: [file], write: [] }, ids);
          if (detail !== undefined)
            yield* Effect.logWarning("Thread isolation leaves a linked file out", { file, detail });
        }
      }),
    );
    // After the grant, which drops the entries it did not make on the folders it is given; the
    // denial stays on an entry, and harms nothing there, until it is replaced.
    yield* protect();
    closeGuards(launched.lastGuards);
    launched.lastGuards = undefined;
    // Git looks at each folder above its own before it moves a branch: a worktree's is elsewhere.
    const resolved = [policy.cwd, ...ownGitDirs, ...(policy.examine ?? [])];
    // The entry outlives the server; asking for it takes milliseconds, PowerShell seconds.
    const outer = yield* Effect.filter(
      srtWinFoldersAbove(path, resolved, homes).filter((folder) => !examined.has(folder)),
      (folder) =>
        Effect.map(accessList(folder), (list) => {
          const known = examines(list, windows.account);
          if (known) examined.add(folder);
          return !known;
        }),
      { concurrency: 8 },
    );
    if (outer.length > 0) {
      const script = path.join(serverFolder, "srt-win-examine.ps1");
      const done = yield* writeAtomically(script, SRT_WIN_EXAMINE).pipe(
        Effect.andThen(
          run(
            `${hostEnvironment.SystemRoot ?? "C:\\Windows"}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
            [
              "-NoProfile",
              "-NonInteractive",
              "-ExecutionPolicy",
              "Bypass",
              "-File",
              script,
              windows.account,
              ...outer,
            ],
          ),
        ),
        Effect.map((result) => result.ok),
        Effect.orElseSucceed(() => false),
      );
      if (done) for (const folder of outer) examined.add(folder);
      // The thread starts all the same: it runs commands, though its tools refuse its files.
      else
        yield* Effect.logWarning(
          "Thread isolation: the folders above a thread's could not be opened to srt-win's account",
          { folders: outer },
        );
    }
    // Written after the grant, so it inherits the sandbox account's access to the private tmp;
    // the launcher deletes it once read, and the thread's release removes the folder.
    if (recheck === undefined)
      yield* fs
        .writeFileString(spec, built.spec, { flag: "wx" })
        .pipe(
          Effect.mapError(failWith("Thread isolation could not hand the thread its variables.")),
        );
    // The relay and srt-win run as the owner, with the server's environment; the thread gets the spec.
    const env = Object.fromEntries(
      Object.entries(hostEnvironment).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );
    return { argv: built.argv, env: { ...env, ...built.env } };
  });

  /** The sandboxed command for a launch whose folders, variables and hosts are decided. */
  const launchWith = Effect.fn("ThreadIsolation.launchWith")(function* ({
    detection,
    policy: givenPolicy,
    deniedPaths,
    env: givenEnv,
    chosen,
    hostsUnder,
    foldersUnder,
    executable,
    start,
    args,
    tmp,
    privateHome,
    stateKey,
    launched,
    sharedPorts,
    gitCredentialHosts,
  }: {
    readonly detection: Extract<Detection, { readonly backend: "srt" | "docker" }>;
    readonly policy: IsolationPolicy;
    /** The owner's denied paths as written: absolute, or inside the thread's folder. */
    readonly deniedPaths: ReadonlyArray<string>;
    readonly env: Record<string, string>;
    readonly chosen: ThreadIsolationPolicy;
    readonly hostsUnder: (policy: ThreadIsolationPolicy) => ReadonlyArray<string> | "any";
    readonly foldersUnder: (policy: ThreadIsolationPolicy) => ReturnType<typeof ownerFolders>;
    readonly executable: string;
    /** On Windows: how the program starts, a Node script with Node itself. */
    readonly start: ReadonlyArray<string> | undefined;
    readonly args: ReadonlyArray<string>;
    readonly tmp: string;
    readonly privateHome: string;
    readonly stateKey: string;
    readonly launched: Launched;
    readonly sharedPorts: ReadonlyArray<string>;
    readonly gitCredentialHosts: ReadonlyArray<string>;
  }) {
    // Only what is there: srt would hold an absent path with an empty file of that name. By the
    // file each names, as grants are, so a link or another spelling is the same path.
    const blockedNow = existing(
      deniedPaths.map((entry) => path.resolve(givenPolicy.cwd, entry)),
    ).pipe(
      Effect.flatMap((found) => Effect.forEach(found, realPath)),
      Effect.flatMap(folderIds),
    );
    const blocked = yield* blockedNow;
    const denied = [...blocked.keys()];
    const folder = yield* realPath(givenPolicy.workdir ?? givenPolicy.cwd);
    const holding = denied.find((entry) => deniedHolds(entry, folder, platform));
    if (holding !== undefined) {
      return yield* fail(
        `This thread's folder lies in ${holding}, which Settings denies to every sandboxed thread. Remove it from Blocked paths, ${TURN_OFF}.`,
      );
    }
    const policy = withoutDenied({ ...givenPolicy, denied }, platform);
    const deniedFiles = new Set<string>();
    for (const entry of denied) {
      const stat = yield* fs.stat(entry).pipe(Effect.option);
      if (stat._tag === "Some" && stat.value.type === "File") deniedFiles.add(entry);
    }
    const proxyId = unguessable();
    launched.proxyIds.push(proxyId);
    // Read again once an edit would reach this launch: one made since the start read the
    // settings starts no session again, so it would be missed.
    (launched.hostsUnder ??= new Map()).set(proxyId, hostsUnder);
    proxyHosts.set(proxyId, hostsUnder(chosen));
    const hosts = hostsUnder((yield* policyNow(launched)) ?? chosen);
    proxyHosts.set(proxyId, hosts);
    // macOS's sandbox reaches no loopback port but its proxy's, and shares the host's: none is shared.
    const ports = [
      ...new Set(
        (platform === "darwin" ? [] : sharedPorts).flatMap((entry) => {
          const port = sharedPort(entry);
          return port === undefined ? [] : [port];
        }),
      ),
    ];
    const own = mcp === undefined ? undefined : splitTarget(mcp)?.port;
    if (own !== undefined && ports.includes(own)) {
      return yield* fail(`Port ${own} is T3 Code's own and cannot be shared with a sandbox.`);
    }
    const inside = new Map(ports.map((port) => [port, port]));
    if (platform === "win32" && detection.backend === "srt") {
      for (const port of ports) {
        // A port that cannot be forwarded is left out: the thread starts without it, as before.
        const held = yield* holdSharedPort(port).pipe(
          Effect.tapError((error) =>
            Effect.logWarning("Thread isolation leaves a shared port out", {
              port,
              detail: error.detail,
            }),
          ),
          Effect.option,
        );
        if (Option.isNone(held)) {
          inside.delete(port);
          continue;
        }
        inside.set(port, held.value);
        launched.sharedPorts.push(port);
      }
    }
    // A client that honours the proxy variables asks the proxy for the port it was told.
    proxyShared.set(
      proxyId,
      [...new Set([...inside.keys(), ...inside.values()])].map(sharedTarget),
    );
    const env = {
      ...givenEnv,
      ...sharedPortVariables(inside),
      ...(yield* gitCredentialVariables(gitCredentialHosts)),
    };
    // A sandbox client needs the forwarded address, not the host's listening port.
    for (const entry of platform === "darwin" ? [] : sharedPorts) {
      const shared = sharedPortEntry(entry);
      const mapped = shared === undefined ? undefined : inside.get(shared.port);
      if (shared?.variable === undefined || mapped === undefined) continue;
      const [name, suffix] = shared.variable;
      if (!Object.keys(env).some((key) => key.toUpperCase() === name.toUpperCase())) {
        env[name] = "http://" + sharedTarget(mapped) + suffix;
      }
    }
    // Every sandbox reaches the fence ports, so only a thread already reaching every host is told
    // where to listen: another thread could not get more through its listener than it has.
    if (platform === "win32" && detection.backend === "srt" && hosts === "any") {
      env[SANDBOX_LISTEN_PORTS_VARIABLE] = freeFencePorts().join(",");
    }
    if (detection.backend === "srt") {
      const wrapped = yield* sandboxLock
        .withPermits(1)(
          Effect.gen(function* () {
            // No launch runs with a dead bridge: srt starts again first, or the launch fails.
            if (sandbox === undefined || !(yield* bridgeAlive(sandbox))) {
              const reason = yield* startSandboxHeld;
              if (reason !== undefined || sandbox === undefined) {
                return yield* fail(
                  `Thread isolation's sandbox stopped working and could not start again: ${reason ?? "srt is gone"}. Try again to use Docker if it is there, ${TURN_OFF}.`,
                );
              }
            }
            const runtime = sandbox;
            // srt-win's grants take seconds, so they are made outside the lock every launch takes.
            if (runtime.windows !== undefined) {
              const windows = runtime.windows;
              const command = (
                under: IsolationPolicy,
                recheck?: Effect.Effect<void, ThreadIsolationError>,
              ) =>
                windowsCommand(runtime.manager, windows, {
                  policy: under,
                  env,
                  argv: [...(start ?? [executable]), ...args],
                  tmp,
                  privateHome,
                  launched,
                  proxyId,
                  ...(recheck === undefined ? {} : { recheck }),
                });
              const lock = yield* Semaphore.make(1);
              // All the sandbox has by now: a folder taken off stays until the session ends.
              let held = policy;
              const give = Effect.fn("ThreadIsolation.giveFolders")(function* (
                now: ThreadIsolationPolicy,
              ) {
                // Its denials are the start's: with others chosen or a blocked path made since,
                // the next turn's start gives all.
                const recheck = Effect.gen(function* () {
                  if (
                    now.deniedPaths.join("\n") !== deniedPaths.join("\n") ||
                    encodeJson([...(yield* blockedNow)]) !== encodeJson([...blocked])
                  )
                    return yield* fail("the blocked paths changed as well");
                });
                const more = yield* foldersUnder(now);
                const unkept = (held.kept ?? []).filter((entry) => !more.writable.includes(entry));
                const added = withoutDenied(
                  {
                    ...held,
                    // One kept only since is granted like any other until the next start keeps it.
                    kept: (held.kept ?? []).filter((entry) => more.kept.includes(entry)),
                    writable: [
                      ...new Set([
                        ...held.writable.filter((entry) => !unkept.includes(entry)),
                        ...more.writable,
                      ]),
                    ],
                    readable: [...new Set([...held.readable, ...more.readable])],
                    protected: [...new Set([...held.protected, ...more.protected])],
                  },
                  platform,
                );
                yield* command(added, recheck);
                held = added;
              });
              // Only once it has its own folders: until then the start itself grants.
              return command(policy).pipe(
                Effect.tap(() =>
                  Effect.suspend(() => {
                    launched.folders = {
                      given: new Set(policyFolders(chosen)),
                      lock: launched.folders?.lock ?? lock,
                      give,
                    };
                    // For what an edit added since the start read the settings.
                    return giveAdded(launched);
                  }),
                ),
              );
            }
            const filesystem = srtSettings(
              { ...policy, readable: [...policy.readable, ...runtime.readable] },
              platform,
            ).filesystem;
            const linux = yield* attempt(
              "Thread isolation could not build the sandbox command.",
              () =>
                runtime.manager.wrapWithSandboxArgv(
                  srtCommandLine({
                    command: executable,
                    args,
                    tmp,
                    proxyId,
                    sharedPorts: ports,
                  }),
                  undefined,
                  { filesystem },
                ),
            );
            launched.srtWraps += 1;
            return Effect.succeed({ argv: linux.argv, env });
          }),
        )
        .pipe(
          Effect.flatten,
          Effect.tapError(() => forget),
        );
      return {
        backend: "srt" as const,
        command: wrapped.argv[0]!,
        args: wrapped.argv.slice(1),
        env: wrapped.env,
      };
    }
    const docker = yield* dockerLock
      .withPermits(1)(prepareDocker(detection.command))
      .pipe(
        Effect.mapError((error) =>
          error._tag === "ThreadIsolationError"
            ? error
            : new ThreadIsolationError({ detail: "Thread isolation could not prepare Docker." }),
        ),
        Effect.tapError(() => forget),
      );
    const user = NodeOS.userInfo();
    const name = `t3code-isolation-${stateKey}-${NodeCrypto.randomUUID().slice(0, 8)}`;
    launched.containers.push(name);
    const launch = dockerCommand({
      docker: detection.command,
      policy: { ...policy, protected: yield* existing(policy.protected) },
      system: docker.system,
      home: privateHome,
      tmp,
      proxySocket: docker.proxySocket,
      server,
      proxyId,
      uid: user.uid,
      gid: user.gid,
      name,
      env: Object.keys(env),
      command: executable,
      args,
      deniedFiles,
      sharedPorts: ports,
    });
    // The Docker client itself keeps the host's settings for reaching its daemon.
    const client = Object.fromEntries(
      Object.entries(hostEnvironment).filter(
        (entry): entry is [string, string] =>
          entry[1] !== undefined &&
          (entry[0].startsWith("DOCKER_") || entry[0] === "XDG_RUNTIME_DIR"),
      ),
    );
    return { backend: "docker" as const, ...launch, env: { ...env, ...client, HOME: home } };
  });

  const setUp = Effect.gen(function* () {
    if (platform !== "win32") return yield* fail("Only on Windows does srt need setting up.");
    const { windows } = yield* sandboxSource;
    const result = yield* attemptSaying("Setting up srt failed", windows.install);
    if (result.cancelled) return "cancelled" as const;
    // srt-win did not start before it was set up, so the probe starts it afresh.
    yield* forget;
    yield* refreshNow;
    yield* PubSub.publish(changes, undefined);
    return "done" as const;
  }).pipe(Effect.withSpan("ThreadIsolation.setUp"));

  const uninstall = Effect.gen(function* () {
    if (platform !== "win32") return yield* fail("Only on Windows is srt set up by T3 Code.");
    const { manager, windows } = yield* sandboxSource;
    // srt's uninstall waits for the administrator prompt synchronously, so srt-win runs it here.
    const removed = yield* runner
      .run({
        command: windows.program,
        args: ["uninstall"],
        timeout: "130 seconds",
        timeoutBehavior: "timedOutResult",
      })
      .pipe(Effect.mapError(failWith("Removing srt failed: srt-win did not start.")));
    // srt-win's exit code when the administrator prompt was dismissed.
    if (removed.code === 10) return "cancelled" as const;
    if (removed.code !== 0 || removed.timedOut) {
      return yield* fail(
        `Removing srt failed${removed.timedOut ? ": the administrator prompt was not answered in time" : `: ${removed.stderr.trim() || removed.stdout.trim()}`}`,
      );
    }
    yield* sandboxLock.withPermits(1)(
      Effect.suspend(() => {
        const previous = sandbox;
        sandbox = undefined;
        return previous === undefined
          ? Effect.void
          : attempt("srt did not stop", () => manager.reset()).pipe(Effect.ignore);
      }),
    );
    yield* forget;
    yield* refreshNow;
    yield* PubSub.publish(changes, undefined);
    return "done" as const;
  });
  const setupLock = yield* Semaphore.make(1);
  const remove = Effect.acquireUseRelease(
    Effect.sync(() => {
      removingWindowsSandbox = true;
    }),
    () => signOut.pipe(Effect.andThen(uninstall)),
    () =>
      Effect.gen(function* () {
        removingWindowsSandbox = false;
        // Keep a cancelled or failed uninstall usable.
        if (sandbox?.windows) yield* keepSignedIn(sandbox.windows.runtime);
      }),
  ).pipe(setupLock.withPermits(1), Effect.withSpan("ThreadIsolation.remove"));

  return {
    recoverWindowsGrants,
    enabled,
    status,
    subscribeChanges: Effect.map(PubSub.subscribe(changes), Stream.fromSubscription),
    check,
    outgrown,
    isolates,
    canRelayCommands,
    wrap,
    validatePreparedWorkspace: (key, cwd) =>
      launches.get(keyOf(key))?.validateWorkspace?.(cwd) ?? Effect.succeed(false),
    release,
    handBack,
    share,
    setUp: setupLock.withPermits(1)(setUp),
    remove,
  } satisfies ThreadIsolationShape;
});

export const layer = Layer.effect(ThreadIsolation, make).pipe(
  Generation.hostLayer("thread-isolation", 1),
);
