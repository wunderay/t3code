import { describe, expect, it } from "@effect/vitest";
import type { SavedToolbars } from "@t3tools/client-runtime/toolbars";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { arrangeHomeToolbar, makeHomeBar, toolbarsFromNavigationTabs } from "./navigationTabs.ts";

describe("the home bar", () => {
  it("is Chats, PRs, Usage, Settings and New chat by default, with Issues in Settings", () => {
    expect(arrangeHomeToolbar(undefined)).toEqual({
      showsNewChat: true,
      tabs: ["threads", "pullRequests", "usage", "settings"],
      offBar: ["issues"],
    });
  });

  it("gives New chat's room to one more button when it is off", () => {
    const all = ["issues", "threads", "pullRequests", "usage", "settings"];
    expect(arrangeHomeToolbar(all)).toEqual({ showsNewChat: false, tabs: all, offBar: [] });
    expect(arrangeHomeToolbar([...all, "newThread"])).toMatchObject({
      tabs: ["issues", "threads", "pullRequests", "settings"],
      offBar: ["usage"],
    });
  });

  it("changes once its settings page closes", () => {
    const registry = AtomRegistry.make();
    const saved = Atom.make<{ toolbars: SavedToolbars }>({ toolbars: {} }).pipe(Atom.keepAlive);
    const { homeBarAtom, holdHomeBar } = makeHomeBar(registry, saved);
    const release = holdHomeBar();
    registry.set(saved, { toolbars: { home: ["issues", "settings"] } });
    expect(registry.get(homeBarAtom)).toEqual(arrangeHomeToolbar(undefined));
    release();
    expect(registry.get(homeBarAtom).tabs).toEqual(["issues", "settings"]);
  });
});

describe("tabs saved by an older version", () => {
  it("keep their order, and hidden ones stay off the bar", () => {
    expect(toolbarsFromNavigationTabs(["issues", "unknown", "threads"], ["pullRequests"])).toEqual({
      home: ["issues", "threads", "usage", "settings", "newThread"],
    });
  });

  it("are the default bar when they never changed", () => {
    expect(toolbarsFromNavigationTabs([], [])).toEqual({});
    expect(toolbarsFromNavigationTabs(undefined, undefined)).toEqual({});
  });
});
