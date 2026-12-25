import {
  ClientSettingsSchema,
  DEFAULT_CLIENT_SETTINGS,
  type ClientSettings,
} from "@t3tools/contracts/settings";
import {
  deviceOnlyChange,
  type ImageSyncChoice,
  planSettingsSync,
  type SettingsSyncHost,
  type SettingsSyncInput,
  type SettingsSyncPlan,
  stampSyncedSettingChanges,
  SYNCED_IMAGE_SETTING_KEY,
  type SyncedImageConsent,
} from "@t3tools/client-runtime/state/settings-sync";
import * as Schema from "effect/Schema";

import type { Preferences } from "../persistence/mobile-preferences";
import { isMobileBackground } from "./backgroundImage";

/** Preferences that mean what a synced web setting means, mapped to that setting's name. */
export const MOBILE_SYNCED_SETTINGS = {
  language: "language",
  usageLimitsShowUsed: "usageLimitsShowUsed",
  mathRenderingEnabled: "mathRenderingEnabled",
  toolCallVisibility: "toolCallVisibility",
  followUpBehavior: "followUpBehavior",
  readAloud: "readAloud",
  browserSearchEngine: "browserSearchEngine",
  boringSidebarEnabled: "boringSidebarEnabled",
  workingShelfEnabled: "sidebarWorkingShelfEnabled",
  threadRowLayout: "sidebarRowLayout",
  threadRowLayoutSetAt: "sidebarRowLayoutSetAt",
} as const satisfies Partial<Record<keyof Preferences, keyof ClientSettings>>;

const ENTRIES = Object.entries(MOBILE_SYNCED_SETTINGS) as ReadonlyArray<
  readonly [keyof typeof MOBILE_SYNCED_SETTINGS, keyof ClientSettings]
>;
// The background syncs as the web client's appearance setting of the same name.
const SYNCED_KEYS: readonly string[] = [...ENTRIES.map(([, key]) => key), SYNCED_IMAGE_SETTING_KEY];
const DEFAULTS = { ...DEFAULT_CLIENT_SETTINGS, [SYNCED_IMAGE_SETTING_KEY]: null };
const guards = new Map<string, (value: unknown) => boolean>([
  ...ENTRIES.map(([, key]) => [key, Schema.is(ClientSettingsSchema.fields[key])] as const),
  [SYNCED_IMAGE_SETTING_KEY, (value) => value === null || isMobileBackground(value)],
]);

/** An unset preference reads as the default it shares with the web client. */
function syncedValues(preferences: Preferences): Record<string, unknown> {
  return {
    ...Object.fromEntries(
      ENTRIES.map(([mobile, synced]) => [
        synced,
        preferences[mobile] ?? DEFAULT_CLIENT_SETTINGS[synced],
      ]),
    ),
    [SYNCED_IMAGE_SETTING_KEY]: preferences.backgroundImage ?? null,
  };
}

/** A person's change to a synced preference is stamped so it wins on their other devices. */
export function withSyncStamps(
  current: Preferences,
  patch: Partial<Preferences>,
): Partial<Preferences> {
  // A patch that sets versions itself comes from sync, which must not stamp what it adopts.
  if (patch.syncedSettingVersions !== undefined) return patch;
  const next = { ...current, ...patch };
  const versions = stampSyncedSettingChanges({
    keys: SYNCED_KEYS,
    previous: syncedValues(current),
    next: syncedValues(next),
    versions: current.syncedSettingVersions ?? {},
    deviceOnly: next.deviceOnlySettings ?? [],
    now: Date.now(),
  });
  return versions ? { ...patch, syncedSettingVersions: versions } : patch;
}

/**
 * What to adopt from the hosts, as a preferences patch, and what to send each host.
 * `plan` is where the background consent comes in.
 */
export function planMobileSettingsSync(
  preferences: Preferences,
  hosts: readonly SettingsSyncHost[],
  plan: (input: SettingsSyncInput) => SettingsSyncPlan = planSettingsSync,
) {
  const planned = plan({
    keys: SYNCED_KEYS,
    local: syncedValues(preferences),
    defaults: DEFAULTS,
    versions: preferences.syncedSettingVersions ?? {},
    deviceOnly: preferences.deviceOnlySettings ?? [],
    hosts,
    isValid: (key, value) => guards.get(key)?.(value) ?? false,
    now: Date.now(),
  });
  const adopt = Object.fromEntries(
    [...ENTRIES, [SYNCED_IMAGE_SETTING_KEY, SYNCED_IMAGE_SETTING_KEY] as const].flatMap(
      ([mobile, synced]) =>
        Object.hasOwn(planned.adopt, synced) ? [[mobile, planned.adopt[synced]]] : [],
    ),
  ) as Partial<Preferences>;
  return { ...planned, adopt };
}

/** This phone's answers about other devices' backgrounds, as the consent reads them. */
export function mobileImageConsent(preferences: Preferences): Omit<SyncedImageConsent, "accepted"> {
  return {
    confirmDownload: preferences.backgroundSyncConfirmDownload ?? true,
    declined: preferences.backgroundSyncDeclinedHash ?? "",
    hasImage: (hash) => preferences.backgroundImage?.hash === hash,
  };
}

/** The preferences an answer about a background changes. */
export function backgroundSyncChoicePatch(
  current: Preferences,
  choice: ImageSyncChoice,
): Partial<Preferences> {
  return {
    ...(choice.confirmUpload === false ? { backgroundSyncConfirmUpload: false } : {}),
    ...(choice.confirmDownload === false ? { backgroundSyncConfirmDownload: false } : {}),
    ...(choice.declinedHash === undefined
      ? {}
      : { backgroundSyncDeclinedHash: choice.declinedHash }),
    ...(choice.deviceOnly
      ? deviceOnlyChange(
          {
            deviceOnlySettings: current.deviceOnlySettings ?? [],
            syncedSettingVersions: current.syncedSettingVersions ?? {},
          },
          [SYNCED_IMAGE_SETTING_KEY],
          true,
        )
      : {}),
  };
}

/** Whether the person told this phone not to ask before a background moves. */
export function backgroundsMoveWithoutAsking(preferences: Preferences): boolean {
  return (
    preferences.backgroundSyncConfirmUpload === false ||
    preferences.backgroundSyncConfirmDownload === false
  );
}

/** Asks again before backgrounds move, including about one declined before. */
export const ASK_BEFORE_BACKGROUNDS_MOVE = {
  backgroundSyncConfirmUpload: true,
  backgroundSyncConfirmDownload: true,
  backgroundSyncDeclinedHash: "",
} as const satisfies Partial<Preferences>;
