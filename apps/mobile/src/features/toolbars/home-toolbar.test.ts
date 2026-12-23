import { removeToolbarItem } from "@t3tools/client-runtime/toolbars";
import { describe, expect, it } from "vite-plus/test";

import { floatingTabsMetrics } from "../layout/workspace/floating-workspace-tabs";
import { arrangeHomeToolbar, HOME_TOOLBAR } from "./home-toolbar";

const always = () => true;
const bar = { newThreadOnBar: true, rail: false };
const without = (item: "newThread" | "usage") =>
  removeToolbarItem(HOME_TOOLBAR, HOME_TOOLBAR.defaults, item);

describe("the home bar", () => {
  it("shows no overflow button until a button is off it", () => {
    expect(arrangeHomeToolbar(HOME_TOOLBAR.defaults, always, bar)).toMatchObject({
      visible: ["threads", "reviews", "usage", "workflows", "settings"],
      hasMore: false,
    });
    expect(arrangeHomeToolbar(without("usage"), always, bar)).toMatchObject({
      visible: ["threads", "reviews", "workflows", "settings"],
      overflow: ["usage"],
      hasMore: true,
    });
  });

  it("takes no other button away with New thread", () => {
    expect(arrangeHomeToolbar(without("newThread"), always, bar)).toMatchObject({
      visible: ["threads", "reviews", "usage", "workflows", "settings"],
      overflow: [],
      hasMore: true,
      showsNewThread: false,
    });
    // The sixth button still has Android's 48dp touch target where New thread was.
    const { pill } = floatingTabsMetrics(6, 1, 56, 320, true, false);
    expect(pill / 6).toBeGreaterThanOrEqual(48);
  });
});
