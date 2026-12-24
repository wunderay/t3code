import * as Predicate from "effect/Predicate";

/**
 * The background as the web client syncs it: the image by hash and size, with its framing.
 * `palette` is the web client's sample of the image; a phone cannot sample pixels, so one it
 * picks has none and the web client samples it on arrival.
 */
export interface MobileBackground {
  readonly hash: string;
  readonly bytes: number;
  readonly palette?: unknown;
  readonly ratio?: number;
  readonly options?: Readonly<Record<string, unknown>>;
}

// The web client keeps the image in localStorage under this many characters.
export const MAX_BACKGROUND_DATA_URL_LENGTH = 2_000_000;
export const BACKGROUND_DATA_URL_PREFIX = "data:image/jpeg;base64,";

export function isMobileBackground(value: unknown): value is MobileBackground {
  return (
    Predicate.isObject(value) &&
    typeof value.hash === "string" &&
    /^[0-9a-f]{64}$/.test(value.hash) &&
    typeof value.bytes === "number" &&
    (value.ratio === undefined || (typeof value.ratio === "number" && value.ratio > 0)) &&
    (value.options === undefined || Predicate.isObject(value.options))
  );
}

/** The framing and effects a phone shows, read from the web client's options with its defaults. */
export const BACKGROUND_RANGES = {
  zoom: [100, 300, 100],
  x: [0, 100, 50],
  y: [0, 100, 50],
  opacity: [0, 100, 100],
  blur: [0, 32, 0],
  tint: [0, 100, 0],
} as const;
export const BACKGROUND_LAYOUTS = ["cover", "contain", "stretch"] as const;
export type BackgroundLayout = (typeof BACKGROUND_LAYOUTS)[number];

export function backgroundOption(
  options: MobileBackground["options"],
  key: keyof typeof BACKGROUND_RANGES,
): number {
  const [min, max, fallback] = BACKGROUND_RANGES[key];
  const value = options?.[key];
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
    ? value
    : fallback;
}

/** Tiling has no native equivalent here; a tiled background shows as cover. */
export function backgroundLayout(options: MobileBackground["options"]): BackgroundLayout {
  const layout = options?.layout;
  return BACKGROUND_LAYOUTS.find((known) => known === layout) ?? "cover";
}

/**
 * How the chat shows a background. Brightness, contrast and saturation filters have no
 * native equivalent and are left out; the veil keeps text readable without the web palette.
 */
export function backgroundRendering(background: MobileBackground) {
  const { options } = background;
  const mirrored = options?.mirrored === true;
  const x = backgroundOption(options, "x");
  const tint = backgroundOption(options, "tint");
  const tintColor =
    typeof options?.tintColor === "string" && /^#[0-9a-f]{6}$/i.test(options.tintColor)
      ? options.tintColor
      : "#5274c9";
  const layout = backgroundLayout(options);
  const transform: Array<{ scale: number } | { scaleX: number }> = [];
  const zoom = backgroundOption(options, "zoom");
  if (zoom !== 100) transform.push({ scale: zoom / 100 });
  if (mirrored) transform.push({ scaleX: -1 });
  return {
    contentFit: layout === "stretch" ? ("fill" as const) : layout,
    // A mirrored image is flipped after it is placed, so its position flips too.
    contentPosition: {
      left: `${mirrored ? 100 - x : x}%`,
      top: `${backgroundOption(options, "y")}%`,
    },
    opacity: backgroundOption(options, "opacity") / 100,
    blurRadius: backgroundOption(options, "blur"),
    transform,
    tint: tint === 0 ? null : { color: tintColor, opacity: tint / 100 },
  };
}

/** The background with one framing option changed; options this device does not show stay. */
export function withBackgroundOption(
  background: MobileBackground,
  key: keyof typeof BACKGROUND_RANGES | "layout",
  value: number | BackgroundLayout,
): MobileBackground {
  return { ...background, options: { ...background.options, [key]: value } };
}

/** The base64 data a synced image carries, or null when it is not a JPEG data URL. */
export function backgroundImageData(image: string): string | null {
  if (!image.startsWith(BACKGROUND_DATA_URL_PREFIX)) return null;
  const data = image.slice(BACKGROUND_DATA_URL_PREFIX.length);
  return /^[A-Za-z0-9+/]+={0,2}$/.test(data) && data.length % 4 === 0 ? data : null;
}

/** Megabytes with at most one decimal, as the web client's prompts show sizes. */
export function backgroundMegabytes(bytes: number): string {
  return String(Math.round((bytes / 1024 / 1024) * 10) / 10);
}
