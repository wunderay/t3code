import {
  errorDisplayMessage,
  thrownErrorMessage,
  safeErrorLogAttributes,
} from "@t3tools/client-runtime/errors";
import { useRef, useSyncExternalStore, use } from "react";
import { useSyncExternalStoreWithSelector } from "use-sync-external-store/with-selector";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderInstanceMutation,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import {
  DEFAULT_SERVER_SETTINGS,
  requiredScopesForServerSettingsPatch,
  ServerSettings,
  DEFAULT_CLIENT_SETTINGS,
  type ServerSettingsPatch,
  type ClientSettingsPatch,
  type ClientSettings,
  type EnvironmentIdentificationMode,
  type UnifiedSettings,
  ClientSettingsSchema,
  SYNCED_APPEARANCE_SETTING_KEYS,
  SYNCED_CLIENT_SETTING_KEYS,
  SYNCED_SETTING_KEYS,
} from "@t3tools/contracts/settings";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ensureLocalApi } from "~/localApi";
import { subscribeBrowserClientSettingsWrites } from "~/clientPersistenceStorage";
import {
  getThemeDefinition,
  getThemePreviewSidebarArtwork,
  resolveThemeHalf,
  subscribeToThemePreview,
  themeAllowsSidebarArtwork,
} from "~/themePalette";
import {
  modelPreferencesMigrationPatch,
  resolveModelPreferences,
} from "@t3tools/shared/serverSettings";
import * as Equal from "effect/Equal";
import * as Struct from "effect/Struct";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { toastManager } from "~/components/ui/toast";
import { isHostedStaticApp } from "~/hostedPairing";
import { environmentCatalog } from "~/connection/catalog";
import { primaryServerSettingsAtom, serverEnvironment } from "~/state/server";
import { useEnvironments, usePrimaryEnvironment } from "~/state/environments";
import { useAtomCommand } from "~/state/use-atom-command";
import { useTheme } from "./useTheme";
import { type M, useMessages, msg } from "gt-react";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  environmentSession,
  sessionHasScope,
} from "~/state/session";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  deviceOnlyChange,
  makeImageSyncConsent,
  makeSettingsSyncRunner,
  receiveSyncedImage,
  sendSyncedSettings,
  SYNCED_IMAGE_SETTING_KEY,
  syncCallOutcome,
  syncedImageHash,
  type SettingsSyncHost,
  stampSyncedSettingChanges,
} from "@t3tools/client-runtime/state/settings-sync";
import {
  applySyncedAppearance,
  isSyncedAppearanceValue,
  localBackgroundImage,
  readSyncedAppearance,
  subscribeToSyncedAppearance,
  SYNCED_APPEARANCE_DEFAULTS,
} from "~/appearanceSync";
import { askBackgroundSync } from "~/backgroundSyncPrompt";
import * as Schema from "effect/Schema";

const CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE = "[CLIENT_SETTINGS]";

type UnifiedSettingsPatch = ServerSettingsPatch & ClientSettingsPatch;

const clientSettingsListeners = new Set<() => void>();
const clientSettingsHydrationListeners = new Set<() => void>();
type ClientSettingsHydrationStatus = "pending" | "ready" | "failed" | "retrying";
let clientSettingsSnapshot = DEFAULT_CLIENT_SETTINGS;
let clientSettingsHydrationStatus: ClientSettingsHydrationStatus = "pending";
let clientSettingsHydrationPromise: Promise<void> | null = null;
let clientSettingsHydrationGeneration = 0;
let clientSettingsPersistenceQueue: Promise<void> = Promise.resolve();
let deferredClientSettingsPatchCount = 0;
let unsubscribeOtherTabClientSettings: (() => void) | null = null;

function emitClientSettingsChange() {
  for (const listener of clientSettingsListeners) {
    listener();
  }
}

function emitClientSettingsHydrationChange() {
  for (const listener of clientSettingsHydrationListeners) {
    listener();
  }
}

function getClientSettingsSnapshot(): ClientSettings {
  return clientSettingsSnapshot;
}

function replaceClientSettingsSnapshot(settings: ClientSettings): void {
  clientSettingsSnapshot = settings;
  emitClientSettingsChange();
}

function setClientSettingsHydrationStatus(nextStatus: ClientSettingsHydrationStatus): void {
  if (clientSettingsHydrationStatus === nextStatus) {
    return;
  }
  clientSettingsHydrationStatus = nextStatus;
  emitClientSettingsHydrationChange();
}

export function subscribeClientSettings(listener: () => void): () => void {
  clientSettingsListeners.add(listener);
  void hydrateClientSettings().catch(() => undefined);
  return () => {
    clientSettingsListeners.delete(listener);
  };
}

