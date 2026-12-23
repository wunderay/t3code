import { expect, it } from "vite-plus/test";

import { barColumn } from "./skeletonBars.ts";

it("paints each row's bars at their own height, with hard edges", () => {
  const { colors, locations } = barColumn("#8886", 2, 50, [
    { top: 10, height: 12 },
    { top: 30, height: 8 },
  ]);
  const bars = colors.flatMap((color, index) =>
    color === "#8886" && colors[index + 1] === color
      ? [[locations![index]! * 100, locations![index + 1]! * 100]]
      : [],
  );
  expect(bars).toEqual([
    [10, 22],
    [30, 38],
    [60, 72],
    [80, 88],
  ]);
  // Stops at the same place are what keeps an edge hard.
  expect(
    locations!.filter((stop, index) => index % 2 === 0 && locations![index + 1] !== stop),
  ).toEqual([]);
});
