import type { ReloadScreenOptions } from "expo-updates";
import * as Atom from "effect/reactivity/Atom";
import { Image } from "react-native";

import { T3_CODE_BRAND_MARK_SOURCE } from "../../components/brandAssets";
import { appAtomRegistry } from "../../state/atom-registry";
import { currentThemeColor } from "../settings/appearance/AppearancePreferencesProvider";

export const UPDATE_LOGO_SIZE = 64;
const READ_MS = 1_000;

/** The app is about to restart into its own update while the person looks at it. */
export const appRestartingAtom = Atom.make(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:app-restarting"),
);

/**
 * Says that the app is updating, for long enough to read. The reload that follows takes the screen
 * down with the app; the options let the system keep its colour and logo up until the new code draws.
 * Android cannot load a logo that came with the installed app, and puts its spinner there instead.
 */
export async function showAppRestart(): Promise<ReloadScreenOptions> {
  appAtomRegistry.set(appRestartingAtom, true);
  await new Promise((resolve) => setTimeout(resolve, READ_MS));
  const url = Image.resolveAssetSource(T3_CODE_BRAND_MARK_SOURCE)?.uri;
  return {
    backgroundColor: currentThemeColor("--color-screen"),
    spinner: { enabled: !url, color: currentThemeColor("--color-foreground") },
    ...(url && { image: { url, width: UPDATE_LOGO_SIZE, height: UPDATE_LOGO_SIZE } }),
  };
}

export function hideAppRestart(): void {
  appAtomRegistry.set(appRestartingAtom, false);
}
