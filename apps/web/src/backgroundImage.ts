import "culori/css";
import { clampChroma, converter, formatHex, wcagContrast, wcagLuminance } from "culori/fn";

import { readableThemeColorOn } from "@t3tools/shared/themeColors";
import {
  createVividThemeColors,
  toCanonicalThemeColor,
  type ThemeAppearance,
  type ThemeColorRole,
  type ThemeColors,
} from "./themePalette";

export const BACKGROUND_IMAGE_STORAGE_KEY = "t3code:background-image:v1";
// Read by the boot script in index.html, which must not parse the image itself.
export const BACKGROUND_IMAGE_BOOT_STORAGE_KEY = "t3code:background-image-boot:v1";
// localStorage holds about 5 MB per origin and custom themes share it.
const MAX_STORED_IMAGE_LENGTH = 2_000_000;
const MAX_IMAGE_FILE_BYTES = 25 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1920;
const SAMPLE_EDGE = 64;
const MIN_VEIL_PERMILLE = 500;
// JPEG has no alpha; flattening first makes the palette sample what is shown.
const FLATTEN_COLOR = "#ffffff";
const STORED_IMAGE = /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/;

/** `highlight` and `shadow` are the 95th and 5th luminance percentiles, the colors text must read over. */
export type BackgroundPalette = Readonly<{
  base: string;
  accent: string;
  highlight: string;
  shadow: string;
}>;
export const backgroundLayouts = ["cover", "contain", "stretch", "tile"] as const;
export const backgroundRanges = {
  zoom: [100, 300, 100],
  x: [0, 100, 50],
  y: [0, 100, 50],
  opacity: [0, 100, 100],
  blur: [0, 32, 0],
  brightness: [25, 175, 100],
  contrast: [25, 175, 100],
  saturation: [0, 200, 100],
  tint: [0, 100, 0],
} as const;

export type BackgroundOptions = Record<keyof typeof backgroundRanges, number> & {
  layout: (typeof backgroundLayouts)[number];
  tintColor: string;
  accent: string | null;
  mirrored: boolean;
};

export type BackgroundImage = Readonly<{
  image: string;
  palette: BackgroundPalette;
  ratio?: number;
  options?: BackgroundOptions;
}>;

export function backgroundOptions(input?: Partial<BackgroundOptions> | null): BackgroundOptions {
  const values = {} as Record<keyof typeof backgroundRanges, number>;
  for (const key of Object.keys(backgroundRanges) as (keyof typeof backgroundRanges)[]) {
    const [min, max, fallback] = backgroundRanges[key];
    const value = input?.[key];
    values[key] =
      typeof value === "number" && Number.isInteger(value) && value >= min && value <= max
        ? value
        : fallback;
  }
  return {
    ...values,
    layout: input?.layout && backgroundLayouts.includes(input.layout) ? input.layout : "cover",
    accent:
      typeof input?.accent === "string" && /^#[a-f0-9]{6}$/i.test(input.accent)
        ? input.accent
        : null,
    tintColor:
      typeof input?.tintColor === "string" && /^#[a-f0-9]{6}$/i.test(input.tintColor)
        ? input.tintColor
        : "#5274c9",
    mirrored: input?.mirrored === true,
  };
}

export function backgroundLayer(
  options: BackgroundOptions,
  ratio: number | undefined,
  previewWidth?: number,
  limit?: BackgroundLimit | null,
) {
  const { layout, zoom, x, y, mirrored, brightness, contrast, saturation, blur, opacity } = options;
  const preview = previewWidth !== undefined;
  const width = preview ? "cqw" : "vw";
  const height = preview ? "cqh" : "vh";
  const size =
    layout === "tile"
      ? `${zoom / 4}% auto`
      : layout === "stretch"
        ? `${zoom}% ${zoom}%`
        : ratio
          ? `${layout === "cover" ? "max" : "min"}(${zoom}${width}, ${zoom * ratio}${height}) auto`
          : layout;
  // A gradient has no aspect ratio for `auto` to follow, so the limit spells out the photo's height.
  const limitSize =
    layout === "tile" && ratio
      ? `${zoom / 4}% ${zoom / (4 * ratio)}${width}`
      : size.replace(
          /auto$/,
          `${layout === "cover" ? "max" : "min"}(${zoom / (ratio ?? 1)}${width}, ${zoom}${height})`,
        );
  const tint =
    options.tintColor +
    Math.round((options.tint * 255) / 100)
      .toString(16)
      .padStart(2, "0");
  const photo = options.tint
    ? `linear-gradient(${tint}, ${tint}), var(--app-background-image)`
    : "var(--app-background-image)";
  return {
    backgroundImage: limit ? `linear-gradient(${limit.color}, ${limit.color}), ${photo}` : photo,
    backgroundBlendMode: limit ? `${limit.blend}, normal` : "normal",
    backgroundSize: limit ? `${limitSize}, ${size}` : size,
    backgroundRepeat: layout === "tile" ? "repeat" : "no-repeat",
    backgroundPosition:
      layout === "tile" && ratio
        ? `${((mirrored ? 100 - x : x) * zoom) / 400}${width} ${(y * zoom) / (400 * ratio)}${width}`
        : `${mirrored ? 100 - x : x}% ${y}%`,
    transform: mirrored ? "scaleX(-1)" : "none",
    opacity: opacity / 100,
    filter:
      !blur && brightness === 100 && contrast === 100 && saturation === 100
        ? "none"
        : `brightness(${brightness}%) contrast(${contrast}%) saturate(${saturation}%) blur(${preview ? (blur / previewWidth) * 100 : blur}${preview ? "cqw" : "px"})`,
  };
}

