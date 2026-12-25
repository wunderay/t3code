import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { windowsPowerShellPath } from "@t3tools/shared/windowsSystem";

import * as ServerConfig from "../config.ts";
import * as Settings from "../serverSettings.ts";
import * as Generation from "../hot/Generation.ts";

/**
 * Agent CLIs start shells and tools without `windowsHide`, so each opens a console window. Node
 * loads this via `NODE_OPTIONS`, Bun (compiled binaries too) via `BUN_OPTIONS`. Every async launch
 * ends in `ChildProcess.prototype.spawn`, which no longer sees an explicit `windowsHide: false`:
 * the exported launchers note that opt-out for the synchronous call beneath them.
 */
export const HIDE_WINDOWS_PRELOAD = `"use strict";
if (process.platform === "win32") {
  const childProcess = require("node:child_process");
  const optsOut = (args) =>
    args.some((arg, index) => index > 0 && arg && typeof arg === "object" && arg.windowsHide === false);
  const replace = (target, name, make) => {
    const original = target[name];
    if (typeof original !== "function" || original.t3HidesWindows) return;
    const hidden = make(original);
    for (const key of Object.getOwnPropertySymbols(original)) hidden[key] = original[key];
    hidden.t3HidesWindows = true;
    target[name] = hidden;
  };
  let shown = false;
  const prototype = childProcess.ChildProcess && childProcess.ChildProcess.prototype;
  if (prototype) {
    replace(prototype, "spawn", (spawn) => function (options) {
      if (!shown && options && typeof options === "object") options.windowsHide = true;
      return Reflect.apply(spawn, this, arguments);
    });
  }
  for (const name of ["spawn", "exec", "execFile", "fork"]) {
    replace(childProcess, name, (original) => function (...args) {
      if (!optsOut(args)) return Reflect.apply(original, this, args);
      shown = true;
      try {
        return Reflect.apply(original, this, args);
      } finally {
        shown = false;
      }
    });
  }
  for (const name of ["spawnSync", "execSync", "execFileSync"]) {
    replace(childProcess, name, (original) => function (...args) {
      const index =
        name !== "execSync" && (Array.isArray(args[1]) || (args[1] == null && args.length > 2)) ? 2 : 1;
      const options = args[index] && typeof args[index] === "object" ? args[index] : {};
      args[index] = { ...options, windowsHide: options.windowsHide !== false };
      return Reflect.apply(original, this, args);
    });
  }
  const nodeModule = require("node:module");
  if (typeof nodeModule.syncBuiltinESMExports === "function") nodeModule.syncBuiltinESMExports();
  if (typeof Bun !== "undefined") {
    const hide = (options) => ({ ...options, windowsHide: !options || options.windowsHide !== false });
    for (const name of ["spawn", "spawnSync"]) {
      replace(Bun, name, (original) => function (command, options) {
        return Array.isArray(command)
          ? original.call(this, command, hide(options))
          : original.call(this, hide(command));
      });
    }
  }
}
`;

export interface RuntimeOptions {
  readonly NODE_OPTIONS: string | undefined;
  readonly BUN_OPTIONS: string | undefined;
}

const join = (base: string | undefined, flag: string) => (base ? `${base} ${flag}` : flag);

/** The runtime options agents inherit: the server's own, plus the preload when on. */
export function agentRuntimeOptions(
  base: RuntimeOptions,
  preloadPath: string,
  on: boolean,
): RuntimeOptions {
  if (!on) return base;
  // Forward slashes: NODE_OPTIONS reads a backslash in quotes as an escape.
  const path = preloadPath.replaceAll("\\", "/");
  return {
    NODE_OPTIONS: join(base.NODE_OPTIONS, `--require "${path}"`),
    // Bun reads quotes as part of the path, and a preload it cannot find stops the agent.
    BUN_OPTIONS: /\s/.test(path) ? base.BUN_OPTIONS : join(base.BUN_OPTIONS, `--preload ${path}`),
  };
}

const server = Generation.keptByModules("server runtime options", 1, () => ({
  runtimeOptions: undefined as RuntimeOptions | undefined,
}));

/** A user's terminal gets the server's own runtime options back, without the agents' preload. */
export function withoutAgentPreload(env: NodeJS.ProcessEnv): void {
  if (server.runtimeOptions === undefined) return;
  for (const [name, value] of Object.entries(server.runtimeOptions)) {
    if (value === undefined) delete env[name];
    else env[name] = value;
  }
}

/** A short name is usable only from a lookup that succeeded and printed one path without a space. */
function usableShortPath(original: string, output: string, exitCode: number): string {
  const path = output.trim();
  return exitCode === 0 && path.length > 0 && !/\s/.test(path) ? path : original;
}

// The 8.3 name has no space, so Bun can load it from a profile such as `C:\Users\Ada Lovelace`.
export const shortPath = Effect.fn("HiddenAgentWindows.shortPath")(function* (path: string) {
  const environment = yield* HostProcess.Environment;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const child = yield* spawner.spawn(
        ChildProcess.make(
          windowsPowerShellPath(environment),
          [
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "(New-Object -ComObject Scripting.FileSystemObject).GetFile($env:T3CODE_PRELOAD).ShortPath",
          ],
          { env: { ...environment, T3CODE_PRELOAD: path }, extendEnv: false },
        ),
      );
      const [output, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
        { concurrency: 2 },
      );
      return usableShortPath(path, output, Number(exitCode));
    }),
  ).pipe(Effect.orElseSucceed(() => path));
});

/**
 * Drivers copy the server's environment when they are built, so the setting is applied while
 * settings load, before any driver, and changes take effect after a restart.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    if ((yield* HostProcess.Platform) !== "win32") return;
    const environment = yield* HostProcess.Environment;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const config = yield* ServerConfig.ServerConfig;
    const settings = yield* Settings.ServerSettingsService;

    const on = yield* settings.getSettings.pipe(
      Effect.map((value) => value.hideAgentConsoleWindows),
      Effect.orElseSucceed(() => true),
    );
    if (!on) return;
    const preloadPath = path.join(config.stateDir, "hide-agent-windows.cjs");
    const written = yield* fileSystem.writeFileString(preloadPath, HIDE_WINDOWS_PRELOAD).pipe(
      Effect.as(true),
      Effect.catchCause((cause) =>
        Effect.logWarning("could not write the hide-windows preload", { cause }).pipe(
          Effect.as(false),
        ),
      ),
    );
    if (!written) return;
    const loadable = /\s/.test(preloadPath) ? yield* shortPath(preloadPath) : preloadPath;
    if (/\s/.test(loadable)) {
      yield* Effect.logWarning("Bun agents keep their console windows: the state path has a space");
    }

    const base: RuntimeOptions = {
      NODE_OPTIONS: environment.NODE_OPTIONS,
      BUN_OPTIONS: environment.BUN_OPTIONS,
    };
    server.runtimeOptions = base;
    for (const [name, value] of Object.entries(agentRuntimeOptions(base, loadable, true))) {
      if (value === undefined) delete environment[name];
      else environment[name] = value;
    }
  }),
).pipe(Generation.hostLayer("hidden-agent-windows", 1));
