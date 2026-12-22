import { createMemoryHistory } from "@tanstack/react-router";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  EnvironmentId,
  ProjectId,
  ThreadId,
  WS_METHODS,
  type RepositoryIdentity,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import * as Effect from "effect/Effect";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The draft route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import "~/index.css";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { environmentCatalog } from "~/connection/catalog";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useUiStateStore } from "~/uiStateStore";
import {
  answerRpc,
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  type FakeDriver,
  type FakeMachine,
} from "../../../test/fakeEnvironment";
import { openCommandPalette } from "~/commandPaletteBus";
import { render } from "../../../test/render";

// The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

it("the header and hero project pickers preserve draft input and follow sidebar order", async () => {
  using _environment = installFakeEnvironment([], {
    scratchProject: true,
    extraProjects: [
      { id: ProjectId.make("project-alpha"), title: "alpha" },
      { id: ProjectId.make("project-beta"), title: "beta" },
    ],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarProjectSortOrder: "manual",
  });
  useUiStateStore.setState({
    projectOrder: [
      `${ENVIRONMENT_ID}:/workspace/beta`,
      `${ENVIRONMENT_ID}:/workspace/render`,
      `${ENVIRONMENT_ID}:/workspace/alpha`,
    ],
  });
  using _order = { [Symbol.dispose]: () => useUiStateStore.setState({ projectOrder: [] }) };
  const draftId = DraftId.make("draft-manual-order");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId);
  useComposerDraftStore.getState().setPrompt(draftId, "Keep this plan when switching projects");

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  const trigger = await vi.waitFor(() => {
    const header = document.querySelector<HTMLElement>('[data-draft-project-trigger="header"]');
    if (!header) throw new Error("The draft project picker did not render.");
    expect(header.textContent).toContain("render");
    return header;
    // The project loads with the app, which takes over a second on a busy machine.
  }, 10_000);
  await userEvent.click(page.elementLocator(trigger));
  await expect.element(page.getByRole("option", { name: /^beta/ })).toBeVisible();

  // The draft's own project leads; the rest keep the sidebar's order.
  await vi.waitFor(() => {
    expect(
      page
        .getByRole("option")
        .elements()
        .map((option) => option.textContent),
    ).toEqual([
      expect.stringContaining("render/workspace/render"),
      expect.stringContaining("beta/workspace/beta"),
      expect.stringContaining("alpha/workspace/alpha"),
      expect.stringMatching(/^No project/),
      expect.stringMatching(/^Add project/),
    ]);
  });
  await page.getByRole("option", { name: /^beta/ }).click();
  await vi.waitFor(() => {
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.projectId).toBe(
      "project-beta",
    );
    expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt).toBe(
      "Keep this plan when switching projects",
    );
  });
  expect(router.latestLocation.pathname).toBe(`/draft/${draftId}`);

  await userEvent.click(page.elementLocator(trigger));
  await page.getByRole("option", { name: /^No project/ }).click();
  await vi.waitFor(() => {
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.projectId).toBe(
      "project-personal",
    );
    expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt).toBe(
      "Keep this plan when switching projects",
    );
  });

  const heroTrigger = document.querySelector<HTMLElement>('[data-draft-project-trigger="hero"]');
  if (!heroTrigger) throw new Error("The hero project picker did not render.");
  await userEvent.click(page.elementLocator(heroTrigger));
  const search = page.getByRole("combobox", { name: "Search projects" });
  await search.fill("/workspace/alpha");
  await expect.element(page.getByRole("option", { name: /^alpha/ })).toBeVisible();
  await search.fill("missing-project");
  await expect.element(page.getByText("No matching projects.", { exact: true })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(search).toBeVisible();
  await page.getByRole("option", { name: /^Add project/ }).click();
  await expect.element(page.getByText("Existing folder", { exact: true })).toBeVisible();
});