const toOklch = converter("oklch");
const toRgb = converter("rgb");
const hex = (r: number, g: number, b: number) =>
  formatHex({ mode: "rgb", r: r / 255, g: g / 255, b: b / 255 });

export function extractBackgroundPalette(pixels: Uint8ClampedArray): BackgroundPalette {
  const bins = new Map<number, { count: number; r: number; g: number; b: number }>();
  let total = 0;
  for (let index = 0; index + 3 < pixels.length; index += 4) {
    const [r, g, b] = [pixels[index]!, pixels[index + 1]!, pixels[index + 2]!];
    total += 1;
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    const bin = bins.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
    bin.count += 1;
    bin.r += r;
    bin.g += g;
    bin.b += b;
    bins.set(key, bin);
  }

  const ranked = [...bins.entries()]
    .toSorted(([keyA, a], [keyB, b]) => b.count - a.count || keyA - keyB)
    .map(([, bin]) => {
      const color = hex(bin.r / bin.count, bin.g / bin.count, bin.b / bin.count);
      const { c = 0, h = 0 } = toOklch(color) ?? {};
      return { color, count: bin.count, chroma: c, hue: h };
    });
  const base = ranked[0]!;
  const colorful = (bin: (typeof ranked)[number]) => bin.chroma >= 0.04;
  const hueGap = (bin: (typeof ranked)[number]) =>
    Math.abs(((bin.hue - base.hue + 540) % 360) - 180);
  // A second hue complements the base; without one, the base's own most colorful shade stands in.
  const complements = colorful(base)
    ? ranked.filter((bin) => colorful(bin) && hueGap(bin) >= 30)
    : [];
  // Weighting chroma by the square root of area favors a colorful region over a vivid speck.
  const accent = (complements.length > 0 ? complements : ranked).reduce((best, bin) =>
    bin.chroma * Math.sqrt(bin.count) > best.chroma * Math.sqrt(best.count) ? bin : best,
  );
  // Measured at the single extreme pixel, any photo with a highlight would be veiled to nothing.
  const byLuminance = ranked.toSorted((a, b) => wcagLuminance(a.color) - wcagLuminance(b.color));
  const percentile = (share: number) => {
    let seen = 0;
    return byLuminance.find((bin) => (seen += bin.count) >= share * total)!.color;
  };
  return {
    base: base.color,
    accent: accent.color,
    highlight: percentile(0.95),
    shadow: percentile(0.05),
  };
}

function oklchHex(l: number, c: number, h: number): string {
  return formatHex(clampChroma({ mode: "oklch", l, c, h }, "oklch"));
}

const VEILED_ROLES = ["canvas", "chrome", "toolbar", "sidebar"] as const;
// Each text color with the surfaces it is written on and the contrast it needs there. The sidebar
// lies closer to the text than the canvas, so what reads there reads on the canvas too.
const MUTED_SURFACES: ReadonlyArray<ThemeColorRole> = [
  "sidebar",
  "sidebarRowSelected",
  "accentSurface",
  "messageSurface",
];
const VEILED_TEXT: ReadonlyArray<
  readonly [ThemeColorRole, ReadonlyArray<ThemeColorRole>, number, ReadonlyArray<ThemeColorRole>]
