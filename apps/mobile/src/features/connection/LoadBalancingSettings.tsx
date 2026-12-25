import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useGT, useMessages } from "gt-react-native";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Chip } from "../../components/ui/Chip";
import { environmentCatalog } from "../../connection/catalog";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";

const preferences = [
  { value: 100, label: msg("Prefer") },
  { value: 50, label: msg({ context: "load balancing preference" })`Normal` },
  { value: 25, label: msg("Less often") },
  { value: 0, label: msg("Manual only") },
] as const;

export function LoadBalancingSettings() {
  const gt = useGT();
  const m = useMessages();
  const catalog = useAtomValue(environmentCatalog.catalogValueAtom);
  const saved = useAtomValue(mobilePreferencesAtom);
  const update = useAtomCommand(saveMobilePreferences);
  if (!catalog.entries.size || !AsyncResult.isSuccess(saved)) return null;
  const { enabled, weights } = saved.value.loadBalancing ?? { enabled: false, weights: {} };
  return (
    <View className="mt-5">
      <SettingsSection
        title={gt`Load balancing`}
        footer={gt`New threads in shared projects start on the machine with the most free CPU and memory, weighted by each machine's preference.`}
      >
        <SettingsSwitchRow
          label={gt`Automatically balance load`}
          value={enabled}
          onValueChange={(value) => void update({ loadBalancing: { enabled: value, weights } })}
        />
        {enabled
          ? [...catalog.entries.values()].map(({ target }) => (
              <View key={target.environmentId} className="gap-2 px-4 py-3">
                <Text className="font-t3-medium text-foreground">{target.label}</Text>
                <View className="flex-row flex-wrap gap-2">
                  {preferences.map(({ value, label }) => (
                    <Chip
                      key={value}
                      label={m(label)}
                      selected={(weights[target.environmentId] ?? 50) === value}
                      onPress={() =>
                        void update({
                          transform: (current) => ({
                            loadBalancing: {
                              enabled,
                              weights: {
                                ...current.loadBalancing?.weights,
                                [target.environmentId]: value,
                              },
                            },
                          }),
                        })
                      }
                    />
                  ))}
                </View>
              </View>
            ))
          : null}
      </SettingsSection>
    </View>
  );
}
