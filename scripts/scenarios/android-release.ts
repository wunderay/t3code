#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Net from "@t3tools/shared/Net";
import * as Console from "effect/Console";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";

import { APP_DIR } from "../e2e.config.ts";
import { run, ScenarioError } from "./shell.ts";
import { prepareHome, SCENARIO_MACHINE_ENV, start } from "./start-app.ts";
import { rpcClient } from "./t3.ts";

const app = "com.t3tools.t3code.fork";
const failure = (message: string) => new ScenarioError({ message });

const fixture = Effect.fn("android.fixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const host = yield* HostProcess.Environment;
  const home = yield* fs.makeTempDirectoryScoped({ prefix: "t3-android-" });
  const lab = path.join(home, "Fixtures");
  const project = path.join(lab, "Remote lab");
  const folder = path.join(lab, "Docs and Tests");
  yield* prepareHome(home);
  yield* fs.makeDirectory(folder, { recursive: true });
  yield* fs.makeDirectory(path.join(project, "Other folder"), { recursive: true });
  const port = yield* (yield* Net.NetService).reserveLoopbackPort();
  const ready = yield* Deferred.make<string>();
  yield* start({
    command: yield* HostProcess.ExecutablePath,
    cwd: APP_DIR,
    args: [
      "apps/server/src/bin.ts",
      "serve",
      "--host",
      "127.0.0.1",
      "--port",
      String(port),
      "--base-dir",
      home,
      "--no-browser",
    ],
    env: {
      ...SCENARIO_MACHINE_ENV,
      PATH: host.PATH,
      SystemRoot: host.SystemRoot,
      HOME: home,
      USERPROFILE: home,
      TMPDIR: home,
      TMP: home,
      TEMP: home,
      T3CODE_HOME: home,
      T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD: "0",
      T3CODE_DISABLE_OPTIONAL_EGRESS: "1",
    },
    onLine: (line) => {
      const code = /Pairing URL: .*#token=([a-zA-Z0-9_-]+)/.exec(line)?.[1];
      return code ? Deferred.succeed(ready, code).pipe(Effect.asVoid) : Effect.void;
    },
  });
  const code = yield* Deferred.await(ready).pipe(Effect.timeout("90 seconds"));
  const client = yield* rpcClient(home, `http://127.0.0.1:${port}`);
  yield* client["server.updateSettings"]({
    patch: {
      addProjectBaseDirectory: project,
      threadIsolation: true,
    },
  });
  const { id: projectId } = yield* client["projects.mutate"]({
    type: "project.create",
    commandId: CommandId.make("android-project"),
    projectId: ProjectId.make("android-project"),
    title: "Remote lab",
    workspaceRoot: project,
  });
  const create = (title: string) =>
    client["orchestration.dispatchCommand"]({
      type: "thread.create",
      commandId: CommandId.make(title),
      threadId: ThreadId.make(title),
      projectId,
      title,
      createdBy: "user",
      creationSource: "web",
      modelSelection: { instanceId: ProviderInstanceId.make("devReplay"), model: "showcase" },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
  yield* create("Phone test");
  const verify = Effect.fn("android.verify")(function* (
    grant: "unchanged" | "read" | "write" | "none",
  ) {
    const { settings } = yield* client["server.getConfig"]({});
    if (grant === "unchanged") {
      if (Object.keys(settings.threadIsolationOverrides).length)
        return yield* failure("Browsing or canceling granted folder access");
      return;
    }
    const own = settings.threadIsolationOverrides[ThreadId.make("Phone test")];
    const readable = own?.readableFolders ?? [];
    const writable = own?.writableFolders ?? [];
    if (
      Object.keys(settings.threadIsolationOverrides).length !== 1 ||
      readable.length !== Number(grant === "read") ||
      writable.length !== Number(grant === "write") ||
      [...readable, ...writable].some((item) => item !== folder)
    ) {
      return yield* failure(`Unexpected sandbox policy after ${grant}`);
    }
  });
  const verifyOptOut = Effect.fn("android.verifyOptOut")(function* (expected: boolean) {
    const settings = yield* client["server.getSettings"]({}).pipe(
      Effect.repeat({
        until: (current) =>
          (current.threadIsolationOverrides[ThreadId.make("After reconnect")]?.disabled ===
            true) ===
          expected,
        schedule: Schedule.spaced("200 millis"),
      }),
      Effect.timeout("15 seconds"),
    );
    if (
      !settings.threadIsolation ||
      settings.threadIsolationOverrides[ThreadId.make("Phone test")]?.disabled
    )
      return yield* failure("Sandbox choice changed a different thread or the host default");
  });
  return { port, code, create, verify, verifyOptOut, folder };
});

// Read only this package's accessibility nodes. Never emit a screen dump or pairing credential.
function nodes(xml: string) {
  return [...xml.matchAll(/<node\s[^>]+>/g)].flatMap(([node]) => {
    const attr = (key: string) => new RegExp(` ${key}="([^"]*)"`).exec(node)?.[1] ?? "";
    if (attr("package") !== app) return [];
    const match = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attr("bounds"));
    if (!match) return [];
    const x = String(Math.floor((Number(match[1]) + Number(match[3])) / 2));
    const y = String(Math.floor((Number(match[2]) + Number(match[4])) / 2));
    return [
      {
        x,
        y,
        label: attr("content-desc") || attr("text"),
        text: attr("text"),
        enabled: attr("enabled") === "true",
        input: attr("class") === "android.widget.EditText",
      },
    ];
  });
}
type Screen = ReturnType<typeof nodes>;
type Target = Screen[number];
const find = (label: string) => (screen: Screen) =>
  screen.find((n) => n.label === label && n.enabled);
