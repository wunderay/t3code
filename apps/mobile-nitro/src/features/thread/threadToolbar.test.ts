// oxlint-disable effecttsgo/node-builtin-import -- reads the Android bar's icon table.
/// <reference types="node" />

import { describe, expect, it, vi } from "@effect/vitest";
import { THREAD_TOOLBAR_CATALOG } from "@t3tools/client-runtime/toolbars";
import * as NodeFS from "node:fs";

import { arrangeThreadToolbar, THREAD_TOOLBAR, threadToolbarButtons } from "./threadToolbar.ts";

const onPress = vi.fn<() => void>();
const button = (id: string) => ({ id, title: id, icon: "", onPress });
const thread = {
  files: button("files"),
  git: button("git"),
  terminal: button("terminal"),
  ...threadToolbarButtons([
    { id: "git-review", title: "Review changes", onPress },
    { id: "thread-open-in-devin", title: "Open in Devin", onPress },
    { id: "unpinThread", title: "Unpin", onPress },
    { id: "thread-share-guest", title: "Share with guest", onPress },
  ]),
};

describe("a thread's bar", () => {
  it("is as shipped by default, however narrow, with nothing left for a menu", () => {
    const all = { ...thread, devices: button("devices"), browser: button("browser") };
    expect(arrangeThreadToolbar("ios", undefined, all, 320)).toEqual({
      visible: ["devices", "browser", "files", "git", "terminal"],
      offBar: [],
    });
    expect(arrangeThreadToolbar("ios", undefined, thread, 375).visible).toEqual([
      "files",
      "git",
      "terminal",
    ]);
  });

  it("shows the chosen buttons in order and hands a menu those no other menu has", () => {
    expect(arrangeThreadToolbar("ios", ["pin", "devin", "files"], thread, 375)).toEqual({
      visible: ["pin", "devin", "files"],
      offBar: ["git", "terminal"],
    });
  });

  it("moves the last buttons that do not fit to a menu", () => {
    expect(
      arrangeThreadToolbar("ios", ["pin", "devin", "git-review", "git", "files"], thread, 375),
    ).toEqual({ visible: ["pin", "devin", "git-review", "git"], offBar: ["files", "terminal"] });
  });

  it("takes no more room than the shipped bar when it needs a More button", () => {
    const all = { ...thread, devices: button("devices"), browser: button("browser") };
    const saved = ["pin", "devices", "browser", "files", "git", "terminal"];
    expect(arrangeThreadToolbar("ios", saved, all, 375)).toEqual({
      visible: ["pin", "devices", "browser", "files"],
      offBar: ["git", "terminal"],
    });
    expect(arrangeThreadToolbar("android", saved, all, 375).offBar).toEqual(["terminal"]);
  });

  it("offers no button for what only the other phone app has", () => {
    const missing = ["tool-calls", "find", "family", "automations", "restart-session"];
    expect(THREAD_TOOLBAR.items.filter((item) => missing.includes(item))).toEqual([]);
  });

  it("draws the next Git action as its menu row, disabled when that is", () => {
    const pull = { id: "git-quick-action", title: "Pull", icon: "arrow.down.circle", onPress };
    expect(threadToolbarButtons([{ ...pull, disabled: true }])).toEqual({
      "git-quick-action": { ...pull, disabled: true },
    });
  });

  it("has an Android icon for every button, which would else show its name", () => {
    const bar = NodeFS.readFileSync(
      new URL(
        "../../../Modules/T3UIKit/android/src/main/java/com/margelo/nitro/app/t3uikit/HybridNavigationBarItems.kt",
        import.meta.url,
      ),
      "utf8",
    );
    const icons = bar.slice(bar.indexOf("fun actionIconName"));
    const used = [
      ...THREAD_TOOLBAR.items.map((item) => THREAD_TOOLBAR_CATALOG[item].icon),
      // quickActionIcon and the undoing buttons.
      "arrow.down.circle",
      "checkmark.circle",
      "arrow.up.right.circle",
      "pin.slash",
      "arrow.uturn.backward",
    ];
    expect(used.filter((icon) => !icons.includes(`"${icon}"`))).toEqual([]);
  });

  it("draws Unpin on the Pin button and leaves an item without a button in its menu", () => {
    expect(thread.pin).toMatchObject({ title: "Unpin", icon: "pin.slash" });
    expect(Object.keys(thread)).toEqual(["files", "git", "terminal", "git-review", "devin", "pin"]);
  });
});
