import type { MenuAction } from "@react-native-menu/menu";
import { buildProviderInstanceOverridePatch } from "@t3tools/client-runtime/project-provider-overrides";
import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import {
  resolveOfficialAcpRegistryIconUrl,
  type AcpRegistrySearchAgent,
} from "@t3tools/contracts/acpRegistry";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  isManagedDriverAllowed,
  type ManagedPolicySummary,
} from "@t3tools/contracts/managedPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  DEFAULT_SERVER_SETTINGS,
  resolveProjectProviderInstanceEnabled,
  type ServerSettingsPatch,
  type ModelPreferences,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import {
  normalizeCustomModelSlug,
  readCustomModelEntries,
  toCustomModelSetting,
  type CustomModelDefinition,
} from "@t3tools/shared/model";

export function acpProviderHeaders(text: string) {
  if (!text.trim()) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !parsed ||
    typeof parsed !== "object" ||
    Array.isArray(parsed) ||
    !Object.entries(parsed).every(([key, value]) => key.trim() && typeof value === "string")
  )
    return null;
  return parsed as Record<string, string>;
}

export interface ProviderInstanceRow {
  readonly instanceId: ProviderInstanceId;
  readonly instance: ProviderInstanceConfig;
  readonly provider: ServerProvider | undefined;
}

/**
 * Every instance an environment knows and its policy allows: those it reports, in its order, then
 * configured ones it does not report, such as an instance whose driver failed to load.
 */
export function providerInstanceRows(
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
  providers: ReadonlyArray<ServerProvider>,
  policy: ManagedPolicySummary | undefined,
): ProviderInstanceRow[] {
  const reported = providers.map((provider) => ({
    instanceId: provider.instanceId,
    instance: instances[provider.instanceId] ?? { driver: provider.driver },
    provider,
  }));
  const seen = new Set<string>(providers.map((provider) => provider.instanceId));
  const configured = Object.entries(instances)
    .filter(([instanceId]) => !seen.has(instanceId))
    .map(([instanceId, instance]) => ({
      instanceId: instanceId as ProviderInstanceId,
      instance,
      provider: undefined,
    }));
  return [...reported, ...configured].filter((row) =>
    isManagedDriverAllowed(policy, row.instance.driver),
  );
}

/** A blank value drops the key, so the instance falls back to its driver's name or colour. */
export function withInstanceField(
  instance: ProviderInstanceConfig,
  key: "displayName" | "accentColor",
  value: string | undefined,
): ProviderInstanceConfig {
  const { [key]: _omit, ...rest } = instance;
  const trimmed = value?.trim();
  return trimmed ? { ...rest, [key]: trimmed } : rest;
}

/** A typed accent colour as web stores it, `#rrggbb`; the `#` is optional. Null when invalid. */
export function parseAccentColorDraft(draft: string): string | null {
  const trimmed = draft.trim().toLowerCase();
  const hex = trimmed.startsWith("#") ? trimmed : `#${trimmed}`;
  return /^#[0-9a-f]{6}$/u.test(hex) ? hex : null;
}

/**
 * Turning off the instance that writes titles and other short text moves that work back to the
 * default model, as on web; a disabled instance would leave it with nothing to run on. A session
 * that may not write settings leaves it, or the server would refuse the whole change.
 */
export function enabledChangePatch(
  settings: Pick<ServerSettings, "textGenerationModelSelection">,
  instanceId: ProviderInstanceId,
  enabled: boolean,
  canWriteSettings: boolean,
): ServerSettingsPatch {
  return !enabled &&
    canWriteSettings &&
    settings.textGenerationModelSelection.instanceId === instanceId
    ? { textGenerationModelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection }
    : {};
}

const configRecord = (instance: ProviderInstanceConfig): Record<string, unknown> =>
  instance.config !== null && typeof instance.config === "object"
    ? (instance.config as Record<string, unknown>)
    : {};

/** Antigravity lists only the models its sign-in reaches, so it takes no custom ones. */
export function instanceCustomModels(instance: ProviderInstanceConfig): CustomModelDefinition[] {
  return instance.driver === "antigravity"
    ? []
    : readCustomModelEntries(configRecord(instance).customModels);
}

