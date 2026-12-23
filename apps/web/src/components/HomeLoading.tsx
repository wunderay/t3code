import { SpinnerArea } from "./LoadingGhosts";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { useGT } from "gt-react";
import type { ReactNode } from "react";

import { isElectron } from "../env";
import { SidebarInset } from "./ui/sidebar";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

/** The home screen while it does not know yet which draft or welcome it will show, or why not. */
export function HomeLoading({ children }: { readonly children?: ReactNode }) {
  const gt = useGT();
  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, gt({ context: "the home screen" })`Home`)}
      role="main"
      className="h-dvh min-h-0 overflow-hidden overscroll-y-none"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      {children ?? <SpinnerArea />}
    </SidebarInset>
  );
}