it("starting without a project moves focus to the newly mounted No project trigger", async () => {
  const scratchProjectId = ProjectId.make("project-scratch");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: scratchProjectId, title: "scratch" }],
    scratchWorkspaceRoot: "/workspace/scratch",
  });
  using _scratchRpc = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
    Effect.succeed({ projectId: scratchProjectId }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

  const emptyDraft = DraftId.make("draft-scratch-focus-empty");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), emptyDraft);

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${emptyDraft}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });

  const startScratchButton = page.getByRole("button", { name: "or start without a project" });
  await expect.element(startScratchButton).toBeVisible();
  startScratchButton.element().focus();
  await userEvent.keyboard("{Enter}");

  await expect
    .element(page.getByRole("heading", { name: "What should we work on?" }))
    .toBeVisible();
  await vi.waitFor(() => {
    const trigger = document.querySelector<HTMLElement>('[data-draft-project-trigger="hero"]');
    expect(trigger?.textContent).toBe("No project");
    expect(document.activeElement).toBe(trigger);
  });
  const heroTrigger = page
    .getByRole("combobox", { name: "Choose project" })
    .all()
    .find((trigger) => trigger.element().getAttribute("data-draft-project-trigger") === "hero");
  if (!heroTrigger) throw new Error("Missing hero project combobox");
  await expect.element(heroTrigger).toHaveFocus();
});

it("lays a right-to-left project name out right to left in the project tooltip", async () => {
  const rtlProjectId = ProjectId.make("project-rtl");
  const projectTitle = "مشروع لوحة التحكم الرئيسية (النسخة 2)";
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: rtlProjectId, title: projectTitle }],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

  const draftId = DraftId.make("draft-rtl-project-tooltip");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, rtlProjectId), draftId);

  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });

  // The header picker shares the name "Choose project".
  const heroTrigger = await vi.waitFor(() => {
    const element = document.querySelector<HTMLElement>('[data-draft-project-trigger="hero"]');
    if (!element) throw new Error("The hero project picker did not render.");
    return element;
  });
  const trigger = page.elementLocator(heroTrigger);
  await expect.element(trigger).toHaveTextContent(projectTitle);
  await trigger.hover();

  const tooltip = page.getByText(projectTitle, { exact: true }).last();
  await vi.waitFor(() => {
    expect(tooltip.element().closest("[data-slot='tooltip-popup']")).not.toBeNull();
  });
  expect(tooltip.element().closest("[dir]")?.getAttribute("dir")).toBe("rtl");
});

const repository = (rootPath: string): RepositoryIdentity => ({
  canonicalKey: "example.com/acme/shop",
  locator: {
    source: "git-remote",
    remoteName: "origin",
    remoteUrl: "https://example.com/acme/shop",
  },
  displayName: "acme/shop",
  rootPath,
});
const WORKSTATION: FakeMachine = {
  id: EnvironmentId.make("workstation"),
  label: "Workstation",
  os: "windows",
  projects: [
    {
      id: ProjectId.make("workstation-shop"),
      title: "store",
      workspaceRoot: "D:\\code\\store",
      repositoryIdentity: repository("D:/code/store"),
    },
    {
      id: ProjectId.make("workstation-shop-web"),
      title: "web",
      workspaceRoot: "D:\\code\\store\\apps\\web",
      repositoryIdentity: repository("D:/code/store"),
    },
  ],
};

const register = (machine: FakeMachine) =>
  runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget({
        environmentId: machine.id,
        label: machine.label,
        connectionId: machine.id,
      }),
      profile: new BearerConnectionProfile({
        environmentId: machine.id,
        label: machine.label,
        connectionId: machine.id,
        httpBaseUrl: `https://${machine.id}.example.com`,
        wsBaseUrl: `wss://${machine.id}.example.com`,
      }),
      credential: new BearerConnectionCredential({ token: "test" }),
    }),
  );

const rowElement = () => document.querySelector<HTMLElement>("[data-slot='composer-context-tab']");
const stripElement = () =>
  document.querySelector<HTMLElement>("[data-slot='composer-context-strip']");

