import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CALM_HOST_PRESSURE, type HostPressure } from "@t3tools/contracts/resourceTelemetry";
import type { McpFailure } from "@t3tools/client-runtime/mcp-failure-dismissals";
import {
  HostPressureDismissals,
  shownHostPressureKinds,
} from "@t3tools/client-runtime/host-pressure-dismissals";
import { getLocalStorageItem } from "../../hooks/useLocalStorage";
import { AppAtomRegistryProvider, appAtomRegistry } from "../../rpc/atomRegistry";
import * as Presentation from "../../state/presentation";
import { SidebarChromeFooter } from "../sidebar/SidebarChrome";
import { HOST_PRESSURE_DISMISSALS_KEY } from "../sidebar/SidebarHostPressureWarning";
import { SidebarProvider } from "../ui/sidebar";
import { McpFailuresSection } from "./McpFailuresSection";
import { SettingsSidebarNav } from "./SettingsSidebarNav";
import { type SettingsSearchItem } from "./settingsSearch";

const THEME_ITEM: SettingsSearchItem = { id: "theme", title: "Theme", to: "/settings/appearance" };
const settingsSearch = vi.hoisted((): { items: ReadonlyArray<SettingsSearchItem> } => ({
  items: [],
}));

function setup(items: ReadonlyArray<SettingsSearchItem> = [THEME_ITEM]) {
  settingsSearch.items = items;
}

vi.mock("./useAvailableSettingsSearchItems", () => ({
  useAvailableSettingsSearchItems: () => settingsSearch.items,
  useHasSecretProvidersEnvironment: () => false,
}));
vi.mock(import("../../state/presentation"), async (importOriginal) => {
  const Atom = await import("effect/reactivity/Atom");
  const original = await importOriginal();
  return {
    ...original,
    mcpFailuresByEnvironmentAtom: Atom.keepAlive(Atom.make([])) as never,
    environmentHostPressureAtom: Atom.keepAlive(Atom.make(new Map())) as never,
    environmentPresentations: {
      ...original.environmentPresentations,
      presentationsAtom: Atom.keepAlive(Atom.make(new Map())),
    } as never,
  };
});
vi.mock("../chat/GlobalVoiceInputIndicator", () => ({ GlobalVoiceInputIndicator: () => null }));

it("ignores composing keys in the search", async () => {
  setup();
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/general" />
    </SidebarProvider>,
    { router: "/settings/general" },
  );
  const search = page.getByRole("combobox", { name: "Search settings" });
  await search.fill("theme");
  await expect.element(page.getByRole("option", { name: /Theme/ })).toBeVisible();

  for (const composition of [
    { key: "Enter", isComposing: true, keyCode: 13 },
    { key: "Enter", isComposing: false, keyCode: 229 },
    { key: "Escape", isComposing: true, keyCode: 27 },
    { key: "Escape", isComposing: false, keyCode: 229 },
    { key: "ArrowDown", isComposing: true, keyCode: 40 },
    { key: "ArrowUp", isComposing: true, keyCode: 38 },
  ]) {
    const event = new KeyboardEvent("keydown", { ...composition, bubbles: true, cancelable: true });
    await act(() => search.element().dispatchEvent(event));
    expect(event.defaultPrevented, JSON.stringify(composition)).toBe(false);
    expect(screen.router?.state.location.pathname).toBe("/settings/general");
    await expect.element(search).toHaveValue("theme");
  }

  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/appearance"),
  );
  await expect.element(search).toHaveValue("");
});

it("keeps the query after opening a result on a wide layout and clears it when narrowed", async () => {
  const accent: SettingsSearchItem = {
    id: "theme-accent",
    title: "Theme accent",
    to: "/settings/general",
  };
  setup([THEME_ITEM, accent]);
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(1280, 800);
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/general" />
    </SidebarProvider>,
    { router: "/settings/general" },
  );
  const search = page.getByRole("combobox", { name: "Search settings" });
  await search.fill("theme");

  await page.getByRole("option", { name: /^Theme\s*Appearance/ }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.hash).toBe("theme"));
  expect(screen.router?.state.location.pathname).toBe("/settings/appearance");
  await expect.element(search).toHaveValue("theme");

  await page.getByRole("option", { name: /Theme accent/ }).click();
  await vi.waitFor(() => expect(screen.router?.state.location.hash).toBe("theme-accent"));
  expect(screen.router?.state.location.pathname).toBe("/settings/general");
  await expect.element(search).toHaveValue("theme");

  await search.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(page.getByRole("option", { name: /Theme accent/ })).not.toBeInTheDocument();

  let documentEscapes = 0;
  const countEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") documentEscapes += 1;
  };
  document.addEventListener("keydown", countEscape);
  using _listener = {
    [Symbol.dispose]: () => document.removeEventListener("keydown", countEscape),
  };
  await search.fill("theme");
  await userEvent.keyboard("{Tab}");
  await expect.element(page.getByRole("button", { name: "Clear settings search" })).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await expect.element(search).toHaveFocus();
  expect(documentEscapes).toBe(0);

  await search.fill("theme");
  await page.getByRole("option", { name: /Theme accent/ }).click();
  await page.viewport(640, 800);
  await expect.element(search).toHaveValue("");
  await expect.element(page.getByRole("option", { name: /Theme accent/ })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Appearance" })).toBeInTheDocument();
  await page.getByRole("button", { name: "Search settings" }).click();
  await search.fill("theme");
  await expect.element(page.getByRole("option", { name: /Theme accent/ })).toBeVisible();
});