export function getClientSettingsHydratedSnapshot(): boolean {
  return clientSettingsHydrationStatus === "ready";
}

function getClientSettingsHydrationStatusSnapshot(): ClientSettingsHydrationStatus {
  return clientSettingsHydrationStatus;
}

export function subscribeClientSettingsHydration(listener: () => void): () => void {
  clientSettingsHydrationListeners.add(listener);
  void hydrateClientSettings().catch(() => undefined);
  return () => {
    clientSettingsHydrationListeners.delete(listener);
  };
}

async function hydrateClientSettings(): Promise<void> {
  if (clientSettingsHydrationStatus === "ready") {
    return;
  }
  if (clientSettingsHydrationPromise) {
    return clientSettingsHydrationPromise;
  }

  const hydrationGeneration = clientSettingsHydrationGeneration;
  setClientSettingsHydrationStatus(
    clientSettingsHydrationStatus === "failed" || clientSettingsHydrationStatus === "retrying"
      ? "retrying"
      : "pending",
  );
  const nextHydration = (async () => {
    try {
      const persistedSettings = await ensureLocalApi().persistence.getClientSettings();
      if (hydrationGeneration !== clientSettingsHydrationGeneration) {
        return;
      }
      if (persistedSettings) {
        replaceClientSettingsSnapshot({ ...DEFAULT_CLIENT_SETTINGS, ...persistedSettings });
      }
      unsubscribeOtherTabClientSettings ??= subscribeBrowserClientSettingsWrites(
        refreshClientSettingsFromOtherTab,
      );
      setClientSettingsHydrationStatus("ready");
    } catch (error) {
      if (hydrationGeneration === clientSettingsHydrationGeneration) {
        setClientSettingsHydrationStatus("failed");
      }
      console.error(`${CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE} hydrate failed`, {
        operation: "hydrate",
        ...safeErrorLogAttributes(error),
      });
      throw error;
    }
  })();

  const hydrationPromise = nextHydration.finally(() => {
    if (clientSettingsHydrationPromise === hydrationPromise) {
      clientSettingsHydrationPromise = null;
    }
  });
  clientSettingsHydrationPromise = hydrationPromise;

  return clientSettingsHydrationPromise;
}

function refreshClientSettingsFromOtherTab(): void {
  void enqueueClientSettingsPersistence(async () => {
    const persistedSettings = await ensureLocalApi().persistence.getClientSettings();
    if (persistedSettings) {
      replaceClientSettingsSnapshot({ ...DEFAULT_CLIENT_SETTINGS, ...persistedSettings });
    }
  }).catch((error) => {
    console.error(`${CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE} refresh failed`, {
      operation: "refresh",
      ...safeErrorLogAttributes(error),
    });
  });
}

const defaultClientSettingsPersistence = (settings: ClientSettings): Promise<void> =>
  ensureLocalApi().persistence.setClientSettings(settings);