> = [
  ["text", ["canvas"], 9, ["toolbarForeground", "toolbarControlForeground"]],
  ["textMuted", MUTED_SURFACES, 5, ["secondaryLabel", "iconMuted"]],
  ["mutedForeground", MUTED_SURFACES, 5, []],
  ["placeholder", [...MUTED_SURFACES, "surfaceRaised"], 5, []],
  ["errorForeground", MUTED_SURFACES, 5, []],
  ["warningForeground", MUTED_SURFACES, 5, []],
  ["updateForeground", MUTED_SURFACES, 5, []],
  ["sidebarForeground", ["sidebar"], 5, []],
  ["sidebarMutedForeground", MUTED_SURFACES, 5, []],
];
// Text colors that no theme sets, light then dark: index.css's defaults for each.
const PLAIN_TEXT = {
  success: ["#006045", "#00d492"],
  info: ["#1447e6", "#51a2ff"],
  guest: ["#c800de", "#f4a8ff"],
  // The palette's own action color, which on its buttons keeps the text solved for it.
  primary: null,
} as const;

/** What keeps the photo's few spots beyond the sampled percentile from outshining the text. */
export type BackgroundLimit = Readonly<{ color: string; blend: "darken" | "lighten" }>;

/** The 8-bit color the browser paints for `color` at `opacity` over `underlay`. */
function paintedOver(color: string, underlay: string, opacity: number): string {
  const top = toRgb(color)!;
  const bottom = toRgb(underlay)!;
  const mix = (front: number, back: number) => front * opacity + back * (1 - opacity);
  return formatHex({
    mode: "rgb",
    r: mix(top.r, bottom.r),
    g: mix(top.g, bottom.g),
    b: mix(top.b, bottom.b),
  });
}

// Two color libraries measure these: 8-bit colors keep one from failing what the other passed.
const toHex = (color: string) => formatHex(color)!;

function painted(colors: ThemeColors, role: ThemeColorRole, underlay: string, opacity: number) {
  return (VEILED_ROLES as ReadonlyArray<ThemeColorRole>).includes(role)
    ? paintedOver(colors[role], underlay, opacity)
    : toHex(colors[role]);
}

function veiledText(
  colors: ThemeColors,
  underlay: string,
  opacity: number,
): Partial<Record<ThemeColorRole, string>> | null {
  const solved: Partial<Record<ThemeColorRole, string>> = {};
  for (const [foreground, backgrounds, minContrast, followers] of VEILED_TEXT) {
    const surfaces = backgrounds.map((role) => painted(colors, role, underlay, opacity));
    const color = surfaces.reduce(
      (candidate, surface) => readableThemeColorOn(candidate, surface, minContrast),
      toHex(colors[foreground]),
    );
    if (surfaces.some((surface) => wcagContrast(color, surface) < minContrast)) return null;
    for (const role of [foreground, ...followers]) solved[role] = color;
  }
  return solved;
}

/** Per channel, the more extreme of the photo's main and outlying colors, so neither loses its hue. */
function sampledExtreme({ base, highlight, shadow }: BackgroundPalette, dark: boolean) {
  const colors = [base, dark ? highlight : shadow].map((color) => toRgb(color)!);
  const pick = (channel: "r" | "g" | "b") =>
    (dark ? Math.max : Math.min)(...colors.map((color) => color[channel]));
  return formatHex({ mode: "rgb", r: pick("r"), g: pick("g"), b: pick("b") });
}

/**
 * How far past `sampled` the photo may go behind the veil with all text still readable. Blending
 * stops each channel there, so no pixel is brighter (dark mode) or darker (light mode).
 */
function photoLimit(
  colors: ThemeColors,
  sampled: string,
  opacity: number,
  dark: boolean,
): BackgroundLimit | null {
  const at = (step: number) => paintedOver(dark ? "#ffffff" : "#000000", sampled, step / 255);
  const readable = (step: number) =>
    VEILED_TEXT.every(([foreground, backgrounds, minContrast]) =>
      backgrounds.every(
        (role) =>
          wcagContrast(colors[foreground], painted(colors, role, at(step), opacity)) >= minContrast,
      ),
    );
  if (readable(255)) return null;
  let low = 0;
  let high = 255;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (readable(mid)) low = mid;
    else high = mid;
  }
  return { color: at(low), blend: dark ? "darken" : "lighten" };
}

/**
 * The image's theme: its base hue as the canvas and its most colorful region as the accent,
 * with the canvas veil as transparent as readable text over the sampled colors allows.
 */
