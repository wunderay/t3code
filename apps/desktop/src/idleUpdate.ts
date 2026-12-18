import { ipcRenderer } from "electron";
import { idleUpdatePoll } from "./idleUpdatePoll.ts";

ipcRenderer.on(
  "t3:check-restart",
  idleUpdatePoll(
    ipcRenderer.invoke.bind(ipcRenderer),
    () => document.hasFocus(),
    () => performance.now(),
  ),
);
