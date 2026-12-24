import { converter, formatHex, wcagContrast } from "culori/fn";
import { BUILT_IN_THEMES } from "@t3tools/shared/themePalettes";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  BACKGROUND_IMAGE_BOOT_STORAGE_KEY,
  BACKGROUND_IMAGE_STORAGE_KEY,
  backgroundImageChangedElsewhere,
  backgroundOptions,
  backgroundLayer,
  backgroundImageColors,
  backgroundImageTheme,
  extractBackgroundPalette,
  getBackgroundImage,
  invalidateBackgroundImage,
  removeBackgroundImage,
  saveBackgroundImage,
  type BackgroundPalette,
} from "./backgroundImage";
import { getThemeColorsForMode, withReadableMutedText } from "./themePalette";

const toRgb = converter("rgb");

function pixelsOf(...runs: ReadonlyArray<readonly [count: number, rgb: readonly number[]]>) {
  return Uint8ClampedArray.from(
    runs.flatMap(([count, [r, g, b]]) =>
      Array.from({ length: count }, () => [r!, g!, b!, 255]).flat(),
    ),
  );
}

/** As the browser paints a translucent color over an image pixel, in 8 bits. */
function paintedOver(color: string, pixel: string): string {
  const { r, g, b, alpha = 1 } = toRgb(color)!;
  const under = toRgb(pixel)!;
  const mix = (top: number, bottom: number) => top * alpha + bottom * (1 - alpha);
  return formatHex({ mode: "rgb", r: mix(r, under.r), g: mix(g, under.g), b: mix(b, under.b) });
}

const IMAGES: ReadonlyArray<readonly [string, Uint8ClampedArray]> = [
  ["dark", pixelsOf([700, [12, 18, 40]], [250, [30, 50, 90]], [50, [200, 210, 230]])],
  ["light", pixelsOf([700, [242, 236, 222]], [250, [214, 196, 160]], [50, [40, 34, 28]])],
  ["saturated", pixelsOf([400, [230, 20, 30]], [400, [20, 200, 40]], [200, [250, 230, 0]])],
];

it("keeps legacy photos centered and rejects invalid stored adjustments independently", () => {
  const defaults = backgroundOptions();
  expect(backgroundLayer(defaults, undefined)).toMatchObject({
    backgroundPosition: "50% 50%",
    backgroundSize: "cover",
    filter: "none",
    opacity: 1,
  });
  expect(
    backgroundOptions({ zoom: 450, x: -2, y: 60, blur: 0.5, accent: "red", tintColor: "url(bad)" }),
  ).toEqual({ ...defaults, y: 60 });
});

it("keeps the same focal point, scale and blur in the preview and workspace", () => {
  const options = backgroundOptions({
    layout: "contain",
    zoom: 150,
    x: 20,
    y: 70,
    mirrored: true,
    blur: 10,
    opacity: 45,
  });
  expect(backgroundLayer(options, 2)).toMatchObject({
    backgroundPosition: "80% 70%",
    backgroundSize: "min(150vw, 300vh) auto",
    transform: "scaleX(-1)",
    opacity: 0.45,
    filter: expect.stringContaining("blur(10px)"),
  });
  expect(backgroundLayer(options, 2, 1000)).toMatchObject({
    backgroundSize: "min(150cqw, 300cqh) auto",
    filter: expect.stringContaining("blur(1cqw)"),
  });
});

