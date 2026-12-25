import { SYNCED_APPEARANCE_SETTING_KEYS } from "@t3tools/contracts/settings";
import {
  syncedBackgroundImageBytes,
  syncedBackgroundImageHash,
} from "@t3tools/shared/syncedBackgroundImage";

import {
  getBackgroundImage,
  isBackgroundPalette,
  removeBackgroundImage,
  sampleBackgroundPalette,
  saveBackgroundImage,
  subscribeToBackgroundImage,
  type BackgroundOptions,
  type BackgroundPalette,
} from "./backgroundImage";
import {
  subscribeRenderedAppearance,
  themeStorageChanged,
  THEME_STORAGE_KEY,
} from "./hooks/useTheme";
import {
  CUSTOM_THEMES_STORAGE_KEY,
  subscribeToCustomThemes,
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_FOLLOW_SYSTEM_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
} from "./themePalette";

/** Theme choices sync as the text this device stores, so any theme they name comes along. */
const STORED_THEME_SETTINGS = {
  theme: THEME_STORAGE_KEY,
  themeAppearanceMode: THEME_APPEARANCE_MODE_STORAGE_KEY,
  themeFollowSystem: THEME_FOLLOW_SYSTEM_STORAGE_KEY,
  themeHalves: THEME_HALVES_STORAGE_KEY,
  customThemes: CUSTOM_THEMES_STORAGE_KEY,
} as const;

/**
 * The background as it syncs: the image by hash and size, with its colors and framing.
 * A phone cannot sample colors, so one it sends has no palette until a web client adds it.
 */
type SyncedBackground = {
  readonly hash: string;
  readonly bytes: number;
  readonly palette?: BackgroundPalette;
  readonly ratio?: number;
  readonly options?: BackgroundOptions;
};

export const SYNCED_APPEARANCE_DEFAULTS: Readonly<Record<string, unknown>> = Object.fromEntries(
  SYNCED_APPEARANCE_SETTING_KEYS.map((key) => [key, null]),
);

let lastHash: { readonly image: string; readonly hash: string } | null = null;
function imageHash(image: string): string {
  if (lastHash?.image !== image) lastHash = { image, hash: syncedBackgroundImageHash(image) };
  return lastHash.hash;
}

function readStored(storageKey: string): string | null {
  try {
    return window.localStorage.getItem(storageKey);
  } catch {
    return null;
  }
}

/** This device's theme and background, keyed as the synced settings name them. */
export function readSyncedAppearance(): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const [key, storageKey] of Object.entries(STORED_THEME_SETTINGS)) {
    values[key] = readStored(storageKey);
  }
  const background = getBackgroundImage();
  values.backgroundImage =
    background === null
      ? null
      : ({
          hash: imageHash(background.image),
          bytes: syncedBackgroundImageBytes(background.image),
          palette: background.palette,
          ...(background.ratio === undefined ? {} : { ratio: background.ratio }),
          ...(background.options === undefined ? {} : { options: background.options }),
        } satisfies SyncedBackground);
  return values;
}

export function isSyncedAppearanceValue(key: string, value: unknown): boolean {
  if (key !== "backgroundImage") return value === null || typeof value === "string";
  if (value === null) return true;
  if (typeof value !== "object") return false;
  const { hash, palette } = value as Record<string, unknown>;
  return typeof hash === "string" && (palette === undefined || isBackgroundPalette(palette));
}

/** This device's background image, if it is the one with this hash. */
export function localBackgroundImage(hash: string): string | null {
  const background = getBackgroundImage();
  return background !== null && imageHash(background.image) === hash ? background.image : null;
}

/** Takes theme and background values from the hosts; `image` is the background's, when new. */
export async function applySyncedAppearance(
  values: Readonly<Record<string, unknown>>,
  image: string | null,
  samplePalette: (image: string) => Promise<BackgroundPalette> = sampleBackgroundPalette,
): Promise<void> {
  for (const [key, storageKey] of Object.entries(STORED_THEME_SETTINGS)) {
    if (!Object.hasOwn(values, key)) continue;
    const value = values[key];
    if (typeof value === "string") window.localStorage.setItem(storageKey, value);
    else window.localStorage.removeItem(storageKey);
    themeStorageChanged(storageKey);
  }
  if (!Object.hasOwn(values, "backgroundImage")) return;
  const background = values.backgroundImage as SyncedBackground | null;
  if (background === null) {
    removeBackgroundImage();
    return;
  }
  const source = image ?? localBackgroundImage(background.hash);
  if (source === null) throw new Error("The synced background image is not on this device.");
  const { hash: _hash, bytes: _bytes, palette, ...rest } = background;
  await saveBackgroundImage({
    image: source,
    palette: palette ?? (await samplePalette(source)),
    ...rest,
  });
}

export function subscribeToSyncedAppearance(listener: () => void): () => void {
  const unsubscribes = [
    subscribeRenderedAppearance(listener),
    subscribeToCustomThemes(listener),
    subscribeToBackgroundImage(listener),
  ];
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
