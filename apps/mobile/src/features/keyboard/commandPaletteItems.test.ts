import { describe, expect, it } from "vite-plus/test";

import {
  filterCommandPaletteItems,
  workflowsReachable,
  type CommandPaletteItem,
} from "./commandPaletteItems";

const NOW = Date.UTC(2026, 9, 23);

function item(
  key: string,
  title: string,
  kind: CommandPaletteItem["kind"],
  searchTerms: string[] = [],
): CommandPaletteItem {
  return {
    key,
    title,
    kind,
    searchTerms,
    ...(kind === "thread" ? { threadSearch: { title, activityAt: NOW } } : {}),
    run: () => {},
  };
}

const items = [
  item("new", "New thread in…", "action", ["project", "create"]),
  item("settings", "Open settings", "action", ["preferences"]),
  item("project", "Mobile app", "project", ["/workspaces/mobile", "new thread"]),
  item("siva:one", "Keyboard shortcuts", "thread"),
  item("mac:one", "Mobile app layout", "thread"),
];
const keys = (results: ReadonlyArray<{ readonly key: string }>) =>
  results.map((entry) => entry.key);

describe("filterCommandPaletteItems", () => {
  it("ranks like the web palette, whole words first, with every token required", () => {
    // A thread active today outranks a project that matches as well, but not
    // one whose whole name was typed.
    expect(keys(filterCommandPaletteItems(items, "mobile", [], NOW))).toEqual([
      "mac:one",
      "project",
    ]);
    expect(keys(filterCommandPaletteItems(items, " MOBILE app ", [], NOW))).toEqual([
      "project",
      "mac:one",
    ]);
    expect(keys(filterCommandPaletteItems(items, "keyboard short", [], NOW))).toEqual(["siva:one"]);
  });

  it("lists a project above the action that mentions it, by its name on any machine", () => {
    const listed = [
      item("newThread", "New thread in acme/shop", "action"),
      { ...item("shop", "acme/shop", "project", ["shop", "store"]), names: ["shop", "store"] },
    ];
    expect(keys(filterCommandPaletteItems(listed, "shop", [], NOW))).toEqual(["shop", "newThread"]);
  });
});

describe("workflowsReachable", () => {
  const configs = new Map([
    ["on", { settings: { workflowsEnabled: true } }],
    ["off", { settings: { workflowsEnabled: false } }],
  ]);

  it("needs a connected environment with Workflows turned on", () => {
    expect(workflowsReachable(["off", "on"], configs)).toBe(true);
    expect(workflowsReachable(["off", "unknown"], configs)).toBe(false);
    expect(workflowsReachable([], configs)).toBe(false);
  });
});