export function backgroundImageTheme(
  palette: BackgroundPalette,
  appearance: ThemeAppearance,
  options?: BackgroundOptions,
): { colors: ThemeColors; limit: BackgroundLimit | null; textColors: Record<string, string> } {
  const dark = appearance === "dark";
  const base = toOklch(palette.base)!;
  const accent = toOklch(options?.accent ?? palette.accent)!;
  const canvas = oklchHex(dark ? 0.2 : 0.97, Math.min(base.c, 0.03), base.h ?? 0);
  const accentLightness = Math.min(dark ? 0.8 : 0.6, Math.max(dark ? 0.62 : 0.45, accent.l));
  const colors = createVividThemeColors(
    appearance,
    canvas,
    oklchHex(accentLightness, accent.c, accent.h ?? base.h ?? 0),
  );
  // Filters can move highlights and shadows outside the sampled luminance range.
  const filtered =
    options &&
    (options.tint > 0 ||
      options.brightness !== 100 ||
      options.contrast !== 100 ||
      options.saturation !== 100);
  const underlay = filtered ? (dark ? "#ffffff" : "#000000") : sampledExtreme(palette, dark);
  // Search whole thousandths, so the opacity written is the one measured.
  let low = MIN_VEIL_PERMILLE - 1;
  let high = 1000;
  let text = veiledText(colors, underlay, 1) ?? {};
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    const solved = veiledText(colors, underlay, mid / 1000);
    if (solved) {
      high = mid;
      text = solved;
    } else {
      low = mid;
    }
  }
  const readable = { ...colors, ...text };
  const limit = photoLimit(readable, underlay, high / 1000, dark);
  const worst = limit?.color ?? (dark ? "#ffffff" : "#000000");
  const surfaces = MUTED_SURFACES.map((role) => painted(colors, role, worst, high / 1000));
  const textColors = Object.fromEntries(
    Object.entries(PLAIN_TEXT).map(([name, pair]) => [
      name,
      surfaces.reduce(
        (color, surface) => readableThemeColorOn(color, surface, 5),
        toHex(pair ? pair[dark ? 1 : 0] : colors.messageAction),
      ),
    ]),
  );
  const veiled: Partial<Record<ThemeColorRole, string>> = {};
  for (const role of VEILED_ROLES) {
    veiled[role] = toCanonicalThemeColor(colors[role].replace(/\)$/, ` / ${high / 1000})`))!;
  }
  return { colors: { ...readable, ...veiled }, limit, textColors };
}

export function backgroundImageColors(
  ...input: Parameters<typeof backgroundImageTheme>
): ThemeColors {
  return backgroundImageTheme(...input).colors;
}

function isBackgroundImage(value: unknown): value is BackgroundImage {
  if (typeof value !== "object" || value === null) return false;
  const { image, palette } = value as Record<string, unknown>;
  return typeof image === "string" && STORED_IMAGE.test(image) && isBackgroundPalette(palette);
}

export function isBackgroundPalette(value: unknown): value is BackgroundPalette {
  if (typeof value !== "object" || value === null) return false;
  const colors = value as Record<string, unknown>;
  return (["base", "accent", "highlight", "shadow"] as const).every(
    (key) => typeof colors[key] === "string" && /^#[0-9a-f]{6}$/.test(colors[key]),
  );
}

let cached: {
  raw: string | null;
  value: BackgroundImage | null;
  blob: Blob | null;
  url: string | null;
} | null = null;
const listeners = new Set<() => void>();

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(BACKGROUND_IMAGE_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function getBackgroundImage(): BackgroundImage | null {
  if (typeof window === "undefined") return null;
  if (cached) return cached.value;
  const raw = readRaw();
  let value: BackgroundImage | null = null;
  let blob: Blob | null = null;
  try {
    const parsed: unknown = raw === null ? null : JSON.parse(raw);
    if (isBackgroundImage(parsed)) {
      blob = dataUrlToBlob(parsed.image);
      value = {
        image: parsed.image,
        palette: parsed.palette,
        ...(typeof parsed.ratio === "number" && Number.isFinite(parsed.ratio) && parsed.ratio > 0
          ? { ratio: parsed.ratio }
          : {}),
        options: backgroundOptions(parsed.options),
      };
    }
  } catch {}
  cached = { raw, value, blob, url: null };
  return value;
}

export function invalidateBackgroundImage(): void {
  if (cached?.url) URL.revokeObjectURL(cached.url);
  cached = null;
  for (const listener of listeners) listener();
}

/** Another tab changed or cleared the image: its choice is newer than any import still decoding here. */
export function backgroundImageChangedElsewhere(): void {
  importGeneration += 1;
  invalidateBackgroundImage();
}

export function subscribeToBackgroundImage(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function applyBackgroundImageLayer(
  root: HTMLElement,
  theme: ReturnType<typeof backgroundImageTheme> | null,
): void {
  const image = getBackgroundImage();
  const layer = backgroundLayer(
    backgroundOptions(image?.options),
    image?.ratio,
    undefined,
    theme?.limit,
  );
  const textColors = Object.fromEntries(
    Object.keys(PLAIN_TEXT).map((name) => [`${name}Text`, theme?.textColors[name]]),
  );
  for (const [key, value] of Object.entries({ ...layer, ...textColors })) {
    const name = `--app-photo-${key}`;
    if (theme) root.style.setProperty(name, String(value));
    else root.style.removeProperty(name);
  }
  if (!cached?.blob) {
    delete root.dataset.backgroundImage;
    root.style.removeProperty("--app-background-image");
    return;
  }
  // A short object URL keeps the inherited custom property small.
  cached.url ??= URL.createObjectURL(cached.blob);
  root.dataset.backgroundImage = "";
  root.style.setProperty("--app-background-image", `url("${cached.url}")`);
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const [header, data = ""] = dataUrl.split(",", 2);
  const type = /^data:([^;]+)/.exec(header ?? "")?.[1] ?? "image/jpeg";
  const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0));
  return new Blob([bytes], { type });
}

