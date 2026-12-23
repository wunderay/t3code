import { describe, expect, it } from "vite-plus/test";

import {
  dropToolbarRow,
  editSavedToolbars,
  placeToolbarItem,
  readSavedToolbars,
  removeToolbarItem,
  resolveToolbar,
  splitThreadToolbar,
  splitToolbar,
  storedToolbar,
  threadToolbar,
  threadToolbarCapacity,
  toolbarMoves,
  toolbarPalette,
  type ThreadToolbarItem,
  type ToolbarDefinition,
  type ToolbarMove,
} from "./toolbars.ts";

const HOME_ITEMS = ["threads", "reviews", "usage", "workflows", "settings", "newThread"] as const;
type HomeToolbarItem = (typeof HOME_ITEMS)[number];
const HOME_TOOLBAR: ToolbarDefinition<HomeToolbarItem> = {
  items: HOME_ITEMS,
  defaults: HOME_ITEMS,
  required: ["settings"],
  last: "newThread",
};
const THREAD = threadToolbar("ios");
const always = () => true;

describe("a stored toolbar", () => {
  it("drops unknown and repeated buttons and puts a required one back", () => {
    expect(resolveToolbar(HOME_TOOLBAR, ["usage", "gone", 7, "usage", "threads"])).toEqual([
      "usage",
      "threads",
      "settings",
    ]);
  });

  it("leaves a button the layout predates in the palette", () => {
    const layout = resolveToolbar(HOME_TOOLBAR, ["threads", "reviews", "usage", "settings"]);
    expect(toolbarPalette(HOME_TOOLBAR, layout)).toEqual(["workflows", "newThread"]);
  });

  it("is an empty bar when the user emptied it, and the defaults when nothing is stored", () => {
    expect(resolveToolbar(THREAD, [])).toEqual([]);
    expect(resolveToolbar(THREAD, undefined)).toEqual(["files", "devin", "git", "terminal"]);
  });
});

describe("the bars in a preferences file", () => {
  it("keeps only button ids and drops a bar that is not a list", () => {
    expect(readSavedToolbars({ home: ["usage", 7, null, "threads"], thread: "files" })).toEqual({
      home: ["usage", "threads"],
    });
    expect(readSavedToolbars(null)).toBeUndefined();
  });

  it("changes one bar and leaves the other as saved", () => {
    const saved = { home: ["settings"], thread: ["files"] };
    expect(editSavedToolbars(saved, "thread", THREAD, () => THREAD.defaults)).toEqual({
      home: ["settings"],
      thread: undefined,
    });
  });
});

describe("editing a toolbar without dragging", () => {
  const step = (
    layout: ReadonlyArray<ThreadToolbarItem>,
    item: ThreadToolbarItem,
    move: ToolbarMove,
  ) => {
    // This device has no Devin, so a step passes over its place on the bar.
    const shown = layout.filter((id) => id !== "devin");
    const found = toolbarMoves(THREAD, shown, item).find((candidate) => candidate.move === move);
    if (!found) throw new Error(`${item} offers no ${move}`);
    return found.apply(layout);
  };

  it("adds, moves and removes a button, and stores nothing once the defaults are back", () => {
    const added = step(THREAD.defaults, "find", "add");
    expect(added).toEqual(["files", "devin", "git", "terminal", "find"]);
    const moved = step(step(added, "find", "left"), "files", "right");
    expect(moved).toEqual(["devin", "git", "files", "find", "terminal"]);
    const restored = step(step(moved, "find", "remove"), "files", "left");
    expect(storedToolbar(THREAD, restored)).toEqual(["devin", "files", "git", "terminal"]);
    expect(
      storedToolbar(THREAD, placeToolbarItem(THREAD, restored, "files", "devin")),
    ).toBeUndefined();
  });

  it("keeps Settings on the home bar and New thread at its end", () => {
    const { defaults } = HOME_TOOLBAR;
    const movesOf = (item: HomeToolbarItem) =>
      toolbarMoves(HOME_TOOLBAR, defaults, item).map(({ move }) => move);
    expect(movesOf("settings")).toEqual(["left"]);
    expect(movesOf("newThread")).toEqual(["remove"]);
    expect(removeToolbarItem(HOME_TOOLBAR, defaults, "settings")).toBe(defaults);
    expect(placeToolbarItem(HOME_TOOLBAR, defaults, "usage", null).at(-1)).toBe("newThread");
  });
});

describe("dragging a button through the list of rows", () => {
  const rows = ["files", "git", "terminal", null, "find", "pin"] as const;
  const drop = (item: ThreadToolbarItem, to: number) =>
    dropToolbarRow(THREAD, ["files", "devin", "git", "terminal"], rows, item, to);

  it("moves it on the bar, keeping the place of one this device lacks", () => {
    expect(drop("terminal", 0)).toEqual(["terminal", "files", "devin", "git"]);
    expect(drop("files", 2)).toEqual(["devin", "git", "terminal", "files"]);
  });

  it("puts one on the bar above the heading and takes one off below it", () => {
    expect(drop("find", 3)).toEqual(["files", "devin", "git", "terminal", "find"]);
    expect(drop("git", 3)).toEqual(["files", "devin", "terminal"]);
    expect(drop("find", 5)).toEqual(["files", "devin", "git", "terminal"]);
  });
});

describe("splitting a toolbar", () => {
  it("moves the last buttons that don't fit ahead of the palette, never a required one", () => {
    expect(
      splitToolbar(HOME_TOOLBAR, ["threads", "reviews", "usage", "settings"], always, 3),
    ).toEqual({
      visible: ["threads", "reviews", "settings"],
      overflow: ["usage", "workflows", "newThread"],
    });
  });

  it("gives an unavailable button no room and no menu entry", () => {
    const { visible, overflow } = splitToolbar(
      THREAD,
      ["terminal", "files", "git"],
      (id) => id !== "terminal" && id !== "devin",
      2,
    );
    expect(visible).toEqual(["files", "git"]);
    expect(overflow).not.toContain("terminal");
    expect(overflow).not.toContain("devin");
  });

  it("fits more buttons on a wide bar and no fewer than the default on a narrow one", () => {
    expect(threadToolbarCapacity("android", 320, 3)).toBe(3);
    expect(threadToolbarCapacity("ios", 375, 4)).toBe(4);
    expect(threadToolbarCapacity("ios", 820, 4)).toBe(9);
  });

  it("gives a thread's buttons the room this device really has", () => {
    const visible = (hasDevin: boolean, contentPaneWidth: number, inspectorWidth = 0) =>
      splitThreadToolbar({
        platform: "ios",
        saved: ["files", "devin", "git", "terminal", "find"],
        isAvailable: (id) => id !== "devin" || hasDevin,
        panes: {
          contentPaneWidth,
          auxiliaryPaneVisible: inspectorWidth > 0,
          auxiliaryPaneWidth: inspectorWidth || null,
        },
      }).visible;
    expect(visible(true, 375)).toEqual(["files", "devin", "git", "terminal"]);
    expect(visible(false, 375)).toEqual(["files", "git", "terminal", "find"]);
    expect(visible(true, 820)).toContain("find");
    expect(visible(true, 820, 360)).not.toContain("find");
  });
});
