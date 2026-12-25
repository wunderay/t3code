import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type {
  BillingPriority,
  BillingPriorityEntry,
  ServerSettings,
} from "@t3tools/contracts/settings";
import { apiKeyAccountParentId } from "./providerAccounts.ts";
import { isBillingAccountId } from "@t3tools/contracts/settings";

export interface BillingChoice {
  readonly instanceId: ProviderInstanceId;
  readonly credential: BillingPriorityEntry["credential"];
  readonly label: string;
  readonly driver: "codex" | "claudeAgent";
  readonly models: readonly string[];
}

export const billingEntryKey = (entry: Pick<BillingPriorityEntry, "credential" | "instanceId">) =>
  entry.instanceId + ":" + entry.credential;

export function parseBillingLimit(input: string): number | undefined {
  const match = /^(\d{1,7})(?:[.,](\d{1,2}))?$/.exec(input.trim());
  if (!match) return undefined;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  return cents > 0 && cents <= 100_000_000 ? cents : undefined;
}

export function billingChoices(
  settings: Pick<ServerSettings, "providerInstances">,
  providers: readonly ServerProvider[],
): readonly BillingChoice[] {
  const choices: BillingChoice[] = [];
  for (const provider of providers) {
    const { driver, instanceId } = provider;
    if (
      (driver !== "codex" && driver !== "claudeAgent") ||
      !provider.enabled ||
      isBillingAccountId(instanceId)
    )
      continue;
    const instance = settings.providerInstances[instanceId];
    if (instance?.enabled === false || (instance?.config as { cloud?: boolean } | undefined)?.cloud)
      continue;
    const parentId = apiKeyAccountParentId(instanceId, settings.providerInstances);
    const name = driver === "codex" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
    const hasKey = instance?.environment?.some(
      (variable) =>
        variable.name === name &&
        (variable.valueRedacted || typeof variable.value !== "string" || variable.value.trim()),
    );
    const choice = {
      instanceId,
      driver: driver as BillingChoice["driver"],
      label:
        instance?.displayName ||
        provider.displayName ||
        (driver === "codex" ? "Codex" : "Claude Code"),
      models: provider.models.map((model) => model.slug),
    };
    if (hasKey) choices.push({ ...choice, credential: "apiKey" });
    if (!parentId) choices.push({ ...choice, credential: "subscription" });
  }
  return choices;
}

export const EMPTY_BILLING_PRIORITY: BillingPriority = {
  enabled: false,
  reset: "manual",
  entries: [],
};
