import { msg } from "gt-i18n";

/** Which buttons a customisable bar holds. */
export interface ToolbarDefinition<Id extends string> {
  /** Every button the bar can hold, in palette order. */
  readonly items: ReadonlyArray<Id>;
  readonly defaults: ReadonlyArray<Id>;
  readonly required: ReadonlyArray<Id>;
  /** A button the platform draws at the end of the bar: it can be taken off, but not moved. */
  readonly last?: Id;
}

export const THREAD_TOOLBAR_ITEMS = [
  "files",
  "devin",
  "git",
  "terminal",
  "tool-calls",
  "find",
  "family",
  "browser",
  "devices",
  "automations",
  "restart-session",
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
] as const;
export type ThreadToolbarItem = (typeof THREAD_TOOLBAR_ITEMS)[number];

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
  "git-merge-back": { label: msg("Merge back to source"), icon: "arrow.triangle.merge" },
  "git-more": { label: msg("More git actions"), icon: "ellipsis" },
  pin: { label: msg({ context: "verb, thread action" })`Pin`, icon: "pin" },
  snooze: { label: msg("Snooze until"), icon: "clock" },
  settle: { label: msg({ context: "verb, thread action" })`Settle`, icon: "checkmark" },
} as const satisfies Record<ThreadToolbarItem, { readonly icon: string; label: unknown }>;

/** The button a thread menu's item has, by the item's id. */
export const THREAD_TOOLBAR_MENU_ITEMS: Readonly<Record<string, ThreadToolbarItem>> = {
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

/** Back and the overflow menu frame the thread bar and are not items, so nothing is required. */
export function threadToolbar(platform: string): ToolbarDefinition<ThreadToolbarItem> {
  return {
    items: THREAD_TOOLBAR_ITEMS,
    defaults:
      platform === "android" ? ["files", "git", "terminal"] : ["files", "devin", "git", "terminal"],
    required: [],
  };
}

/** The bar a stored layout stands for. Buttons it doesn't know yet stay in the palette. */
export function resolveToolbar<Id extends string>(
  definition: ToolbarDefinition<Id>,
  saved: ReadonlyArray<unknown> | undefined,
): ReadonlyArray<Id> {
  if (!saved) return definition.defaults;
  const known = definition.items.filter((id) => saved.includes(id));
  const ordered = [...known].sort((a, b) => saved.indexOf(a) - saved.indexOf(b));
  const missing = definition.required.filter((id) => !known.includes(id));
  const layout = [...ordered, ...missing];
  const { last } = definition;
  return last !== undefined && layout.includes(last)
    ? [...layout.filter((id) => id !== last), last]
    : layout;
}

export function toolbarPalette<Id extends string>(
  definition: ToolbarDefinition<Id>,
  layout: ReadonlyArray<Id>,
): ReadonlyArray<Id> {
  return definition.items.filter((id) => !layout.includes(id));
}

/** Adds a button, or moves one already on the bar, in front of `before` or to the end. */
export function placeToolbarItem<Id extends string>(
  definition: ToolbarDefinition<Id>,
  layout: ReadonlyArray<Id>,
  item: Id,
  before: Id | null,
): ReadonlyArray<Id> {
  const next = layout.filter((id) => id !== item);
  const index = before === null ? -1 : next.indexOf(before);
  next.splice(index === -1 ? next.length : index, 0, item);
  return resolveToolbar(definition, next);
}

export function removeToolbarItem<Id extends string>(
  definition: ToolbarDefinition<Id>,
  layout: ReadonlyArray<Id>,
  item: Id,
): ReadonlyArray<Id> {
  return definition.required.includes(item) ? layout : layout.filter((id) => id !== item);
}

export type ToolbarMove = "add" | "left" | "right" | "remove";

/** The one-step edits open to a button: what a drag can do, for taps and screen readers. */
export function toolbarMoves<Id extends string>(
  definition: ToolbarDefinition<Id>,
  /** The bar's buttons this device has, so a step passes over the others. */
  shown: ReadonlyArray<Id>,
  item: Id,
): ReadonlyArray<{
  readonly move: ToolbarMove;
  readonly apply: (layout: ReadonlyArray<Id>) => ReadonlyArray<Id>;
}> {
  const placeBefore = (before: Id | null) => (layout: ReadonlyArray<Id>) =>
    placeToolbarItem(definition, layout, item, before);
  const index = shown.indexOf(item);
  if (index === -1) return [{ move: "add", apply: placeBefore(null) }];
  const movable = item === definition.last ? [] : shown.filter((id) => id !== definition.last);
  return [
    ...(index > 0 && movable.length > 0
      ? [{ move: "left" as const, apply: placeBefore(shown[index - 1] ?? null) }]
      : []),
    ...(index < movable.length - 1
      ? [{ move: "right" as const, apply: placeBefore(shown[index + 2] ?? null) }]
      : []),
    ...(definition.required.includes(item)
      ? []
      : [
          {
            move: "remove" as const,
            apply: (layout: ReadonlyArray<Id>) => removeToolbarItem(definition, layout, item),
          },
        ]),
  ];
}

/**
 * Where a drag through one list of `rows` leaves the bar: its buttons, then null for the heading
 * of the ones off it, then those. `to` counts without the dragged row.
 */
export function dropToolbarRow<Id extends string>(
  definition: ToolbarDefinition<Id>,
  layout: ReadonlyArray<Id>,
  rows: ReadonlyArray<Id | null>,
  item: Id,
  to: number,
): ReadonlyArray<Id> {
  const others = rows.filter((row) => row !== item);
  return to > others.indexOf(null)
    ? removeToolbarItem(definition, layout, item)
    : placeToolbarItem(definition, layout, item, others[to] ?? null);
}

/** What to store: nothing for the default bar, so it keeps following the shipped defaults. */
export function storedToolbar<Id extends string>(
  definition: ToolbarDefinition<Id>,
  layout: ReadonlyArray<Id>,
): ReadonlyArray<Id> | undefined {
  const { defaults } = definition;
  return layout.length === defaults.length && layout.every((id, index) => id === defaults[index])
    ? undefined
    : layout;
}

export type ToolbarName = "home" | "thread";
/** The buttons on each customised bar; a bar left out has the shipped ones. */
export type SavedToolbars = { readonly [Name in ToolbarName]?: ReadonlyArray<string> };

/** The bars in a preferences file, without what is not a button id. */
export function readSavedToolbars(value: unknown): SavedToolbars | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const { home, thread }: { readonly [Name in ToolbarName]?: unknown } = value;
  return {
    ...(Array.isArray(home) ? { home: home.filter((id) => typeof id === "string") } : undefined),
    ...(Array.isArray(thread)
      ? { thread: thread.filter((id) => typeof id === "string") }
      : undefined),
  };
}

