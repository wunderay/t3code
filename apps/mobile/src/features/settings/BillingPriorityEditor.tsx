import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  billingChoices,
  billingEntryKey,
  EMPTY_BILLING_PRIORITY,
  parseBillingLimit,
  type BillingChoice,
} from "@t3tools/client-runtime/billing-priority";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { BillingPriority, BillingPriorityEntry } from "@t3tools/contracts/settings";
import { formatUsd } from "@t3tools/shared/usageFormat";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useLocale } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import {
  SettingsError,
  SettingsTextInput,
  useEnvironmentSettingsWrite,
  useProviderEnvironment,
} from "./ProviderSettingsPage";

export function useBillingPriorityAccess(environmentId: EnvironmentId | null) {
  const manage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const write = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  return manage && write;
}

export function SettingsBillingPriorityRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const gt = useGT();
  return (
    <SettingsScreen title={gt`Billing priority`}>
      <BillingPriorityEditor environmentId={route.params.environmentId} />
    </SettingsScreen>
  );
}

export function BillingPriorityEditor({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { environment, providers } = useProviderEnvironment(environmentId);
  const permitted = useBillingPriorityAccess(environmentId);
  if (!environment || !permitted) {
    return (
      <Text className="p-4 text-foreground-muted">{gt`Connect with permission to manage providers and settings.`}</Text>
    );
  }
  const { settings, managedPolicy } = environment.serverConfig;
  return (
    <ScreenScrollView
      className="flex-1 bg-sheet"
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="gap-4 px-4 pt-3"
      contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
    >
      <BillingForm
        key={JSON.stringify([
          environmentId,
          settings.billingPriority,
          settings.billingPrioritySince,
        ])}
        environmentId={environmentId}
        label={environment.label}
        choices={billingChoices(settings, providers)}
        saved={settings.billingPriority}
        locked={isManagedSettingPath(managedPolicy, "billingPriority")}
      />
    </ScreenScrollView>
  );
}

function billingRow(entry: BillingPriorityEntry) {
  return {
    instanceId: entry.instanceId,
    credential: entry.credential,
    budget: entry.limitCents === undefined ? "" : String(entry.limitCents / 100),
    model: entry.model,
  };
}

function BillingForm(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly choices: readonly BillingChoice[];
  readonly saved: BillingPriority | undefined;
  readonly locked: boolean;
}) {
  const { environmentId, saved, choices } = props;
  const navigation = useNavigation();
  const gt = useGT();
  const locale = useLocale();
  const { write, pending, error } = useEnvironmentSettingsWrite(environmentId);
  const [rows, setRows] = useState(() => (saved ?? EMPTY_BILLING_PRIORITY).entries.map(billingRow));
  const [enabled, setEnabled] = useState(saved?.enabled ?? false);
  const [monthly, setMonthly] = useState(saved?.reset === "monthly");
  const [resetNow, setResetNow] = useState(false);
  const [statusAtom] = useState(() =>
    Atom.make((get) =>
      serverEnvironment.billingPriorityStatus.run(get.registry, { environmentId, input: {} }),
    ),
  );
  const query = useEnvironmentQuery(statusAtom);
  const status = query.data;
  const disabled = pending || props.locked;
  const entries = rows.map(({ instanceId, credential, budget, model }) => {
    const limitCents = parseBillingLimit(budget);
    return {
      instanceId,
      credential,
      ...(model ? { model } : {}),
      ...(credential === "apiKey" && limitCents !== undefined ? { limitCents } : {}),
    };
  });
  const plan: BillingPriority = { enabled, reset: monthly ? "monthly" : "manual", entries };
  const invalid =
    (enabled && !rows.length) ||
    entries.some((entry) => entry.credential === "apiKey" && !entry.limitCents);
  const byKey = new Map(choices.map((choice) => [billingEntryKey(choice), choice]));
  const selected = new Set(rows.map(billingEntryKey));
  const available = choices.filter((choice) => !selected.has(billingEntryKey(choice)));
  const rowLabel = (entry: Pick<BillingPriorityEntry, "instanceId" | "credential">) => {
    const choice = byKey.get(billingEntryKey(entry));
    const driver = choice?.driver === "codex" ? "Codex" : "Claude";
    const account =
      choice && !choice.label.startsWith(driver)
        ? `${driver} · ${choice.label}`
        : (choice?.label ?? entry.instanceId);
    return entry.credential === "apiKey"
      ? gt`${{ account }} · API key`
      : gt`${{ account }} · Subscription`;
  };
  const stateLabels = {
    ready: gt`Ready`,
    exhausted: gt`Exhausted`,
    unavailable: gt`Unavailable`,
    unpriced: gt`Unpriced`,
    busy: gt`Busy`,
  };
  const active =
    status?.activeIndex != null && saved?.enabled ? saved.entries[status.activeIndex] : undefined;
  const warning = gt`On every device, future turns in all local Claude and Codex chats on ${{ environment: props.label }} can send context to the listed providers and use paid API keys. A turn can exceed its estimated budget.`;
  const save = async () => {
    if (
      await write({ billingPriority: plan, ...(resetNow ? { resetBillingPriority: true } : {}) })
    ) {
      if (navigation.isFocused()) navigation.goBack();
    }
  };
  const submit = () => {
    if (!enabled && !resetNow) return void save();
    Dialog.confirm({
      title: enabled ? gt`Enable billing priority?` : gt`Reset estimates?`,
      message: [
        enabled ? warning : null,
        resetNow ? gt`Resetting estimates makes the full budgets available again.` : null,
        ...entries.map(
          (entry, index) =>
            `${index + 1}. ${rowLabel(entry)}${entry.limitCents ? " · " + formatUsd(entry.limitCents / 100, locale) : ""}`,
        ),
      ]
        .filter(Boolean)
        .join("\n"),
      confirmText: enabled ? gt`Save and enable` : gt`Save and reset`,
      onConfirm: () => void save(),
    });
  };
  return (
    <>
      <SettingsSection title={props.label} footer={warning}>
        <ListActionRow
          label={
            active
              ? gt`Active · ${{ account: rowLabel(active) }}`
              : saved?.enabled
                ? status
                  ? gt`No account available`
                  : gt`Enabled`
                : gt`Paused`
          }
          description={
            query.error
              ? gt`Could not read estimates. Check the connection and server version.`
              : gt`Refresh estimates`
          }
          icon="arrow.triangle.2.circlepath"
          loading={query.isPending}
          onPress={query.refresh}
        />
        <SettingsSwitchRow
          label={gt`Enable billing priority`}
          value={enabled}
          disabled={disabled}
          onValueChange={setEnabled}
        />
        <SettingsSwitchRow
          label={gt`Reset monthly (UTC)`}
          value={monthly}
          disabled={disabled}
          onValueChange={setMonthly}
        />
        {saved ? (
          <SettingsSwitchRow
            label={gt`Reset estimates on save`}
            value={resetNow}
            disabled={disabled}
            onValueChange={setResetNow}
          />
        ) : null}
      </SettingsSection>
      <SettingsSection title={gt`Account order`}>
        {rows.length === 0 && available.length === 0 ? (
          <Text className="p-4 text-foreground-muted">{gt`Add a Claude or Codex account in Settings → Providers, then choose it here.`}</Text>
        ) : null}
        {rows.map((row, index) => {
          const key = billingEntryKey(row);
          const choice = byKey.get(key);
          const label = rowLabel(row);
          const savedIndex =
            saved?.entries.findIndex((entry) => billingEntryKey(entry) === key) ?? -1;
          const usage = status?.entries[savedIndex];
          const limit = entries[index]?.limitCents;
          const spent = (usage?.spentMicros ?? 0) / 1_000_000;
          const update = (patch: Partial<typeof row>) =>
            setRows(rows.map((item) => (item === row ? { ...item, ...patch } : item)));
          const move = (target: number) => {
            const other = rows[target];
            if (other)
              setRows(rows.map((item) => (item === row ? other : item === other ? row : item)));
          };
          const modelLabel = row.model ?? gt`Automatic model`;
          const models = [undefined, ...(choice?.models ?? [])];
          return (
            <View key={key} className="gap-2 border-b border-border-subtle px-4 py-3">
              <Text className="text-base font-t3-medium text-foreground">{`${index + 1}. ${label}`}</Text>
              {usage || !choice ? (
                <Text className="text-sm text-foreground-muted">
                  {usage ? stateLabels[usage.state] : gt`Unavailable`}
                </Text>
              ) : null}
              {row.credential === "apiKey" ? (
                <>
                  <View className="flex-row items-center gap-2">
                    <Text className="flex-1 text-sm text-foreground">{gt`Budget (USD)`}</Text>
                    <SettingsTextInput
                      accessibilityLabel={gt`Budget (USD) for ${{ account: label }}`}
                      keyboardType="decimal-pad"
                      value={row.budget}
                      editable={!disabled}
                      onChangeText={(budget) => update({ budget })}
                      style={{ minWidth: 110 }}
                      maxLength={10}
                    />
                  </View>
                  {!limit ? (
                    <SettingsError
                      message={gt`Enter $0.01 to $1,000,000 with up to two decimal places.`}
                    />
                  ) : usage ? (
                    <Text className="text-sm text-foreground-muted">
                      {gt`${{ used: formatUsd(spent, locale) }} used · ${{ remaining: formatUsd(Math.max(0, limit / 100 - spent), locale) }} remaining`}
                    </Text>
                  ) : null}
                </>
              ) : null}
              {models.length > 1 || row.model ? (
                <Menu
                  accessible
                  accessibilityRole="button"
                  accessibilityLabel={gt`Model for ${{ account: label }} · ${{ model: modelLabel }}`}
                  title={label}
                  actions={models.map((model, i) => ({
                    id: String(i),
                    title: model ?? gt`Automatic model`,
                    state: row.model === model ? "on" : "off",
                    attributes: { disabled },
                  }))}
                  onPressAction={({ nativeEvent }) => {
                    if (!disabled) update({ model: models[Number(nativeEvent.event)] });
                  }}
                >
                  <ListRowLayout label={modelLabel} disabled={disabled} icon="chevron.down" />
                </Menu>
              ) : null}
              <View className="flex-row gap-2">
                <ControlPill
                  icon="arrow.up"
                  accessibilityLabel={gt`Move ${{ account: label }} up`}
                  disabled={disabled || index === 0}
                  onPress={() => move(index - 1)}
                />
                <ControlPill
                  icon="arrow.down"
                  accessibilityLabel={gt`Move ${{ account: label }} down`}
                  disabled={disabled || index === rows.length - 1}
                  onPress={() => move(index + 1)}
                />
                <View className="flex-1" />
                <ControlPill
                  icon="trash"
                  accessibilityLabel={gt`Remove ${{ name: label }}`}
                  disabled={disabled}
                  onPress={() => setRows(rows.filter((item) => item !== row))}
                />
              </View>
            </View>
          );
        })}
        {available.map((choice) => (
          <ListActionRow
            key={billingEntryKey(choice)}
            icon="plus"
            label={gt`Add ${{ account: rowLabel(choice) }}`}
            disabled={disabled || rows.length >= 32}
            onPress={() => setRows([...rows, billingRow(choice)])}
          />
        ))}
      </SettingsSection>
      <SettingsError message={error} />
      <Button
        label={enabled ? gt`Save and enable` : saved?.enabled ? gt`Save and pause` : gt`Save`}
        fullWidth
        tone="primary"
        disabled={disabled || invalid || (enabled && !query.isSuccess)}
        loading={pending}
        onPress={submit}
      />
    </>
  );
}
