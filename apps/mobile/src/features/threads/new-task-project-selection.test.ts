import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { type HomeProjectScope } from "../home/homeThreadList";
import {
  canRouteBlankDraft,
  matchingLoadTargets,
  filterProjectScopes,
  newTaskDestination,
  newTaskFilteredProject,
  newTaskListEnvironmentId,
  resolveDraftProjectSelection,
  resolveNewTaskScratchOption,
} from "./new-task-project-selection";

function makeProject(
  id: string,
  environmentId = "environment",
  options: {
    readonly title?: string;
    readonly workspaceRoot?: string;
    readonly repositoryKey?: string;
  } = {},
): EnvironmentProject {
  return {
    environmentId: EnvironmentId.make(environmentId),
    id: ProjectId.make(id),
    title: options.title ?? id,
    workspaceRoot: options.workspaceRoot ?? `/work/${id}`,
    repositoryIdentity: options.repositoryKey
      ? {
          canonicalKey: options.repositoryKey,
          locator: {
            source: "git-remote",
            remoteName: "origin",
            remoteUrl: `https://${options.repositoryKey}.git`,
          },
        }
      : null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-07-01T00:00:00.000Z",
    updatedAt: "2026-07-01T00:00:00.000Z",
  };
}

function makeScope(projects: ReadonlyArray<EnvironmentProject>): HomeProjectScope {
  return {
    key: "github.com/t3tools/t3code",
    title: "T3 Code",
    representative: projects[0]!,
    projects,
    projectRefs: projects.map((project) => ({
      environmentId: project.environmentId,
      projectId: project.id,
    })),
    pinned: false,
    archived: false,
  };
}

describe("newTaskFilteredProject", () => {
  it("prefers a connected copy of a project that spans environments", () => {
    const mac = makeProject("t3code", "mac");
    const server = makeProject("t3code", "server");
    const target = (connected: ReadonlyArray<string>, preferred: string | null = null) =>
      newTaskFilteredProject(
        makeScope([mac, server]),
        preferred === null ? null : EnvironmentId.make(preferred),
        new Set(connected.map((id) => EnvironmentId.make(id))),
        undefined,
      )?.environmentId;
    expect(target(["server"])).toBe(server.environmentId);
    expect(target(["server"], "mac")).toBe(server.environmentId);
    expect(target(["mac", "server"], "server")).toBe(server.environmentId);
    expect(target(["mac", "server"])).toBe(mac.environmentId);
    // With nothing connected, the usual order still applies.
    expect(target([], "server")).toBe(server.environmentId);
    expect(target([])).toBe(mac.environmentId);
  });
});

describe("filterProjectScopes", () => {
  it("finds a project typed without its accents", () => {
    const composed = makeScope([makeProject("cv", "environment", { title: "Résumé" })]);
    const decomposed = makeScope([
      makeProject("cv", "environment", { title: "Re\u0301sume\u0301" }),
    ]);
    expect(filterProjectScopes([composed], "resume")).toEqual([composed]);
    expect(filterProjectScopes([decomposed], "résumé")).toEqual([decomposed]);
  });
});

describe("newTaskListEnvironmentId", () => {
  it("reads a disabled or removed host's filter as all environments, like the thread list", () => {
    const disabled = EnvironmentId.make("disabled");
    const enabled = EnvironmentId.make("enabled");
    const environments = [
      { environmentId: disabled, isEnabled: false },
      { environmentId: enabled, isEnabled: true },
    ];

    expect(newTaskListEnvironmentId(disabled, environments)).toBeNull();
    expect(newTaskListEnvironmentId(EnvironmentId.make("removed"), environments)).toBeNull();
    expect(newTaskListEnvironmentId(enabled, environments)).toBe(enabled);
  });
});

describe("resolveDraftProjectSelection", () => {
  const projects = [makeProject("t3code"), makeProject("t3code-2")];
  const draft = { incomingShareId: undefined, pickerClosed: false };

  it("selects the only logical project for shared content", () => {
    expect(
      resolveDraftProjectSelection(null, projects, [makeScope(projects)], {
        ...draft,
        incomingShareId: "share",
      }),
    ).toEqual({ kind: "select", project: projects[0] });
  });

  it("dismisses the draft when the first picker closes without a choice", () => {
    expect(
      resolveDraftProjectSelection(null, projects, [makeScope(projects)], {
        ...draft,
        pickerClosed: true,
      }),
    ).toEqual({ kind: "dismiss" });
  });

  it("keeps the draft when the picker closes after a choice", () => {
    expect(
      resolveDraftProjectSelection("environment:t3code-2", projects, [makeScope(projects)], {
        ...draft,
        pickerClosed: true,
      }),
    ).toEqual({ kind: "preserve" });
  });
});

