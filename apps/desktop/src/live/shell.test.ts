import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as BrowserSession from "../preview/BrowserSession.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopCustomFrontend from "../app/DesktopCustomFrontend.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopManagedPolicy from "../app/DesktopManagedPolicy.ts";
import * as DesktopUpdates from "../updates/DesktopUpdates.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "../ipc/DesktopIpc.ts";
import { install, type Services } from "./shell.ts";

const layerEnvironment = DesktopEnvironment.layer({
  dirname: "/app/dist-electron",
  homeDirectory: "/home/alice",
  platform: "linux",
  processArch: "x64",
  appVersion: "1.2.3",
  appPath: "/app",
  isPackaged: false,
  resourcesPath: "/app/resources",
  runningUnderArm64Translation: false,
}).pipe(Layer.provideMerge(Layer.merge(NodeServices.layer, DesktopConfig.layerTest({}))));

/** A running app whose services are empty: enough to install handlers, not to use them. */
const runningApp = Effect.fnUntraced(function* (ipcMain: DesktopIpc.DesktopIpcMain) {
  let running = Context.add(
    yield* Effect.context<NodeServices.NodeServices | DesktopEnvironment.DesktopEnvironment>(),
    DesktopIpc.DesktopIpc,
    DesktopIpc.make(ipcMain, () => Effect.succeed(true)),
  ) as Context.Context<Services>;
  for (const service of [
    BrowserSession.BrowserSession,
    DesktopAppSettings.DesktopAppSettings,
    DesktopCustomFrontend.DesktopCustomFrontend,
    DesktopManagedPolicy.DesktopManagedPolicy,
    DesktopUpdates.DesktopUpdates,
    DesktopWindow.DesktopWindow,
    DesktopWslEnvironment.DesktopWslEnvironment,
    ElectronApp.ElectronApp,
    ElectronWindow.ElectronWindow,
  ] as ReadonlyArray<Context.Key<any, any>>) {
    running = Context.add(running, service, { onChange: () => Effect.void });
  }
  return running;
});

it.effect("takes its handlers back when it fails half way", () =>
  Effect.gen(function* () {
    const answering = new Set<string>();
    let installed = 0;
    const running = yield* runningApp({
      handle: (channel) => {
        if (++installed === 5) throw new Error("The channel is taken.");
        answering.add(channel);
      },
      on: (channel) => void answering.add(channel),
      removeHandler: (channel) => void answering.delete(channel),
      removeAllListeners: (channel) => void answering.delete(channel),
    });
    const problem = yield* Effect.promise(() => install(running).then(String, String));
    assert.include(problem, "Failed to register");
    assert.strictEqual(installed, 5);
    assert.deepStrictEqual([...answering], []);
  }).pipe(Effect.provide(layerEnvironment)),
);
