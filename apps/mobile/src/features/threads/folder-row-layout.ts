import type { SidebarRowLayout, SidebarRowToken } from "@t3tools/client-runtime/thread-row-layout";

const VISIBLE_LINES = ["top", "middle", "bottom"] as const;
const TITLE: SidebarRowToken = { id: "title", form: "truncate", key: "title" };
const TIME: SidebarRowToken = { id: "time", form: null, key: "time" };

// The folder heading names the project, and the row places its own title and time.
const staysInFolderRow = (token: SidebarRowToken) =>
  token.id !== "projectIcon" &&
  token.id !== "projectName" &&
  token.id !== "title" &&
  token.id !== "time";

/** Lines joined into one keep a spacer only where it separates two items. */
function withoutStraySpacers(tokens: ReadonlyArray<SidebarRowToken>) {
  return tokens.filter(
    (token, index) =>
      token.id !== "spacer" ||
      (index > 0 &&
        index < tokens.length - 1 &&
        tokens[index - 1]?.id !== "spacer" &&
        tokens.slice(index + 1).some((next) => next.id !== "spacer")),
  );
}

/**
 * A two-line folder row, as the web sidebar draws one: the title with the items of its card line
 * and the time or status, then the items of every other card line joined on one line under it.
 */
export function folderRowLayout(layout: SidebarRowLayout): SidebarRowLayout {
  const titleLine =
    VISIBLE_LINES.find((line) => layout[line].some((token) => token.id === "title")) ?? "top";
  return {
    top: [TITLE, ...layout[titleLine].filter(staysInFolderRow), TIME],
    middle: [],
    bottom: withoutStraySpacers(
      VISIBLE_LINES.filter((line) => line !== titleLine).flatMap((line) =>
        layout[line].filter(staysInFolderRow),
      ),
    ),
    hidden: [],
    // The joined line is kept whenever any of the card's lines is.
    keepLines: layout.keepLines.length > 0 ? ["bottom"] : [],
  };
}
