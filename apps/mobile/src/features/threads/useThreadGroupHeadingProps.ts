import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  threadGroupDestinations,
  threadGroups,
  type ThreadGroupDestination,
} from "@t3tools/client-runtime/state/thread-groups";
import type { ThreadListGroupHeading } from "@t3tools/client-runtime/state/thread-list";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import { useState } from "react";

import { scopedProjectKey } from "../../lib/scopedEntities";
import { useStableCallback } from "../../lib/useStableCallback";
import type { ThreadRowPermissions } from "../../state/thread-row-permissions";

const NO_DESTINATIONS: ReadonlyArray<ThreadGroupDestination> = [];

/** Keeps each group's destinations while they stay the same, so its memoized heading skips. */
function createDestinationsCache() {
  const previous = new Map<string, { key: string; value: ReadonlyArray<ThreadGroupDestination> }>();
  return (groupId: string, value: ReadonlyArray<ThreadGroupDestination>) => {
    if (value.length === 0) return NO_DESTINATIONS;
    const key = JSON.stringify(value);
    const cached = previous.get(groupId);
    if (cached?.key === key) return cached.value;
    previous.set(groupId, { key, value });
    return value;
  };
}

/** The props of a thread group's heading that start a thread in the group. */
export function useThreadGroupHeadingProps(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly environmentLabelsById: ReadonlyMap<EnvironmentId, string>;
  readonly rowPermissionsByEnvironmentId: ReadonlyMap<EnvironmentId, ThreadRowPermissions>;
  readonly onNewThreadInProject: (project: EnvironmentProject, group: ThreadGroup) => void;
}) {
  const [cacheDestinations] = useState(createDestinationsCache);
  const projectByKey = new Map(
    input.projects.map((project) => [scopedProjectKey(project.environmentId, project.id), project]),
  );
  const membersByGroup = threadGroups(input.threads.filter((thread) => thread.archivedAt === null));
  const onNewThread = useStableCallback((group: ThreadGroup, projectRef: ScopedProjectRef) => {
    const project = projectByKey.get(
      scopedProjectKey(projectRef.environmentId, projectRef.projectId),
    );
    if (project) input.onNewThreadInProject(project, group);
  });
  return (heading: ThreadListGroupHeading) => ({
    newThreadDestinations: cacheDestinations(
      heading.group.id,
      threadGroupDestinations({
        members: membersByGroup.get(heading.group.id) ?? [],
        projectLabel: ({ environmentId, projectId }) => {
          const project = projectByKey.get(scopedProjectKey(environmentId, projectId));
          return project &&
            project.archivedAt == null &&
            input.rowPermissionsByEnvironmentId.get(environmentId)?.canGroupThreads
            ? project.title
            : null;
        },
        environmentLabel: (environmentId) => input.environmentLabelsById.get(environmentId) ?? null,
      }),
    ),
    onNewThread,
  });
}
