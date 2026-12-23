/**
 * The click in the page that allows a live build also allows the build's interface for this window.
 * The preload sends it, the main process receives it, and each lets only that click through.
 */
import type { IpcMain, IpcRenderer, WebFrameMain } from "electron";

const CHANNEL = "t3:allow-client";

/** The page cannot fake this: only real input sets it, and preloads have their own `navigator`. */
export const sendAllowed = (ipc: Pick<IpcRenderer, "invoke">) => async (hash: string) => {
  if (navigator.userActivation.isActive) await ipc.invoke(CHANNEL, hash);
};

/** Whether a frame is the app's own page in this window, not one inside it or another site. */
export const isAppPage =
  (window: { readonly mainFrame: WebFrameMain }, applicationUrl: string) =>
  (frame: WebFrameMain | null): boolean =>
    frame === window.mainFrame && frame.url.startsWith(applicationUrl);

export const receiveAllowed = (
  window: { readonly ipc: Pick<IpcMain, "handle">; readonly mainFrame: WebFrameMain },
  applicationUrl: string,
  allow: (hash: string) => void,
) => {
  const trusted = isAppPage(window, applicationUrl);
  window.ipc.handle(CHANNEL, (event, hash: unknown) => {
    if (trusted(event.senderFrame) && typeof hash === "string") allow(hash);
  });
};
