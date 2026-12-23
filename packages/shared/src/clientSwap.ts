/**
 * What the desktop app asks the page before and after it swaps in another client build. The page
 * can come from an older or newer build than the app, so these are the whole contract.
 */
export const CLIENT_SWAP_EVENT = "t3:client-swap";

/** True when a reload now loses nothing. The page saves its view state first. */
export const CLIENT_READY_SCRIPT = `window.dispatchEvent(new Event("${CLIENT_SWAP_EVENT}", { cancelable: true }))`;

/** True once the page draws the app rather than its loading or crash screen. */
export const CLIENT_STARTED_SCRIPT =
  'document.getElementById("root")?.childElementCount > 0 && !document.querySelector("#boot-shell, [data-app-crashed]")';
