import { useEffect } from "react";

import { holdClientSwapWhile } from "../lib/clientSwap";

const holding = new Set<symbol>();
holdClientSwapWhile(() => holding.size > 0);

/** Puts the reload off while a mounted component has unsaved work that no shown field holds. */
export function useHoldClientSwap(isUnsaved: boolean): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the page, outside React, that it must not reload now
  useEffect(() => {
    if (!isUnsaved) return;
    const hold = Symbol();
    holding.add(hold);
    return () => void holding.delete(hold);
  }, [isUnsaved]);
}
