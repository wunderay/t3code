import type { ReactNode } from "react";

import { cn } from "../lib/utils";
import { THREAD_DETAILS_PANEL_LABEL_CLASS } from "./chat/threadDetailsPanelStyles";

export function ComposerContextLabel({
  children,
  displayMode = "toolbar",
  collapses = true,
}: {
  children: ReactNode;
  displayMode?: "toolbar" | "panel";
  /** False for a label that only shortens when the row has no room for every label. */
  collapses?: boolean;
}) {
  return (
    <span
      data-composer-label
      className={cn(
        "min-w-0",
        displayMode === "panel"
          ? "flex-1 overflow-x-clip overflow-y-visible text-left"
          : "max-w-[240px]",
        displayMode === "toolbar" &&
          collapses &&
          "group-data-[compact]/composer-context:max-w-0 group-data-[compact]/composer-context:group-data-[slot=composer-context-tab]/composer-context:-ms-1.5",
      )}
    >
      <span
        data-composer-label-motion
        className={cn(
          "block w-full min-w-0 truncate",
          THREAD_DETAILS_PANEL_LABEL_CLASS,
          displayMode === "toolbar" &&
            "max-w-[240px] transition-opacity duration-180 ease-drawer motion-reduce:transition-none",
          displayMode === "toolbar" &&
            collapses &&
            "group-data-[compact]/composer-context:opacity-0",
        )}
      >
        {children}
      </span>
    </span>
  );
}
