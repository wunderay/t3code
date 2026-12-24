import {
  MOBILE_DEFAULT_STORED_LAYOUT,
  resolveSidebarRowLayout,
  type SidebarRowLayout,
} from "@t3tools/client-runtime/thread-row-layout";
import { describe, expect, it } from "vite-plus/test";

import { folderRowLayout } from "./folder-row-layout";

const ids = (layout: SidebarRowLayout) => ({
  top: layout.top.map((token) => token.id),
  middle: layout.middle.map((token) => token.id),
  bottom: layout.bottom.map((token) => token.id),
  hidden: layout.hidden.map((token) => token.id),
  keepLines: layout.keepLines,
});

describe("folderRowLayout", () => {
  it("puts the title and time on the first line and the card's other lines under it", () => {
    const folder = folderRowLayout(resolveSidebarRowLayout({}, MOBILE_DEFAULT_STORED_LAYOUT));
    expect(ids(folder)).toEqual({
      top: ["title", "time"],
      middle: [],
      bottom: ["environment", "spacer", "pullRequest", "agents"],
      hidden: [],
      keepLines: ["bottom"],
    });
    // A card title may wrap; the folder row keeps its own on one line.
    expect(folder.top.find((token) => token.id === "title")?.form).toBe("truncate");
  });

  it("keeps the items of the title's card line beside the title", () => {
    const folder = folderRowLayout(
      resolveSidebarRowLayout({
        top: ["projectName", "spacer", "time"],
        middle: ["title", "branch:compact"],
        bottom: ["spacer", "environment:wide", "spacer", "spacer", "pullRequest", "spacer"],
        hidden: ["projectIcon", "terminals", "subagents", "issues", "agents"],
      }),
    );
    expect(ids(folder).top).toEqual(["title", "branch", "time"]);
    // Spacers stay only between two items once the lines are joined.
    expect(ids(folder).bottom).toEqual(["environment", "spacer", "pullRequest"]);
    expect(folder.keepLines).toEqual([]);
  });
});
