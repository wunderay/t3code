import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { type ProviderDriverKind } from "@t3tools/contracts";
import "~/index.css";
import { render } from "../../../test/render";
import { ComposerLocationMenu } from "./ComposerRunsOnControl";

it.each([414, 1024])("selects a cloud environment through its provider at %i px", async (width) => {
  await page.viewport(width, 850);
  const save = vi.fn();
  const current = {
    cloud: "claude",
    environmentName: "Default environment",
    environmentId: "one",
    kind: "anthropic_cloud",
  } as const;
  await using _screen = await render(
    <div style={{ position: "fixed", bottom: 120, left: 20, width: 650 }}>
      <ComposerLocationMenu
        current={current}
        usable={current}
        choose={save}
        selectedDriver={"claudeAgent" as ProviderDriverKind}
        loading={false}
        load={() => {}}
        listed={{
          environments: [
            {
              cloud: "claude",
              id: "one",
              name: "Default environment",
              kind: "anthropic_cloud",
              pinned: false,
            },
            { cloud: "claude", id: "two", name: "Avalon", kind: "anthropic_cloud", pinned: false },
            { cloud: "codex", id: "other", name: "Other provider", kind: null, pinned: false },
          ],
          problems: [],
        }}
      />
    </div>,
  );
  await page.getByRole("button", { name: "Runs on: Default environment" }).click();
  await expect.element(page.getByText("Work in")).toBeVisible();
  await page.getByText("Cloud", { exact: true }).hover();
  if (width >= 640) {
    await page.getByText("Codex", { exact: true }).hover();
    await expect.element(page.getByText("Other provider")).toBeVisible();
    await page.getByText("Manage environments", { exact: true }).hover();
    expect(document.body.textContent).not.toContain("Avalon");
  }
  await page.getByText("Claude Code", { exact: true }).hover();
  await expect.element(page.getByText("Avalon", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Other provider")).not.toBeInTheDocument();
  expect(document.querySelector('[data-slot="menu-radio-item-indicator"]')).toBeTruthy();
  await page.getByText("Avalon", { exact: true }).click();
  expect(save).toHaveBeenCalledWith({
    ...current,
    environmentName: "Avalon",
    environmentId: "two",
  });
});
