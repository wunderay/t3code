import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import { isManagedDriverAllowed, isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ServerProvider } from "@t3tools/contracts/server";
import { resolveProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { useState } from "react";
import { ACCOUNT_DRIVERS } from "@t3tools/client-runtime/provider-accounts";
import { useGT } from "gt-react-native";
import { Platform } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { serverEnvironment } from "../../state/server";
import { AgentSessionImport } from "./AgentSessionImport";
import { useBillingPriorityAccess } from "./BillingPriorityEditor";
import {
  AddProviderAccount,
  SettingsOnlyAccount,
  useProviderInstanceMutation,
} from "./ClaudeAccounts";
import { SettingsProviderRow } from "./components/SettingsProviderRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsError } from "./ProviderSettingsPage";
import {
  enabledChangePatch,
  providerInstanceRows,
  type ProviderInstanceRow,
} from "./provider-instance-settings";
import { pushSettingsPage } from "./settings-navigation";
import type { SettingsTarget } from "./settings-environment-filter";

interface EnvironmentProviderSetupProps {
  readonly environment: SettingsTarget;
  readonly providers: ReadonlyArray<ServerProvider>;
}

/** Keep subscriptions to billing and provider changes scoped to expanded environments. */
export function EnvironmentProviderSetup(props: EnvironmentProviderSetupProps) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <SettingsSection title={props.environment.label}>
        <ListActionRow
          icon={expanded ? "chevron.up" : "chevron.down"}
          label={gt`All providers`}
          description={gt`Default, fallback, and text generation models.`}
          onPress={() => setExpanded(!expanded)}
        />
      </SettingsSection>
      {expanded ? <EnvironmentProviderDetails {...props} /> : null}
    </>
  );
}

function EnvironmentProviderDetails({ environment, providers }: EnvironmentProviderSetupProps) {
  const gt = useGT();
  const accounts = providers.filter((provider) =>
    ACCOUNT_DRIVERS.some((account) => account.driver === provider.driver),
  );
  const addable = ACCOUNT_DRIVERS.filter(({ driver }) =>
    isManagedDriverAllowed(environment.serverConfig.managedPolicy, driver),
  );
  const navigation = useNavigation();
  const mutation = useProviderInstanceMutation(environment);
  const { environmentId } = environment;
  const canWrite = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const canEditBilling = useBillingPriorityAccess(environmentId);
  const settings = environment.serverConfig.settings;
  const rows = providerInstanceRows(
    settings.providerInstances,
    providers,
    environment.serverConfig.managedPolicy,
  );
  const status = (row: ProviderInstanceRow, enabled: boolean) => {
    const provider = row.provider;
    if (!enabled) return gt`Turned off`;
    if (!provider) return gt`Not reported by the server`;
    if (!provider.installed) return gt`Not installed`;
    if (provider.auth.status === "unauthenticated") return gt`Not signed in`;
    return provider.status === "ready" ? gt`Ready` : (provider.message ?? gt`Needs attention`);
  };
  return (
    <>
      <SettingsSection title={gt`Account`}>
        {accounts.map((provider, index) => (
          <SettingsOnlyAccount
            key={provider.instanceId}
            environment={environment}
            provider={provider}
            divider={index > 0}
          />
        ))}
        {addable.map((account) => (
          <AddProviderAccount
            key={account.driver}
            environment={environment}
            driver={account.driver}
            label={account.label}
          />
        ))}
      </SettingsSection>
      <SettingsSection
        title={gt`All providers`}
        footer={gt`A provider turned off leaves the model picker on ${{ environment: environment.label }}.`}
      >
        {rows.map((row, index) => {
          const enabled = resolveProviderInstanceEnabled(row.instance);
          const name = resolveProviderInstanceDisplayName(
            row.provider ?? {
              instanceId: row.instanceId,
              driver: row.instance.driver,
              ...(row.instance.displayName ? { displayName: row.instance.displayName } : {}),
            },
          );
          const locked = isManagedSettingPath(
            environment.serverConfig.managedPolicy,
            `providerInstances.${row.instanceId}`,
          );
          return (
            <SettingsProviderRow
              key={row.instanceId}
              icon={
                <ProviderIcon
                  provider={row.instance.driver}
                  iconUrl={row.provider?.iconUrl}
                  size={Platform.OS === "android" ? 20 : 18}
                />
              }
              label={name}
              description={status(row, enabled)}
              ready={enabled && row.provider?.status === "ready"}
              separated={index > 0}
              onPress={() =>
                pushSettingsPage(navigation, "SettingsProvider", {
                  environmentId,
                  instanceId: row.instanceId,
                })
              }
              toggle={{
                accessibilityLabel: gt`Use ${{ provider: name }}`,
                value: enabled,
                disabled: locked || mutation.pending,
                onValueChange: (value) =>
                  void mutation.run(
                    {
                      operation: "upsert",
                      instanceId: row.instanceId,
                      instance: { ...row.instance, enabled: value },
                    },
                    enabledChangePatch(settings, row.instanceId, value, canWrite),
                  ),
              }}
            />
          );
        })}
        <SettingsError message={mutation.error} />
      </SettingsSection>
      <SettingsSection>
        <ListActionRow
          icon="brain"
          label={gt`Models`}
          description={gt`Default, fallback, and text generation models.`}
          onPress={() => navigation.navigate("SettingsDefaultModels", { environmentId })}
        />
        {canEditBilling ? (
          <ListActionRow
            icon="list.number"
            label={gt`Billing priority`}
            description={gt`Order Claude and Codex accounts and set API key budgets.`}
            detail={settings.billingPriority?.enabled ? gt`Enabled` : gt`Paused`}
            onPress={() => navigation.navigate("SettingsBillingPriority", { environmentId })}
          />
        ) : null}
        <ListActionRow
          icon="server.rack"
          label={gt`MCP servers`}
          description={gt`Servers every agent gets, and their sign-ins.`}
          onPress={() => navigation.navigate("SettingsMcpServers", { environmentId })}
        />
      </SettingsSection>
      <AgentSessionImport environment={environment} />
    </>
  );
}
