import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";

import { deriveAvailableInstanceId, deriveInstanceId } from "./providerInstanceIds.ts";

/** Claude Code bills turns to this key ahead of any login in its config folder. */
const CLAUDE_API_KEY_VARIABLE = "ANTHROPIC_API_KEY";

export function hasClaudeApiKey(instance: ProviderInstanceConfig | undefined): boolean {
  return (
    instance?.environment?.some((variable) => variable.name === CLAUDE_API_KEY_VARIABLE) ?? false
  );
}

/** The environment with its Claude API key replaced by `apiKey`, or removed when `apiKey` is empty. */
export function withClaudeApiKey(
  environment: ProviderInstanceConfig["environment"],
  apiKey: string,
): NonNullable<ProviderInstanceConfig["environment"]> {
  const key = apiKey.trim();
  return [
    ...(environment ?? []).filter((variable) => variable.name !== CLAUDE_API_KEY_VARIABLE),
    ...(key ? [{ name: CLAUDE_API_KEY_VARIABLE, value: key, sensitive: true }] : []),
  ];
}

/** Drivers whose CLI keeps each login in its own folder, so T3 can add an account and sign it in. */
export const ACCOUNT_DRIVERS = [
  { driver: ProviderDriverKind.make("claudeAgent"), label: "Claude", folderPrefix: "~/.claude-" },
  { driver: ProviderDriverKind.make("codex"), label: "Codex", folderPrefix: "~/.codex-" },
] as const;

/**
 * A new instance with a config folder of its own on the environment's machine (`~` is the server's
 * home). A Claude API key is stored as a sensitive variable; anything else signs in afterwards.
 */
export function planProviderAccount(input: {
  readonly driver: ProviderDriverKind;
  readonly name: string;
  readonly apiKey?: string;
  /** A folder already signed in on the environment, used as the account's home instead of a new one. */
  readonly folder?: string;
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
  /** Used as is instead of an id derived from the name. */
  readonly instanceId?: string;
  /** A random UUID from the platform (React Native has no Web Crypto); it makes the folder unique. */
  readonly nonce: string;
}): { readonly instanceId: ProviderInstanceId; readonly instance: ProviderInstanceConfig } {
  const account = ACCOUNT_DRIVERS.find((candidate) => candidate.driver === input.driver);
  if (!account) throw new Error(`${input.driver} has no in-app accounts.`);
  const name = input.name.trim() || account.label;
  const id =
    input.instanceId ??
    deriveAvailableInstanceId(
      (label) => deriveInstanceId(account.driver, label) || `${account.driver}_account`,
      name,
      new Set(Object.keys(input.instances)),
    );
  // Removing an account keeps its folder and login, so a re-added name must not land on it.
  const suffix = input.nonce.replaceAll("-", "").slice(0, 6);
  const existing = input.folder?.trim();
  const folder =
    existing || `${account.folderPrefix}${id.slice(account.driver.length + 1)}-${suffix}`;
  const apiKey = input.apiKey?.trim();
  const binaryPath = inheritedBinaryPath(account.driver, input.instances);
  return {
    instanceId: ProviderInstanceId.make(id),
    instance: {
      driver: account.driver,
      enabled: true,
      displayName: name,
      config:
        account.driver === "claudeAgent"
          ? { enabled: true, homePath: folder, ...(binaryPath ? { binaryPath } : {}) }
          : // An existing Codex folder is a whole Codex home; a new one shares ~/.codex's state.
            {
              enabled: true,
              setupMode: "existing",
              [existing ? "homePath" : "shadowHomePath"]: folder,
              ...(binaryPath ? { binaryPath } : {}),
            },
      ...(apiKey && account.driver === "claudeAgent"
        ? { environment: withClaudeApiKey(undefined, apiKey) }
        : {}),
    },
  };
}

/** The CLI the provider's other instances run: without it a new account looks only on PATH. */
function inheritedBinaryPath(
  driver: ProviderDriverKind,
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
): string | undefined {
  const binaryPath = (instance: ProviderInstanceConfig | undefined) => {
    if (instance?.driver !== driver) return undefined;
    const value = (instance.config as { binaryPath?: unknown } | null | undefined)?.binaryPath;
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  };
  return binaryPath(instances[driver]) ?? Object.values(instances).map(binaryPath).find(Boolean);
}

const API_KEY_SUFFIX = "_api";

/** The account whose API key the `<account>_api` instance holds, so settings can show them as one. */
export function apiKeyAccountParentId(
  instanceId: string,
  instances: Readonly<Record<string, ProviderInstanceConfig>>,
): ProviderInstanceId | undefined {
  const driver = instances[instanceId]?.driver;
  if (
    !instanceId.endsWith(API_KEY_SUFFIX) ||
    !ACCOUNT_DRIVERS.some((item) => item.driver === driver)
  )
    return undefined;
  const parentId = instanceId.slice(0, -API_KEY_SUFFIX.length);
  // A default slot the user never configured has no entry; its id is the driver's.
  const parentDriver = instances[parentId]?.driver ?? (parentId === driver ? driver : undefined);
  return parentDriver === driver ? ProviderInstanceId.make(parentId) : undefined;
}

/** The API-key instance for `parentId`: its own folder, billed to the key instead of the login. */
export function planApiKeyAccount(input: {
  readonly parentId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly parentName: string;
  readonly apiKey?: string;
  readonly instances: Readonly<Record<string, ProviderInstanceConfig>>;
  readonly nonce: string;
}) {
  return planProviderAccount({
    driver: input.driver,
    name: `${input.parentName} API`,
    ...(input.apiKey ? { apiKey: input.apiKey } : {}),
    instances: input.instances,
    instanceId: `${input.parentId}${API_KEY_SUFFIX}`,
    nonce: input.nonce,
  });
}
