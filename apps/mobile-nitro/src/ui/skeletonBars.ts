import type { LinearGradientBackground } from "nitro-ui-renderer";

/**
 * Bars down one view as hard stops of its background gradient, the same in each of `rows` rows of
 * `height` points, so a column of them costs one native view.
 */
export function barColumn(
  color: string,
  rows: number,
  height: number,
  bars: ReadonlyArray<{ readonly top: number; readonly height: number }>,
): LinearGradientBackground {
  const edges = Array.from({ length: rows }, (_, row) =>
    bars.map((bar) => [row * height + bar.top, row * height + bar.top + bar.height] as const),
  ).flat();
  return {
    type: "linear-gradient",
    colors: edges.flatMap(() => ["transparent", color, color, "transparent"]),
    locations: edges.flatMap(([top, bottom]) =>
      [top, top, bottom, bottom].map((edge) => edge / (rows * height)),
    ),
  };
}
