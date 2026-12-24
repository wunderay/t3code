import { Platform, useWindowDimensions } from "react-native";

import { resolveComposerTextRole, resolveScaledTextRole } from "../../../lib/appearancePreferences";
import { MOBILE_TYPOGRAPHY } from "../../../lib/typography";
import { useAppearancePreferences } from "./AppearancePreferencesProvider";

export interface ScaledTextRole {
  readonly fontSize: number;
  readonly lineHeight: number;
}

export interface ComposerTextRole extends ScaledTextRole {
  readonly fontFamily: string;
}

/** Avoid CSS-variable subscriptions so palette-only setTheme calls remain native-only. */
export function useScaledTextRole(role: keyof typeof MOBILE_TYPOGRAPHY): ScaledTextRole {
  const { appearance } = useAppearancePreferences();
  return resolveScaledTextRole(role, appearance.baseFontSize);
}

/** The prompt box's text: body metrics at the prompt size, in the prompt font. */
export function useComposerTextRole(): ComposerTextRole {
  const { appearance, promptFontFamily } = useAppearancePreferences();
  const { fontScale } = useWindowDimensions();
  const body = resolveScaledTextRole("body", appearance.promptFontSize);
  return { ...resolveComposerTextRole(body, fontScale, Platform.OS), fontFamily: promptFontFamily };
}
