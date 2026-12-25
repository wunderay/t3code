import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { expect, it } from "vite-plus/test";
import {
  billingChoices,
  billingEntryKey,
  EMPTY_BILLING_PRIORITY,
  parseBillingLimit,
} from "./billingPriority.ts";

function account(id: string, kind: string): ServerProvider {
  return {
    driver: ProviderDriverKind.make(kind),
    instanceId: ProviderInstanceId.make(id),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  };
}

it("lists each eligible credential separately without opting any account in", () => {
  const providers = [
    account("primary", "codex"),
    account("second", "codex"),
    account("primary_api", "codex"),
    account("enterprise", "claudeAgent"),
    account("enterprise_api", "claudeAgent"),
    account("t3billing_k_primary", "codex"),
  ];
  const choices = billingChoices(
    {
      providerInstances: Object.fromEntries(
        providers.map((p) => {
          const env =
            p.instanceId === "primary"
              ? "OPENAI_API_KEY"
              : p.instanceId === "enterprise_api"
                ? "ANTHROPIC_API_KEY"
                : null;
          return [
            p.instanceId,
            {
              driver: p.driver,
              ...(env
                ? { environment: [{ name: env, value: "", sensitive: true, valueRedacted: true }] }
                : {}),
            },
          ];
        }),
      ),
    },
    providers,
  );
  expect(choices.map(billingEntryKey)).toEqual([
    "primary:apiKey",
    "primary:subscription",
    "second:subscription",
    "enterprise:subscription",
    "enterprise_api:apiKey",
  ]);
  expect(EMPTY_BILLING_PRIORITY).toEqual({
    enabled: false,
    reset: "manual",
    entries: [],
  });
});
it("accepts whole cents including a phone decimal comma, rejecting invalid limits", () => {
  expect(["78", "0,01", "12.5", "1000000.00"].map(parseBillingLimit)).toEqual([
    7800, 1, 1250, 100000000,
  ]);
  for (const value of ["0", "-1", "1.234", "1e3", "", "NaN", "2,500.00", "1000000.01"])
    expect(parseBillingLimit(value)).toBeUndefined();
});