function enqueueClientSettingsPersistence<A>(work: () => Promise<A>): Promise<A> {
  const result = clientSettingsPersistenceQueue.then(work);
  clientSettingsPersistenceQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export function persistClientSettingsPatch(
  patch: ClientSettingsPatch,
  persist: (settings: ClientSettings) => Promise<void> = defaultClientSettingsPersistence,
): Promise<void> {
  // Patches queued before hydration must publish before newer optimistic patches.
  const deferPatch =
    clientSettingsHydrationStatus !== "ready" || deferredClientSettingsPatchCount > 0;
  if (deferPatch) {
    deferredClientSettingsPatchCount += 1;
  } else {
    const current = getClientSettingsSnapshot();
    replaceClientSettingsSnapshot(withSyncStamps(current, { ...current, ...patch }));
  }
  return enqueueClientSettingsPersistence(async () => {
    if (deferPatch) {
      try {
        if (clientSettingsHydrationStatus !== "ready") {
          await hydrateClientSettings();
        }
      } finally {
        deferredClientSettingsPatchCount -= 1;
      }
    }
    // Also reapplies an optimistic patch that a refresh from another tab replaced.
    const current = getClientSettingsSnapshot();
    if (
      !Object.entries(patch).every(([key, value]) => current[key as keyof ClientSettings] === value)
    ) {
      replaceClientSettingsSnapshot(withSyncStamps(current, { ...current, ...patch }));
    }
    await persist(getClientSettingsSnapshot());
  }).catch((error) => {
    console.error(`${CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE} persist failed`, {
      operation: "persist",
      ...safeErrorLogAttributes(error),
    });
  });
}

/** A person's change to a synced setting is stamped so it wins on their other devices. */
function withSyncStamps(previous: ClientSettings, next: ClientSettings): ClientSettings {
  const versions = stampSyncedSettingChanges({
    keys: SYNCED_CLIENT_SETTING_KEYS,
    previous,
    next,
    versions: next.syncedSettingVersions,
    deviceOnly: next.deviceOnlySettings,
    now: Date.now(),
  });
  return versions ? { ...next, syncedSettingVersions: versions } : next;
}

/** Reapply to newer snapshots after pending writes to avoid losing concurrent changes. */
export function persistClientSettingsUpdate(
  update: (current: ClientSettings) => ClientSettings,
  persist: (settings: ClientSettings) => Promise<void> = defaultClientSettingsPersistence,
): Promise<ClientSettings> {
  return updateClientSettingsSnapshot(update, persist, true);
}

async function updateClientSettingsSnapshot(
  update: (current: ClientSettings) => ClientSettings,
  persist: (settings: ClientSettings) => Promise<void>,
  stamp: boolean,
): Promise<ClientSettings> {
  return enqueueClientSettingsPersistence(async () => {
    if (clientSettingsHydrationStatus !== "ready") {
      await hydrateClientSettings();
    }
    for (;;) {
      const current = getClientSettingsSnapshot();
      const next = stamp ? withSyncStamps(current, update(current)) : update(current);
      await persist(next);
      if (getClientSettingsSnapshot() === current) {
        replaceClientSettingsSnapshot(next);
        return next;
      }
    }
  });
}

const SERVER_SETTINGS_KEYS = new Set<string>(Struct.keys(ServerSettings.fields));

function splitPatch(patch: UnifiedSettingsPatch): {
  serverPatch: ServerSettingsPatch;
  clientPatch: ClientSettingsPatch;
} {
  const serverPatch: Record<string, unknown> = {};
  const clientPatch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (SERVER_SETTINGS_KEYS.has(key)) {
      serverPatch[key] = value;
    } else {
      clientPatch[key] = value;
    }
  }
  return {
    serverPatch: serverPatch as ServerSettingsPatch,
    clientPatch: clientPatch as ClientSettingsPatch,
  };
}

export function getClientSettings(): ClientSettings {
  return getClientSettingsSnapshot();
}

export function isClientSettingsHydrated(): boolean {
  return getClientSettingsHydratedSnapshot();
}

/** Failed reads reject and remain retryable so defaults cannot overwrite saved preferences. */
export function ensureClientSettingsHydrated(): Promise<void> {
  return hydrateClientSettings();
}

export function useClientSettingsHydrated(): boolean {
  return useSyncExternalStore(
    subscribeClientSettingsHydration,
    getClientSettingsHydratedSnapshot,
    () => false,
  );
}

export function useClientSettingsHydrationStatus(): ClientSettingsHydrationStatus {
  return useSyncExternalStore(
    subscribeClientSettingsHydration,
    getClientSettingsHydrationStatusSnapshot,
    () => "pending",
  );
}

const getDefaultClientSettings = () => DEFAULT_CLIENT_SETTINGS;
const selectWholeClientSettings = (settings: ClientSettings) => settings;

/** Structurally equal selections retain their reference and skip rendering. */
export function useClientSettings<T = ClientSettings>(
  selector?: (settings: ClientSettings) => T,
): T {
  return useSyncExternalStoreWithSelector(
    subscribeClientSettings,
    getClientSettingsSnapshot,
    getDefaultClientSettings,
    selector ?? (selectWholeClientSettings as (settings: ClientSettings) => T),
    Equal.equals,
  );
}

export function mergeEnvironmentSettings(
  serverSettings: ServerSettings,
  clientSettings: ClientSettings,
): UnifiedSettings {
  // Older untyped adapters can return retired client keys; server values must win.
  return {
    ...clientSettings,
    ...serverSettings,
    ...resolveModelPreferences(serverSettings, clientSettings),
  };
}

const selectLegacyModelPreferences = (settings: ClientSettings) => ({
  favorites: settings.favorites,
  providerModelPreferences: settings.providerModelPreferences,
});

// Servers that predate `migrateModelPreferences` drop it and keep reporting null favorites.
const attemptedMigrationGenerations = new Map<EnvironmentId, number>();

const modelPreferencesMigrationTargetsAtom = Atom.make((get) =>
  [...get(environmentCatalog.catalogValueAtom).entries.keys()].flatMap((environmentId) => {
    const generation = Option.match(
      AsyncResult.value(get(environmentCatalog.stateAtom(environmentId))),
      {
        onNone: () => null,
        onSome: (connection) => (connection.phase === "connected" ? connection.generation : null),
      },
    );
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    return generation === null || settings === null
      ? []
      : [{ environmentId, generation, settings }];
  }),
).pipe(Atom.withLabel("web-model-preferences-migration-targets"));

