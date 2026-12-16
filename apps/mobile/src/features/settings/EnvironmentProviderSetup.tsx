import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isManagedSettingPath,
  resolveProviderInstanceEnabled,
  type ServerProvider,
} from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { Platform } from "react-native";

import { ProviderIcon } from "../../components/ProviderIcon";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { serverEnvironment } from "../../state/server";
import { AgentSessionImport } from "./AgentSessionImport";
import { useBillingPriorityAccess } from "./BillingPriorityEditor";
import { useProviderInstanceMutation } from "./ClaudeAccounts";
import { SettingsProviderRow } from "./components/SettingsProviderRow";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsError } from "./ProviderSettingsPage";
import {
  enabledChangePatch,
  providerInstanceRows,
  type ProviderInstanceRow,
} from "./provider-instance-settings";
import type { SettingsTarget } from "./settings-environment-filter";

/** Every provider on an environment with its switch and page, and the environment's model setup. */
export function EnvironmentProviderSetup({
  environment,
  providers,
}: {
  readonly environment: SettingsTarget;
  readonly providers: ReadonlyArray<ServerProvider>;
}) {
  const gt = useGT();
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
                navigation.navigate("SettingsProviderInstance", {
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
          icon="plus"
          label={gt`Add provider`}
          description={gt`Built-in agents, the ACP Registry, or a managed Codex install.`}
          onPress={() => navigation.navigate("SettingsProviderAdd", { environmentId })}
        />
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
          icon="chart.bar.xaxis"
          label={gt`Usage sources`}
          description={gt`Hubs and HTTP sources the Usage tab reads limits from.`}
          onPress={() => navigation.navigate("SettingsProviderUsage", { environmentId })}
        />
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
