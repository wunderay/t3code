import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  projectHasReadyProvider,
  resolveNewThreadProject,
  selectProjectWithProvider,
} from "@t3tools/client-runtime/state/new-thread-project";
import {
  projectPlace as projectGroupPlace,
  selectNewThreadProject,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";

import { getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { readProject, readProjects, readThreadShells } from "../state/entities";
import { environmentSummaries } from "../state/presentation";
import { environmentServerConfigsAtom } from "../state/server";
import { readEnvironmentScope } from "../state/session";

function readProjectReadiness() {
  const configs = appAtomRegistry.get(environmentServerConfigsAtom);
  const connectedIds = appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom);
  return ({ environmentId, id }: EnvironmentProject) =>
    projectHasReadyProvider(
      connectedIds.includes(environmentId) &&
        readEnvironmentScope(environmentId, AuthOrchestrationOperateScope),
      configs.get(environmentId),
      id,
    );
}

/** Where a new thread opens when the user named `project` but not a machine. */
export function readNewThreadProject(project: EnvironmentProject): EnvironmentProject {
  return resolveNewThreadProject({
    project,
    projects: readProjects(),
    settings: selectProjectGroupingSettings(getClientSettings()),
    hasReadyProvider: readProjectReadiness(),
  });
}

export function readNewThreadProjectRef(projectRef: ScopedProjectRef): ScopedProjectRef {
  const project = readProject(projectRef);
  if (project === null) return projectRef;
  const target = readNewThreadProject(project);
  return target === project ? projectRef : scopeProjectRef(target.environmentId, target.id);
}

export const projectPlace = (group: SidebarProjectSnapshot) =>
  projectGroupPlace(
    { title: group.displayName, representative: group, projects: group.memberProjects },
    (copy) => copy.environmentLabel,
  );

/** The copy of a picked project a new thread starts in. Read on the pick, so no picker subscribes. */
export function readNewThreadGroupProject(
  group: SidebarProjectSnapshot,
  current: ScopedProjectRef | null,
  hasReadyProvider = readProjectReadiness(),
) {
  const selected = selectNewThreadProject({
    copies: group.memberProjects,
    current,
    preferred: group,
    connectedEnvironmentIds: new Set(
      appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom),
    ),
    threads: readThreadShells(),
  });
  return selected && selectProjectWithProvider(selected, group.memberProjects, hasReadyProvider);
}
