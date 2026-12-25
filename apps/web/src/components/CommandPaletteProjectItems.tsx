import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import {
  groupIconFallbacks,
  isPickableProjectMember,
} from "@t3tools/client-runtime/state/project-grouping";
import { projectSearchPathTerm } from "@t3tools/shared/paletteSearch";
import { T, useGT } from "gt-react";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import {
  buildProjectActionItems,
  type CommandPaletteItemPin,
  type CommandPaletteProject,
  ITEM_ICON_CLASS,
} from "./CommandPalette.logic";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { ProjectFavicon } from "./ProjectFavicon";
import { COMMAND_PALETTE_META_ICON_CLASS, CommandPaletteMetaDot } from "./ThreadCommandSubtitle";
import { textDirection } from "~/textDirection";

import { projectPlace } from "../lib/newThreadProject";

export interface CommandPaletteProjectLocation {
  readonly kind: "local" | "remote";
  readonly label: string;
  readonly machine: EnvironmentMachineKind;
}

interface ProjectItemsInput {
  readonly valuePrefix: "project" | "new-thread-in";
  readonly projects: ReadonlyArray<CommandPaletteProject>;
  readonly projectGroupByTargetKey: ReadonlyMap<string, SidebarProjectSnapshot>;
  readonly locationByEnvironmentId: ReadonlyMap<EnvironmentId, CommandPaletteProjectLocation>;
  readonly runProject: (project: CommandPaletteProject) => Promise<void>;
  readonly pin: (project: CommandPaletteProject) => CommandPaletteItemPin | null;
  readonly currentProjectKey?: string | null;
}

/** A grouped project shows a nested checkout's icon when its own has none, as the sidebar does. */
function projectFaviconIcon(input: ProjectItemsInput) {
  return (project: CommandPaletteProject) => (
    <ProjectFavicon
      project={project}
      fallbackProjects={groupIconFallbacks(
        input.projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`)
          ?.memberProjects ?? [],
        project,
      )}
      className={ITEM_ICON_CLASS}
    />
  );
}

/** Projects as rows, one for every machine's copies, matching on each copy and its machine. */
export function buildProjectItems(input: ProjectItemsInput) {
  return buildProjectActionItems({
    projects: input.projects,
    valuePrefix: input.valuePrefix,
    searchTerms: (project) => {
      const group = input.projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`);
      return (group?.memberProjects ?? []).flatMap((member) => {
        const terms = [
          member.title,
          projectSearchPathTerm(member.workspaceRoot),
          input.locationByEnvironmentId.get(member.environmentId)?.label,
          member.environmentLabel,
        ];
        return terms.filter((term): term is string => Boolean(term));
      });
    },
    names: (project) =>
      input.projectGroupByTargetKey
        .get(`${project.environmentId}:${project.id}`)
        ?.memberProjects.map((member) => member.title) ?? [],
    renderDescription: (project) => {
      const group = input.projectGroupByTargetKey.get(`${project.environmentId}:${project.id}`);
      const current = input.currentProjectKey === `${project.environmentId}:${project.id}`;
      return group && group.memberProjects.filter(isPickableProjectMember).length > 1 ? (
        <span className="flex min-w-0 items-center gap-1">
          {current ? <CurrentProjectMark /> : null}
          <span className="min-w-0 truncate">{projectPlace(group)}</span>
        </span>
      ) : (
        <ProjectLocationDescription
          location={input.locationByEnvironmentId.get(project.environmentId)}
          workspaceRoot={project.workspaceRoot}
          current={current}
        />
      );
    },
    icon: projectFaviconIcon(input),
    runProject: input.runProject,
    pin: input.pin,
  });
}

function CurrentProjectMark() {
  return (
    <>
      <span className="shrink-0">
        <T context="this project is the current one">Current</T>
      </span>
      <CommandPaletteMetaDot />
    </>
  );
}

function ProjectLocationDescription(props: {
  readonly location: CommandPaletteProjectLocation | undefined;
  readonly workspaceRoot: string;
  readonly current?: boolean;
}) {
  const gt = useGT();
  const location: CommandPaletteProjectLocation = props.location ?? {
    kind: "remote",
    label: gt({ context: "machine location" })`Remote`,
    machine: "server",
  };
  return (
    <span className="flex min-w-0 items-center gap-1">
      {props.current ? <CurrentProjectMark /> : null}
      <span className="inline-flex min-w-0 items-center gap-1">
        {location.kind === "remote" ? (
          <EnvironmentMachineIcon
            aria-hidden
            kind={location.machine}
            className={COMMAND_PALETTE_META_ICON_CLASS}
          />
        ) : null}
        <span className="truncate" dir={textDirection(location.label)}>
          {location.label}
        </span>
      </span>
      <CommandPaletteMetaDot />
      <span dir="ltr" className="min-w-0 flex-1 truncate">
        {props.workspaceRoot}
      </span>
    </span>
  );
}
