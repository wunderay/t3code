import { msg } from "gt-react-native";

import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";
import { splitThreadToolbar, type ThreadToolbarItem } from "./toolbar-model";

export type ThreadToolbarButton = AppBarAction | AppBarMenu;
export type ThreadToolbarButtons = Partial<Record<ThreadToolbarItem, ThreadToolbarButton>>;

/** Name and icon of each button on the customise screen, where there is no thread to ask. */
export const THREAD_TOOLBAR_CATALOG = {
  files: { label: msg("Files"), icon: "folder" },
  devin: { label: msg("Open in Devin"), icon: "desktopcomputer" },
  git: { label: msg("Git controls"), icon: "point.topleft.down.curvedto.point.bottomright.up" },
  terminal: { label: msg("Terminal"), icon: "terminal" },
  "tool-calls": { label: msg("Tool calls in chat"), icon: "hammer" },
  find: { label: msg("Find in thread"), icon: "magnifyingglass" },
  family: { label: msg("Thread family"), icon: "arrow.triangle.branch" },
  browser: { label: msg({ context: "screen title" })`Browser`, icon: "globe" },
  devices: { label: msg({ context: "screen title" })`Devices`, icon: "iphone" },
  automations: { label: msg("Automations"), icon: "calendar.badge.clock" },
  "restart-session": { label: msg("Restart agent session"), icon: "arrow.clockwise" },
  agents: { label: msg("Agents"), icon: "person.2" },
  "side-chats": { label: msg("Side chats"), icon: "bubble.left.and.bubble.right" },
  "background-work": { label: msg("Background work"), icon: "timer" },
  "git-quick-action": { label: msg("Next git action"), icon: "arrow.up.circle" },
  "git-review": { label: msg("Review changes"), icon: "text.bubble" },
  "git-merge-back": { label: msg("Merge back to source"), icon: PullRequestGlyph.merged },
  "git-more": { label: msg("More git actions"), icon: "ellipsis" },
  pin: { label: msg({ context: "verb, thread action" })`Pin`, icon: "pin" },
  snooze: { label: msg("Snooze until"), icon: "clock" },
  settle: { label: msg({ context: "verb, thread action" })`Settle`, icon: "checkmark" },
} as const satisfies Record<ThreadToolbarItem, { readonly icon: AppSymbolName; label: unknown }>;

const MENU_ITEMS: Readonly<Record<string, ThreadToolbarItem>> = {
  "thread-tool-calls": "tool-calls",
  "thread-find": "find",
  "thread-family": "family",
  "thread-browser": "browser",
  "thread-devices": "devices",
  "thread-automations": "automations",
  "thread-restart-session": "restart-session",
  "thread-agents": "agents",
  "thread-side-chats": "side-chats",
  "thread-background-work": "background-work",
  "git-quick-action": "git-quick-action",
  "git-review": "git-review",
  "git-merge-back": "git-merge-back",
  "git-more": "git-more",
  pinThread: "pin",
  unpinThread: "pin",
  settleThread: "settle",
  unsettleThread: "settle",
  unsnoozeThread: "settle",
};

/** Buttons whose own menu, Git or the title's, stays on the bar or in the overflow menu. */
const IN_ANOTHER_MENU: ReadonlySet<ThreadToolbarItem> = new Set([
  "agents",
  "side-chats",
  "background-work",
  "git-quick-action",
  "git-review",
  "git-merge-back",
  "git-more",
  "pin",
  "snooze",
  "settle",
]);

export function threadToolbarButton(
  item: AppBarMenuItem,
  icon = (item.icon ?? "ellipsis") as AppSymbolName,
): ThreadToolbarButton {
  const look = { icon, separateBackground: false };
  return "items" in item
    ? { ...look, title: item.title ?? "", items: item.items }
    : {
        ...look,
        accessibilityLabel: item.title,
        subtitle: item.subtitle,
        disabled: item.disabled,
        selected: item.selected,
        destructive: item.destructive,
        onPress: item.onPress,
      };
}

/** The buttons the thread's menus offer right now; an item a menu leaves out has none. */
export function threadToolbarButtons(items: ReadonlyArray<AppBarMenuItem>): ThreadToolbarButtons {
  return Object.fromEntries(
    items.flatMap((item) => {
      const id = MENU_ITEMS[item.id];
      if (id === undefined) return [];
      // These two share the Terminal button's icon in their menus.
      const icon =
        id === "tool-calls" || id === "background-work"
          ? THREAD_TOOLBAR_CATALOG[id].icon
          : undefined;
      return [[id, threadToolbarButton(item, icon)]];
    }),
  );
}

function menuItemOf(id: string, button: ThreadToolbarButton): AppBarMenuItem {
  const icon = typeof button.icon === "string" ? button.icon : button.icon.ios;
  return "items" in button
    ? { id, title: button.title, icon, items: button.items }
    : {
        id,
        title: button.accessibilityLabel,
        icon,
        subtitle: button.subtitle,
        disabled: button.disabled,
        selected: button.selected,
        destructive: button.destructive,
        onPress: button.onPress,
      };
}

/** A customised thread bar: the buttons on it, and what its overflow menu holds instead. */
export function arrangeThreadToolbar(input: {
  readonly saved: ReadonlyArray<string>;
  readonly buttons: ThreadToolbarButtons;
  /** The thread's own menu. An item of it that has no button stays in the overflow menu. */
  readonly threadMenu: ReadonlyArray<AppBarMenuItem>;
  readonly platform: string;
  readonly panes: Parameters<typeof splitThreadToolbar>[0]["panes"];
}) {
  const { visible, overflow } = splitThreadToolbar({
    platform: input.platform,
    saved: input.saved,
    isAvailable: (id) => input.buttons[id] !== undefined,
    panes: input.panes,
  });
  return {
    buttons: visible.flatMap((id) => input.buttons[id] ?? []),
    overflow: [
      ...overflow.flatMap((id) => {
        const button = input.buttons[id];
        return button && !IN_ANOTHER_MENU.has(id) ? [menuItemOf(id, button)] : [];
      }),
      ...input.threadMenu.filter((item) => MENU_ITEMS[item.id] === undefined),
    ],
  };
}
