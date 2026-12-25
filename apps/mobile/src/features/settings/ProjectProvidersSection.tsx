import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { useGT } from "gt-react-native";

import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import {
  SettingsError,
  useEnvironmentSettingsWrite,
  useProviderEnvironment,
} from "./ProviderSettingsPage";
import {
  projectProviderPatch,
  projectProviderState,
  providerInstanceRows,
} from "./provider-instance-settings";

/** Which providers one project offers on one environment; every checkout there shares it. */
export function ProjectProvidersSection(props: {
  readonly environmentId: EnvironmentId;
  readonly projectIds: ReadonlyArray<ProjectId>;
  readonly title: string;
}) {
  const gt = useGT();
  const { environment, providers, canWrite } = useProviderEnvironment(props.environmentId);
  const { write, pending, error } = useEnvironmentSettingsWrite(props.environmentId);
  const projectId = props.projectIds[0];
  // Older servers ignore a project's provider choices, so they are not offered there.
  if (
    !environment ||
    projectId === undefined ||
    environment.serverConfig.environment.capabilities.projectProviderInstanceOverrides !== true
  ) {
    return null;
  }
  const settings = environment.serverConfig.settings;
  const policy = environment.serverConfig.managedPolicy;
  const locked = isManagedSettingPath(policy, "projectSettingsOverrides");
  return (
    <SettingsSection
      title={props.title}
      footer={
        locked
          ? gt`Managed by ${{ organization: policy?.organization }}.`
          : gt`A provider turned off here leaves this project's model picker.`
      }
    >
      {providerInstanceRows(settings.providerInstances, providers, policy).map((row) => {
        const state = projectProviderState(settings, projectId, row.instanceId);
        return (
          <SettingsSwitchRow
            key={row.instanceId}
            label={resolveProviderInstanceDisplayName(
              row.provider ?? {
                instanceId: row.instanceId,
                driver: row.instance.driver,
                ...(row.instance.displayName ? { displayName: row.instance.displayName } : {}),
              },
            )}
            subtitle={
              state.overridden
                ? gt`Set for this project`
                : gt`As on ${{ environment: environment.label }}`
            }
            value={state.enabled}
            disabled={!canWrite || pending || locked || state.fixed}
            onValueChange={(enabled) =>
              void write(projectProviderPatch(settings, props.projectIds, row.instanceId, enabled))
            }
          />
        );
      })}
      <SettingsError message={error} />
    </SettingsSection>
  );
}
