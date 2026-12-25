import {
  type ImageSyncAnswer,
  makeImageSyncConsent,
  makeSettingsSyncRunner,
  receiveSyncedImage,
  sendSyncedSettings,
  type SettingsSyncHost,
  syncCallOutcome,
  syncedImageHash,
} from "@t3tools/client-runtime/state/settings-sync";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { getMessages } from "gt-react-native";

import { environmentCatalog } from "../connection/catalog";
import {
  hasBackgroundImage,
  readBackgroundImage,
  writeBackgroundImage,
} from "../lib/backgroundImageFile";
import { backgroundSyncQuestion } from "../lib/backgroundSyncPrompt";
import * as Dialog from "../components/ui/Dialog";
import {
  backgroundSyncChoicePatch,
  mobileImageConsent,
  planMobileSettingsSync,
} from "../lib/settingsSync";
import type { Preferences } from "../persistence/mobile-preferences";
import { appAtomRegistry } from "./atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "./preferences";
import { connectedEnvironmentIdsAtom } from "./presentation";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";

const settingsSyncHostsAtom = Atom.make((get) =>
  get(connectedEnvironmentIdsAtom).flatMap((environmentId) => {
    const settings = get(serverEnvironment.settingsValueAtom(environmentId));
    if (settings === null) return [];
    return [
      {
        environmentId,
        generation: get(environmentCatalog.sessionGenerationAtom(environmentId)),
        synced: settings.syncedClientSettings,
        mayConfigure: sessionHasScope(
          get(environmentSession.sessionStateAtom(environmentId)),
          AuthSettingsWriteScope,
        ),
      },
    ];
  }),
).pipe(Atom.withLabel("mobile:settings-sync-hosts"));

function readPreferences(): Preferences | null {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(preferences) && !preferences.waiting ? preferences.value : null;
}

let rerun: (() => void) | null = null;

async function askBackgroundSync(kind: "upload" | "download", bytes: number | null) {
  const question = backgroundSyncQuestion(kind, bytes, await getMessages());
  return new Promise<ImageSyncAnswer>((resolve) =>
    Dialog.alert(
      question.title,
      question.message,
      question.buttons.map(({ text, cancel, answer }) => ({
        text,
        ...(cancel ? { style: "cancel" as const } : {}),
        onPress: () => resolve(answer),
      })),
      { cancelable: true, onDismiss: () => resolve(question.dismissed) },
    ),
  );
}

const backgroundConsent = makeImageSyncConsent({
  ask: askBackgroundSync,
  save: (choice) =>
    void runAtomCommand(
      appAtomRegistry,
      saveMobilePreferences,
      { transform: (current) => backgroundSyncChoicePatch(current, choice) },
      { reportFailure: false },
    ),
  rerun: () => rerun?.(),
});

function plan(preferences: Preferences, hosts: readonly SettingsSyncHost[]) {
  return planMobileSettingsSync(preferences, hosts, (input) =>
    backgroundConsent.plan(input, mobileImageConsent(preferences)),
  );
}

/** Fetches a background this phone agreed to before adopting it; false when no host has it. */
async function receiveBackground(
  preferences: Preferences,
  hosts: readonly SettingsSyncHost[],
): Promise<boolean> {
  const hash = syncedImageHash(plan(preferences, hosts).adopt.backgroundImage);
  if (hash === null || hasBackgroundImage(hash)) return true;
  const image = await receiveSyncedImage(hosts, hash, async (environmentId, wanted) => {
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.getSyncedBackgroundImage,
      { environmentId, input: { hash: wanted } },
      { reportFailure: false },
    );
    return result._tag === "Success" ? (result.value?.image ?? null) : null;
  });
  return image !== null && (await writeBackgroundImage(hash, image).catch(() => false));
}

/** Keeps the preferences this phone shares with the web client in step with the other devices. */
export function installSettingsSync(): () => void {
  const sync = makeSettingsSyncRunner({
    read: readPreferences,
    hosts: () => {
      const enabled = readPreferences()?.settingsSyncEnvironmentIds ?? [];
      return appAtomRegistry
        .get(settingsSyncHostsAtom)
        .map((host) => ({ ...host, syncEnabled: enabled.includes(host.environmentId) }));
    },
    plan,
    adopt: async (hosts) => {
      const preferences = readPreferences();
      if (preferences === null || !(await receiveBackground(preferences, hosts))) return;
      await runAtomCommand(
        appAtomRegistry,
        saveMobilePreferences,
        {
          transform: (current) => {
            const next = plan(current, hosts);
            return {
              ...next.adopt,
              syncedSettingVersions: next.versions ?? current.syncedSettingVersions ?? {},
            };
          },
        },
        { reportFailure: false },
      );
    },
    write: (environmentId, patch) =>
      sendSyncedSettings(
        {
          image: readBackgroundImage,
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
              readPreferences()?.backgroundSyncConfirmUpload ?? true,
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
          update: async (entries) =>
            syncCallOutcome(
              await runAtomCommand(
                appAtomRegistry,
                serverEnvironment.putSyncedClientSettings,
                { environmentId, input: { entries } },
                { reportFailure: false },
              ),
            ),
        },
        patch,
      ),
  });
  const run = () => void sync();
  rerun = run;
  const unsubscribes = [
    appAtomRegistry.subscribe(settingsSyncHostsAtom, run),
    appAtomRegistry.subscribe(mobilePreferencesAtom, run),
  ];
  run();
  return () => {
    rerun = null;
    for (const unsubscribe of unsubscribes) unsubscribe();
  };
}