describe("newTaskDestination", () => {
  const picker = { draft: { requestId: "request" } };

  function destination(options: {
    readonly useLastProject: boolean | undefined;
    readonly projects: ReadonlyArray<EnvironmentProject>;
    readonly current?: EnvironmentProject;
    readonly filtered?: EnvironmentProject;
    readonly last?: { readonly environmentId: string; readonly projectId: string };
  }) {
    return newTaskDestination({
      projects: options.projects,
      requestId: "request",
      useLastProject: options.useLastProject,
      currentProject: options.current && {
        environmentId: options.current.environmentId,
        projectId: options.current.id,
      },
      filteredProject: options.filtered && {
        environmentId: options.filtered.environmentId,
        projectId: options.filtered.id,
      },
      lastProject: options.last,
      onReadyMachine: (project) => project,
    });
  }

  it("starts in the current thread's project ahead of the filtered and remembered ones", () => {
    const projects = [makeProject("remembered"), makeProject("current", "other-environment")];
    expect(
      destination({
        useLastProject: true,
        projects,
        current: projects[1],
        filtered: projects[0],
        last: { environmentId: "environment", projectId: "remembered" },
      }),
    ).toEqual({
      draft: { requestId: "request", environmentId: "other-environment", projectId: "current" },
    });
  });

  it("starts in the remembered project of its own environment when there is no current one", () => {
    const projects = [makeProject("chosen"), makeProject("chosen", "other-environment")];
    expect(
      destination({
        useLastProject: true,
        projects,
        last: { environmentId: "other-environment", projectId: "chosen" },
      }),
    ).toEqual({
      draft: { requestId: "request", environmentId: "other-environment", projectId: "chosen" },
    });
  });

  it("balances an inferred last project while preserving a machine filter and current thread", () => {
    const chosen = makeProject("last", "north", { repositoryKey: "example/team" });
    const lastProject = { environmentId: chosen.environmentId, projectId: chosen.id };
    const options = {
      projects: [chosen],
      requestId: "next",
      currentProject: undefined,
      filteredProject: undefined,
      lastProject,
      useLastProject: true,
      environmentFilter: null,
      onReadyMachine: (project: EnvironmentProject) => project,
    };
    expect(newTaskDestination(options).draft).toMatchObject({
      ...lastProject,
      allowLoadBalancing: true,
    });
    expect(
      newTaskDestination({ ...options, environmentFilter: chosen.environmentId }).draft
        .allowLoadBalancing,
    ).toBeUndefined();
    expect(
      newTaskDestination({ ...options, currentProject: lastProject }).draft.allowLoadBalancing,
    ).toBeUndefined();
  });

  it("moves an inferred project to a ready machine without moving a pinned checkout", () => {
    const north = makeProject("north-repo", "north", { repositoryKey: "example/team" });
    const south = makeProject("south-repo", "south", { repositoryKey: "example/team" });
    const lastProject = { environmentId: north.environmentId, projectId: north.id };
    const options = {
      projects: [north, south],
      requestId: "next",
      currentProject: undefined,
      filteredProject: undefined,
      lastProject,
      useLastProject: true,
      environmentFilter: null,
      onReadyMachine: () => south,
    };
    expect(newTaskDestination(options).draft).toMatchObject({
      environmentId: south.environmentId,
      projectId: south.id,
      allowLoadBalancing: true,
    });
    expect(
      newTaskDestination({ ...options, environmentFilter: north.environmentId }).draft,
    ).toEqual({ requestId: "next", ...lastProject });
    expect(newTaskDestination({ ...options, currentProject: lastProject }).draft).toEqual({
      requestId: "next",
      ...lastProject,
    });
  });

  it("always opens the picker when the preference is off", () => {
    const only = makeProject("only");
    expect(
      destination({
        useLastProject: false,
        projects: [only],
        current: only,
        filtered: only,
        last: { environmentId: "environment", projectId: "only" },
      }),
    ).toEqual(picker);
  });
});

describe("resolveNewTaskScratchOption", () => {
  const environmentId = EnvironmentId.make("environment");
  const otherId = EnvironmentId.make("other");

  it("keeps the selected environment when every offering environment is connected", () => {
    expect(
      resolveNewTaskScratchOption({
        environments: [
          { environmentId: otherId, connectionState: "connected" },
          { environmentId, connectionState: "connected" },
        ],
        serverConfigs: new Map([
          [environmentId, { scratchWorkspaceRoot: "/scratch" }],
          [otherId, { scratchWorkspaceRoot: "/other-scratch" }],
        ]),
        selectedEnvironmentId: environmentId,
      }),
    ).toEqual({ environmentId, ready: true });
  });
});

describe("new thread load balancing", () => {
  const repo = { repositoryKey: "github.com/example/team" };
  const a = makeProject("a", "one", repo);
  const b = makeProject("b", "two", repo);
  it("never routes to a namesake, absent model, archived copy, manual-only machine or duplicate", () => {
    const group = makeScope([
      a,
      b,
      makeProject("b2", "two", repo),
      makeProject("a", "three", { repositoryKey: "github.com/other/team" }),
      makeProject("b", "four", repo),
      { ...makeProject("b", "five", repo), archivedAt: "2026-07-02T00:00:00.000Z" },
    ]);
    expect(
      matchingLoadTargets([group], a, { one: 0, two: 100 }, (p) => p.environmentId !== "four"),
    ).toEqual([{ project: b, weight: 100 }]);
    expect(matchingLoadTargets([makeScope([b])], a, {}, () => true)).toEqual([]);
  });
  it("rechecks a blank draft after sampling so late responses cannot move user content or a checkout", () => {
    const draft = {
      project: { environmentId: a.environmentId, projectId: a.id, createdAt: a.createdAt },
      text: "",
      attachments: [],
    };
    expect(canRouteBlankDraft(draft, a)).toBe(true);
    expect(canRouteBlankDraft(draft, b)).toBe(false);
    expect(canRouteBlankDraft({ ...draft, text: "typed while waiting" }, a)).toBe(false);
    expect(canRouteBlankDraft({ ...draft, importedShareIds: ["file"] }, a)).toBe(false);
    expect(
      canRouteBlankDraft(
        {
          ...draft,
          workspaceSelection: {
            mode: "local",
            worktreePath: null,
            branch: "main",
            startFromOrigin: false,
          },
        },
        a,
      ),
    ).toBe(false);
  });
});
