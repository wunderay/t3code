import { withClaudeApiKey } from "@t3tools/client-runtime/provider-accounts";
import { type M, mSource, msg } from "gt-react-native";
import { isManagedSettingPath, type ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import {
  ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderInstanceConfig,
  type ProviderInstanceMutation,
} from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";

export const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");

export interface ClaudeAccountDraft {
  readonly name: string;
  readonly configDir: string;
  /** Unset keeps the stored key, a value replaces it, and an empty string removes it. */
  readonly apiKey?: string;
}

function configRecord(instance: ProviderInstanceConfig | undefined): Record<string, unknown> {
  const config = instance?.config;
  return config !== null && typeof config === "object" ? (config as Record<string, unknown>) : {};
}

export function claudeConfigDir(instance: ProviderInstanceConfig | undefined): string {
  const homePath = configRecord(instance).homePath;
  return typeof homePath === "string" ? homePath : "";
}

/** Edits an account's name, folder and Claude API key, keeping every field the form doesn't show. */
export function planClaudeAccountSave(
  input: {
    readonly providerInstances: ServerSettings["providerInstances"];
    readonly policy: ManagedPolicySummary | undefined;
    readonly instanceId: ProviderInstanceId;
    /** The row's driver: a default instance not yet in settings keeps it. */
    readonly driver: ProviderDriverKind;
    readonly draft: ClaudeAccountDraft;
  },
  m: M = mSource,
): { readonly mutation: ProviderInstanceMutation } | { readonly error: string } {
  const name = input.draft.name.trim();
  const configDir = input.draft.configDir.trim();
  const instanceId = input.instanceId;
  if (input.policy && isManagedSettingPath(input.policy, `providerInstances.${instanceId}`)) {
    return {
      error: m(msg`Managed by ${{ organization: input.policy.organization }}.`),
    };
  }
  const current: ProviderInstanceConfig = Object.hasOwn(input.providerInstances, instanceId)
    ? input.providerInstances[instanceId]!
    : { driver: input.driver };
  const { displayName: _displayName, config: _config, environment, ...rest } = current;
  const apiKey = input.draft.apiKey?.trim();
  const nextEnvironment =
    apiKey === undefined ? environment : withClaudeApiKey(environment, apiKey);
  const { homePath: _homePath, ...config } = configRecord(current);
  const nextConfig = configDir ? { ...config, homePath: configDir } : config;
  const instance: ProviderInstanceConfig = {
    ...rest,
    ...(name ? { displayName: name } : {}),
    ...(Object.keys(nextConfig).length > 0 ? { config: nextConfig } : {}),
    ...(nextEnvironment && nextEnvironment.length > 0 ? { environment: nextEnvironment } : {}),
  };
  return { mutation: { operation: "upsert", instanceId, instance } };
}
