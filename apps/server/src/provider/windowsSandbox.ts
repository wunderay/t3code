// oxlint-disable effecttsgo/node-builtin-import -- Stable controller keys match the Python transport.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";

const Installation = Schema.Struct({
  python: Schema.String,
  bridge: Schema.String,
  state: Schema.String,
  claudeCredential: Schema.optionalKey(Schema.String),
});

export const resolveWindowsSandboxClaudeEnvironment = Effect.fn(
  "WindowsSandbox.resolveClaudeEnvironment",
)(function* (environment: NodeJS.ProcessEnv, useDefaultCredential: boolean, configPath: string) {
  if (
    !useDefaultCredential ||
    environment.CLAUDE_CODE_OAUTH_TOKEN ||
    environment.ANTHROPIC_API_KEY ||
    environment.ANTHROPIC_AUTH_TOKEN
  )
    return environment;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const exists = yield* fs
    .exists(configPath)
    .pipe(
      Effect.mapError((cause) => new WindowsSandboxSetupError({ reason: "installation", cause })),
    );
  if (!exists) return environment;
  const installation = yield* decodeInstallation(configPath);
  if (!installation.claudeCredential) return environment;
  if (!path.isAbsolute(installation.python) || !path.isAbsolute(installation.bridge))
    return yield* new WindowsSandboxSetupError({ reason: "installation" });
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner
        .spawn(
          ChildProcess.make(
            installation.python,
            ["-I", "-B", installation.bridge, "--config", configPath, "--credential"],
            { env: environment, extendEnv: false },
          ),
        )
        .pipe(
          Effect.mapError(
            (cause) => new WindowsSandboxSetupError({ reason: "installation", cause }),
          ),
        );
      const [value, code] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
        { concurrency: 2 },
      ).pipe(
        Effect.mapError((cause) => new WindowsSandboxSetupError({ reason: "installation", cause })),
        Effect.timeoutOrElse({
          duration: "30 seconds",
          orElse: () => Effect.fail(new WindowsSandboxSetupError({ reason: "installation" })),
        }),
      );
      if (code !== 0 || value.length === 0 || value.length > 8192)
        return yield* new WindowsSandboxSetupError({ reason: "installation" });
      const resolvedEnvironment: NodeJS.ProcessEnv = {
        ...environment,
        CLAUDE_CODE_OAUTH_TOKEN: value,
      };
      return resolvedEnvironment;
    }),
  );
});

class WindowsSandboxSetupError extends Schema.TaggedError<WindowsSandboxSetupError>()(
  "WindowsSandboxSetupError",
  {
    reason: Schema.Literals(["platform", "workspace", "installation"]),
    /** What is wrong with the preparation, to show where it is fixed. */
    detail: Schema.optional(Schema.String),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "platform":
        return "srt's Windows runtime runs only on Windows";
      case "workspace":
        return "srt on Windows needs this thread's project folder";
      case "installation":
        return `srt is not prepared on this machine: ${this.detail ?? "its windows-sandbox.json is missing or invalid"}`;
    }
  }
}

/**
 * Where the Windows sandbox's preparation is: windows-sandbox.json, or the guild-sandbox.json
 * that earlier tooling wrote, so a machine prepared before keeps working.
 */
export const windowsSandboxConfigPath = Effect.fn("WindowsSandbox.configPath")(function* (
  folder: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const current = path.join(folder, "windows-sandbox.json");
  if (yield* fs.exists(current).pipe(Effect.orElseSucceed(() => false))) return current;
  const earlier = path.join(folder, "guild-sandbox.json");
  return (yield* fs.exists(earlier).pipe(Effect.orElseSucceed(() => false))) ? earlier : current;
});

const decodeInstallationText = Schema.decodeEffect(Schema.fromJsonString(Installation));

/** windows-sandbox.json as written, which Windows PowerShell 5 saves with a byte-order mark. */
const decodeInstallation = Effect.fn("WindowsSandbox.decodeInstallation")(function* (
  configPath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const text = yield* fs.readFileString(configPath).pipe(
    Effect.mapError(
      (cause) =>
        new WindowsSandboxSetupError({
          reason: "installation",
          detail: `${configPath} cannot be read`,
          cause,
        }),
    ),
  );
  return yield* decodeInstallationText(text.replace(/^\uFEFF/, "")).pipe(
    Effect.mapError(
      (cause) =>
        new WindowsSandboxSetupError({
          reason: "installation",
          detail: `${configPath} is not JSON naming python, bridge and state`,
          cause,
        }),
    ),
  );
});

