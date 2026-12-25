import {
  BackgroundActivityProfile,
  type BackgroundActivityOverrides,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import {
  normalizeServerBackgroundActivitySettings,
  resolveServerBackgroundActivitySettings,
} from "@t3tools/shared/backgroundActivitySettings";
import * as Duration from "effect/Duration";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Button } from "../../../components/ui/Button";
import { ListChoiceRow } from "../../../components/ui/ListChoiceRow";
import { SettingsSection } from "./SettingsSection";
import { SettingsSwitchRow } from "./SettingsSwitchRow";
import { SettingField } from "./SettingField";
const BACKGROUND_ACTIVITY_PROFILE_LABELS: Record<BackgroundActivityProfile, string> = {
  balanced: msg("Balanced"),
  performance: msg("Performance"),
  "battery-saver": msg("Battery saver"),
};

const BACKGROUND_ACTIVITY_PROFILE_DESCRIPTIONS: Record<BackgroundActivityProfile, string> = {
  balanced: msg("Pauses probes for idle clients, locked hosts, or low power mode."),
  performance: msg(
    "Allows scoped background probes while any subscribed client remains connected.",
  ),
  "battery-saver": msg("Also pauses background probes when the host or client is on battery."),
};

const BACKGROUND_ACTIVITY_BOOLEAN_OVERRIDES: ReadonlyArray<{
  readonly key:
    | "pauseWhenHostLocked"
    | "pauseWhenHostLowPower"
    | "pauseWhenClientLowPower"
    | "pauseWhenOnBattery";
  readonly label: string;
}> = [
  { key: "pauseWhenHostLocked", label: msg("Pause when host is locked") },
  { key: "pauseWhenHostLowPower", label: msg("Pause on host low power") },
  { key: "pauseWhenClientLowPower", label: msg("Pause on client low power") },
  { key: "pauseWhenOnBattery", label: msg("Pause on battery") },
];

export function BackgroundActivitySection({
  settings,
  disabled,
  write,
}: {
  readonly settings: readonly ServerSettings[];
  readonly disabled: boolean;
  readonly write: (patch: ServerSettingsPatch) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [advanced, setAdvanced] = useState(false);
  const first = settings[0];
  if (!first) return null;
  const profiles = settings.map(normalizeServerBackgroundActivitySettings);
  const current = profiles[0]!;
  const { profile, ...values } = resolveServerBackgroundActivitySettings(first);
  const customize = (overrides: BackgroundActivityOverrides) =>
    write({
      backgroundActivity: {
        schemaVersion: 1,
        profile: "custom",
        baseProfile: profile,
        overrides: { ...values, ...overrides },
      },
    });
  const intervals = [
    ["automaticGitFetchInterval", gt`Git fetch interval in seconds`, 0],
    ["providerHealthRefreshInterval", gt`Provider health interval in seconds`, 0],
    ["hostPowerMonitorActiveInterval", gt`Active host power interval in seconds`, 5],
    ["hostPowerMonitorIdleInterval", gt`Idle host power interval in seconds`, 5],
  ] as const;
  return (
    <>
      <SettingsSection title={gt`Background activity profile`}>
        {BackgroundActivityProfile.literals.map((preset, i) => (
          <ListChoiceRow
            key={preset}
            separated={i > 0}
            label={m(BACKGROUND_ACTIVITY_PROFILE_LABELS[preset])}
            description={m(BACKGROUND_ACTIVITY_PROFILE_DESCRIPTIONS[preset])}
            selected={profiles.every((p) => p.profile === preset)}
            disabled={disabled}
            onPress={() =>
              write({ backgroundActivity: { schemaVersion: 1, profile: preset, overrides: {} } })
            }
          />
        ))}
        {settings.length === 1 ? (
          <Button
            tone="text"
            label={advanced ? gt`Done` : gt`Configure advanced background activity`}
            onPress={() => setAdvanced(!advanced)}
          />
        ) : null}
      </SettingsSection>
      {settings.length === 1 && advanced ? (
        <SettingsSection title={gt`Shared background policy`}>
          {BackgroundActivityProfile.literals.map((baseProfile, i) => (
            <ListChoiceRow
              key={baseProfile}
              separated={i > 0}
              label={m(BACKGROUND_ACTIVITY_PROFILE_LABELS[baseProfile])}
              selected={profile === baseProfile}
              disabled={disabled}
              onPress={() =>
                write({
                  backgroundActivity: {
                    schemaVersion: 1,
                    profile: "custom",
                    baseProfile,
                    overrides: current.profile === "custom" ? current.overrides : {},
                  },
                })
              }
            />
          ))}
          {BACKGROUND_ACTIVITY_BOOLEAN_OVERRIDES.map(({ key, label }) => (
            <SettingsSwitchRow
              key={key}
              icon="bolt.circle"
              label={m(label)}
              value={values[key]}
              disabled={disabled}
              onValueChange={(value) => customize({ [key]: value })}
            />
          ))}
          {intervals.map(([key, label, min]) => (
            <SettingField
              key={key}
              label={label}
              range={[min, Math.floor(Number.MAX_SAFE_INTEGER / 1000)]}
              value={String(Duration.toSeconds(values[key]))}
              disabled={disabled}
              onSave={(value) => customize({ [key]: Duration.seconds(Number(value)) })}
            />
          ))}
        </SettingsSection>
      ) : null}
    </>
  );
}