const last = (label: string) => (screen: Screen) =>
  screen.findLast((n) => n.label === label && n.enabled);

export const androidRelease = Effect.fn("android.release")(function* ({
  serial,
  apk,
  before,
  upgrade,
  screenshots,
}: {
  serial: string;
  apk: string;
  before: Option.Option<string>;
  upgrade: boolean;
  screenshots: Option.Option<string>;
}) {
  if (upgrade && Option.isNone(before)) return yield* failure("--upgrade requires --before-apk");
  if (!/^emulator-\d+$/.test(serial)) return yield* failure("Specify an Android emulator serial");
  const adb = (...args: string[]) =>
    run("adb", ["-s", serial, ...args]).pipe(
      Effect.timeout(args[0] === "install" ? "180 seconds" : "60 seconds"),
      Effect.map(({ stdout }) => stdout.trim()),
      Effect.mapError(() => failure(`adb ${args.slice(0, 3).join(" ")} failed`)),
    );
  const avd = yield* adb("emu", "avd", "name");
  const api = yield* adb("shell", "getprop", "ro.build.version.sdk");
  if (
    !/^\d+$/.test(api) ||
    avd.split(/[\r\n]/)[0]?.replace(/\.0$/, "") !== "T3_S23_" + api ||
    (yield* adb("shell", "getprop", "ro.kernel.qemu")) !== "1"
  )
    return yield* failure("Use a disposable T3_S23_<api> emulator");
  if (
    (yield* adb("shell", "pm", "list", "packages", app)).split(/[\r\n]+/).includes("package:" + app)
  )
    return yield* failure("Start with a clean emulator. The app is already installed.");
  if ((yield* adb("shell", "getprop", "sys.boot_completed")) !== "1")
    return yield* failure("Emulator has not booted");
  yield* adb("shell", "input", "keyevent", "KEYCODE_WAKEUP");
  yield* adb("shell", "wm", "dismiss-keyguard");
  const size = (yield* adb("shell", "wm", "size")).split(": ").at(-1);
  const density = (yield* adb("shell", "wm", "density")).split(": ").at(-1);
  const env = yield* HostProcess.Environment;
  if (size !== (env.SIZE ?? "1440x3088") || density !== (env.DENSITY ?? "600"))
    return yield* failure("Emulator size or density differs from the selected profile");
  yield* Console.log(`Android API ${api}, ${size} at ${density} dpi`);
  for (const scale of [
    "window_animation_scale",
    "transition_animation_scale",
    "animator_duration_scale",
  ]) {
    yield* adb("shell", "settings", "put", "global", scale, "0");
  }
  const input = (...args: string[]) => adb("shell", "input", ...args);
  const checkWindow = Effect.fn("android.checkWindow")(function* () {
    const focus = (yield* adb("shell", "dumpsys", "window"))
      .split("\n")
      .find((line) => line.includes("mCurrentFocus="));
    if (focus?.includes("Application Not Responding") || focus?.includes("Application Error")) {
      return yield* failure(
        focus.includes(app)
          ? "T3 Code crashed or stopped responding"
          : "Android system dialog blocked the test. Restart the disposable emulator.",
      );
    }
  });
  yield* checkWindow();
  const launch = Effect.fn("android.launch")(function* () {
    const started = yield* adb(
      "shell",
      "am",
      "start",
      "-W",
      "-n",
      `${app}/com.t3tools.t3code.MainActivity`,
    );
    if (!started.includes("Status: ok"))
      return yield* failure("Android did not start the launcher activity");
    yield* checkWindow();
  });
  const wait = Effect.fn("android.wait")(function* (
    name: string,
    select: (screen: Screen) => Target | undefined,
  ) {
    return yield* adb("exec-out", "uiautomator", "dump", "/dev/tty").pipe(
      Effect.map(nodes),
      Effect.repeat({ until: (screen) => select(screen) !== undefined }),
      Effect.timeout("60 seconds"),
      Effect.mapError(() => failure(`Could not reach ${name}`)),
      Effect.tapError(() => checkWindow()),
    );
  });
  const tap = Effect.fn("android.tap")(function* (
    label: string,
    select = find(label),
    hold = false,
  ) {
    const target = select(yield* wait(label, select));
    if (!target) return yield* failure(`Missing ${label}`);
    const { x, y } = target;
    // The app times a hold in JavaScript, late on a busy phone: 700 ms opened the thread instead.
    yield* hold ? input("swipe", x, y, x, y, "2000") : input("tap", x, y);
  });
  // On a busy phone the keyboard can garble what adb types, so read it back and type it again.
  const type = Effect.fn("android.type")(
    function* (field: "Address" | "Code", text: string) {
      const select = (screen: Screen) => screen.filter((n) => n.input)[field === "Code" ? 1 : 0];
      yield* tap(field, select);
      yield* input("keyevent", "KEYCODE_MOVE_END");
      yield* input("keyevent", ...Array.from({ length: 2 * text.length }, () => "KEYCODE_DEL"));
      yield* input("text", text);
      yield* wait(`typed ${field}`, (screen) => {
        const target = select(screen);
        return target?.text === text ? target : undefined;
      });
    },
    Effect.retry({ times: 2 }),
  );
  const exercise = Effect.fn("android.exercise")(function* (
    file: string,
    version: "before" | "candidate",
  ) {
    yield* Console.log("Preparing isolated server for " + version);
    const server = yield* fixture();
    const endpoint = `tcp:${server.port}`;
    const connect = () => adb("reverse", "--no-rebind", endpoint, endpoint);
    const disconnect = () => adb("reverse", "--remove", endpoint);
    yield* Effect.acquireRelease(adb("install", "-g", file), () =>
      adb("uninstall", app).pipe(Effect.orDie),
    );
    yield* Effect.acquireRelease(connect(), () => disconnect().pipe(Effect.ignore));
    yield* launch();
    yield* Console.log("Pairing from the signed-out screen");
    yield* tap("Add environment");
    yield* wait("empty pairing form", (screen) => screen.filter((n) => n.input)[1]);
    if (version === "candidate") {
      yield* wait("Tailscale handoff", (screen) =>
        screen.find((n) => n.label.includes("Open Tailscale")),
      );
    }
    if (Option.isSome(screenshots)) {
      // Capture only the empty form, before entering even a disposable credential.
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      yield* fs.makeDirectory(screenshots.value, { recursive: true });
      const destination = path.join(screenshots.value, version + "-pairing.png");
      const remote = "/data/local/tmp/t3-release-form.png";
      yield* adb("shell", "screencap", "-p", remote);
      yield* adb("pull", remote, destination).pipe(
        Effect.ensuring(adb("shell", "rm", "-f", remote).pipe(Effect.ignore)),
      );
    }
    yield* type("Address", `http://127.0.0.1:${server.port}`);
    if (version === "candidate") {
      yield* tap("Code", (screen: Screen) => screen.filter((n) => n.input)[1]);
      yield* input("text", "tskey-");
      yield* wait("device key blocked", (screen) =>
        screen.find((n) => !n.enabled && n.label === "Add environment"),
      );
    }
    yield* type("Code", server.code);
    yield* tap("Add environment", last("Add environment"));
    const startScreen = yield* wait(
      "paired environment",
      (screen) => find("Environments, 1")(screen) ?? find("T3 Code, Threads")(screen),
    );
    if (find("Environments, 1")(startScreen)) yield* tap("Chats", last("Chats"));
    yield* wait("live thread", find("Phone test"));
    yield* Console.log("Restoring a saved connection across an offline restart");
    yield* adb("shell", "am", "force-stop", app);
    yield* disconnect();
    yield* launch();
    yield* server.create("After reconnect");
    yield* connect();
    yield* wait("new thread after reconnect", find("After reconnect"));
    if (version === "before") {
      if (upgrade) {
        yield* Console.log("Checking that an in-place update preserves the pairing");
        const versionCode = () =>
          adb("shell", "dumpsys", "package", app).pipe(
            Effect.map((info) => Number(/\bversionCode=(\d+)/.exec(info)?.[1])),
          );
        const previous = yield* versionCode();
        yield* adb("shell", "am", "force-stop", app);
        yield* adb("install", "-r", apk);
        if (!((yield* versionCode()) > previous))
          return yield* failure("APK version did not increase");
        yield* server.create("After upgrade");
        yield* launch();
        yield* wait("live thread after upgrade without pairing", find("After upgrade"));
        yield* Console.log("Saved pairing survived the update");
      }
      return;
    }
    yield* Console.log("Checking explicit browse, read, write and revoke");
    yield* tap("Phone test", find("Phone test"), true);
    const menu = yield* wait(
      "thread menu",
      (screen) => find("Sandbox folders")(screen) ?? find("More")(screen),
    );
    if (!find("Sandbox folders")(menu)) yield* tap("More");
    yield* tap("Sandbox folders");
    const initial = yield* wait("folder picker", find("Browse folders"));
    if (initial.some((n) => n.label.includes("Other folder")))
      return yield* failure("Folders shown before consent");
    yield* tap("Browse folders");
    yield* wait("project contents", find("Other folder"));
    yield* tap("Up one folder");
    yield* tap("Docs and Tests");
    yield* wait("selected folder", (screen) =>
      screen.find((n) => n.label.replace(/[\\/]+$/, "") === server.folder),
    );
    yield* tap("Read only");
    yield* tap("Cancel");
    yield* wait("picker after cancellation", (screen) =>
      find("Cancel")(screen) ? undefined : find("Close")(screen),
    );
    yield* server.verify("unchanged");
    for (const [label, grant] of [
      ["Read only", "read"],
      ["Read and write", "write"],
      ["Remove", "none"],
    ] as const) {
      yield* tap(label);
      yield* tap(label, (screen: Screen) =>
        find("Cancel")(screen) ? last(label)(screen) : undefined,
      );
      yield* wait("saved policy", find("Saved for the next session."));
      yield* server.verify(grant);
    }
    yield* Console.log("Checking the sandbox choice on an empty thread before its first message");
    yield* input("keyevent", "KEYCODE_BACK");
    yield* tap("After reconnect");
    const sandboxButton = (label: string) => (screen: Screen) =>
      screen.find((n) => n.enabled && (n.label === label || n.label.startsWith(label + ",")));
    yield* tap("Sandbox", sandboxButton("Sandbox"));
    // Android can expose enabled label text inside a disabled option.
    yield* tap("enabled No sandbox option", (screen: Screen) => {
      const option = screen.find((n) => n.label === "No sandbox");
      return option?.enabled ? option : undefined;
    });
    yield* server.verifyOptOut(true);
    yield* input("keyevent", "KEYCODE_BACK");
    yield* tap("No sandbox", sandboxButton("No sandbox"));
    yield* tap("Use settings defaults");
    yield* server.verifyOptOut(false);
    yield* input("keyevent", "KEYCODE_BACK");
    yield* wait("restored sandbox mode", sandboxButton("Sandbox"));
    yield* server.verify("none");
  }, Effect.scoped);
  if (Option.isSome(before)) yield* exercise(before.value, "before");
  yield* exercise(apk, "candidate");
  yield* Console.log("Android release scenario passed");
}, Effect.scoped);

if (import.meta.main) {
  Command.make(
    "android-release",
    {
      serial: Argument.String("serial"),
      apk: Argument.String("apk"),
      before: Flag.String("before-apk").pipe(Flag.optional),
      upgrade: Flag.Boolean("upgrade").pipe(Flag.withDefault(false)),
      screenshots: Flag.String("screenshots").pipe(Flag.optional),
    },
    androidRelease,
  ).pipe(
    Command.run({ version: "1" }),
    Effect.provide([NodeServices.layer, Net.layer]),
    NodeRuntime.runMain,
  );
}
