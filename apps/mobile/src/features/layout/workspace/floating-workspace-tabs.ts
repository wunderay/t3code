// Keep the native drawing inset out of the visible size and edge margins.
export const FLOATING_TABS = { edge: 16, bottom: 6, gap: 12, shadow: 8 };

export function floatingTabsBarWidth(paneWidth: number, leftInset: number) {
  return paneWidth - (Math.max(leftInset, FLOATING_TABS.edge) - FLOATING_TABS.edge);
}

export function floatingTabsComposePosition(bottomInset: number, size: number, paneWidth?: number) {
  const bottom = bottomInset + FLOATING_TABS.bottom;
  return paneWidth === undefined
    ? ({ right: FLOATING_TABS.edge, bottom } as const)
    : ({
        left: 0,
        width: Math.max(56, size, paneWidth - FLOATING_TABS.edge),
        bottom,
      } as const);
}

export function floatingTabsMetrics(
  count: number,
  scale: number,
  fabSize: number,
  paneWidth?: number,
  fillWidth = false,
  /** Off when the user took New thread off the bar: the tabs then use its room. */
  hasCompose = true,
) {
  const unit = Math.max(1, scale);
  const spacing = 2 * FLOATING_TABS.edge + (hasCompose ? FLOATING_TABS.gap : 0);
  // Share width evenly when space is tight, retaining Android's 48dp touch target.
  const height =
    paneWidth === undefined
      ? fabSize
      : Math.max(48, Math.min(fabSize, (paneWidth - spacing) / (hasCompose ? count + 1 : count)));
  const beside = spacing + (hasCompose ? height : 0);
  const room = paneWidth === undefined ? count * 60 * unit : paneWidth - beside;
  return {
    // Reserve the compose slot even while its button is hidden for a moment.
    pill: Math.max(0, fillWidth ? room : Math.min(count * 72 * unit, room)),
    height,
    row: beside + count * 60 * unit,
  };
}
