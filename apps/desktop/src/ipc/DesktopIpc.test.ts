import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import { assert, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

vi.mock("electron", () => ({}));

import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopIpc from "./DesktopIpc.ts";

it.effect("answers only the main window's top frame", () =>
  Effect.gen(function* () {
    const mainFrame = {};
    const invoke = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    const sync = new Map<string, DesktopIpc.DesktopIpcSyncListener>();
    const ipc = yield* DesktopIpc.DesktopIpc.pipe(
      Effect.provide(
        DesktopIpc.layer({
          removeHandler: (channel) => void invoke.delete(channel),
          handle: (channel, listener) => void invoke.set(channel, listener),
          removeAllListeners: (channel) => void sync.delete(channel),
          on: (channel, listener) => void sync.set(channel, listener),
        }).pipe(
          Layer.provide(
            Layer.mock(ElectronWindow.ElectronWindow, {
              main: Effect.succeedSome({
                webContents: { id: 1, mainFrame },
              } as unknown as Electron.BrowserWindow),
            }),
          ),
        ),
      ),
    );
    yield* ipc.handle(
      DesktopIpc.makeIpcMethod({
        channel: "token",
        payload: Schema.Void,
        result: Schema.String,
        handler: () => Effect.succeed("secret"),
      }),
    );
    yield* ipc.handleSync({ channel: "token-sync", handler: () => Effect.succeed("secret") });

    const senders = {
      app: { sender: { id: 1 }, senderFrame: mainFrame },
      appSubframe: { sender: { id: 1 }, senderFrame: {} },
      previewGuest: { sender: { id: 2 }, senderFrame: {} },
    };
    const results: Record<string, unknown> = {};
    for (const [name, sender] of Object.entries(senders)) {
      const event = { ...sender, returnValue: "unset" as unknown };
      sync.get("token-sync")!(event);
      results[name] = [
        yield* Effect.promise(() =>
          Promise.resolve(invoke.get("token")!(sender, undefined)).catch(() => "rejected"),
        ),
        event.returnValue,
      ];
    }
    assert.deepEqual(results, {
      app: ["secret", "secret"],
      appSubframe: ["rejected", undefined],
      previewGuest: ["rejected", undefined],
    });
  }),
);

it.effect("answers with what was registered last, and with the one before once that is gone", () =>
  Effect.gen(function* () {
    const invoke = new Map<string, DesktopIpc.DesktopIpcHandleListener>();
    const sync = new Map<string, DesktopIpc.DesktopIpcSyncListener>();
    const layer = DesktopIpc.layerTest({
      removeHandler: (channel) => void invoke.delete(channel),
      handle: (channel, listener) => void invoke.set(channel, listener),
      removeAllListeners: (channel) => void sync.delete(channel),
      on: (channel, listener) => void sync.set(channel, listener),
    });
    const answers = Effect.promise(async () => {
      const event = { sender: { id: 1 }, returnValue: "gone" as unknown };
      sync.get("sync")?.(event);
      return [(await invoke.get("invoke")?.(event, undefined)) ?? "gone", event.returnValue];
    });
    const register = Effect.fnUntraced(function* (answer: string) {
      const scope = yield* Scope.make();
      const ipc = yield* DesktopIpc.DesktopIpc;
      const handler = () => Effect.succeed(answer);
      yield* ipc.handle({ channel: "invoke", handler }).pipe(Scope.provide(scope));
      yield* ipc.handleSync({ channel: "sync", handler }).pipe(Scope.provide(scope));
      return Scope.close(scope, Exit.void);
    });
    yield* Effect.gen(function* () {
      const closeInstalled = yield* register("installed");
      const closeFirst = yield* register("first");
      const closeSecond = yield* register("second");
      assert.deepEqual(yield* answers, ["second", "second"]);
      yield* closeFirst;
      assert.deepEqual(yield* answers, ["second", "second"]);
      yield* closeSecond;
      assert.deepEqual(yield* answers, ["installed", "installed"]);
      yield* closeInstalled;
      assert.deepEqual(yield* answers, ["gone", "gone"]);
    }).pipe(Effect.provide(layer));
  }),
);
