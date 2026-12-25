import type { PrivacyPreferences } from "@t3tools/contracts/settings";

export const DEFAULT_PRIVACY_PREFERENCES: PrivacyPreferences = {
  productAnalytics: false,
  diagnosticExports: false,
  connect: false,
  activityPublishing: false,
  externalIcons: false,
  remoteMedia: false,
  codexReporting: false,
  claudeReporting: false,
};

declare global {
  var __t3PrivacyPreferences: PrivacyPreferences | undefined;
}

export const getPrivacyPreferences = (): PrivacyPreferences =>
  globalThis.__t3PrivacyPreferences ?? DEFAULT_PRIVACY_PREFERENCES;

export const setPrivacyPreferences = (preferences: PrivacyPreferences): void => {
  globalThis.__t3PrivacyPreferences = preferences;
};

export function allowsDirectMedia(
  rawUrl: string,
  localOrigins: ReadonlyArray<string> = [],
): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.protocol === "data:" || url.protocol === "blob:") return true;
    if (url.protocol !== "http:" && url.protocol !== "https:") return false;
    return (
      getPrivacyPreferences().remoteMedia ||
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
      localOrigins.includes(url.origin)
    );
  } catch {
    return false;
  }
}

/**
 * Only the switches the draft changes, or null when it changes none. Saving just these keeps
 * another client's newer change to a different switch, such as an opt-out.
 */
export function privacyChanges(
  saved: PrivacyPreferences,
  draft: Partial<PrivacyPreferences>,
): Partial<PrivacyPreferences> | null {
  const changes = Object.fromEntries(
    Object.entries(draft).filter(
      ([key, value]) => saved[key as keyof PrivacyPreferences] !== value,
    ),
  ) as Partial<PrivacyPreferences>;
  return Object.keys(changes).length > 0 ? changes : null;
}
