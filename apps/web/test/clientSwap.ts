import { CLIENT_READY_SCRIPT } from "@t3tools/shared/clientSwap";

import { startClientSwap } from "../src/lib/clientSwap";

/** Asks what the desktop app asks before it swaps the client; false makes it wait. */
export function askToSwap(): boolean {
  const stop = startClientSwap();
  try {
    return window.eval(CLIENT_READY_SCRIPT);
  } finally {
    stop();
  }
}
