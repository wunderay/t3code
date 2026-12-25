import {
  resolveToolbar,
  splitToolbar,
  storedToolbar,
  type SavedToolbars,
  type ToolbarDefinition,
} from "@t3tools/client-runtime/toolbars";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg, type Msg } from "gt-i18n";

const NAVIGATION_TAB_ORDER = ["threads", "pullRequests", "usage", "issues"] as const;
export type NavigationTab = (typeof NAVIGATION_TAB_ORDER)[number];

export const NAVIGATION_TAB_LABELS: Readonly<Record<NavigationTab, string | Msg>> = {
  threads: msg({ context: "navigation tab, list of chat threads" })`Chats`,
  pullRequests: msg({ context: "navigation tab, pull requests" })`PRs`,
  issues: msg({ context: "navigation tab, issues from an issue tracker" })`Issues`,
  usage: msg({ context: "navigation tab, provider usage limits" })`Usage`,
};

export type HomeToolbarItem = NavigationTab | "settings" | "newThread";

/** Name and icon of each home button in Settings. */
export const HOME_TOOLBAR_CATALOG: Readonly<
  Record<HomeToolbarItem, { readonly label: string | Msg; readonly icon: string }>
> = {
  threads: { label: NAVIGATION_TAB_LABELS.threads, icon: "text.bubble" },
  pullRequests: { label: msg("Pull requests"), icon: "arrow.triangle.branch" },
  issues: { label: NAVIGATION_TAB_LABELS.issues, icon: "smallcircle.filled.circle" },
  usage: { label: NAVIGATION_TAB_LABELS.usage, icon: "chart.bar.xaxis" },
  settings: { label: msg("Settings"), icon: "gearshape" },
  newThread: { label: msg("New chat"), icon: "square.and.pencil" },
};

export const HOME_TOOLBAR: ToolbarDefinition<HomeToolbarItem> = {
  items: [...NAVIGATION_TAB_ORDER, "settings", "newThread"],
  defaults: ["threads", "pullRequests", "usage", "settings", "newThread"],
  required: ["settings"],
  last: "newThread",
};

/** Tab buttons beside New chat; without it, the bar has room for one more. */
const TAB_CAPACITY = 4;

function isNavigationTab(value: unknown): value is NavigationTab {
  return NAVIGATION_TAB_ORDER.some((tab) => tab === value);
}

/** The home bar as it shows, and the buttons that stand at the top of Settings instead. */
export function arrangeHomeToolbar(saved: ReadonlyArray<string> | undefined) {
  const layout = resolveToolbar(HOME_TOOLBAR, saved);
  const showsNewChat = layout.includes("newThread");
  const { visible, overflow } = splitToolbar(
    HOME_TOOLBAR,
    layout,
    (item) => item !== "newThread",
    TAB_CAPACITY + (showsNewChat ? 0 : 1),
  );
  return {
    showsNewChat,
    tabs: visible.filter((item) => item !== "newThread"),
    offBar: overflow.filter(isNavigationTab),
  };
}

/**
 * The home bar on screen, and a way to keep it as it is until the returned function runs. A changed
 * bar remounts every tab, and with them the page that changes it.
 */
export function makeHomeBar(
  registry: AtomRegistry.AtomRegistry,
  preferencesAtom: Atom.Atom<{ readonly toolbars: SavedToolbars }>,
) {
  const heldAtom = Atom.make<ReturnType<typeof arrangeHomeToolbar> | null>(null).pipe(
    Atom.keepAlive,
  );
  const homeBarAtom = Atom.make(
    (get) => get(heldAtom) ?? arrangeHomeToolbar(get(preferencesAtom).toolbars.home),
  ).pipe(Atom.keepAlive);
  return {
    homeBarAtom,
    holdHomeBar: () => {
      registry.set(heldAtom, registry.get(homeBarAtom));
      return () => registry.set(heldAtom, null);
    },
  };
}

/** The bar an older version saved as an order of its tabs and the hidden ones. */
export function toolbarsFromNavigationTabs(order: unknown, hidden: unknown): SavedToolbars {
  const saved = Array.isArray(order) ? order.filter(isNavigationTab) : [];
  const tabs = [...new Set([...saved, ...NAVIGATION_TAB_ORDER])]
    .filter((tab) => !Array.isArray(hidden) || !hidden.includes(tab))
    .slice(0, TAB_CAPACITY - 1);
  const home = storedToolbar(HOME_TOOLBAR, [...tabs, "settings", "newThread"]);
  return home === undefined ? {} : { home };
}