export function editSavedToolbars<Id extends string>(
  saved: SavedToolbars | undefined,
  name: ToolbarName,
  definition: ToolbarDefinition<Id>,
  change: (layout: ReadonlyArray<Id>) => ReadonlyArray<Id>,
): SavedToolbars {
  const layout = change(resolveToolbar(definition, saved?.[name]));
  return { ...saved, [name]: storedToolbar(definition, layout) };
}

/**
 * The buttons that fit, and the ones the overflow menu takes: first those that ran out of room,
 * then the palette. An unavailable button is in neither, and keeps its place in `layout`.
 */
export function splitToolbar<Id extends string>(
  definition: ToolbarDefinition<Id>,
  layout: ReadonlyArray<Id>,
  isAvailable: (id: Id) => boolean,
  capacity: number,
): { readonly visible: ReadonlyArray<Id>; readonly overflow: ReadonlyArray<Id> } {
  const available = layout.filter(isAvailable);
  let excess = available.length - capacity;
  const crowdedOut = new Set<Id>();
  for (const id of [...available].reverse()) {
    if (excess <= 0) break;
    if (definition.required.includes(id)) continue;
    crowdedOut.add(id);
    excess -= 1;
  }
  return {
    visible: available.filter((id) => !crowdedOut.has(id)),
    overflow: [
      ...available.filter((id) => crowdedOut.has(id)),
      ...toolbarPalette(definition, layout).filter(isAvailable),
    ],
  };
}

const THREAD_TITLE_MIN_WIDTH = 120;

/**
 * How many buttons fit beside Back, the title and the overflow menu. Never fewer than `atLeast`, the
 * ones a narrow phone shows by default, so customising the bar takes no button away.
 */
export function threadToolbarCapacity(platform: string, paneWidth: number, atLeast: number) {
  // `edges` is Back and the bar's margins; the iOS widths match `iosThreadMenuTitle`.
  const { button, edges } =
    platform === "android" ? { button: 48, edges: 56 } : { button: 56, edges: 100 };
  const slots = Math.floor((paneWidth - edges - THREAD_TITLE_MIN_WIDTH) / button);
  return Math.max(atLeast, slots - 1);
}

/** The thread bar beside an open inspector: what shows on it, and what goes to a menu. */
export function splitThreadToolbar(input: {
  readonly platform: string;
  readonly saved: ReadonlyArray<string> | undefined;
  readonly isAvailable: (id: ThreadToolbarItem) => boolean;
  readonly panes: {
    readonly contentPaneWidth: number;
    readonly auxiliaryPaneVisible: boolean;
    readonly auxiliaryPaneWidth: number | null;
  };
}) {
  const { platform, panes } = input;
  const definition = threadToolbar(platform);
  const inspectorWidth = panes.auxiliaryPaneVisible ? (panes.auxiliaryPaneWidth ?? 0) : 0;
  return splitToolbar(
    definition,
    resolveToolbar(definition, input.saved),
    input.isAvailable,
    threadToolbarCapacity(
      platform,
      panes.contentPaneWidth - inspectorWidth,
      definition.defaults.length,
    ),
  );
}
