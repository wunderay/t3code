import {
  projectPlace as projectGroupPlace,
  selectNewThreadProject,
} from "@t3tools/client-runtime/state/project-grouping";
import type { ScopedProjectRef } from "@t3tools/contracts";

import { appAtomRegistry } from "../rpc/atomRegistry";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { readThreadShells } from "../state/entities";
import { environmentSummaries } from "../state/presentation";

export const projectPlace = (group: SidebarProjectSnapshot) =>
  projectGroupPlace(
    { title: group.displayName, representative: group, projects: group.memberProjects },
    (copy) => copy.environmentLabel,
  );

/** The copy of a picked project a new thread starts in. Read on the pick, so no picker subscribes. */
export function readNewThreadProject(
  group: SidebarProjectSnapshot,
  current: ScopedProjectRef | null,
) {
  return selectNewThreadProject({
    copies: group.memberProjects,
    current,
    preferred: group,
    connectedEnvironmentIds: new Set(
      appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom),
    ),
    threads: readThreadShells(),
  });
}