function migrateModelPreferences(): void {
  if (clientSettingsHydrationStatus !== "ready") return;
  for (const { environmentId, generation, settings } of appAtomRegistry.get(
    modelPreferencesMigrationTargetsAtom,
  )) {
    if (attemptedMigrationGenerations.get(environmentId) === generation) continue;
    const patch = modelPreferencesMigrationPatch(settings, clientSettingsSnapshot);
    if (!patch) continue;
    attemptedMigrationGenerations.set(environmentId, generation);
    void runAtomCommand(
      appAtomRegistry,
      serverEnvironment.updateSettings,
      { environmentId, input: { patch } },
      { reportFailure: false },
    );
  }
}

/** Moves this client's legacy model preferences onto each server, once per connection. */
export function startModelPreferencesMigration(): () => void {
  const unsubscribes = [
    appAtomRegistry.subscribe(modelPreferencesMigrationTargetsAtom, migrateModelPreferences),
    subscribeClientSettings(migrateModelPreferences),
    subscribeClientSettingsHydration(migrateModelPreferences),
  ];
  migrateModelPreferences();
  return () => {
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

const syncedClientSettingGuards = new Map(
  SYNCED_CLIENT_SETTING_KEYS.map((key) => [
    key as string,
    Schema.is(ClientSettingsSchema.fields[key]),
  ]),
);

const settingsSyncHostsAtom = Atom.make((get) =>
  get(modelPreferencesMigrationTargetsAtom).map(({ environmentId, generation, settings }) => ({
    environmentId,
    generation,
    synced: settings.syncedClientSettings,
    mayConfigure: sessionHasScope(
      get(environmentSession.sessionStateAtom(environmentId)),
      AuthSettingsWriteScope,
    ),
  })),
).pipe(Atom.withLabel("web-settings-sync-hosts"));

const SYNCED_DEFAULTS = { ...DEFAULT_CLIENT_SETTINGS, ...SYNCED_APPEARANCE_DEFAULTS };
const APPEARANCE_KEYS = new Set<string>(SYNCED_APPEARANCE_SETTING_KEYS);

let rerunClientSettingsSync: (() => void) | null = null;

const backgroundConsent = makeImageSyncConsent({
  ask: askBackgroundSync,
  save: ({ confirmUpload, confirmDownload, declinedHash, deviceOnly }) =>
    void persistClientSettingsUpdate((current) => ({
      ...current,
      ...(confirmUpload === undefined ? {} : { backgroundSyncConfirmUpload: confirmUpload }),
      ...(confirmDownload === undefined ? {} : { backgroundSyncConfirmDownload: confirmDownload }),
      ...(declinedHash === undefined ? {} : { backgroundSyncDeclinedHash: declinedHash }),
      ...(deviceOnly ? deviceOnlyChange(current, [SYNCED_IMAGE_SETTING_KEY], true) : {}),
    })),
  rerun: () => rerunClientSettingsSync?.(),
});

/** Asks again before backgrounds move, after the person said not to. */
export function resetBackgroundSyncQuestions(): Promise<ClientSettings> {
  return persistClientSettingsUpdate((current) => ({
    ...current,
    backgroundSyncConfirmUpload: true,
    backgroundSyncConfirmDownload: true,
    backgroundSyncDeclinedHash: "",
  }));
}

/** Theme and background live outside the client settings; sync plans them alongside. */
function planClientSettingsSync(settings: ClientSettings, hosts: readonly SettingsSyncHost[]) {
  return backgroundConsent.plan(
    {
      keys: SYNCED_SETTING_KEYS,
      local: { ...settings, ...readSyncedAppearance() },
      defaults: SYNCED_DEFAULTS,
      versions: settings.syncedSettingVersions,
      deviceOnly: settings.deviceOnlySettings,
      hosts,
      isValid: (key, value) =>
        APPEARANCE_KEYS.has(key)
          ? isSyncedAppearanceValue(key, value)
          : (syncedClientSettingGuards.get(key)?.(value) ?? false),
      now: Date.now(),
    },
    {
      confirmDownload: settings.backgroundSyncConfirmDownload,
      declined: settings.backgroundSyncDeclinedHash,
      hasImage: (hash) => localBackgroundImage(hash) !== null,
    },
  );
}

// What this device's theme and background were when sync last looked, to tell a change apart.
let appearanceBaseline: Record<string, unknown> | null = null;

/** Stamps a theme or background the person changed here, so it wins on their other devices. */
function stampAppearanceChanges(): void {
  if (clientSettingsHydrationStatus !== "ready") return;
  const next = readSyncedAppearance();
  const previous = appearanceBaseline ?? next;
  appearanceBaseline = next;
  const current = clientSettingsSnapshot;
  if (
    stampSyncedSettingChanges({
      keys: SYNCED_APPEARANCE_SETTING_KEYS,
      previous,
      next,
      versions: current.syncedSettingVersions,
      deviceOnly: current.deviceOnlySettings,
      now: Date.now(),
    }) === null
  ) {
    return;
  }
  void updateClientSettingsSnapshot(
    (settings) => ({
      ...settings,
      syncedSettingVersions:
        stampSyncedSettingChanges({
          keys: SYNCED_APPEARANCE_SETTING_KEYS,
          previous,
          next,
          versions: settings.syncedSettingVersions,
          deviceOnly: settings.deviceOnlySettings,
          now: Date.now(),
        }) ?? settings.syncedSettingVersions,
    }),
    defaultClientSettingsPersistence,
    false,
  ).catch((error) => {
    console.error(`${CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE} sync failed`, {
      operation: "sync",
      ...safeErrorLogAttributes(error),
    });
  });
}

/** Takes the hosts' theme and background; resolves false when the image could not be fetched. */
async function adoptSyncedAppearance(
  adopt: Readonly<Record<string, unknown>>,
  hosts: readonly SettingsSyncHost[],
): Promise<boolean> {
  const appearance = Object.fromEntries(
    Object.entries(adopt).filter(([key]) => APPEARANCE_KEYS.has(key)),
  );
  if (Object.keys(appearance).length === 0) return true;
  const hash = syncedImageHash(appearance.backgroundImage);
  const image =
    hash === null || localBackgroundImage(hash) !== null
      ? null
      : await receiveSyncedImage(hosts, hash, async (environmentId, wanted) => {
          const result = await runAtomCommand(
            appAtomRegistry,
            serverEnvironment.getSyncedBackgroundImage,
            { environmentId, input: { hash: wanted } },
            { reportFailure: false },
          );
          return result._tag === "Success" ? (result.value?.image ?? null) : null;
        });
  if (hash !== null && image === null && localBackgroundImage(hash) === null) return false;
  // Adopted values are the other devices' choices, not changes made here.
  appearanceBaseline = { ...readSyncedAppearance(), ...appearance };
  await applySyncedAppearance(appearance, image);
  return true;
}

/** Takes the hosts' newer values without stamping them as this device's own choices. */
export async function adoptSyncedClientSettings(hosts: readonly SettingsSyncHost[]): Promise<void> {
  try {
    const { adopt } = planClientSettingsSync(clientSettingsSnapshot, hosts);
    if (!(await adoptSyncedAppearance(adopt, hosts))) return;
  } catch (error) {
    console.error(`${CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE} sync failed`, {
      operation: "sync",
      ...safeErrorLogAttributes(error),
    });
    return;
  }
  await updateClientSettingsSnapshot(
    (current) => {
      const next = planClientSettingsSync(current, hosts);
      return {
        ...current,
        ...Object.fromEntries(
          Object.entries(next.adopt).filter(([key]) => !APPEARANCE_KEYS.has(key)),
        ),
        syncedSettingVersions: next.versions ?? current.syncedSettingVersions,
      };
    },
    defaultClientSettingsPersistence,
    false,
  ).catch((error) => {
    console.error(`${CLIENT_SETTINGS_PERSISTENCE_ERROR_SCOPE} sync failed`, {
      operation: "sync",
      ...safeErrorLogAttributes(error),
    });
  });
}

/** Keeps this device's client settings and those of the person's other devices in step. */
export function startClientSettingsSync(): () => void {
  const sync = makeSettingsSyncRunner({
    read: () => (clientSettingsHydrationStatus === "ready" ? clientSettingsSnapshot : null),
    hosts: () =>
      appAtomRegistry.get(settingsSyncHostsAtom).map((host) => ({
        ...host,
        syncEnabled: clientSettingsSnapshot.settingsSyncEnvironmentIds.includes(host.environmentId),
      })),
    plan: planClientSettingsSync,
    adopt: adoptSyncedClientSettings,
    write: (environmentId, patch) =>
      sendSyncedSettings(
        {
          image: localBackgroundImage,
          stored: async (hash) => {
            const result = await runAtomCommand(
              appAtomRegistry,
              serverEnvironment.hasSyncedBackgroundImage,
              { environmentId, input: { hash } },
              { reportFailure: false },
            );
            return result._tag === "Success" ? result.value : syncCallOutcome(result);
          },
          confirmUpload: (image) =>
            backgroundConsent.confirmUpload(
              image,
              clientSettingsSnapshot.backgroundSyncConfirmUpload,
            ),
          upload: async (image) => {
            const result = await runAtomCommand(
              appAtomRegistry,
              serverEnvironment.putSyncedBackgroundImage,
              { environmentId, input: { image } },
              { reportFailure: false },
            );
            return result._tag === "Success" ? result.value.hash : null;
          },
          update: async (synced) =>
            syncCallOutcome(
              await runAtomCommand(
                appAtomRegistry,
                serverEnvironment.putSyncedClientSettings,
                { environmentId, input: { entries: synced } },
                { reportFailure: false },
              ),
            ),
        },
        patch,
      ),
  });
  const run = () => void sync();
  rerunClientSettingsSync = run;
  const unsubscribes = [
    appAtomRegistry.subscribe(settingsSyncHostsAtom, run),
    subscribeClientSettings(run),
    subscribeClientSettingsHydration(() => {
      stampAppearanceChanges();
      run();
    }),
    subscribeToSyncedAppearance(() => {
      stampAppearanceChanges();
      run();
    }),
  ];
  stampAppearanceChanges();
  run();
  return () => {
    rerunClientSettingsSync = null;
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}

/** Whether any of these settings is kept on this device instead of following the others. */
export function useClientSettingsDeviceOnly(keys: readonly string[]): boolean {
  return useClientSettings((settings) =>
    keys.some((key) => settings.deviceOnlySettings.includes(key)),
  );
}

export function setClientSettingsDeviceOnly(
  keys: readonly string[],
  deviceOnly: boolean,
): Promise<ClientSettings> {
  return persistClientSettingsUpdate((current) => ({
    ...current,
    ...deviceOnlyChange(current, keys, deviceOnly),
  }));
}

/** Opts an environment in or out of this device's settings sync. */
export function setSettingsSyncWithEnvironment(
  environmentId: EnvironmentId,
  enabled: boolean,
): Promise<ClientSettings> {
  return persistClientSettingsUpdate((current) => {
    const others = current.settingsSyncEnvironmentIds.filter((id) => id !== environmentId);
    return {
      ...current,
      settingsSyncEnvironmentIds: enabled ? [...others, environmentId] : others,
    };
  });
}

export function useMergedSettings<T = UnifiedSettings>(
  serverSettings: ServerSettings,
  selector?: (settings: UnifiedSettings) => T,
): T {
  return useClientSettings((clientSettings) => {
    const merged = mergeEnvironmentSettings(serverSettings, clientSettings);
    return selector ? selector(merged) : (merged as T);
  });
}

function resolveEnvironmentIdentificationMode(input: {
  mode: EnvironmentIdentificationMode;
  settingsHydrated: boolean;
  paletteThemeActive?: boolean;
  paletteThemeAllowsArtwork?: boolean;
}): EnvironmentIdentificationMode {
  if (!input.settingsHydrated) return "none";
  const isArtwork = input.mode !== "pill" && input.mode !== "none";
  return input.paletteThemeActive && !input.paletteThemeAllowsArtwork && isArtwork
    ? "pill"
    : input.mode;
}

export function useEnvironmentIdentificationMode(): EnvironmentIdentificationMode {
  const settingsHydrated = useClientSettingsHydrated();
  const mode = useClientSettings((settings) => settings.environmentIdentificationMode);
  const { resolvedTheme, theme, themeHalves } = useTheme();
  const previewSidebarArtwork = useSyncExternalStore(
    subscribeToThemePreview,
    getThemePreviewSidebarArtwork,
    () => null,
  );
  const activeTheme = resolveThemeHalf(theme, themeHalves, resolvedTheme);
  const activeThemeDefinition = getThemeDefinition(activeTheme);
  return resolveEnvironmentIdentificationMode({
    mode,
    settingsHydrated,
    paletteThemeActive: previewSidebarArtwork !== null || activeThemeDefinition !== null,
    paletteThemeAllowsArtwork: previewSidebarArtwork ?? themeAllowsSidebarArtwork(activeTheme),
  });
}

export async function prepareModelPreferencesPatch(
  settings: ServerSettings,
  patch: ServerSettingsPatch,
): Promise<ServerSettingsPatch> {
  if (settings.favorites === null || settings.providerModelPreferences === null) {
    await ensureClientSettingsHydrated();
  }
  return { ...modelPreferencesMigrationPatch(settings, getClientSettings()), ...patch };
}

export function useUpdateEnvironmentModelPreferences(environmentId: EnvironmentId | null) {
  const m = useMessages();
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noEnvironmentSettingsAtom,
  );
  const save = useAtomCommand(serverEnvironment.updateSettings, "model preferences update");
  return async (patch: ServerSettingsPatch) => {
    if (!environmentId || !settings) return;
    let prepared: ServerSettingsPatch;
    try {
      prepared = await prepareModelPreferencesPatch(settings, patch);
    } catch {
      toastManager.add({
        type: "error",
        title: m(msg("Model preferences not saved")),
        description: m(msg("Could not load saved model preferences. Try again.")),
      });
      return;
    }
    const result = await save({ environmentId, input: { patch: prepared } });
    if (AsyncResult.isFailure(result) && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: m(msg("Model preferences not saved")),
        description:
          error instanceof Error ? (errorDisplayMessage(error, m) ?? error.message) : undefined,
      });
    }
    return result;
  };
}

