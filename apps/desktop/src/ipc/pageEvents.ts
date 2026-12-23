import * as Effect from "effect/Effect";

import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as LoopbackTunnel from "../preview/LoopbackTunnel.ts";
import * as PreviewManager from "../preview/Manager.ts";
import * as IpcChannels from "./channels.ts";
import { installNotificationBadge } from "./methods/notificationBadge.ts";

const installPreviewEventForwarding = Effect.fn("desktop.ipc.preview.installEventForwarding")(
  function* () {
    const electronWindow = yield* ElectronWindow.ElectronWindow;
    const manager = yield* PreviewManager.PreviewManager;
    yield* manager.subscribeStateChanges((tabId, state) =>
      electronWindow.sendAll(IpcChannels.PREVIEW_STATE_CHANGE_CHANNEL, tabId, state),
    );
    yield* manager.subscribeRecordingInputs((event) =>
      electronWindow.sendAll(IpcChannels.PREVIEW_RECORDING_INPUT_CHANNEL, event),
    );
    yield* manager.subscribePointerEvents((event) =>
      electronWindow.sendAll(IpcChannels.PREVIEW_POINTER_EVENT_CHANNEL, event),
    );
    yield* manager.subscribeOpenLinks((event) =>
      electronWindow.sendAll(IpcChannels.PREVIEW_OPEN_LINK_CHANNEL, event),
    );
    yield* manager.subscribeFindResults((event) =>
      electronWindow.sendAll(IpcChannels.PREVIEW_FIND_RESULT_CHANNEL, event),
    );
    const tunnel = yield* LoopbackTunnel.LoopbackTunnel;
    yield* tunnel.subscribeForwards((forwards) =>
      electronWindow.sendAll(IpcChannels.PORT_FORWARD_CHANGE_CHANNEL, forwards),
    );
  },
);

/** Tells the pages what happens. Twice would tell them twice, so a live build does not bring these. */
export const installPageEvents = Effect.fn("desktop.ipc.installPageEvents")(function* () {
  yield* installNotificationBadge();
  yield* installPreviewEventForwarding();
});