// The two copies are separate projects in the sidebar, which must not matter to a new thread.
it.each(["repository", "repository_path", "separate"] as const)(
  "a new thread picks its project once and its machine in Work in (sidebar grouping: %s)",
  async (sidebarProjectGroupingMode) => {
    await page.viewport(1280, 850);
    using _environment = installFakeEnvironment([], {
      project: { workspaceRoot: "/home/me/shop", repositoryIdentity: repository("/home/me/shop") },
      machines: [WORKSTATION],
      keybindings: DEFAULT_RESOLVED_KEYBINDINGS,
    });
    // The project's settings file, which a change of machine reads there first.
    using _file = answerRpc(WS_METHODS.projectsReadFile, () =>
      Effect.succeed({
        relativePath: "t3.json",
        contents: "",
        byteLength: 0,
        truncated: false,
        exists: false,
      }),
    );
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      sidebarProjectGroupingMode,
    });
    const draftId = DraftId.make(`draft-${sidebarProjectGroupingMode}`);
    const drafts = useComposerDraftStore.getState();
    drafts.setLogicalProjectDraftThreadId(
      `render-${sidebarProjectGroupingMode}`,
      scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID),
      draftId,
      { threadId: ThreadId.make(`thread-${sidebarProjectGroupingMode}`) },
    );
    drafts.setPrompt(draftId, "Fix the checkout page");
    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await register(WORKSTATION);

    // The choices sit above the prompt, in order; Permissions sit below it alone.
    await vi.waitFor(() => expect(rowElement()?.querySelectorAll("button")).toHaveLength(3));
    const machine = page.getByRole("button", { name: "Runs on: Render scenarios" });
    await expect.element(machine).toBeVisible();
    const names = () =>
      [...rowElement()!.querySelectorAll("button")].map((button) => button.textContent);
    expect(names()[0]).toBe("Render scenarios");
    expect(names()[1]).toBe("Current checkout");
    const prompt = document.querySelector("[data-slot='composer-shell'] [contenteditable]")!;
    expect(rowElement()!.getBoundingClientRect().top).toBeLessThan(
      prompt.getBoundingClientRect().top,
    );
    const strip = stripElement()!;
    expect(strip.getBoundingClientRect().top).toBeGreaterThan(prompt.getBoundingClientRect().top);
    expect(strip.querySelectorAll("button")).toHaveLength(1);
    await expect
      .element(page.elementLocator(strip).getByRole("button", { name: /^Permissions:/ }))
      .toBeVisible();

    // One row for the project on both machines, one for the monorepo folder.
    await page.getByRole("combobox", { name: "Choose project" }).last().click();
    const options = page.getByRole("option");
    await expect
      .element(options.filter({ hasText: "Render scenarios, Workstation" }))
      .toBeVisible();
    await expect.element(options.filter({ hasText: "D:\\code\\store\\apps\\web" })).toBeVisible();
    expect(
      options.elements().filter((option) => /Workstation|code/.test(option.textContent ?? "")),
    ).toHaveLength(2);
    await userEvent.keyboard("{Escape}");

    // The command palette's search finds it once too, by either machine's title or name.
    for (const query of ["render", "store", "Workstation"]) {
      openCommandPalette({ query });
      const shop = options.filter({ hasText: "Render scenarios, Workstation" });
      await expect.element(shop).toBeVisible();
      expect(shop.elements()).toHaveLength(1);
      expect(options.filter({ hasText: /D:.code.store$/ }).elements()).toHaveLength(0);
      await userEvent.keyboard("{Escape}");
      await expect.element(shop).not.toBeInTheDocument();
    }

    await userEvent.keyboard("{Control>}{Shift>}g{/Shift}{/Control}");
    await expect
      .element(page.elementLocator(rowElement()!).getByRole("combobox", { name: /^Branch:/ }))
      .toHaveAttribute("aria-expanded", "true");
    await userEvent.keyboard("{Escape}");

    await userEvent.keyboard("{Control>}{Shift>}h{/Shift}{/Control}");
    await page.getByRole("menuitemradio", { name: /^Workstation/ }).click();
    await expect.element(page.getByRole("button", { name: "Runs on: Workstation" })).toBeVisible();
    const draft = useComposerDraftStore.getState();
    expect(draft.getDraftSession(draftId)).toMatchObject({
      environmentId: WORKSTATION.id,
      projectId: "workstation-shop",
      environmentSelection: "manual",
    });
    expect(draft.getComposerDraft(draftId)?.prompt).toBe("Fix the checkout page");
    // The project keeps the picker's name, though its folder is "store" there.
    await expect
      .element(page.getByRole("combobox", { name: "Choose project" }).last())
      .toHaveTextContent("acme/shop");

    // A narrow window keeps the whole row inside the tab, and still names the machine.
    await page.viewport(330, 850);
    await vi.waitFor(() => {
      expect(rowElement()!.hasAttribute("data-compact")).toBe(true);
      expect(
        page
          .getByRole("button", { name: "Runs on: Workstation" })
          .getByText("Workstation")
          .element()
          .getBoundingClientRect().width,
      ).toBeGreaterThan(40);
      const right = Math.max(
        ...[...rowElement()!.querySelectorAll("button")].map(
          (button) => button.getBoundingClientRect().right,
        ),
      );
      expect(right).toBeLessThanOrEqual(rowElement()!.getBoundingClientRect().right);
    });
  },
);
