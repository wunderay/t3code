import {
  environmentWriteFailure,
  matrixState,
  matrixStateLabel,
  sortMatrixEnvironments,
} from "@t3tools/client-runtime/environment-matrix";
import {
  buildUsageSourceRows,
  removeUsageSource,
  setUsageSourcesEnabled,
  usageSourceKindLabel,
  usageSourceLock,
} from "@t3tools/client-runtime/usage-sources";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { EnvironmentMachineSymbol } from "../../components/EnvironmentMachineSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRow } from "../../components/ui/ListRow";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { MatrixListRow } from "./components/EnvironmentMatrix";
import { useReasonAlert } from "./components/ProblemRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { useProviderAccounts } from "./providers";
import { updateUsageSources } from "./usageSources";

/** One usage source: what it is, where it is read, and removing it there. */
export function SettingsUsageSourceRouteScreen({
  route,
}: StaticScreenProps<{ readonly sourceKey: string }>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const showReason = useReasonAlert();
  const { environments, online } = useProviderAccounts();
  const row = buildUsageSourceRows(environments).find(({ key }) => key === route.params.sourceKey);
  // Keeps the title while the page slides away after Remove.
  const [name, setName] = useState(row?.name);
  if (row !== undefined && row.name !== name) setName(row.name);
  const [removing, setRemoving] = useState(false);
  const [saving, setSaving] = useState(false);
  const editable = (row?.cells ?? []).filter(
    ({ environment, id }) => environment.online && usageSourceLock(environment, id) === null,
  );
  const toggle = async (cells: typeof editable, enabled: boolean) => {
    if (saving || removing) return;
    setSaving(true);
    const outcome = await setUsageSourcesEnabled(cells, enabled, updateUsageSources);
    setSaving(false);
    const failure = environmentWriteFailure(outcome, m);
    if (failure !== null) Dialog.alert(failure.title, failure.message);
  };
  const remove = () => {
    const last = editable.length === row?.cells.length;
    void Dialog.confirm({
      title: gt`Remove ${{ label: name ?? "" }}?`,
      message: gt`The saved connection and its credentials are removed from ${{ environments: editable.map(({ environment }) => environment.label).join(", ") }}.`,
      confirmText: gt`Remove`,
      destructive: true,
      onConfirm: () => {
        setRemoving(true);
        void removeUsageSource(editable, updateUsageSources).then((outcome) => {
          setRemoving(false);
          const failure = environmentWriteFailure(outcome, m);
          if (failure !== null) Dialog.alert(failure.title, failure.message);
          else if (last && navigation.isFocused()) navigation.goBack();
        });
      },
    });
  };
  return (
    <SettingsScreen title={name ?? gt`Usage source`}>
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {row === undefined ? (
          <Text className="px-2 text-base text-foreground-muted">
            {online.length === 0
              ? gt`Connect an environment to change its settings.`
              : gt`This usage source no longer exists.`}
          </Text>
        ) : (
          <>
            <SettingsSection>
              <ListRow
                label={usageSourceKindLabel(row.kind, m)}
                description={row.url}
                oneLine
                onPress={() => showReason(gt`URL`, row.url)}
              />
            </SettingsSection>
            <SettingsSection separated title={gt`Environments`}>
              {sortMatrixEnvironments(row, environments).map((environment) => {
                const cell = row.cells.find((entry) => entry.environment === environment);
                const lock = cell === undefined ? null : usageSourceLock(environment, cell.id);
                const targets = editable.filter((entry) => entry.environment === environment);
                return (
                  <MatrixListRow
                    key={environment.environmentId}
                    leading={
                      <EnvironmentMachineSymbol
                        kind={environment.machine}
                        size={22}
                        tintColorClassName="accent-icon-muted"
                      />
                    }
                    title={environment.label}
                    note={lock === null ? null : { tone: "muted", text: m(lock) }}
                    oneLine
                    {...(targets.length > 0
                      ? {
                          trailing: (
                            <ThemedSwitch
                              accessibilityLabel={gt`Use ${{ name: environment.label }}`}
                              value={targets.every(({ source }) => source.enabled)}
                              disabled={saving || removing}
                              onValueChange={(enabled) => void toggle(targets, enabled)}
                            />
                          ),
                        }
                      : { value: m(matrixStateLabel(matrixState(row, environment))) })}
                    dimmed={!environment.online}
                  />
                );
              })}
            </SettingsSection>
            {editable.length === 0 ? null : (
              <SettingsSection>
                <ListActionRow
                  icon="trash"
                  tone="danger"
                  label={gt`Remove usage source`}
                  disabled={saving}
                  loading={removing}
                  onPress={remove}
                />
              </SettingsSection>
            )}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