/** The sandbox prepared for this environment, if it is: Python, its bridge and state. */
const readInstallation = Effect.fn("WindowsSandbox.readInstallation")(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const configPath = yield* windowsSandboxConfigPath(folder);
  if (!(yield* fs.exists(configPath).pipe(Effect.orElseSucceed(() => false)))) {
    return yield* new WindowsSandboxSetupError({
      reason: "installation",
      detail: `${configPath} is missing`,
    });
  }
  const installation = yield* decodeInstallation(configPath);
  const relative = (["python", "bridge", "state"] as const).filter(
    (key) => !path.isAbsolute(installation[key]),
  );
  if (relative.length > 0) {
    return yield* new WindowsSandboxSetupError({
      reason: "installation",
      detail: `${configPath} must name ${relative.join(", ")} by full path`,
    });
  }
  return { configPath, installation };
});

/** Why Thread isolation's Windows sandbox cannot run threads here, or undefined when it can. */
export const windowsSandboxProblem = Effect.fn("WindowsSandbox.problem")(function* (
  /** T3 home, where the preparation is, as the Claude driver and settings read it. */
  folder: string,
) {
  if ((yield* HostProcess.Platform) !== "win32")
    return new WindowsSandboxSetupError({ reason: "platform" }).message;
  return yield* readInstallation(folder).pipe(
    Effect.as(undefined),
    Effect.catch((error) => Effect.succeed(error.message)),
  );
});

export const resolveWindowsSandboxLaunch = Effect.fn("WindowsSandbox.resolveLaunch")(
  function* (input: {
    readonly provider: "codex" | "claude";
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly cwd?: string | null | undefined;
    readonly threadId: string;
    /** T3 home, where the preparation is. */
    readonly folder: string;
  }) {
    if ((yield* HostProcess.Platform) !== "win32") {
      return yield* new WindowsSandboxSetupError({ reason: "platform" });
    }
    if (!input.cwd) return yield* new WindowsSandboxSetupError({ reason: "workspace" });
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { configPath, installation } = yield* readInstallation(input.folder);
    const key = NodeCrypto.createHash("sha256")
      .update(`${input.provider}:${input.threadId}`)
      .digest("hex")
      .slice(0, 24);
    const control = path.join(installation.state, "t3", key);
    const stopPath = path.join(control, "stop");
    yield* fs.makeDirectory(control, { recursive: true }).pipe(
      Effect.andThen(fs.remove(stopPath, { force: true })),
      Effect.mapError((cause) => new WindowsSandboxSetupError({ reason: "installation", cause })),
    );
    return {
      command: installation.python,
      stopPath,
      args: [
        "-I",
        "-B",
        installation.bridge,
        "--config",
        configPath,
        "--provider",
        input.provider,
        "--workspace",
        input.cwd,
        "--thread",
        input.threadId,
        "--binary",
        input.command,
        "--",
        ...input.args,
      ],
    };
  },
);

/** The ports srt-win's network fence lets the sandbox reach on loopback: its install's default. */
export const SRT_WIN_PROXY_PORTS = Array.from({ length: 10 }, (_, index) => 60080 + index);

/** Windows starts no program from inside Electron's archive, only from its unpacked copy. */
export const unpackedPath = (file: string) => file.replace(/\.asar([\\/])/, ".asar.unpacked$1");

/**
 * The script an npm or pnpm cmd-shim starts with Node, relative to the shim's folder. Any other
 * script is not understood: cmd would parse its arguments again, so it is never run.
 */
export function npmNodeShimScript(text: string): string | undefined {
  return /^[^\n]*"(?:%_prog%|%~dp0\\node\.exe)" +"(?:%dp0%|%~dp0)\\([^"%\r\n]+\.[cm]?js)" +%\*\r?$/m.exec(
    text,
  )?.[1];
}

/**
 * Node's flags to run a script by the path it is given: finding its real path reads every
 * folder above it, and the sandbox account may not read one in the owner's profile.
 */
export const NODE_KEEPS_PATHS = ["--preserve-symlinks", "--preserve-symlinks-main"];

