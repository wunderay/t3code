import {
  splitThreadToolbar,
  THREAD_TOOLBAR_CATALOG,
  THREAD_TOOLBAR_MENU_ITEMS,
  type ThreadToolbarItem,
} from "@t3tools/client-runtime/toolbars";

import type { AppBarAction, AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { AppSymbolName } from "../../components/ui/AppSymbol";

export type ThreadToolbarButton = AppBarAction | AppBarMenu;
export type ThreadToolbarButtons = Partial<Record<ThreadToolbarItem, ThreadToolbarButton>>;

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
      const id = THREAD_TOOLBAR_MENU_ITEMS[item.id];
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
      ...input.threadMenu.filter((item) => THREAD_TOOLBAR_MENU_ITEMS[item.id] === undefined),
    ],
  };
}
