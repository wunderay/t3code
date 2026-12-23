import type { ColorValue, ViewStyle } from "react-native";

interface Bar {
  readonly width: number | `${number}%`;
  readonly top: number;
  readonly height: number;
  readonly start?: number;
}

/**
 * Bars as backgrounds of one view, repeated every `tile` points down it, so a skeleton costs one
 * native view however many rows it has. Stops are percentages: React Native drops a "12px" one.
 */
export function skeletonBars(
  color: ColorValue | undefined,
  tile: number,
  bars: ReadonlyArray<Bar>,
  isRTL: boolean,
): ViewStyle {
  const at = (y: number) => `${(100 * y) / tile}%`;
  return {
    backgroundImage: bars.map(({ top, height }) => ({
      type: "linear-gradient",
      colorStops: [
        { color: "transparent", positions: [at(top)] },
        { color: color ?? "transparent", positions: [at(top), at(top + height)] },
        { color: "transparent", positions: [at(top + height)] },
      ],
    })),
    // Android ignores a size that lacks one dimension.
    backgroundSize: bars.map(({ width }) => ({ x: width, y: tile })),
    // Layout direction does not mirror these.
    backgroundPosition: bars.map(({ start = 0 }) =>
      isRTL ? { top: 0, right: start } : { top: 0, left: start },
    ),
    backgroundRepeat: [{ x: "no-repeat", y: "repeat" }],
  };
}

export const rowBars = (row: number, mark?: boolean, detail?: boolean): ReadonlyArray<Bar> => {
  const start = mark ? 32 : 0;
  return [
    { width: "60%", top: row / 2 - (detail ? 15 : 6), height: 12, start },
    ...(detail ? [{ width: "40%", top: row / 2 + 6, height: 9, start } as const] : []),
    ...(mark ? [{ width: 21, top: row / 2 - 10.5, height: 21 }] : []),
  ];
};