export function withCustomModels(
  instance: ProviderInstanceConfig,
  models: ReadonlyArray<CustomModelDefinition>,
): ProviderInstanceConfig {
  return {
    ...instance,
    config: { ...configRecord(instance), customModels: models.map(toCustomModelSetting) },
  };
}

export const MAX_CUSTOM_MODEL_LENGTH = 256;

export type AddCustomModelResult =
  | { readonly models: ReadonlyArray<CustomModelDefinition> }
  | { readonly error: "empty" | "too-long" | "duplicate" };

export function addCustomModel(
  models: ReadonlyArray<CustomModelDefinition>,
  reportedSlugs: ReadonlyArray<string>,
  input: string,
): AddCustomModelResult {
  const slug = normalizeCustomModelSlug(input);
  if (!slug) return { error: "empty" };
  if (slug.length > MAX_CUSTOM_MODEL_LENGTH) return { error: "too-long" };
  if (reportedSlugs.includes(slug) || models.some((model) => model.slug === slug)) {
    return { error: "duplicate" };
  }
  return { models: [...models, { slug, name: slug, capabilities: null }] };
}

/** A removed custom model also leaves the provider's model order and the favourites, as on web. */
export function removedCustomModelPatch(
  preferences: ModelPreferences,
  instanceId: ProviderInstanceId,
  slug: string,
): ServerSettingsPatch {
  const order = preferences.providerModelPreferences[instanceId]?.modelOrder ?? [];
  const favorite = preferences.favorites.some(
    (entry) => entry.provider === instanceId && entry.model === slug,
  );
  return {
    ...(order.includes(slug)
      ? {
          setProviderModelOrder: {
            provider: instanceId,
            modelOrder: order.filter((model) => model !== slug),
          },
        }
      : {}),
    ...(favorite
      ? { setModelFavorites: [{ provider: instanceId, model: slug, favorite: false }] }
      : {}),
  };
}

/** As on web, a provider or model that says it cannot write short text is not offered for it. */
export function supportsTextGeneration(
  providers: ReadonlyArray<
    Pick<ServerProvider, "instanceId" | "supportsTextGeneration" | "models">
  >,
  selection: ModelSelection,
): boolean {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  return (
    provider?.supportsTextGeneration !== false &&
    provider?.models.find((model) => model.slug === selection.model)?.supportsTextGeneration !==
      false
  );
}

export interface ModelMenuGroup {
  readonly label: string;
  readonly models: ReadonlyArray<{ readonly label: string; readonly selection: ModelSelection }>;
}

/** One submenu per provider; the chosen model carries a checkmark. */
export function modelMenuActions(
  groups: ReadonlyArray<ModelMenuGroup>,
  selected: ModelSelection | null,
): MenuAction[] {
  return groups.map((group, groupIndex) => ({
    id: `group:${groupIndex}`,
    title: group.label,
    subactions: group.models.map((model, modelIndex) => ({
      id: `model:${groupIndex}:${modelIndex}`,
      title: model.label,
      state:
        selected?.instanceId === model.selection.instanceId &&
        selected.model === model.selection.model
          ? "on"
          : "off",
    })),
  }));
}

/** The row's value: the provider before the model, since two providers can offer one name. */
export function modelMenuLabel(
  groups: ReadonlyArray<ModelMenuGroup>,
  selected: ModelSelection,
): string {
  for (const group of groups) {
    const model = group.models.find(
      (entry) =>
        entry.selection.instanceId === selected.instanceId &&
        entry.selection.model === selected.model,
    );
    if (model) return `${group.label} · ${model.label}`;
  }
  return selected.model;
}

export function modelMenuSelection(
  groups: ReadonlyArray<ModelMenuGroup>,
  actionId: string,
): ModelSelection | undefined {
  const match = /^model:(\d+):(\d+)$/.exec(actionId);
  if (!match) return undefined;
  return groups[Number(match[1])]?.models[Number(match[2])]?.selection;
}

/** Codex and Claude run before they are configured, so their default ids are never offered. */
function takenInstanceIds(instances: Readonly<Record<string, ProviderInstanceConfig>>) {
  return new Set(["codex", "claudeAgent", ...Object.keys(instances)]);
}

