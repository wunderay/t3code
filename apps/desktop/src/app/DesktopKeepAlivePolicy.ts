// A run shorter than this counts as a failed start, and the next relaunch waits longer.
const STABLE_RUN_MS = 60_000;
// Long enough for an installer that ends every T3 Code process by name to end this watchdog too.
const MIN_DELAY_MS = 3_000;
const MAX_DELAY_MS = 60_000;
// Past this many failed starts in a row, relaunching only hides the failure.
const MAX_FAILED_STARTS = 5;

/** When to relaunch after a run of `ranMs`, the attempt to hand on, or null to give up. */
export function planRelaunch(
  attempt: number,
  ranMs: number,
): { readonly delayMs: number; readonly nextAttempt: number } | null {
  if (ranMs >= STABLE_RUN_MS) return { delayMs: MIN_DELAY_MS, nextAttempt: 0 };
  if (attempt >= MAX_FAILED_STARTS) return null;
  return {
    delayMs: Math.min(Math.max(MIN_DELAY_MS, 1_000 * 2 ** attempt), MAX_DELAY_MS),
    nextAttempt: attempt + 1,
  };
}
