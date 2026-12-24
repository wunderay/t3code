// Readable versions of pierre-light's and pierre-dark's syntax colors, for web, desktop and phones.

const MIN_CONTRAST = 4.5;
// The darkest light code surface is a changed word on a deleted line (#f8d3d4, luminance
// 0.71), rounded down for margin.
const DARKEST_SURFACE_LUMINANCE = 0.69;
// The lightest dark code background of the built-in themes, Grove's, has luminance 0.029.
const LIGHTEST_SURFACE_LUMINANCE = 0.03;

function channelLuminance(channel: number): number {
  const value = channel / 255;
  return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function contrastOnCode(rgb: readonly [number, number, number], dark: boolean): number {
  const [r, g, b] = rgb.map(channelLuminance) as [number, number, number];
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05;
  return dark
    ? luminance / (LIGHTEST_SURFACE_LUMINANCE + 0.05)
    : (DARKEST_SURFACE_LUMINANCE + 0.05) / luminance;
}

/** Shifts a #rrggbb(aa) color in steps that keep its hue until it reads on light or dark code. */
export function readableOnCode(color: string, dark: boolean, minContrast = MIN_CONTRAST): string {
  const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color);
  if (!match) return color;
  let rgb = [0, 2, 4].map((start) => Number.parseInt(match[1]!.slice(start, start + 2), 16)) as [
    number,
    number,
    number,
  ];
  if (contrastOnCode(rgb, dark) >= minContrast) return color;
  while (contrastOnCode(rgb, dark) < minContrast) {
    rgb = rgb.map((channel) =>
      dark ? 255 - Math.floor((255 - channel) * 0.96) : Math.floor(channel * 0.96),
    ) as [number, number, number];
  }
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, "0")).join("")}${match[2] ?? ""}`;
}

// Pairs that differ only in lightness would merge at one floor. The darker color of each pair
// goes further, keeping pierre-light's order: numbers stay darker than operators, punctuation
// darker than comments, and decorators darker than property names. In pierre-dark, comments stay
// lighter than punctuation.
const FURTHER_LIGHT_COLORS = new Set(["#1ca1c7", "#636363", "#1a85d4"]);
const FURTHER_DARK_COLORS = new Set(["#737373"]);

/** The color T3 Code draws for a pierre-light or pierre-dark syntax color. */
export function readableSyntaxColor(color: string, dark: boolean): string {
  const further = dark ? FURTHER_DARK_COLORS : FURTHER_LIGHT_COLORS;
  const minContrast = further.has(color.toLowerCase()) ? (dark ? 5 : 6) : MIN_CONTRAST;
  return readableOnCode(color, dark, minContrast);
}
