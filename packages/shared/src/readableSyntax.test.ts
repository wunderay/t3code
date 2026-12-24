import { describe, expect, it } from "vite-plus/test";

import { readableOnCode } from "./readableSyntax.ts";

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string): number {
  const [darker, lighter] = [luminance(background), luminance(foreground)].toSorted(
    (a, b) => a - b,
  );
  return (lighter! + 0.05) / (darker! + 0.05);
}

// pierre-light's faintest syntax colors: yellow, cyan, orange, teal, green, pink.
const PIERRE_LIGHT_FAINT = ["#d5a910", "#08c0ef", "#d5901c", "#1ca1c7", "#199f43", "#d32a61"];
// Light code surfaces: the code background, added and deleted lines, and changed words on each.
const LIGHT_CODE_SURFACES = ["#fcfcfc", "#ecf9f4", "#fef0f0", "#ccecdf", "#f8d3d4"];

describe("readableOnCode", () => {
  it("brings pierre-light's faint colors to 4.5:1 on every light code surface", () => {
    for (const color of PIERRE_LIGHT_FAINT) {
      for (const surface of LIGHT_CODE_SURFACES) {
        expect(contrast(readableOnCode(color, false), surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("brings pierre-dark's comments, punctuation and purple to 4.5:1 on dark code", () => {
    for (const color of ["#737373", "#636363", "#9d6afb"]) {
      for (const surface of ["#0f0f0f", "#1f1f1f"]) {
        expect(contrast(readableOnCode(color, true), surface)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
