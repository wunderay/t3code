import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import type { BillingPriority } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { BillingPriorityEditor } from "./BillingPriorityDialog";
import { CodexBillingOptions } from "./ModelPickerBilling";

it("bills the keyed Codex account in a pool and keeps the saved key redacted", async () => {
  const accounts = deriveProviderInstanceEntries(
    ["Personal", "Work"].map((name) => ({
      instanceId: ProviderInstanceId.make(name.toLowerCase()),
      driver: ProviderDriverKind.make("codex"),
      displayName: name,
      enabled: true,
      installed: true,
      version: null,
      status: "ready" as const,
      auth: { status: "authenticated" as const },
      checkedAt: "2026-01-01T00:00:00.000Z",
      models: [{ slug: "sample", name: "Sample model", isCustom: false, capabilities: {} }],
      slashCommands: [],
      skills: [],
    })),
  );
  const provider = { ...accounts[0]!, displayName: "ChatGPT", balancedAccounts: accounts };
  const work = {
    driver: ProviderDriverKind.make("codex"),
    config: { binaryPath: "codex" },
    environment: [{ name: "OPENAI_API_KEY", value: "", valueRedacted: true, sensitive: true }],
  };
  const changes: Array<[ProviderInstanceId, ProviderInstanceConfig]> = [];
  const selections: ProviderInstanceId[] = [];
  await using screen = await render(
    <CodexBillingOptions
      provider={provider}
      instances={{ work, personal: { driver: work.driver } }}
      canSelect={() => true}
      onSave={(id, next) => {
        changes.push([id, next]);
        return Promise.resolve(true);
      }}
      onSelect={(account) => selections.push(account.instanceId)}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Subscription sign-in" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(changes).toHaveLength(0);
  await screen.getByRole("button", { name: "API key", exact: true }).click();
  expect(changes).toEqual([
    ["work", { ...work, config: { binaryPath: "codex", credential: "apiKey" } }],
  ]);
  expect(selections).toEqual(["work"]);
});

it("requires consent and valid cents before enabling paid routing across providers", async () => {
  await page.viewport(360, 740);
  const work = ProviderInstanceId.make("work");
  const team = ProviderInstanceId.make("team");
  const subscription = { instanceId: work, credential: "subscription" } as const;
  const key = { instanceId: team, credential: "apiKey" } as const;
  const save = vi.fn(() => Promise.resolve(true));
  const refresh = vi.fn();
  await using _screen = await render(
    <BillingPriorityEditor
      choices={[
        { ...subscription, driver: "codex", label: "Work", models: [] },
        { ...key, driver: "claudeAgent", label: "Team", models: ["sample"] },
      ]}
      plan={{ enabled: false, reset: "manual", entries: [subscription] }}
      save={save}
      status={undefined}
      refresh={refresh}
      onClose={() => {}}
    />,
  );
  expect(refresh).toHaveBeenCalledOnce();
  const add = page.getByRole("group", { name: "Add account" });
  await add.getByRole("button", { name: "Claude · Team · API key" }).click();
  await page.getByRole("button", { name: /Move .*Team.* up/ }).click();
  const budget = page.getByRole("textbox", { name: /Budget .*Team/ });
  await budget.fill("12.345");
  await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await budget.fill("12.34");
  await expect.element(page.getByRole("button", { name: "Save" })).toBeEnabled();
  await page.getByRole("combobox", { name: /Model for .*Team/ }).click();
  await page.getByRole("option", { name: "sample" }).click();
  await page.getByRole("switch", { name: "Reset monthly (UTC)" }).click();
  await page.getByRole("switch", { name: "Enable billing priority" }).click();
  const enable = page.getByRole("button", { name: "Save and enable" });
  await expect.element(enable).toBeDisabled();
  await page.getByRole("checkbox", { name: /I agree to share context/ }).click();
  expect(save).not.toHaveBeenCalled();
  await enable.click();
  expect(save).toHaveBeenCalledExactlyOnceWith(
    {
      enabled: true,
      reset: "monthly",
      entries: [{ ...key, model: "sample", limitCents: 1234 }, subscription],
    },
    false,
  );
});

it("adds only the clicked credentials and lets a saved list be rebuilt without resetting spend", async () => {
  await page.viewport(360, 740);
  const instanceId = ProviderInstanceId.make("dual");
  const account = { instanceId, driver: "codex", label: "Personal", models: [] } as const;
  const subscription = { instanceId, credential: "subscription" } as const;
  const apiKey = { instanceId, credential: "apiKey", limitCents: 1000 } as const;
  const plan = { enabled: true, reset: "manual", entries: [apiKey, subscription] } as const;
  const save = vi.fn(() => Promise.resolve(true));
  await using _screen = await render(
    <BillingPriorityEditor
      choices={[
        { ...account, ...subscription },
        { ...account, ...apiKey },
      ]}
      plan={plan}
      save={save}
      status={undefined}
      refresh={() => {}}
      onClose={() => {}}
    />,
  );
  await page.getByRole("button", { name: "Remove all entries" }).click();
  await expect.element(page.getByRole("button", { name: "Save" })).toBeDisabled();
  const add = page.getByRole("group", { name: "Add account" });
  await add.getByRole("button", { name: "Codex · Personal · Subscription" }).click();
  await expect.element(add.getByRole("button", { name: /API key/ })).toBeVisible();
  await expect.element(page.getByRole("listitem", { name: /Subscription/ })).toBeVisible();
  expect(save).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Save" }).click();
  expect(save).toHaveBeenCalledExactlyOnceWith({ ...plan, entries: [subscription] }, false);
});

it("keeps estimates on the saved credential when reordering, disabling and resetting", async () => {
  const instanceId = ProviderInstanceId.make("work");
  const account = { instanceId, driver: "codex", label: "Work", models: [] } as const;
  const plan: BillingPriority = {
    enabled: true,
    reset: "manual",
    entries: [
      { instanceId, credential: "apiKey", limitCents: 1000 },
      { instanceId, credential: "subscription" },
    ],
  };
  const save = vi.fn(() => Promise.resolve(true));
  await using _screen = await render(
    <BillingPriorityEditor
      choices={[
        { ...account, credential: "apiKey" },
        { ...account, credential: "subscription" },
      ]}
      plan={plan}
      status={{
        activeIndex: 0,
        periodStart: "2026-01-01T00:00:00Z",
        entries: [
          { state: "ready", spentMicros: 2_750_000 },
          { state: "exhausted", spentMicros: 0 },
        ],
      }}
      save={save}
      refresh={() => {}}
      onClose={() => {}}
    />,
  );
  await page.getByRole("button", { name: /Move .*API key down/ }).click();
  const key = page.getByRole("listitem", { name: /API key/ });
  await expect.element(key.getByText("Active")).toBeVisible();
  await expect.element(key.getByText("$2.75 estimated")).toBeVisible();
  await expect.element(key.getByText("$7.25 remaining")).toBeVisible();
  await expect.element(page.getByText("Usage limit reached")).toBeVisible();
  await page.getByRole("button", { name: /Remove .*Subscription/ }).click();
  await page.getByRole("switch", { name: "Enable billing priority" }).click();
  await page.getByRole("checkbox", { name: "Reset estimates on save" }).click();
  expect(save).not.toHaveBeenCalled();
  await page.getByRole("button", { name: "Save and disable" }).click();
  expect(save).toHaveBeenCalledExactlyOnceWith(
    { ...plan, enabled: false, entries: [plan.entries[0]] },
    true,
  );
});
