import { useMessages } from "gt-react";
import { useClientSettings } from "../../hooks/useSettings";
import { buildSettingsProjectGroups } from "../../sidebarProjectGrouping";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useProjects } from "../../state/entities";

export function useSettingsProjectGroups() {
  const projects = useProjects();
  // Avoid object selector identities that rebuild groups and every settings row on each write.
  const sidebarProjectGroupingMode = useClientSettings(
    (settings) => settings.sidebarProjectGroupingMode,
  );
  const sidebarProjectGroupingOverrides = useClientSettings(
    (settings) => settings.sidebarProjectGroupingOverrides,
  );
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const m = useMessages();
  const labels = new Map(environments.map((entry) => [entry.environmentId, entry.label]));
  const { groups, choices } = buildSettingsProjectGroups(
    {
      projects,
      settings: { sidebarProjectGroupingMode, sidebarProjectGroupingOverrides },
      primaryEnvironmentId,
      resolveEnvironmentLabel: (id) => labels.get(id) ?? null,
    },
    m,
  );
  return {
    groups,
    choices: choices.toSorted((a, b) => a.displayName.localeCompare(b.displayName)),
  };
}
