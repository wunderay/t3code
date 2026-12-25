import {
  ProviderDriverKind,
  type ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import {
  billingAliasId,
  isBillingAccountId,
  type BillingPriorityEntry,
  type ServerSettings,
} from "@t3tools/contracts/settings";
export const isBillingInstance = isBillingAccountId;

export function billingSource(
  settings: ServerSettings,
  id: ProviderInstanceId,
): ProviderInstanceConfig | undefined {
  if (isBillingInstance(id)) return undefined;
  const entry = Object.hasOwn(settings.providerInstances, id)
    ? settings.providerInstances[id]
    : undefined;
  if (entry) return entry;
  if (id === "codex" || id === "claudeAgent") return { driver: ProviderDriverKind.make(id) };
  return undefined;
}

export function billingConfig(source: ProviderInstanceConfig) {
  return typeof source.config === "object" && source.config !== null
    ? (source.config as Record<string, unknown>)
    : {};
}

// A paid turn must keep its own adapter and environment. A login-backed process must
// never get an API key because another thread moved the priority cursor.
export function billingInstanceId(entry: BillingPriorityEntry, source: ProviderInstanceConfig) {
  const id = entry.instanceId;
  const config = billingConfig(source);
  if (
    entry.credential === "subscription" &&
    (config.credential === "subscription" || (source.driver === "codex" && !config.credential))
  )
    return id;
  return billingAliasId(entry);
}

export function hasBillingKey(source: ProviderInstanceConfig) {
  const name = source.driver === "codex" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
  return (
    source.environment?.some(
      (variable) =>
        variable.name === name &&
        (typeof variable.value !== "string" || variable.value.trim().length > 0),
    ) === true
  );
}

export function supportsBilling(source: ProviderInstanceConfig) {
  const config = billingConfig(source);
  return (
    (source.driver === "codex" || source.driver === "claudeAgent") &&
    !config.cloud &&
    config.setupMode !== "managed" &&
    !(typeof config.launchArgs === "string" && /model_provider\s*=/.test(config.launchArgs))
  );
}

export function addBillingInstances(
  settings: ServerSettings,
  target: Record<string, ProviderInstanceConfig>,
) {
  const plan = settings.billingPriority;
  if (!plan?.enabled) return;
  for (const entry of plan.entries) {
    const source = billingSource(settings, entry.instanceId);
    if (!source || !supportsBilling(source)) continue;
    const paid = entry.credential === "apiKey";
    if (paid && !hasBillingKey(source)) continue;
    const id = billingInstanceId(entry, source);
    if (Object.hasOwn(target, id)) continue;
    const name = source.displayName ?? (source.driver === "codex" ? "Codex" : "Claude Code");
    target[id] = {
      ...source,
      enabled: target[entry.instanceId]?.enabled ?? true,
      displayName: name + (paid ? " · API" : " · Subscription"),
      config: { ...billingConfig(source), credential: entry.credential },
    };
  }
}
