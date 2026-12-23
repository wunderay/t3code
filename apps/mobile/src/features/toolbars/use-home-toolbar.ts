import { resolveToolbar } from "@t3tools/client-runtime/toolbars";
import { useGT, useMessages } from "gt-react-native";
import { Platform } from "react-native";

import { useDeviceType } from "../../native/native-layout-metrics";
import { useAdaptiveWorkspaceLayout } from "../layout/adaptive-workspace-context";
import type { NavigationTab } from "../layout/workspace/navigation-tab-order";
import {
  useEnabledNavigationTabs,
  WORKSPACE_TAB_LABELS,
} from "../layout/workspace/navigation-tabs";
import {
  useFloatingWorkspaceTabs,
  useSidebarWorkspaceTabs,
} from "../layout/workspace/useSystemWorkspaceTabBar";
import { useWorkspaceTabsSelector } from "../layout/workspace/WorkspaceTabsContext";
import { useAndroidFloatingTabs } from "../settings/appearance/AppearancePreferencesProvider";
import {
  arrangeHomeToolbar,
  HOME_TOOLBAR,
  homeToolbarItem,
  type HomeToolbarItem,
} from "./home-toolbar";
import { useSavedToolbar } from "./use-toolbar";
import { useToolbarMenu } from "./use-toolbar-menu";

/** The tab a home button opens right now, or undefined while its section is hidden. */
export function useHomeToolbarTab() {
  const enabled = useEnabledNavigationTabs();
  return (item: HomeToolbarItem): NavigationTab | "settings" | undefined =>
    item === "settings" ? item : enabled.find((tab) => homeToolbarItem(tab) === item);
}

/** Whether New thread is on the bar. iOS otherwise keeps it in the list's header. */
export function useNewThreadOnHomeBar() {
  const { layout } = useAdaptiveWorkspaceLayout();
  const pad = useDeviceType() === "pad";
  const floating = useFloatingWorkspaceTabs();
  const picker = useSidebarWorkspaceTabs() === "picker";
  return Platform.OS === "android" || floating || picker || (pad && layout.usesSplitView);
}

/** The home bar as customised, for the place the window gives it. */
export function useHomeToolbar() {
  const gt = useGT();
  const m = useMessages();
  const layout = resolveToolbar(HOME_TOOLBAR, useSavedToolbar("home"));
  const tabOf = useHomeToolbarTab();
  const newThreadOnBar = useNewThreadOnHomeBar();
  const usesSplitView = useAdaptiveWorkspaceLayout().layout.usesSplitView;
  const floatingTabs = useAndroidFloatingTabs();
  const rail = Platform.OS === "android" && usesSplitView && !floatingTabs;
  const selected = useWorkspaceTabsSelector((state) => state.selectedTab) ?? "threads";
  const menu = useToolbarMenu("home");
  const { visible, overflow, hasMore, showsNewThread } = arrangeHomeToolbar(
    layout,
    (item) => tabOf(item) !== undefined,
    { newThreadOnBar, rail },
  );
  const tabs = visible.flatMap((item) => tabOf(item) ?? []);
  const offBar = overflow
    .flatMap((item) => tabOf(item) ?? [])
    .filter((tab): tab is NavigationTab => tab !== "settings");
  return {
    showsNewThread,
    visible,
    tabs,
    offBar,
    barItems: hasMore ? [...tabs, "more" as const] : tabs,
    selectedItem: (settingsOpen: boolean) =>
      settingsOpen || (!tabs.includes(selected) && !offBar.includes(selected))
        ? "settings"
        : tabs.includes(selected)
          ? selected
          : "more",
    openMenu: (actions: {
      readonly selectTab: (tab: NavigationTab) => void;
      readonly newThread: (() => void) | undefined;
    }) =>
      menu.open([
        ...(!showsNewThread && actions.newThread
          ? [
              {
                text: Platform.OS === "ios" ? gt`New chat` : gt`New thread`,
                onPress: actions.newThread,
              },
            ]
          : []),
        ...offBar.map((tab) => ({
          text: m(WORKSPACE_TAB_LABELS[tab]),
          onPress: () => actions.selectTab(tab),
        })),
      ]),
  };
}