/** Send the desired state so two clients adding a favorite do not cancel each other. */
export function useToggleEnvironmentModelFavorite(environmentId: EnvironmentId | null) {
  const m = useMessages();
  const registry = use(RegistryContext);
  const pendingFavorites = useRef(
    new Map<string, { favorite: boolean; settings: ServerSettings; pending: boolean }>(),
  );
  const save = useUpdateEnvironmentModelPreferences(environmentId);
  return async (provider: ProviderInstanceId, model: string) => {
    if (!environmentId) return;
    const settingsAtom = serverEnvironment.settingsValueAtom(environmentId);
    const settings = registry.get(settingsAtom);
    if (!settings) return;
    if (settings.favorites === null) {
      try {
        await ensureClientSettingsHydrated();
      } catch {
        toastManager.add({
          type: "error",
          title: m(msg("Favorites not saved")),
          description: m(msg("Could not load saved model preferences. Try again.")),
        });
        return;
      }
    }
    const currentSettings = registry.get(settingsAtom) ?? settings;
    const favorites = resolveModelPreferences(currentSettings, getClientSettings()).favorites;
    const key = JSON.stringify([environmentId, provider, model]);
    const previous = pendingFavorites.current.get(key);
    // Keep the acknowledged choice until the config stream catches up with the RPC reply.
    const previousFavorite =
      previous && (previous.pending || previous.settings.favorites === currentSettings.favorites)
        ? previous.favorite
        : favorites.some((favorite) => favorite.provider === provider && favorite.model === model);
    const pending = {
      favorite: !previousFavorite,
      settings: currentSettings,
      pending: true,
    };
    pendingFavorites.current.set(key, pending);
    const result = await save({
      setModelFavorites: [{ provider, model, favorite: pending.favorite }],
    });
    if (
      result &&
      AsyncResult.isSuccess(result) &&
      registry.get(settingsAtom)?.favorites === currentSettings.favorites
    ) {
      pending.pending = false;
    }
    if (pending.pending && pendingFavorites.current.get(key) === pending) {
      if (
        previous &&
        !previous.pending &&
        registry.get(settingsAtom)?.favorites === previous.settings.favorites
      ) {
        pendingFavorites.current.set(key, previous);
      } else {
        pendingFavorites.current.delete(key);
      }
    }
  };
}

