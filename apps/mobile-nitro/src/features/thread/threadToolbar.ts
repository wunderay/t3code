import {
  resolveToolbar,
  splitToolbar,
  THREAD_TOOLBAR_CATALOG,
  THREAD_TOOLBAR_ITEMS,
  THREAD_TOOLBAR_MENU_ITEMS,
  threadToolbar,
  threadToolbarCapacity,
  type ThreadToolbarItem,
  type ToolbarDefinition,
} from "@t3tools/client-runtime/toolbars";

import type { MenuItem } from "../../ui/NavigationBar.tsx";

/** What only apps/mobile has in a thread's menus. */
const MISSING: ReadonlySet<ThreadToolbarItem> = new Set([
  "tool-calls",
  "find",
  "family",
  "automations",
  "restart-session",
]);

export const THREAD_TOOLBAR: ToolbarDefinition<ThreadToolbarItem> = {
  items: THREAD_TOOLBAR_ITEMS.filter((item) => !MISSING.has(item)),
  // Devices and the browser have a button only while the thread has one open.
  defaults: ["devices", "browser", "files", "git", "terminal"],
  required: [],
};

export type ThreadToolbarButtons = Partial<Record<ThreadToolbarItem, MenuItem>>;

/** Whether a button off the bar goes to a More button, as no other menu has it. */
const needsMenu = (item: ThreadToolbarItem) => THREAD_TOOLBAR.defaults.includes(item);

/** What fits on a thread's bar, never less than the default buttons it has. */
export function splitThreadBar(
  platform: string,
  saved: ReadonlyArray<string> | undefined,
  isAvailable: (item: ThreadToolbarItem) => boolean,
  width: number,
) {
  const split = (atLeast: number) =>
    splitToolbar(
      THREAD_TOOLBAR,
      resolveToolbar(THREAD_TOOLBAR, saved),
      isAvailable,
      threadToolbarCapacity(
        platform,
        width,
        Math.max(threadToolbar(platform).defaults.length, atLeast),
      ),
    );
  const shipped = THREAD_TOOLBAR.defaults.filter(isAvailable).length;
  const bar = split(shipped);
  // The More button takes a place of its own; Android's bar always ends in a menu.
  return platform === "ios" && bar.overflow.some(needsMenu) ? split(shipped - 1) : bar;
}

const STATE_ICONS: Readonly<Record<string, string>> = {
  unpinThread: "pin.slash",
  unsettleThread: "arrow.uturn.backward",
  unsnoozeThread: "clock",
};

/** The buttons the thread's menus offer right now, which stay in those menus too. */
export function threadToolbarButtons(
  items: ReadonlyArray<Omit<MenuItem, "icon"> & { readonly icon?: string }>,
): ThreadToolbarButtons {
  return Object.fromEntries(
    items.flatMap((item) => {
      const id =
        item.id === "snooze"
          ? "snooze"
          : item.id === "thread-open-in-devin"
            ? "devin"
            : THREAD_TOOLBAR_MENU_ITEMS[item.id];
      if (id === undefined) return [];
      const ownIcon = id === "git-quick-action" ? item.icon : STATE_ICONS[item.id];
      return [[id, { ...item, icon: ownIcon ?? THREAD_TOOLBAR_CATALOG[id].icon }]];
    }),
  );
}

/** The buttons on the bar, and those off it that no other menu has. */
export function arrangeThreadToolbar(
  platform: string,
  saved: ReadonlyArray<string> | undefined,
  buttons: ThreadToolbarButtons,
  width: number,
) {
  const { visible, overflow } = splitThreadBar(
    platform,
    saved,
    (id) => buttons[id] !== undefined,
    width,
  );
  return { visible, offBar: overflow.filter(needsMenu) };
}
