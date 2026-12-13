import {
  historyHoleSpacers,
  historyOrdinalOffset,
  historyWindowStep,
  type historyWindowPages,
  type HistoryWindowStep,
} from "@t3tools/client-runtime/state/threads";
import type { LegendListRef } from "@legendapp/list/react";
import { useEffect, useRef, useState, type RefObject } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { type MessagesTimelineRow, timelineRowHistoryEndOrdinal } from "./MessagesTimeline.logic";

/** The part of a timeline's history controls that endless loading reads. */
interface EndlessHistoryControls {
  /** Loads earlier pages as the reader nears the top instead of on a click. */
  readonly endless?: boolean;
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onLoadEarlier: () => Promise<unknown> | void;
  /** The loaded pages, oldest last, while they can be dropped and loaded again. */
  readonly pages?: ReturnType<typeof historyWindowPages>;
  readonly onWindowStep?: (step: Exclude<HistoryWindowStep, { kind: "load" }>) => Promise<unknown>;
}

/**
 * Endless history: loads a page before the reader reaches it, above or in a hole a dropped
 * page left, and drops pages once the reader is far from them either way, so a long thread
 * holds only the pages near the view. A dropped page keeps its height as a spacer before
 * the row after it. Returns the check to run on each scroll and each row's spacer height.
 */
export function useEndlessHistory(input: {
  readonly listRef: RefObject<LegendListRef | null>;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly historyControls: EndlessHistoryControls | undefined;
  /** A restore, find or citation owns the scroll position. */
  readonly paused: boolean;
}): { readonly check: () => void; readonly spaceBefore: ReadonlyMap<string, number> } {
  const { listRef, rows, historyControls, paused } = input;
  const busy = useRef(false);
  const steppedAt = useRef<{ rows: unknown; step: string | null }>({ rows: null, step: null });
  // True while a load or drop runs; its end checks again.
  const [stepping, setStepping] = useState(false);
  // Each dropped page's height when it dropped, by its lower ordinal.
  const [holeHeights, setHoleHeights] = useState<ReadonlyMap<number, number>>(new Map());
  const pages = historyControls?.onWindowStep ? (historyControls.pages ?? []) : [];
  const hostOf = (ordinal: number) =>
    rows.findIndex((row) => (timelineRowHistoryEndOrdinal(row) ?? -1) >= ordinal);
  const spacers = historyHoleSpacers(pages, holeHeights, hostOf);
  const spaceBefore = new Map<string, number>();
  for (const spacer of spacers) {
    const id = rows[spacer.host]!.id;
    spaceBefore.set(id, (spaceBefore.get(id) ?? 0) + spacer.height);
  }

  const check = useStableCallback(() => {
    const list = listRef.current;
    const state = list?.getState?.();
    if (!historyControls?.endless || historyControls.loading || busy.current || paused) return;
    const viewport = list?.getScrollableNode();
    if (!list || !state || !viewport || state.data !== rows) return;
    const offsetAt = (ordinal: number) => {
      const index = hostOf(ordinal);
      return index === -1
        ? undefined
        : historyOrdinalOffset(spacers, index, ordinal, state.positionAtIndex(index));
    };
    const windowPages = pages.map((page) => ({
      top: offsetAt(page.lower),
      bottom: offsetAt(page.upper),
      dropped: page.dropped,
    }));
    const step = historyWindowStep({
      scrollTop: viewport.scrollTop,
      viewportHeight: viewport.clientHeight,
      canLoad: historyControls.hasMoreHistory && historyControls.error === null,
      pages: windowPages,
    });
    // A step that changed no row would only repeat: wait for new rows or another step.
    const stepKey = step && (step.kind === "load" ? "load" : `${step.kind}:${step.index}`);
    if (step === null || (steppedAt.current.rows === rows && steppedAt.current.step === stepKey))
      return;
    steppedAt.current = { rows, step: stepKey };
    if (step.kind === "drop") {
      const { top, bottom } = windowPages[step.index]!;
      const lower = pages[step.index]!.lower;
      setHoleHeights(
        new Map([
          ...[...holeHeights].filter(([at]) =>
            pages.some((page) => page.dropped && page.lower === at),
          ),
          ...(top !== undefined && bottom !== undefined ? [[lower, bottom - top] as const] : []),
        ]),
      );
    }
    const pending =
      step.kind === "load" ? historyControls.onLoadEarlier() : historyControls.onWindowStep?.(step);
    if (!pending) return;
    // The load state reaches the props a render late: hold further steps until this one ends.
    busy.current = true;
    setStepping(true);
    void pending.finally(() => {
      busy.current = false;
      setStepping(false);
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a frame timer: checks the history window once rows, the load or a step change, with no scroll event to report it
  useEffect(() => {
    if (stepping || paused || historyControls?.loading || rows.length === 0) return;
    const frame = requestAnimationFrame(check);
    return () => cancelAnimationFrame(frame);
  }, [rows, historyControls?.loading, stepping, paused, check]);

  return { check, spaceBefore };
}
