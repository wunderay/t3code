import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../../connection/catalog";
import {
  resetBackgroundSyncQuestions,
  setClientSettingsDeviceOnly,
  setSettingsSyncWithEnvironment,
  useClientSettings,
} from "../../hooks/useSettings";
import { environmentSession, sessionHasScope } from "../../state/session";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";
import { type SettingsSearchItemId, useSearchableSetting } from "./settingsSearch";
import { SYNCED_SETTING_ROWS } from "./syncedSettingRows";

const SYNCED_ROWS = Object.entries(SYNCED_SETTING_ROWS) as ReadonlyArray<
  readonly [SettingsSearchItemId, readonly string[]]
>;

/** Environments this device may configure; only those can hold the person's preferences. */
const syncableEnvironmentsAtom = Atom.make((get) =>
  [...get(environmentCatalog.catalogValueAtom).entries].flatMap(([environmentId, entry]) =>
    sessionHasScope(get(environmentSession.sessionStateAtom(environmentId)), AuthSettingsWriteScope)
      ? [{ environmentId, label: entry.target.label }]
      : [],
  ),
).pipe(Atom.withLabel("web-settings-sync-environments"));

function SyncEnvironmentSwitches() {
  const gt = useGT();
  const environments = useAtomValue(syncableEnvironmentsAtom);
  const enabled = useClientSettings((settings) => settings.settingsSyncEnvironmentIds);
  if (environments.length === 0) return null;
  return (
    <ul className="pb-2" aria-label={gt`Sync my settings with these hosts`}>
      {environments.map(
        ({ environmentId, label }: { environmentId: EnvironmentId; label: string }) => (
          <li
            key={environmentId}
            className="flex min-h-8 items-center justify-between gap-3 text-sm"
          >
            <span className="min-w-0 truncate">{label}</span>
            <Switch
              aria-label={gt`Sync my settings with ${{ host: label }}`}
              checked={enabled.includes(environmentId)}
              onCheckedChange={(checked) =>
                void setSettingsSyncWithEnvironment(environmentId, checked)
              }
            />
          </li>
        ),
      )}
    </ul>
  );
}

/** Lists the settings this device keeps to itself, each with the way back to the synced value. */
export function SettingsSyncSection() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const deviceOnly = useClientSettings((settings) => settings.deviceOnlySettings);
  const kept = SYNCED_ROWS.filter(([, keys]) => keys.some((key) => deviceOnly.includes(key)));
  const backgroundsAsk = useClientSettings(
    (settings) => settings.backgroundSyncConfirmUpload && settings.backgroundSyncConfirmDownload,
  );

  return (
    <SettingsSection id="sync" title={gt`Sync`}>
      <SettingsRow
        {...setting("settings-sync")}
        devicePreference
        description={gt`Your preferences follow you to the devices in each host's settings sync group: the host's own app, devices of the account it is linked to, and clients a member adds under Sharing & access. Turning a host off stops syncing; it does not delete the copies already on that host or on your other devices. To keep one setting different here, point at it and choose the laptop.`}
        control={
          kept.length > 0 ? (
            <Button
              size="compact"
              variant="outline"
              onClick={() => void setClientSettingsDeviceOnly(deviceOnly, false)}
            >
              {gt`Sync all`}
            </Button>
          ) : null
        }
      >
        <SyncEnvironmentSwitches />
        {backgroundsAsk ? null : (
          <div className="flex min-h-8 items-center justify-between gap-3 pb-2 text-sm">
            <span className="min-w-0">{gt`Backgrounds move without asking.`}</span>
            <Button
              size="compact"
              variant="outline"
              onClick={() => void resetBackgroundSyncQuestions()}
            >
              {gt`Ask again`}
            </Button>
          </div>
        )}
        {kept.length === 0 ? (
          <p className="pb-2 text-xs text-muted-foreground">
            {gt`Every setting follows your other devices.`}
          </p>
        ) : (
          <ul className="pb-2" aria-label={gt`Kept on this device only`}>
            {kept.map(([id, keys]) => (
              <li key={id} className="flex min-h-8 items-center justify-between gap-3 text-sm">
                <span className="min-w-0 truncate">{setting(id).title}</span>
                <Button
                  size="compact"
                  variant="ghost"
                  onClick={() => void setClientSettingsDeviceOnly(keys, false)}
                >
                  {gt`Use synced value`}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </SettingsRow>
    </SettingsSection>
  );
}