const noEnvironmentSettingsAtom = Atom.make<ServerSettings | null>(null);

export function useEnvironmentModelPreferences(environmentId: EnvironmentId | null) {
  const settings = useAtomValue(
    environmentId ? serverEnvironment.settingsValueAtom(environmentId) : noEnvironmentSettingsAtom,
  );
  const legacy = useClientSettings(selectLegacyModelPreferences);
  return resolveModelPreferences(settings ?? DEFAULT_SERVER_SETTINGS, legacy);
}

export function readEnvironmentSettings(environmentId: EnvironmentId): UnifiedSettings {
  const serverSettings =
    appAtomRegistry.get(serverEnvironment.settingsValueAtom(environmentId)) ??
    DEFAULT_SERVER_SETTINGS;
  return mergeEnvironmentSettings(serverSettings, getClientSettings());
}

export function useEnvironmentSettings<T = UnifiedSettings>(
  environmentId: EnvironmentId,
  selector?: (settings: UnifiedSettings) => T,
): T {
  const serverSettings = useAtomValue(serverEnvironment.settingsValueAtom(environmentId));
  return useMergedSettings(serverSettings ?? DEFAULT_SERVER_SETTINGS, selector);
}

export function usePersistEnvironmentProviderInstanceMutation(environmentId: EnvironmentId) {
  const mutateProviderInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
  });
  return (providerInstanceMutation: ProviderInstanceMutation, patch: ServerSettingsPatch = {}) =>
    mutateProviderInstance({
      environmentId,
      input: { patch, providerInstanceMutation },
    });
}