function drawScaled(bitmap: ImageBitmap, maxEdge: number): HTMLCanvasElement {
  const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d")!;
  context.fillStyle = FLATTEN_COLOR;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return canvas;
}

// Remove, or a newer import, while one still decodes: the last action is the one that stays.
let importGeneration = 0;

export async function readBackgroundImage(file: File): Promise<BackgroundImage | undefined> {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image file.");
  if (file.size > MAX_IMAGE_FILE_BYTES) throw new Error("Choose an image smaller than 25 MB.");
  const generation = ++importGeneration;
  const bitmap = await createImageBitmap(file);
  try {
    if (generation !== importGeneration) return;
    let image = "";
    for (const [edge, quality] of [
      [MAX_IMAGE_EDGE, 0.85],
      [1280, 0.75],
    ] as const) {
      image = drawScaled(bitmap, edge).toDataURL("image/jpeg", quality);
      if (image.length <= MAX_STORED_IMAGE_LENGTH) break;
    }
    if (image.length > MAX_STORED_IMAGE_LENGTH)
      throw new Error("That image is too detailed to store.");
    const sample = drawScaled(bitmap, SAMPLE_EDGE);
    const pixels = sample.getContext("2d")!.getImageData(0, 0, sample.width, sample.height).data;
    const palette = extractBackgroundPalette(pixels);
    return { image, palette, ratio: bitmap.width / bitmap.height };
  } finally {
    bitmap.close();
  }
}

/** Samples an image's colors as `readBackgroundImage` does, for one a phone sent without them. */
export async function sampleBackgroundPalette(image: string): Promise<BackgroundPalette> {
  const bitmap = await createImageBitmap(dataUrlToBlob(image));
  try {
    const sample = drawScaled(bitmap, SAMPLE_EDGE);
    return extractBackgroundPalette(
      sample.getContext("2d")!.getImageData(0, 0, sample.width, sample.height).data,
    );
  } finally {
    bitmap.close();
  }
}

export async function saveBackgroundImage(
  source: File | BackgroundImage,
  expected?: BackgroundImage | null,
): Promise<void> {
  const image = "palette" in source ? source : await readBackgroundImage(source);
  if (!image) return;
  // A different tab may have written after React rendered but before its storage event arrives.
  if (expected !== undefined && (cached?.value !== expected || cached.raw !== readRaw())) {
    backgroundImageChangedElsewhere();
    return;
  }
  importGeneration += 1;
  window.localStorage.setItem(BACKGROUND_IMAGE_STORAGE_KEY, JSON.stringify(image));
  saveBootColors(image);
  invalidateBackgroundImage();
}

export function withoutAlpha(color: string): string {
  return color.replace(/\s*\/\s*[^/)]*\)$/, ")");
}

function saveBootColors({ palette, options }: BackgroundImage): void {
  const boot = Object.fromEntries(
    (["light", "dark"] as const).map((appearance) => {
      const { canvas, text, accent } = backgroundImageColors(palette, appearance, options);
      return [appearance, { background: withoutAlpha(canvas), foreground: text, accent }];
    }),
  );
  // Only the splash reads these, so a full quota costs a flash, not the image.
  try {
    window.localStorage.setItem(BACKGROUND_IMAGE_BOOT_STORAGE_KEY, JSON.stringify(boot));
  } catch {}
}

export function removeBackgroundImage(): void {
  importGeneration += 1;
  window.localStorage.removeItem(BACKGROUND_IMAGE_STORAGE_KEY);
  window.localStorage.removeItem(BACKGROUND_IMAGE_BOOT_STORAGE_KEY);
  invalidateBackgroundImage();
}