/** The T3 Code executable's command that runs the launcher, where it is a single executable. */
export const SRT_WIN_LAUNCH_COMMAND = "__srt-win-launch";

/**
 * Windows PowerShell's script that lets an account examine folders: `-File <this> <sid>
 * <folder>...`. icacls and .NET write a folder's permissions through a call that then rewrites
 * those of everything under it, minutes for a home's folders; this one writes the folder alone.
 */
export const SRT_WIN_EXAMINE = String.raw`param([string]$Sid, [Parameter(ValueFromRemainingArguments = $true)][string[]]$Folders)
# Lets one account examine folders (their attributes, never their contents), changing only each
# folder's own entry: the usual calls rewrite the permissions of everything underneath.
$ErrorActionPreference = 'Stop'
Add-Type -Namespace T3 -Name Acl -MemberDefinition '[DllImport("advapi32.dll", SetLastError = true, CharSet = CharSet.Unicode)] public static extern bool SetFileSecurityW(string path, uint information, byte[] descriptor);'
$account = New-Object System.Security.Principal.SecurityIdentifier $Sid
$rights = [System.Security.AccessControl.FileSystemRights]'ReadAttributes, Synchronize'
$rule = New-Object System.Security.AccessControl.FileSystemAccessRule($account, $rights, 'None', 'None', 'Allow')
foreach ($folder in $Folders) {
  $acl = ([System.IO.DirectoryInfo]$folder).GetAccessControl('Access')
  $held = $acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]) |
    Where-Object { $_.IdentityReference -eq $account -and -not $_.IsInherited -and $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band $rights) -eq $rights }
  if ($held) { continue }
  $acl.AddAccessRule($rule)
  $descriptor = New-Object System.Security.AccessControl.RawSecurityDescriptor($acl.GetSecurityDescriptorBinaryForm(), 0)
  # Without this request Windows drops the mark that the folder's other entries are inherited.
  $descriptor.SetFlags($descriptor.ControlFlags -bor [System.Security.AccessControl.ControlFlags]::DiscretionaryAclAutoInheritRequired)
  $bytes = New-Object byte[] $descriptor.BinaryLength
  $descriptor.GetBinaryForm($bytes, 0)
  if (-not [T3.Acl]::SetFileSecurityW($folder, 4, $bytes)) {
    throw $folder + ": " + (New-Object System.ComponentModel.Win32Exception([System.Runtime.InteropServices.Marshal]::GetLastWin32Error())).Message
  }
}
`;

/** icacls's entry that keeps an account from changing, replacing or deleting a folder and all in it. */
export const SRT_WIN_FOLDER_DENY = "(OI)(CI)(WD,AD,WEA,WA,DE,DC,WDAC,WO)";

const SDDL_RIGHTS: Readonly<Record<string, number>> = {
  FA: 0x1f01ff,
  GA: 0x1f01ff,
  DC: 0x2,
  LC: 0x4,
  RP: 0x10,
  DT: 0x40,
  CR: 0x100,
  SD: 0x10000,
  WD: 0x40000,
  WO: 0x80000,
};

/** The entries of an access list as icacls saves it, their rights as one number. */
const accessEntries = (list: string) =>
  [...list.matchAll(/\(([AD]);([A-Z]*);([^;()]*);;;([^;()]+)\)/gi)].map(
    ([, type = "", flags = "", held = "", sid = ""]) => ({
      type: type.toUpperCase(),
      flags: new Set(flags.toUpperCase().match(/../g)),
      rights: /^0x/i.test(held)
        ? Number(held)
        : (held.toUpperCase().match(/../g) ?? []).reduce(
            (sum: number, right) => sum | (SDDL_RIGHTS[right] ?? 0),
            0,
          ),
      sid: sid.toUpperCase(),
    }),
  );

/** Whether a folder inherits SRT_WIN_FOLDER_DENY for the account from a folder above it. */
export const inheritsFolderDeny = (list: string, account: string) =>
  accessEntries(list).some(
    ({ type, flags, rights, sid }) =>
      type === "D" &&
      flags.has("ID") &&
      sid === account.toUpperCase() &&
      (rights & 0xd0156) === 0xd0156,
  );

/** Whether a folder takes what the folders above it give the account: no denial, no list of its own. */
export const inheritsAccess = (list: string, account: string) =>
  /D:(?!\w*P)/.test(list) && !inheritsFolderDeny(list, account);