it("navigates from a section label in the compact search overlay and closes on blank space or Escape", async () => {
  setup();
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  await using _viewport = {
    [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
  };
  await page.viewport(640, 800);
  await using screen = await render(
    <SidebarProvider defaultOpen>
      <SettingsSidebarNav pathname="/settings/general" />
    </SidebarProvider>,
    { router: "/settings/general" },
  );
  await page.getByRole("button", { name: "Search settings" }).click();
  await expect.element(page.getByRole("combobox", { name: "Search settings" })).toHaveFocus();

  await page.getByText("Appearance").click();
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/settings/appearance"),
  );
  await expect.element(page.getByRole("button", { name: "Search settings" })).toBeVisible();

  await page.getByRole("button", { name: "Search settings" }).click();
  await page.getByRole("heading", { name: "Agents" }).click();
  await expect.element(page.getByRole("button", { name: "Search settings" })).toBeVisible();

  let documentEscapes = 0;
  const countEscape = (event: KeyboardEvent) => {
    if (event.key === "Escape") documentEscapes += 1;
  };
  document.addEventListener("keydown", countEscape);
  using _listener = {
    [Symbol.dispose]: () => document.removeEventListener("keydown", countEscape),
  };
  const searchButton = page.getByRole("button", { name: "Search settings" });
  const search = page.getByRole("combobox", { name: "Search settings" });
  await searchButton.click();
  await search.fill("theme");
  await userEvent.keyboard("{Escape}");
  await expect.element(search).toHaveValue("");
  await userEvent.keyboard("{Escape}");
  await expect.element(searchButton).toHaveFocus();
  expect(documentEscapes).toBe(0);

  await page.viewport(1280, 800);
  await search.click();
  await userEvent.keyboard("{Escape}");
  expect(documentEscapes).toBe(1);
});

it("dismisses every notice at once and shows one again when its server fails after working", async () => {
  setup();
  using _storage = { [Symbol.dispose]: () => localStorage.clear() };
  localStorage.setItem("unrelated", "kept");
  const studio = EnvironmentId.make("studio");
  const failure = (name: string, since: number): McpFailure => ({
    instanceId: ProviderInstanceId.make("claudeAgent"),
    name,
    canDisable: true,
    definedBy: "agent",
    projectId: null,
    since,
  });
  const report = (...failures: ReadonlyArray<McpFailure>) =>
    act(() =>
      appAtomRegistry.set(
        Presentation.mcpFailuresByEnvironmentAtom as never,
        (failures.length === 0
          ? []
          : [{ environmentId: studio, label: "Studio", failures }]) as never,
      ),
    );
  const pressure: HostPressure = {
    ...CALM_HOST_PRESSURE,
    memory: "severe",
    severeSince: { memory: 1_000 },
  };
  appAtomRegistry.set(
    Presentation.environmentPresentations.presentationsAtom as never,
    new Map([
      [
        studio,
        {
          entry: { target: { _tag: "PrimaryConnectionTarget", label: "Studio" }, enabled: true },
          connection: { phase: "connected" },
          serverConfig: null,
        },
      ],
    ]) as never,
  );
  appAtomRegistry.set(
    Presentation.environmentHostPressureAtom as never,
    new Map([[studio, pressure]]) as never,
  );
  const failures = [failure("linear", 1_000), failure("docs", 2_000)];
  await report(...failures);
  await using footer = await render(
    <AppAtomRegistryProvider>
      <SidebarProvider defaultOpen>
        <SidebarChromeFooter isElectron={false} />
      </SidebarProvider>
    </AppAtomRegistryProvider>,
    { router: "/" },
  );
  const settingsDot = () =>
    footer.getByRole("button", { name: "Settings" }).element().querySelector(".bg-warning");
  expect(settingsDot()).not.toBeNull();
  const open = () =>
    render(
      <AppAtomRegistryProvider>
        <SidebarProvider defaultOpen>
          <SettingsSidebarNav pathname="/settings/tools" />
          <McpFailuresSection environmentId={studio} failures={failures}>
            {failures.map(({ name }) => (
              <button key={name}>{`Sign in to ${name}`}</button>
            ))}
          </McpFailuresSection>
        </SidebarProvider>
      </AppAtomRegistryProvider>,
      { router: "/settings/tools" },
    );
  const notice = page.getByRole("button", { name: /MCP servers? needs? attention/ });
  {
    await using _screen = await open();
    await expect.element(notice).toHaveTextContent("2 MCP servers need attention");
    await expect.element(page.getByRole("heading", { name: "Needs attention" })).toBeVisible();
    await page.getByRole("button", { name: "Dismiss all" }).first().click();
    await expect.element(notice).not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Dismiss all" })).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { name: "Needs attention" }))
      .not.toBeInTheDocument();
    expect(settingsDot()).toBeNull();
    // An agent's own server has its only sign-in here.
    await page.getByRole("button", { name: "Dismissed" }).click();
    await expect.element(page.getByRole("button", { name: "Sign in to linear" })).toBeVisible();
    const hidden = getLocalStorageItem(HOST_PRESSURE_DISMISSALS_KEY, HostPressureDismissals)!;
    expect(shownHostPressureKinds(hidden, { environmentId: studio, pressure }, 5_000)).toEqual([]);
    expect(Object.keys(localStorage).toSorted()).toEqual([
      HOST_PRESSURE_DISMISSALS_KEY,
      "t3code:mcp-failure-dismissals",
      "unrelated",
    ]);
  }
  await using _reopened = await open();
  await expect.element(page.getByRole("button", { name: "General" })).toBeVisible();
  await expect.element(notice).not.toBeInTheDocument();
  await report(failure("docs", 2_000));
  await report(failure("docs", 2_000), failure("linear", 9_000));
  await expect.element(notice).toHaveTextContent("1 MCP server needs attention");
  expect(settingsDot()).not.toBeNull();
});
