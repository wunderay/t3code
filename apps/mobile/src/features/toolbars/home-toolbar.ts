import { splitToolbar, type ToolbarDefinition } from "@t3tools/client-runtime/toolbars";

import {
  isSharedSlotTab,
  NAVIGATION_TAB_ORDER,
  type NavigationTab,
  type SharedSlotTab,
} from "../layout/workspace/navigation-tab-order";

export type HomeToolbarItem =
  | Exclude<NavigationTab, SharedSlotTab>
  | "reviews"
  | "settings"
  | "newThread";

/** The button that opens a section. Pull requests and issues share one, as they share a slot. */
export function homeToolbarItem(tab: NavigationTab): HomeToolbarItem {
  return isSharedSlotTab(tab) ? "reviews" : tab;
}

const HOME_TOOLBAR_ITEMS: ReadonlyArray<HomeToolbarItem> = [
  ...new Set(NAVIGATION_TAB_ORDER.map(homeToolbarItem)),
  "settings",
  "newThread",
];

export const HOME_TOOLBAR: ToolbarDefinition<HomeToolbarItem> = {
  items: HOME_TOOLBAR_ITEMS,
  defaults: HOME_TOOLBAR_ITEMS,
  required: ["settings"],
  last: "newThread",
};

/** The home bar as it shows. New thread stands apart from the other buttons. */
export function arrangeHomeToolbar(
  layout: ReadonlyArray<HomeToolbarItem>,
  isAvailable: (id: HomeToolbarItem) => boolean,
  place: { readonly newThreadOnBar: boolean; readonly rail: boolean },
) {
  const showsNewThread = !place.newThreadOnBar || layout.includes("newThread");
  // The overflow button takes the room New thread leaves, so no second button has to go.
  const slots = (place.rail ? 6 : 5) + (showsNewThread ? 0 : 1);
  const split = (room: number) =>
    splitToolbar(HOME_TOOLBAR, layout, (id) => id !== "newThread" && isAvailable(id), room);
  const whole = split(slots);
  const hasMore = !showsNewThread || whole.overflow.length > 0;
  return { ...(hasMore ? split(slots - 1) : whole), hasMore, showsNewThread };
}