/** Whether these rights, as icacls names them, are all the folder's own entries deny the account. */
export const deniesOnly = (list: string, account: string, rights: string) => {
  const denied = accessEntries(list).filter(
    ({ type, flags, sid }) => type === "D" && !flags.has("ID") && sid === account.toUpperCase(),
  );
  const mask = (rights.includes("DE") ? 0x10000 : 0) | (rights.includes("DC") ? 0x40 : 0);
  return denied.length === 1 && denied[0]!.flags.size === 0 && denied[0]!.rights === mask;
};

/** The folders from each entry up to the thread's own folder, or to the writable one it is in. */
export const foldersHolding = (
  path: Path.Path,
  entries: ReadonlyArray<string>,
  cwd: string,
  writable: ReadonlyArray<string>,
) => {
  const own = new Set(entries);
  const within = (folder: string) =>
    [cwd, ...writable].some(
      (root) =>
        folder === root || folder.startsWith(root.endsWith(path.sep) ? root : root + path.sep),
    );
  const found = new Set<string>();
  for (const entry of entries) {
    let folder = path.dirname(entry);
    while (folder !== cwd && !own.has(folder) && within(folder)) {
      found.add(folder);
      folder = path.dirname(folder);
    }
  }
  return found;
};

/** Everyone, signed-in and interactive users, and Users: the sandbox account is each of them. */
const EVERY_USER = new Set(["WD", "AU", "IU", "BU"]);

/**
 * Whether a folder lets the account delete what is in it, whatever an entry's own denial says:
 * where every user has full control, as on some drives. True for a list that was not read.
 */
export const deletesChildren = (list: string, account: string) =>
  !list.includes("D:") ||
  accessEntries(list).some(
    ({ type, flags, rights, sid }) =>
      type === "A" &&
      !flags.has("IO") &&
      (EVERY_USER.has(sid) || sid === account.toUpperCase()) &&
      (rights & 0x10000040) !== 0,
  );

/**
 * Whether a folder lets the account read its attributes, by its own entry or every user's: what it
 * inherits goes with another thread's access.
 */
export const examines = (list: string, account: string) =>
  accessEntries(list).some(
    ({ type, flags, rights, sid }) =>
      type === "A" &&
      !flags.has("IO") &&
      (EVERY_USER.has(sid) || (sid === account.toUpperCase() && !flags.has("ID"))) &&
      (rights & 0x100080) === 0x100080,
  );

/** The variable that names a launch's stdin pipe and its key to the relay, outside the sandbox. */
export const SRT_WIN_STDIN = "T3CODE_SRT_WIN_STDIN";

/** A launch's stdin pipe and the key its bytes are enciphered with: `name:key:iv`. */
export const srtWinStdin = () =>
  [16, 32, 16].map((bytes) => NodeCrypto.randomBytes(bytes).toString("hex")).join(":");

/**
 * Both ends of a launch, as Node. srt-win gives its program no stdin, so the relay, outside the
 * sandbox, serves its own on a named pipe that the launcher, inside, gives the program. Every
 * Windows account reads another's pipe: the bytes are enciphered with a key only the spec holds.
 */
