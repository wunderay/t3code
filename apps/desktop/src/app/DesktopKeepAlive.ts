// oxlint-disable effecttsgo/node-builtin-import -- The watchdog is a Node child process that must outlive desktop main.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as HostProcess from "@t3tools/shared/HostProcess";

import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronProtocol from "../electron/ElectronProtocol.ts";
import { kept } from "../live/kept.ts";

// The watchdog passes this to the app it relaunches, so a launch that keeps dying backs off.
const ATTEMPT_ENV = "T3CODE_KEEP_ALIVE_ATTEMPT";

const { logInfo, logError } = makeComponentLogger("desktop-keep-alive");

class DesktopKeepAliveStartError extends Schema.TaggedError<DesktopKeepAliveStartError>()(
  "DesktopKeepAliveStartError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Could not start the keep-alive watchdog.";
  }
}

const state = kept("keep-alive", 1, () => ({
  enabled: false,
  watchdog: undefined as NodeChildProcess.ChildProcess | undefined,
}));

/** Whether closing the last window keeps the app (and its server) running. */
export const isEnabled = (): boolean => state.enabled;

export const watchdogPid = (): number | undefined => state.watchdog?.pid;

/** Stops the watchdog so this exit stays an exit: Quit, an update install, a relaunch, logoff. */
export const disarm = (): void => {
  const current = state.watchdog;
  state.watchdog = undefined;
  current?.kill();
};

/** Arguments that start this app again, without the app link that launched it (startup already acted on it). */
export const relaunchArguments = Effect.fn("desktop.keepAlive.relaunchArguments")(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const appLinkPrefix = `${ElectronProtocol.getDesktopScheme(environment.isDevelopment)}:`;
  const args = yield* HostProcess.Arguments;
  return args.slice(1).filter((arg) => !arg.toLowerCase().startsWith(appLinkPrefix));
});

const arm = Effect.fn("desktop.keepAlive.arm")(function* () {
  if (state.watchdog !== undefined) return;
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const hostEnvironment = yield* HostProcess.Environment;
  const execPath = yield* HostProcess.ExecutablePath;
  // An AppImage's execPath lives in a mount that goes away with this process.
  const command = Option.getOrElse(environment.appImagePath, () => execPath);
  const args = yield* relaunchArguments();
  const attempt = Number(hostEnvironment[ATTEMPT_ENV] ?? "0") || 0;
  // Only the watchdog needs it; agents and the backend inherit this process's environment.
  // oxlint-disable-next-line effecttsgo/process-env-in-effect -- Removes, never reads; children copy process.env.
  delete process.env[ATTEMPT_ENV];
  const child = yield* Effect.try({
    try: () =>
      NodeChildProcess.fork(
        // Main is bundled to dist-electron/main.cjs; the worker is a separate entry under it.
        NodePath.join(__dirname, "app", "DesktopKeepAliveWorker.cjs"),
        [String(process.pid), String(attempt), command, ...args],
        {
          execPath,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          execArgv: [],
          detached: true,
          stdio: ["ignore", "ignore", "ignore", "ipc"],
        },
      ),
    catch: (cause) => new DesktopKeepAliveStartError({ cause }),
  }).pipe(
    Effect.tapError((error) => logError(error.message, { error })),
    Effect.option,
  );
  if (Option.isNone(child)) return;
  const started = child.value;
  state.watchdog = started;
  started.once("exit", () => {
    if (state.watchdog === started) state.watchdog = undefined;
  });
  started.unref();
  started.channel?.unref();
  yield* logInfo("keep-alive watchdog started", { pid: started.pid ?? null, attempt });
});

/** Applies the keep-alive setting to this run; a change from Settings also updates the login item. */
export const configure = Effect.fn("desktop.keepAlive.configure")(function* (
  keepAlive: boolean,
  options: { readonly updateLoginItem: boolean } = { updateLoginItem: false },
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  state.enabled = keepAlive;
  if (options.updateLoginItem && environment.platform !== "linux" && !environment.isDevelopment) {
    yield* (yield* ElectronApp.ElectronApp).setOpenAtLogin(keepAlive);
  }
  if (!keepAlive) {
    disarm();
    return;
  }
  // Dev servers are restarted by their own scripts; a relaunched copy would fight them.
  if (environment.isDevelopment) return;
  yield* arm();
});