export function usePrimarySettings<T = UnifiedSettings>(
  selector?: (settings: UnifiedSettings) => T,
): T {
  const settings = useAtomValue(primaryServerSettingsAtom);
  return useMergedSettings(settings, selector);
}

export const PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE = msg(
  "This setting is saved on a server, and the hosted app is not anchored to one. Change it from the desktop app or from the server's own address.",
);

/** Hosted clients have no primary: usePrimarySettings reads defaults and cannot write. */
export function usePrimarySettingsAvailable(): boolean {
  const primaryEnvironment = usePrimaryEnvironment();
  return primaryEnvironment !== null || !isHostedStaticApp();
}

function deniedSettingsDescription(environmentLabel: string | null | undefined, m: M): string {
  return environmentLabel == null
    ? m(msg("This connection lacks permission to change settings on the selected environment."))
    : m(
        msg`This connection lacks permission to change settings on ${{ environments: environmentLabel }}.`,
      );
}

function useUpdateSettingsTarget(environmentId: EnvironmentId | null) {
  const m = useMessages();
  useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const persist = useAtomCommand(serverEnvironment.updateSettings, {
    label: "server settings update",
    reportFailure: false,
  });
  const { environments } = useEnvironments();
  const persistServerSettings = async (
    request: Parameters<typeof persist>[0],
    onFailed?: () => void,
  ) => {
    const result = await persist(request);
    if (result._tag === "Failure") onFailed?.();
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const label =
        environments.find((environment) => environment.environmentId === request.environmentId)
          ?.label ?? request.environmentId;
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: m(msg("Setting not saved")),
        description: m(
          msg`Could not save on ${{ label }}: ${{
            error:
              (error instanceof Error ? thrownErrorMessage(error, m) : null) ??
              m(msg("The save failed. Try reconnecting and saving again.")),
          }}`,
        ),
      });
    }
    return result;
  };
  const updateSettings = (
    patch: UnifiedSettingsPatch,
    options?: { readonly onFailed?: () => void; readonly onSaved?: () => void },
  ) => {
    const { serverPatch, clientPatch } = splitPatch(patch);

    const canWriteServerPatch =
      environmentId === null ||
      requiredScopesForServerSettingsPatch(serverPatch).every((scope) =>
        readEnvironmentScope(environmentId, scope),
      );
    if (Object.keys(serverPatch).length > 0 && !canWriteServerPatch) {
      options?.onFailed?.();
      toastManager.add({
        type: "warning",
        title: m(msg("Setting not saved")),
        description: deniedSettingsDescription(
          environments.find((target) => target.environmentId === environmentId)?.label,
          m,
        ),
      });
    }
    if (Object.keys(serverPatch).length > 0 && canWriteServerPatch) {
      if (environmentId) {
        void persistServerSettings(
          { environmentId, input: { patch: serverPatch } },
          options?.onFailed,
        ).then((result) => {
          if (result._tag === "Success") options?.onSaved?.();
        });
      } else {
        // Dropping the write silently leaves the control looking saved.
        options?.onFailed?.();
        toastManager.add({
          type: "warning",
          title: m(msg("Setting not saved")),
          description: m(PRIMARY_SETTINGS_UNAVAILABLE_MESSAGE),
        });
      }
    }
    if (Object.keys(clientPatch).length > 0) {
      void persistClientSettingsPatch(clientPatch);
    }
  };

  return updateSettings;
}

export function useUpdateEnvironmentSettings(environmentId: EnvironmentId | null) {
  return useUpdateSettingsTarget(environmentId);
}

export function useUpdatePrimarySettings() {
  return useUpdateSettingsTarget(usePrimaryEnvironment()?.environmentId ?? null);
}

export function updateClientSettings(patch: ClientSettingsPatch): Promise<void> {
  return persistClientSettingsPatch(patch);
}

export function __resetClientSettingsPersistenceForTests(): void {
  clientSettingsHydrationGeneration += 1;
  clientSettingsSnapshot = DEFAULT_CLIENT_SETTINGS;
  clientSettingsHydrationStatus = "pending";
  clientSettingsHydrationPromise = null;
  clientSettingsPersistenceQueue = Promise.resolve();
  deferredClientSettingsPatchCount = 0;
  unsubscribeOtherTabClientSettings?.();
  unsubscribeOtherTabClientSettings = null;
  clientSettingsListeners.clear();
  clientSettingsHydrationListeners.clear();
}

export function __setClientSettingsForTests(settings: ClientSettings): void {
  clientSettingsHydrationGeneration += 1;
  clientSettingsSnapshot = settings;
  clientSettingsHydrationStatus = "ready";
  clientSettingsHydrationPromise = null;
}
