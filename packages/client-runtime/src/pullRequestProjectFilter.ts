import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

import type { EnvironmentProject } from "./state/models.ts";
import { buildProjectGroups } from "./state/projectGrouping.ts";

export interface FilterProject {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly workspaceRoot: string;
}

function distinguishTitles<Project extends FilterProject>(
  projects: ReadonlyArray<Project>,
  suffix: (project: Project) => string,
) {
  const counts = new Map<string, number>();
  for (const project of projects) {
    counts.set(project.title, (counts.get(project.title) ?? 0) + 1);
  }
  return projects.map((project) =>
    (counts.get(project.title) ?? 0) > 1
      ? { ...project, title: `${project.title} · ${suffix(project)}` }
      : project,
  );
}

/** Titles made distinct by machine, then path, then id, in title order. */
export function nameFilterProjects<Project extends FilterProject>(
  projects: ReadonlyArray<Project>,
  environmentLabels: ReadonlyMap<EnvironmentId, string>,
) {
  const byServer = distinguishTitles(
    projects,
    (project) => environmentLabels.get(project.environmentId) ?? project.environmentId,
  );
  const byPath = distinguishTitles(byServer, (project) => project.workspaceRoot);
  const byEnvironment = distinguishTitles(byPath, (project) => project.environmentId);
  return distinguishTitles(byEnvironment, (project) => project.id).sort((left, right) =>
    left.title.localeCompare(right.title),
  );
}

/**
 * One choice per known repository, whichever machines hold it: they all read the same pull
 * requests. It stands for the selected copy, else one on a machine that can answer.
 */
export function pullRequestFilterProjects<Project extends EnvironmentProject>(
  projects: ReadonlyArray<Project>,
  environmentLabels: ReadonlyMap<EnvironmentId, string>,
  input: {
    readonly selected: Pick<FilterProject, "id" | "environmentId"> | undefined;
    readonly canAnswer: (project: Project) => boolean;
  },
) {
  const { selected, canAnswer } = input;
  const choices = buildProjectGroups({
    projects,
    settings: {
      sidebarProjectGroupingMode: "repository",
      sidebarProjectGroupingOverrides: {},
      acrossMachines: "repository",
    },
  }).map((group) => {
    const copies = group.members.map((member) => member.project);
    const project =
      copies.find(
        (copy) => copy.id === selected?.id && copy.environmentId === selected.environmentId,
      ) ??
      copies.find(canAnswer) ??
      group.representative;
    return { ...project, title: group.label };
  });
  return nameFilterProjects(choices, environmentLabels);
}
