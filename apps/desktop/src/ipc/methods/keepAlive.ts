import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopKeepAlive from "../../app/DesktopKeepAlive.ts";
import * as DesktopAppSettings from "../../settings/DesktopAppSettings.ts";
import * as IpcChannels from "../channels.ts";
import { makeIpcMethod, makeSyncIpcMethod } from "../DesktopIpc.ts";

export const getKeepAlive = makeSyncIpcMethod({
  channel: IpcChannels.GET_KEEP_ALIVE_CHANNEL,
  result: Schema.Boolean,
  handler: Effect.fn("desktop.ipc.keepAlive.get")(function* () {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    return (yield* appSettings.get).keepAlive;
  }),
});

export const setKeepAlive = makeIpcMethod({
  channel: IpcChannels.SET_KEEP_ALIVE_CHANNEL,
  payload: Schema.Boolean,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.keepAlive.set")(function* (enabled) {
    const appSettings = yield* DesktopAppSettings.DesktopAppSettings;
    const change = yield* appSettings.setKeepAlive(enabled);
    if (change.changed) {
      yield* DesktopKeepAlive.configure(enabled, { updateLoginItem: true });
    }
  }),
});
