import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ComponentProps } from "react";
import "~/index.css";
import { render } from "../../../test/render";
import type { EnvironmentOption } from "../BranchToolbar.logic";
import { ComposerLocationMenu } from "./ComposerRunsOnControl";

const machine = (
  id: string,
  label: string,
  ...workspaceRoots: readonly string[]
): EnvironmentOption => ({
  environmentId: EnvironmentId.make(id),
  projectId: ProjectId.make(`${id}-0`),
  label,
  isPrimary: id === "laptop",
  machine: "laptop",
  sharesRepository: true,
  checkouts: workspaceRoots.map((workspaceRoot, index) => ({
    projectId: ProjectId.make(`${id}-${index}`),
    workspaceRoot,
  })),
});
const LAPTOP = machine("laptop", "Laptop", "/home/me/shop");
const machines = {
  environmentId: LAPTOP.environmentId,
  environments: [LAPTOP],
  showMachine: false,
  onEnvironmentChange: undefined,
  autoEnvironmentLabel: undefined,
  onAutoEnvironment: undefined,
  addTargets: [],
  onAddToMachine: () => {},
} satisfies Omit<ComponentProps<typeof ComposerLocationMenu>, "cloud">;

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
        {...machines}
        cloud={{
          current,
          usable: current,
          choose: save,
          selectedDriver: "claudeAgent" as ProviderDriverKind,
          loading: false,
          load: () => {},
          listed: {
            environments: [
              {
                cloud: "claude",
                id: "one",
                name: "Default environment",
                kind: "anthropic_cloud",
                pinned: false,
              },
              {
                cloud: "claude",
                id: "two",
                name: "Avalon",
                kind: "anthropic_cloud",
                pinned: false,
              },
              { cloud: "codex", id: "other", name: "Other provider", kind: null, pinned: false },
            ],
            problems: [],
          },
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

it("names every machine that has the project, its checkouts apart, without cloud access", async () => {
  await page.viewport(1024, 850);
  const change = vi.fn();
  const add = vi.fn();
  const server = machine("server", "Build server", "/srv/shop", "/srv/shop-2");
  await using _screen = await render(
    <div style={{ position: "fixed", bottom: 120, left: 20, width: 650 }}>
      <ComposerLocationMenu
        {...machines}
        environments={[LAPTOP, server]}
        showMachine
        onEnvironmentChange={change}
        onAutoEnvironment={() => {}}
        addTargets={[
          { environmentId: EnvironmentId.make("mini"), label: "Mac mini", machine: "desktop" },
        ]}
        onAddToMachine={add}
        cloud={null}
      />
    </div>,
  );
  const open = page.getByRole("button", { name: "Runs on: Laptop" });
  await open.click();
  await expect.element(page.getByRole("menuitemradio", { name: "Auto balance" })).toBeVisible();
  await expect.element(page.getByRole("menuitemradio", { name: /^Laptop/ })).toBeChecked();
  await expect.element(page.getByText("Cloud", { exact: true })).not.toBeInTheDocument();
  await page
    .getByRole("menuitemradio", { name: /^Build server/ })
    .last()
    .click();
  expect(change).toHaveBeenCalledExactlyOnceWith(server.environmentId, "server-1");

  await open.click();
  await page.getByText("Add to another machine").hover();
  await page.getByRole("menuitem", { name: "Mac mini" }).click();
  expect(add).toHaveBeenCalledExactlyOnceWith("mini");
});
