import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { BACKGROUND_IMAGE_STORAGE_KEY } from "./backgroundImage";
import { THEME_HALVES_STORAGE_KEY } from "./themePalette";

const PALETTE = { base: "#102030", accent: "#405060", highlight: "#708090", shadow: "#000000" };
const IMAGE = "data:image/jpeg;base64,AAAA";

let storage: Map<string, string>;

beforeEach(() => {
  vi.resetModules();
  storage = new Map();
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal("document", {
    documentElement: {
      dataset: {},
      classList: { add() {}, remove() {}, toggle() {} },
      offsetHeight: 0,
      style: { setProperty() {}, removeProperty() {} },
    },
  });
  vi.stubGlobal("requestAnimationFrame", () => 0);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("carries a theme and background as one device stores them to another", async () => {
  storage.set("t3code:theme", "grove");
  storage.set("t3code:theme-appearance-mode", "dark");
  storage.set(BACKGROUND_IMAGE_STORAGE_KEY, JSON.stringify({ image: IMAGE, palette: PALETTE }));
  const laptop = await import("./appearanceSync");
  const sent = laptop.readSyncedAppearance();
  expect(sent.theme).toBe("grove");
  expect(sent.backgroundImage).toMatchObject({ palette: PALETTE });
  expect(JSON.stringify(sent)).not.toContain(IMAGE);

  storage = new Map([[THEME_HALVES_STORAGE_KEY, "{}"]]);
  vi.resetModules();
  const phone = await import("./appearanceSync");
  await phone.applySyncedAppearance({ ...sent, themeHalves: null }, IMAGE);
  expect(storage.get("t3code:theme")).toBe("grove");
  expect(storage.has(THEME_HALVES_STORAGE_KEY)).toBe(false);
  expect(phone.readSyncedAppearance()).toEqual({ ...sent, themeHalves: null });
});

it("will not show a background whose image never arrived", async () => {
  const phone = await import("./appearanceSync");
  await expect(
    phone.applySyncedAppearance({ backgroundImage: { hash: "missing", palette: PALETTE } }, null),
  ).rejects.toThrow();
  expect(phone.readSyncedAppearance().backgroundImage).toBeNull();
});

it("samples the colors of a background a phone sent without them", async () => {
  const laptop = await import("./appearanceSync");
  const sampled: string[] = [];
  await laptop.applySyncedAppearance(
    { backgroundImage: { hash: "abc", bytes: 3, ratio: 1.5 } },
    IMAGE,
    async (image) => {
      sampled.push(image);
      return PALETTE;
    },
  );
  expect(sampled).toEqual([IMAGE]);
  expect(JSON.parse(storage.get(BACKGROUND_IMAGE_STORAGE_KEY)!)).toMatchObject({
    image: IMAGE,
    palette: PALETTE,
    ratio: 1.5,
  });
});

it("refuses a synced background with colors it cannot draw", async () => {
  const { isSyncedAppearanceValue } = await import("./appearanceSync");
  expect(isSyncedAppearanceValue("backgroundImage", { hash: "abc", palette: PALETTE })).toBe(true);
  expect(isSyncedAppearanceValue("backgroundImage", { hash: "abc" })).toBe(true);
  expect(isSyncedAppearanceValue("backgroundImage", { hash: "abc", palette: "red" })).toBe(false);
  expect(isSyncedAppearanceValue("backgroundImage", "abc")).toBe(false);
  expect(isSyncedAppearanceValue("theme", 3)).toBe(false);
  expect(isSyncedAppearanceValue("theme", null)).toBe(true);
});
