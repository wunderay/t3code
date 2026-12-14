import { ipcRenderer } from "electron";
import * as IpcChannels from "./ipc/channels.ts";
ipcRenderer.on("t3:check-restart", () => {
  void (async () => {
    const state = await ipcRenderer.invoke(IpcChannels.UPDATE_GET_STATE_CHANNEL);
    const version =
      state.enabled && state.status === "downloaded" && !state.errorContext
        ? state.downloadedVersion
        : undefined;
    const ready = await ipcRenderer.invoke("t3:idle-update", version);
    if (ready && version && !document.hasFocus()) {
      await ipcRenderer.invoke(IpcChannels.UPDATE_INSTALL_CHANNEL, version);
    }
  })().catch(() => undefined);
});