/**
 * A new instance of a built-in driver, named as on web: the driver's own name takes its default
 * id while that is free, and any other name its own slug.
 */
export function newProviderInstance(input: {
  readonly driver: ProviderDriverKind;
  readonly driverLabel: string;
  readonly name: string;
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
}): { readonly instanceId: ProviderInstanceId; readonly instance: ProviderInstanceConfig } {
  const name = input.name.trim();
  const instanceId = deriveAvailableInstanceId(
    (label) =>
      label === input.driverLabel
        ? input.driver
        : deriveInstanceId(input.driver, label) || input.driver,
    name || input.driverLabel,
    takenInstanceIds(input.instances),
  );
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    instance: {
      driver: input.driver,
      enabled: true,
      ...(name ? { displayName: name } : {}),
      ...(input.driver === "codex" ? { config: { setupMode: "existing" } } : {}),
    },
  };
}

export function newAcpRegistryInstance(
  agent:
    | Pick<AcpRegistrySearchAgent, "id" | "name" | "icon">
    | {
        readonly name: string;
        readonly commandPath: string;
        readonly commandArgs: readonly string[];
      },
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
): { readonly instanceId: ProviderInstanceId; readonly instance: ProviderInstanceConfig } {
  const driver = ProviderDriverKind.make("acpRegistry");
  const local = "commandPath" in agent;
  const iconUrl = local ? undefined : resolveOfficialAcpRegistryIconUrl(agent.icon);
  return {
    instanceId: ProviderInstanceId.make(
      deriveAvailableInstanceId(
        (label) => deriveInstanceId(driver, label) || `${driver}_custom`,
        agent.name,
        takenInstanceIds(instances),
      ),
    ),
    instance: {
      driver,
      enabled: true,
      displayName: agent.name,
      config: local
        ? { source: "local", commandPath: agent.commandPath.trim(), commandArgs: agent.commandArgs }
        : {
            agentId: agent.id,
            distribution: "auto",
            ...(iconUrl ? { registryIconUrl: iconUrl } : {}),
          },
    },
  };
}

/** The registry agent T3 Code installed for this instance; a local ACP command has none. */
export function registryAgentId(instance: ProviderInstanceConfig): string | null {
  if (instance.driver !== "acpRegistry") return null;
  const config = configRecord(instance);
  return config.source !== "local" && typeof config.agentId === "string" && config.agentId
    ? config.agentId
    : null;
}

export function isAcpRegistryAgentAdded(
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
  agentId: string,
): boolean {
  return Object.values(instances).some((instance) => registryAgentId(instance) === agentId);
}

export interface ProjectProviderState {
  readonly enabled: boolean;
  /** The project sets it rather than following the environment. */
  readonly overridden: boolean;
  /** The project cannot turn it on, as for a provider the environment never runs. */
  readonly fixed: boolean;
}

export function projectProviderState(
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  projectId: ProjectId,
  instanceId: ProviderInstanceId,
): ProjectProviderState {
  const forcedOn = {
    ...settings,
    projectSettingsOverrides: {
      [projectId]: { providerInstances: { [instanceId]: { enabled: true } } },
    },
  };
  return {
    enabled: resolveProjectProviderInstanceEnabled(settings, projectId, instanceId),
    overridden:
      settings.projectSettingsOverrides[projectId]?.providerInstances?.[instanceId]?.enabled !==
      undefined,
    fixed: !resolveProjectProviderInstanceEnabled(forcedOn, projectId, instanceId),
  };
}

/** A choice that matches the environment drops the project's own, so it follows again. */
export function projectProviderPatch(
  settings: Pick<ServerSettings, "providerInstances" | "projectSettingsOverrides">,
  projectIds: ReadonlyArray<ProjectId>,
  instanceId: ProviderInstanceId,
  enabled: boolean,
): ServerSettingsPatch {
  const environmentEnabled = resolveProjectProviderInstanceEnabled(settings, null, instanceId);
  return {
    projectSettingsOverrides: buildProviderInstanceOverridePatch(
      settings,
      projectIds,
      instanceId,
      enabled === environmentEnabled ? undefined : enabled,
    ),
  };
}