describe("background image palette", () => {
  it("extracts the same palette from the same pixels", () => {
    const pixels = IMAGES[2]![1];
    const palette = extractBackgroundPalette(pixels);
    expect(palette).toEqual({
      base: "#14c828",
      accent: "#e6141e",
      highlight: "#fae600",
      shadow: "#e6141e",
    } satisfies BackgroundPalette);
    expect(extractBackgroundPalette(Uint8ClampedArray.from(pixels))).toEqual(palette);
  });

  it.each(IMAGES)("keeps text readable over a %s image in both appearances", (_, pixels) => {
    const palette = extractBackgroundPalette(pixels);
    for (const appearance of ["light", "dark"] as const) {
      const colors = backgroundImageColors(palette, appearance);
      const worst = appearance === "dark" ? palette.highlight : palette.shadow;
      const canvas = paintedOver(colors.canvas, worst);
      const sidebar = paintedOver(colors.sidebar, worst);
      expect(wcagContrast(colors.text, canvas)).toBeGreaterThanOrEqual(7);
      for (const muted of [colors.textMuted, colors.mutedForeground]) {
        for (const surface of [canvas, sidebar, colors.messageSurface, colors.sidebarRowSelected]) {
          expect(wcagContrast(muted, surface)).toBeGreaterThanOrEqual(4.5);
        }
      }
      expect(wcagContrast(colors.sidebarForeground, sidebar)).toBeGreaterThanOrEqual(4.5);
      expect(wcagContrast(colors.sidebarMutedForeground, sidebar)).toBeGreaterThanOrEqual(4.5);
      for (const [foreground, background] of [
        [colors.messageForeground, colors.messageSurface],
        [colors.secondaryForeground, colors.secondary],
        [colors.accentForeground, colors.accent],
        [colors.messageActionForeground, colors.messageAction],
        [colors.placeholder, colors.surfaceRaised],
      ] as const) {
        expect(wcagContrast(foreground, background)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it.each(IMAGES)("limits the few spots of a %s image outside the sampled range", (_, pixels) => {
    const palette = extractBackgroundPalette(pixels);
    for (const appearance of ["light", "dark"] as const) {
      const dark = appearance === "dark";
      const { colors, limit, textColors } = backgroundImageTheme(palette, appearance);
      const worst = limit?.color ?? (dark ? "#ffffff" : "#000000");
      expect(limit?.blend ?? (dark ? "darken" : "lighten")).toBe(dark ? "darken" : "lighten");
      expect(wcagContrast(colors.text, paintedOver(colors.canvas, worst))).toBeGreaterThanOrEqual(
        7,
      );
      const sidebar = paintedOver(colors.sidebar, worst);
      for (const color of [
        colors.mutedForeground,
        colors.placeholder,
        colors.errorForeground,
        colors.warningForeground,
        colors.updateForeground,
        ...Object.values(textColors),
      ]) {
        for (const surface of [sidebar, colors.sidebarRowSelected, colors.messageSurface]) {
          expect(wcagContrast(color, surface)).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("covers a fitted photo, and only the photo, with its limit", () => {
    const limit = { color: "#404040", blend: "darken" } as const;
    expect(
      backgroundLayer(backgroundOptions({ layout: "contain" }), 2, undefined, limit),
    ).toMatchObject({
      backgroundBlendMode: "darken, normal",
      backgroundSize: "min(100vw, 200vh) min(50vw, 100vh), min(100vw, 200vh) auto",
    });
  });

  it("keeps text readable when tint reverses the photo’s luminance", () => {
    for (const appearance of ["light", "dark"] as const) {
      const dark = appearance === "dark";
      const channel = dark ? 0 : 255;
      const palette = extractBackgroundPalette(pixelsOf([1, [channel, channel, channel]]));
      const tintColor = dark ? "#ffffff" : "#000000";
      const colors = backgroundImageColors(
        palette,
        appearance,
        backgroundOptions({ tint: 100, tintColor }),
      );
      expect(
        wcagContrast(colors.text, paintedOver(colors.canvas, tintColor)),
      ).toBeGreaterThanOrEqual(7);
      expect(
        wcagContrast(colors.sidebarMutedForeground, paintedOver(colors.sidebar, tintColor)),
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("lets a dark image show through dark mode more than light mode", () => {
    const palette = extractBackgroundPalette(IMAGES[0]![1]);
    const opacity = (appearance: "light" | "dark") =>
      toRgb(backgroundImageColors(palette, appearance).canvas)!.alpha ?? 1;
    expect(opacity("dark")).toBeLessThan(opacity("light"));
  });
});

describe("background image theme", () => {
  it("restores the chosen theme exactly when the image is removed or unreadable", async () => {
    const palette = extractBackgroundPalette(IMAGES[2]![1]);
    const stored = (image: string) => JSON.stringify({ image, palette });
    const storage = new Map<string, string>([
      ["t3code:theme", "grove"],
      ["t3code:theme-appearance-mode", "dark"],
      [BACKGROUND_IMAGE_STORAGE_KEY, stored("data:image/jpeg;base64,!!!")],
    ]);
    const properties = new Map<string, string>();
    const root = {
      dataset: {} as Record<string, string>,
      classList: { add() {}, remove() {}, toggle() {} },
      offsetHeight: 0,
      style: {
        setProperty: (name: string, value: string) => properties.set(name, value),
        removeProperty: (name: string) => properties.delete(name),
      },
    };
    vi.stubGlobal("window", {
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
      matchMedia: () => ({ matches: false }),
      addEventListener() {},
      removeEventListener() {},
    });
    vi.stubGlobal("document", { documentElement: root });
    vi.stubGlobal("requestAnimationFrame", () => 0);
    try {
      await import("./hooks/useTheme");
      const chosen = { themeId: root.dataset.themeId, properties: new Map(properties) };
      expect(chosen.themeId).toBe("grove");
      expect(root.dataset.backgroundImage).toBeUndefined();
      const grove = BUILT_IN_THEMES.find((theme) => theme.id === "grove")!;
      expect(properties.get("--app-theme-muted-foreground")).toBe(
        withReadableMutedText(getThemeColorsForMode(grove, "dark")!).mutedForeground,
      );
      // Base64 of an impossible length passes the pattern but fails to decode.
      storage.set(BACKGROUND_IMAGE_STORAGE_KEY, stored("data:image/jpeg;base64,AAAAA"));
      invalidateBackgroundImage();
      expect({ themeId: root.dataset.themeId, properties }).toEqual(chosen);
      expect(root.dataset.backgroundImage).toBeUndefined();

      storage.set(BACKGROUND_IMAGE_STORAGE_KEY, stored("data:image/jpeg;base64,AAAA"));
      invalidateBackgroundImage();
      expect(root.dataset.themeId).not.toBe("grove");
      expect(root.dataset.backgroundImage).toBe("");
      expect(properties.get("--app-theme-canvas")).toBe(
        backgroundImageColors(palette, "dark").canvas,
      );
      expect(properties.get("--app-photo-successText")).toBe(
        backgroundImageTheme(palette, "dark").textColors.success,
      );

      removeBackgroundImage();
      expect(storage.get("t3code:theme")).toBe("grove");
      expect(root.dataset.backgroundImage).toBeUndefined();
      expect({ themeId: root.dataset.themeId, properties }).toEqual(chosen);
    } finally {
      vi.unstubAllGlobals();
      invalidateBackgroundImage();
    }
  });
});

function stubImageImport(storage: Map<string, string>, failingKey?: string) {
  const contexts: Array<{ fillStyle: string; operations: string[] }> = [];
  const createImageBitmap = vi.fn(async () => ({ width: 400, height: 200, close() {} }));
  vi.stubGlobal("createImageBitmap", createImageBitmap);
  // useTheme, loaded by an earlier test, repaints this root when the image changes.
  const documentElement = {
    dataset: {},
    classList: { add() {}, remove() {}, toggle() {} },
    style: { setProperty() {}, removeProperty() {} },
  };
  vi.stubGlobal("requestAnimationFrame", () => 0);
  vi.stubGlobal("document", {
    documentElement,
    createElement: () => {
      const context = {
        fillStyle: "",
        operations: [] as string[],
        fillRect() {
          this.operations.push(`fill ${this.fillStyle}`);
        },
        drawImage() {
          this.operations.push("draw");
        },
        getImageData: (_x: number, _y: number, width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4).fill(255),
        }),
      };
      contexts.push(context);
      return { width: 0, height: 0, getContext: () => context, toDataURL: () => IMAGE };
    },
  });
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (key === failingKey) throw new DOMException("Quota exceeded", "QuotaExceededError");
        storage.set(key, value);
      },
      removeItem: (key: string) => storage.delete(key),
    },
  });
  return { contexts, createImageBitmap };
}

const IMAGE = "data:image/jpeg;base64,AAAA";
const image = (type: string, size: number) => ({ type, size }) as File;

describe("saving a background image", () => {
  it("refuses files that are not images or are too large, before decoding them", async () => {
    const { createImageBitmap } = stubImageImport(new Map());
    try {
      await expect(saveBackgroundImage(image("text/plain", 10))).rejects.toThrow("image file");
      await expect(saveBackgroundImage(image("image/png", 26 * 1024 * 1024))).rejects.toThrow(
        "25 MB",
      );
      expect(createImageBitmap).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      invalidateBackgroundImage();
    }
  });

  it("keeps the previous image and theme when storage is full", async () => {
    const previous = JSON.stringify({
      image: IMAGE,
      palette: extractBackgroundPalette(IMAGES[0]![1]),
    });
    const storage = new Map([
      ["t3code:theme", "grove"],
      [BACKGROUND_IMAGE_STORAGE_KEY, previous],
    ]);
    stubImageImport(storage, BACKGROUND_IMAGE_STORAGE_KEY);
    try {
      const before = getBackgroundImage();
      await expect(saveBackgroundImage(image("image/png", 1000))).rejects.toThrow("Quota");
      expect(Object.fromEntries(storage)).toEqual({
        "t3code:theme": "grove",
        [BACKGROUND_IMAGE_STORAGE_KEY]: previous,
      });
      expect(getBackgroundImage()).toBe(before);
    } finally {
      vi.unstubAllGlobals();
      invalidateBackgroundImage();
    }
  });

  it("samples the picture as stored: flattened onto one color, with boot colors saved", async () => {
    const storage = new Map<string, string>();
    const { contexts } = stubImageImport(storage);
    try {
      await saveBackgroundImage(image("image/png", 1000));
      expect(contexts.length).toBeGreaterThanOrEqual(2);
      for (const context of contexts) expect(context.operations).toEqual(["fill #ffffff", "draw"]);
      const saved = getBackgroundImage()!;
      expect(saved.palette.base).toBe("#ffffff");
      expect(JSON.parse(storage.get(BACKGROUND_IMAGE_BOOT_STORAGE_KEY)!)).toEqual({
        light: expect.objectContaining({ background: expect.any(String) }),
        dark: expect.objectContaining({ background: expect.any(String) }),
      });
      removeBackgroundImage();
      expect(storage.size).toBe(0);
    } finally {
      vi.unstubAllGlobals();
      invalidateBackgroundImage();
    }
  });

  it("stays removed when Remove is pressed while a replacement is still decoding", async () => {
    const storage = new Map<string, string>();
    const { createImageBitmap } = stubImageImport(storage);
    try {
      await saveBackgroundImage(image("image/png", 1000));
      const bitmap = { width: 400, height: 200, close() {} };
      let finishDecoding!: (decoded: typeof bitmap) => void;
      createImageBitmap.mockImplementationOnce(
        () => new Promise<typeof bitmap>((resolve) => (finishDecoding = resolve)),
      );
      const replacing = saveBackgroundImage(image("image/png", 1000));
      removeBackgroundImage();
      finishDecoding(bitmap);
      await replacing;
      expect(storage.size).toBe(0);
      expect(getBackgroundImage()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      invalidateBackgroundImage();
    }
  });

  it("keeps another tab's removal when an import here finishes decoding afterwards", async () => {
    const storage = new Map<string, string>();
    const { createImageBitmap } = stubImageImport(storage);
    try {
      await saveBackgroundImage(image("image/png", 1000));
      const bitmap = { width: 400, height: 200, close() {} };
      let finishDecoding!: (decoded: typeof bitmap) => void;
      createImageBitmap.mockImplementationOnce(
        () => new Promise<typeof bitmap>((resolve) => (finishDecoding = resolve)),
      );
      const replacing = saveBackgroundImage(image("image/png", 1000));
      // The other tab removed the image; this tab only hears the storage event.
      storage.clear();
      backgroundImageChangedElsewhere();
      finishDecoding(bitmap);
      await replacing;
      expect(storage.size).toBe(0);
      expect(getBackgroundImage()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
      invalidateBackgroundImage();
    }
  });
});