export const SRT_WIN_LAUNCHER = String.raw`"use strict";
const fs = require("node:fs");
const net = require("node:net");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const leaveWith = (child, what) => {
  child.on("error", (error) => {
    process.stderr.write("T3 Code's sandbox launcher could not start " + what + ": " + error.message + "\n");
    process.exit(127);
  });
  child.on("exit", (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
};
const stdinOf = (text) => {
  const [name, key, iv] = text.split(":");
  return { pipe: "\\\\.\\pipe\\t3code-" + name, cipher: ["aes-256-ctr", Buffer.from(key, "hex"), Buffer.from(iv, "hex")] };
};
// As Node runs a script: argv is [node, this file, ...], by position, as a link in its folder
// makes __filename differ from the path it was given.
if (process.argv[2] === "relay") {
  // [node, this file, "relay", srt-win, ...its arguments, ...appended]
  const { T3CODE_SRT_WIN_STDIN: stdin, ...env } = process.env;
  const { pipe, cipher } = stdinOf(stdin);
  const server = net.createServer((socket) => {
    server.close();
    socket.on("error", () => {});
    process.stdin.pipe(crypto.createCipheriv(...cipher)).pipe(socket);
  });
  server.on("error", (error) => {
    process.stderr.write("T3 Code's sandbox relay could not start: " + error.message + "\n");
    process.exit(127);
  });
  // srt-win takes the same ACL lock again at exec. The launcher consumes the
  // spec before spawning the provider, so a consumed launch must never replay.
  const spec = process.argv[process.argv.lastIndexOf(process.argv[1]) + 1];
  const start = () => {
    const child = spawn(process.argv[3], process.argv.slice(4), {
      env, stdio: ["ignore", "inherit", "pipe"], windowsHide: true,
    });
    let tail = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      if (server.listening) tail = (tail + chunk).slice(-4096);
      process.stderr.write(chunk);
    });
    child.on("error", (error) => {
      process.stderr.write("T3 Code's sandbox launcher could not start srt-win: " + error.message + "\n");
      process.exit(127);
    });
    child.on("close", (code) => {
      if (code === 1 && server.listening && tail.includes(".acl-init.lock not acquired within") &&
          fs.existsSync(spec)) return start();
      process.exit(code ?? 1);
    });
  };
  server.listen(pipe, start);
} else if (process.argv[2] === "hand-back") {
  // As the sandbox account: what it made private to itself inherits its folder's access again.
  const { spawnSync } = require("node:child_process");
  const icacls = (process.env.SystemRoot || "C:\\Windows") + "\\System32\\icacls.exe";
  for (const folder of process.argv.slice(3)) {
    spawnSync(icacls, [folder, "/reset", "/T", "/C", "/Q", "/L"], { stdio: "ignore", windowsHide: true });
  }
} else {
  const [specPath, ...appended] = process.argv.slice(2);
  let spec;
  try {
    spec = JSON.parse(fs.readFileSync(specPath, "utf8"));
  } finally {
    fs.rmSync(specPath, { force: true });
  }
  const replaced = new Set([...Object.keys(spec.env), "ELECTRON_RUN_AS_NODE"].map((name) => name.toUpperCase()));
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !replaced.has(name.toUpperCase())));
  const childEnv = { ...env, ...spec.env };
  // WindowsApps can resolve bash.exe to a Store alias instead of a shell.
  const key = Object.keys(childEnv).find(name => name.toUpperCase() === "PATH");
  if (process.platform === "win32" && key && process.env.ProgramFiles) {
    const path = require("node:path");
    const bin = path.join(process.env.ProgramFiles, "Git", "bin");
    if (fs.existsSync(path.join(bin, "bash.exe"))) {
      const dirs = childEnv[key].split(";");
      const alias = dirs.findIndex(dir => path.basename(dir).toLowerCase() === "windowsapps");
      const at = alias < 0 ? dirs.length : alias;
      if (!dirs.slice(0, at).some(dir => dir.toLowerCase() === bin.toLowerCase())) {
        dirs.splice(at, 0, bin);
        childEnv[key] = dirs.join(";");
      }
    }
  }
  const child = spawn(spec.argv[0], [...spec.argv.slice(1), ...appended], {
    env: childEnv,
    stdio: [spec.stdin === undefined ? "inherit" : "pipe", "inherit", "inherit"],
    windowsHide: true,
  });
  leaveWith(child, spec.argv[0]);
  if (spec.stdin !== undefined) {
    const { pipe, cipher } = stdinOf(spec.stdin);
    child.stdin.on("error", () => {});
    // Read as a file: the sandbox account may only read the owner's pipe, and Node's own
    // pipe client asks to write as well.
    fs.createReadStream(pipe)
      .on("error", () => child.stdin.end())
      .pipe(crypto.createDecipheriv(...cipher))
      .pipe(child.stdin);
  }
}
`;

/**
 * The command for one provider process, the spec its launcher reads, and the relay's own
 * variables. Variables (sign-ins and API keys among them) and the program's argv go in the
 * spec, a file in the thread's private state, never on a command line other processes can read.
 */
