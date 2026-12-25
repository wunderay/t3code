import { useAtomValue } from "@effect/atom-react";
import { deviceOnlyChange } from "@t3tools/client-runtime/state/settings-sync";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import { useGT } from "gt-react-native";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import { ListActionRow } from "../../components/ui/ListActionRow";
import { ASK_BEFORE_BACKGROUNDS_MOVE, backgroundsMoveWithoutAsking } from "../../lib/settingsSync";
import { useEnvironments } from "../../state/environments";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

/** On follows the other devices; off keeps this device's own value. */
export function SettingsSyncSection() {
  const gt = useGT();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const ready = AsyncResult.isSuccess(preferences) && !preferences.waiting;
  const deviceOnly = AsyncResult.isSuccess(preferences)
    ? (preferences.value.deviceOnlySettings ?? [])
    : [];
  const syncHosts = AsyncResult.isSuccess(preferences)
    ? (preferences.value.settingsSyncEnvironmentIds ?? [])
    : [];
  const withoutAsking =
    AsyncResult.isSuccess(preferences) && backgroundsMoveWithoutAsking(preferences.value);
  const { environments } = useEnvironments();
  // Only hosts this device may configure can hold the person's own preferences.
  const writable = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const hosts = environments.filter((environment) => writable.has(environment.environmentId));
  const rows: ReadonlyArray<{ readonly label: string; readonly keys: readonly string[] }> = [
    { label: gt`Language`, keys: ["language"] },
    { label: gt`Show usage consumed`, keys: ["usageLimitsShowUsed"] },
    { label: gt`Render math`, keys: ["mathRenderingEnabled"] },
    { label: gt`Tool calls in chat`, keys: ["toolCallVisibility"] },
    { label: gt`While the agent is running`, keys: ["followUpBehavior"] },
    { label: gt`Read aloud`, keys: ["readAloud"] },
    { label: gt`Search engine`, keys: ["browserSearchEngine"] },
    { label: gt`Thread rows`, keys: ["sidebarRowLayout", "sidebarRowLayoutSetAt"] },
    { label: gt`Working section`, keys: ["sidebarWorkingShelfEnabled"] },
    { label: gt`Boring sidebar (group by project)`, keys: ["boringSidebarEnabled"] },
    { label: gt`Background`, keys: ["backgroundImage"] },
  ];
  return (
    <>
      {hosts.length > 0 ? (
        <SettingsSection
          title={gt`Sync my settings with these hosts`}
          footer={gt`Only the host's settings sync group gets these settings: its own app, devices of the account it is linked to, and clients a member adds. Turning a host off stops syncing; it does not delete the copies already on that host or on your other devices.`}
        >
          {hosts.map((host) => (
            <SettingsSwitchRow
              key={host.environmentId}
              label={host.label}
              disabled={!ready}
              value={syncHosts.includes(host.environmentId)}
              onValueChange={(enabled) => {
                void savePreferences({
                  transform: (current) => {
                    const others = (current.settingsSyncEnvironmentIds ?? []).filter(
                      (id) => id !== host.environmentId,
                    );
                    return {
                      settingsSyncEnvironmentIds: enabled
                        ? [...others, host.environmentId]
                        : others,
                    };
                  },
                });
              }}
            />
          ))}
        </SettingsSection>
      ) : null}
      <SettingsSection
        title={gt`Sync with your other devices`}
        footer={gt`These settings follow you to every device that syncs with the same hosts. Turn one off to keep this device's own value.`}
      >
        {rows.map((row) => (
          <SettingsSwitchRow
            key={row.keys[0]}
            label={row.label}
            disabled={!ready}
            value={!row.keys.some((key) => deviceOnly.includes(key))}
            onValueChange={(synced) => {
              void savePreferences({
                transform: (current) =>
                  deviceOnlyChange(
                    {
                      deviceOnlySettings: current.deviceOnlySettings ?? [],
                      syncedSettingVersions: current.syncedSettingVersions ?? {},
                    },
                    row.keys,
                    !synced,
                  ),
              });
            }}
          />
        ))}
        {withoutAsking ? (
          <ListActionRow
            icon="photo"
            label={gt`Ask again before moving backgrounds`}
            description={gt`Backgrounds move without asking.`}
            disabled={!ready}
            onPress={() => void savePreferences(ASK_BEFORE_BACKGROUNDS_MOVE)}
          />
        ) : null}
      </SettingsSection>
    </>
  );
}
