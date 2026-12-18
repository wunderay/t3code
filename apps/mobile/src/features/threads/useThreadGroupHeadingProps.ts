import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import {
  threadGroupDestinations,
  threadGroups,
  type ThreadGroupDestination,
} from "@t3tools/client-runtime/state/thread-groups";
import type { ThreadListV2GroupHeading } from "@t3tools/client-runtime/state/thread-list";
import { canSnooze, type SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId, ScopedProjectRef, ThreadGroup } from "@t3tools/contracts";
import type { SnoozePresetSetting } from "@t3tools/contracts/settings";
import { useState } from "react";

import { scopedProjectKey } from "../../lib/scopedEntities";
import { useStableCallback } from "../../lib/useStableCallback";
import type { ThreadRowPermissions } from "../../state/thread-row-permissions";
import type { BulkThreadListHandlers } from "./ThreadListSelectionBar";
import { threadGroupPinTargets } from "./threadListV2";

const NO_DESTINATIONS: ReadonlyArray<ThreadGroupDestination> = [];
const NO_PRESETS: ReadonlyArray<SnoozePreset> = [];
const NO_THREADS: ReadonlyArray<EnvironmentThreadShell> = [];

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

/** The props of a thread group's heading that come from the rest of the list. */
export function useThreadGroupHeadingProps(input: {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  /** The threads under each heading, by heading key. */
  readonly groupMembers: ReadonlyMap<string, ReadonlyArray<EnvironmentThreadShell>> | undefined;
  readonly now: string;
  readonly environmentLabelsById: ReadonlyMap<EnvironmentId, string>;
  readonly rowPermissionsByEnvironmentId: ReadonlyMap<EnvironmentId, ThreadRowPermissions>;
  readonly pinningEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly snoozeEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly snoozePresetsByEnvironmentId: ReadonlyMap<
    EnvironmentId,
    ReadonlyArray<SnoozePresetSetting> | undefined
  >;
  readonly resolvedSnoozePresets: ReadonlyMap<EnvironmentId, ReadonlyArray<SnoozePreset>>;
  readonly actions: Pick<
    BulkThreadListHandlers,
    "pinThreads" | "unpinThreads" | "snoozeThreads" | "unsnoozeThreads"
  >;
  readonly onNewThreadInProject: (project: EnvironmentProject, group: ThreadGroup) => void;
}) {
  const [cacheDestinations] = useState(createDestinationsCache);
  const permissions = (environmentId: EnvironmentId) =>
    input.rowPermissionsByEnvironmentId.get(environmentId);
  const canTriage = (environmentId: EnvironmentId) =>
    permissions(environmentId)?.canOperateThread === true ||
    permissions(environmentId)?.triageOnly === true;
  const projectByKey = new Map(
    input.projects.map((project) => [scopedProjectKey(project.environmentId, project.id), project]),
  );
  const membersByGroup = threadGroups(input.threads.filter((thread) => thread.archivedAt === null));
  const membersOf = (heading: ThreadListV2GroupHeading) =>
    input.groupMembers?.get(heading.key) ?? NO_THREADS;
  const pinTargetsOf = (heading: ThreadListV2GroupHeading) =>
    threadGroupPinTargets(heading, membersOf(heading), input.threads);
  const onNewThread = useStableCallback((group: ThreadGroup, projectRef: ScopedProjectRef) => {
    const project = projectByKey.get(
      scopedProjectKey(projectRef.environmentId, projectRef.projectId),
    );
    if (project) input.onNewThreadInProject(project, group);
  });
  const onPin = useStableCallback((heading: ThreadListV2GroupHeading) => {
    const targets = pinTargetsOf(heading);
    void (heading.section === "pinned"
      ? input.actions.unpinThreads(targets)
      : input.actions.pinThreads(targets));
  });
  const onSnooze = useStableCallback((heading: ThreadListV2GroupHeading, snoozedUntil: string) => {
    void input.actions.snoozeThreads(membersOf(heading), snoozedUntil);
  });
  const onWake = useStableCallback((heading: ThreadListV2GroupHeading) => {
    void input.actions.unsnoozeThreads(membersOf(heading));
  });
  return (heading: ThreadListV2GroupHeading) => {
    const members = membersOf(heading);
    const pinTargets = pinTargetsOf(heading);
    const snoozeEnvironmentId = members[0]?.environmentId;
    return {
      canEdit: heading.environmentIds.every((id) => permissions(id)?.canOperateThread === true),
      canPin:
        pinTargets.length > 0 &&
        pinTargets.every(
          ({ environmentId }) =>
            input.pinningEnvironmentIds.has(environmentId) &&
            permissions(environmentId)?.canOperateThread === true,
        ),
      // Snooze, or under Snoozed, wake.
      canSnooze:
        members.length > 0 &&
        members.every(
          (thread) =>
            input.snoozeEnvironmentIds.has(thread.environmentId) &&
            canTriage(thread.environmentId) &&
            (heading.section === "snoozed" || canSnooze(thread, { now: input.now })),
        ),
      snoozePresets:
        snoozeEnvironmentId === undefined
          ? NO_PRESETS
          : (input.resolvedSnoozePresets.get(snoozeEnvironmentId) ?? NO_PRESETS),
      snoozePresetSettings:
        snoozeEnvironmentId === undefined
          ? undefined
          : input.snoozePresetsByEnvironmentId.get(snoozeEnvironmentId),
      newThreadDestinations: cacheDestinations(
        heading.group.id,
        threadGroupDestinations({
          members: membersByGroup.get(heading.group.id) ?? [],
          projectLabel: ({ environmentId, projectId }) => {
            const project = projectByKey.get(scopedProjectKey(environmentId, projectId));
            return project &&
              project.archivedAt == null &&
              permissions(environmentId)?.canGroupThreads
              ? project.title
              : null;
          },
          environmentLabel: (environmentId) =>
            input.environmentLabelsById.get(environmentId) ?? null,
        }),
      ),
      onNewThread,
      onPin,
      onSnooze,
      onWake,
    };
  };
}