export function srtWinLaunch(input: {
  readonly wrapped: ReadonlyArray<string>;
  /** How T3 Code runs a Node script: its Node or Electron, or its own executable's command. */
  readonly node: ReadonlyArray<string>;
  readonly launcher: string;
  readonly spec: string;
  /** The launch's stdin pipe and key, as `srtWinStdin` makes them. */
  readonly stdin: string;
  readonly env: Readonly<Record<string, string>>;
  readonly argv: ReadonlyArray<string>;
}):
  | { readonly argv: Array<string>; readonly spec: string; readonly env: Record<string, string> }
  | string {
  const separator = input.wrapped.indexOf("--");
  if (separator < 0) return "srt-win's command has no program separator";
  const unfit = Object.entries(input.env).find(
    ([name, value]) => !/^[^=\0]+$/.test(name) || value.includes("\0"),
  );
  if (unfit !== undefined) return `the variable ${JSON.stringify(unfit[0])} cannot be passed`;
  if (input.argv.some((arg) => arg.includes("\0"))) return "an argument holds a NUL character";
  if (!/\.(exe|com)$/i.test(input.argv[0] ?? "")) {
    return "srt-win starts only a program, not a script";
  }
  const spec = JSON.stringify({ env: input.env, argv: input.argv, stdin: input.stdin });
  // CreateProcessW takes at most 32767 characters, and Windows an environment of 32767.
  if (spec.length > 30_000) return "its command line or variables are longer than Windows allows";
  return {
    argv: [
      ...input.node,
      input.launcher,
      "relay",
      ...input.wrapped.slice(0, separator),
      "--env",
      "ELECTRON_RUN_AS_NODE=1",
      "--",
      ...input.node,
      input.launcher,
      input.spec,
    ],
    spec,
    env: { ELECTRON_RUN_AS_NODE: "1", [SRT_WIN_STDIN]: input.stdin },
  };
}

/** The variables srt-win's launch sets for itself. */
export const SRT_WIN_VARIABLES = [
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "TEMP",
  "TMP",
  "HTTPS_PROXY",
  "HTTP_PROXY",
  "ALL_PROXY",
] as const;

/**
 * A launch's folders with the kept ones taken out: what lies in a kept folder is the account's
 * already, so srt-win neither grants nor revokes it; a thread's folder there is still handed
 * back to the owner afterwards, the kept folder itself is not.
 */
export function srtWinKept(
  separator: string,
  kept: ReadonlyArray<string>,
  folders: { readonly read: ReadonlyArray<string>; readonly writable: ReadonlyArray<string> },
) {
  const inKept = (entry: string) =>
    kept.some((folder) => entry === folder || entry.startsWith(`${folder}${separator}`));
  return {
    read: folders.read.filter((entry) => !inKept(entry)),
    write: folders.writable.filter((entry) => !inKept(entry)),
    returned: folders.writable.filter((entry) => !kept.includes(entry)),
  };
}

/**
 * The command that, as the sandbox account, hands the owner back what that account left in
 * these folders: a program can make what it writes private to its account (OpenCode's terminal
 * folders are), and the owner could then neither read nor delete it without an administrator.
 */
export function srtWinHandBack(input: {
  readonly wrapped: ReadonlyArray<string>;
  readonly node: ReadonlyArray<string>;
  readonly launcher: string;
  readonly folders: ReadonlyArray<string>;
}): Array<string> | undefined {
  const separator = input.wrapped.indexOf("--");
  if (separator < 0 || input.folders.length === 0) return undefined;
  return [
    ...input.wrapped.slice(0, separator),
    "--env",
    "ELECTRON_RUN_AS_NODE=1",
    "--",
    ...input.node,
    input.launcher,
    "hand-back",
    ...input.folders,
  ];
}

/**
 * What a Windows program reads instead of HOME and TMPDIR, inside the thread's private state,
 * and the proxy, under the launch's own id: srt-win starts it with the sandbox account's own
 * environment, which every thread shares.
 */
export function srtWinEnvironment(input: {
  readonly env: Readonly<Record<string, string>>;
  readonly home: string;
  readonly tmp: string;
  readonly appData: string;
  readonly localAppData: string;
  readonly proxy: string;
}): Record<string, string> {
  const set: Record<(typeof SRT_WIN_VARIABLES)[number], string> = {
    HOME: input.home,
    USERPROFILE: input.home,
    APPDATA: input.appData,
    LOCALAPPDATA: input.localAppData,
    TEMP: input.tmp,
    TMP: input.tmp,
    HTTPS_PROXY: input.proxy,
    HTTP_PROXY: input.proxy,
    ALL_PROXY: input.proxy,
  };
  return { ...input.env, ...set };
}
