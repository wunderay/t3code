/** The desktop app's part of a live build: liveShell.ts loads this as `shell.cjs`. */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";

import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronMenu from "../electron/ElectronMenu.ts";
import * as ElectronShell from "../electron/ElectronShell.ts";
import {
  DesktopApplicationMenu,
  installDesktopIpcHandlers,
  layerAppleSpeech,
  layerApplicationMenu,
  layerBrowserImport,
  layerCliCommand,
} from "./parts.ts";

// Its own instances, for its handlers and menu. They hold nothing the running app's could miss.
const layerOwn = Layer.mergeAll(
  layerApplicationMenu,
  layerCliCommand,
  layerAppleSpeech,
  layerBrowserImport,
).pipe(
  Layer.provideMerge(Layer.mergeAll(ElectronDialog.layer, ElectronMenu.layer, ElectronShell.layer)),
);

const start = Effect.gen(function* () {
  const own = yield* Layer.build(layerOwn);
  yield* Effect.gen(function* () {
    yield* installDesktopIpcHandlers();
    yield* (yield* DesktopApplicationMenu.DesktopApplicationMenu).configure;
  }).pipe(Effect.provideContext(own));
});

/** What the running app provides: everything else its main process consists of. */
export type Services = Exclude<Effect.Services<typeof start>, Scope.Scope>;

const startInScope = Effect.fn("desktop.live.startShell")(function* (scope: Scope.Closeable) {
  yield* start.pipe(
    Scope.provide(scope),
    Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
  );
});

/** Puts this build's handlers and menu before the running ones. The answer takes them away again. */
export const install = async (running: Context.Context<Services>) => {
  const scope = Scope.makeUnsafe();
  await Effect.runPromise(startInScope(scope).pipe(Effect.provideContext(running)));
  return () => Effect.runPromise(Scope.close(scope, Exit.void));
};
