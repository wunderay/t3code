import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { buildHomeProjectScopes, resolveHomeProjectFilterScope } from "./homeThreadList";
import { makeThreadShellFixture } from "../../test-fixtures";
import { buildThreadListItems } from "@t3tools/client-runtime/state/thread-list";
import {
  buildBoringProjectFolderScopes,
  projectScopesAcrossMachines,
  sameHomeProjectScopes,
} from "@t3tools/client-runtime/state/home-project-scopes";
import { projectPlace } from "@t3tools/client-runtime/state/project-grouping";

function makeProject(
  input: Partial<EnvironmentProject> & Pick<EnvironmentProject, "environmentId" | "id" | "title">,
): EnvironmentProject {
  return {
    workspaceRoot: `/workspaces/${input.id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...input,
  };
}

function makeThread(
  input: Partial<EnvironmentThreadShell> &
    Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId" | "title">,
): EnvironmentThreadShell {
  return makeThreadShellFixture({
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    archivedAt: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...input,
  });
}

describe("home project scopes", () => {
  it("filters threads across both scratch hosts while retaining the selected environment boundary", () => {
    const localEnvironmentId = EnvironmentId.make("local");
    const remoteEnvironmentId = EnvironmentId.make("remote");
    const projects = [
      makeProject({
        environmentId: localEnvironmentId,
        id: ProjectId.make("scratch-local"),
        title: "No project",
        workspaceRoot: "/local/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("scratch-remote"),
        title: "No project",
        workspaceRoot: "/remote/scratch",
        isScratch: true,
      }),
      makeProject({
        environmentId: remoteEnvironmentId,
        id: ProjectId.make("ordinary"),
        title: "No project",
      }),
    ];
    const threads = projects.map((project) =>
      makeThread({
        environmentId: project.environmentId,
        projectId: project.id,
        id: ThreadId.make(`thread-${project.id}`),
        title: project.id,
      }),
    );
    const scopes = buildHomeProjectScopes({
      projects,
      environmentId: null,
      projectGroupingMode: "separate",
    });
    expect(scopes).toHaveLength(2);
    const scratchScope = scopes.find((scope) => scope.representative.isScratch)!;
    const filtered = buildThreadListItems({
      threads,
      environmentId: null,
      projectRefs: scratchScope.projectRefs,
      searchQuery: "",
      now: "2026-06-01T00:00:00.000Z",
    });
    expect(filtered.items.map((item) => item.thread.id).sort()).toEqual(
      threads
        .slice(0, 2)
        .map((thread) => thread.id)
        .sort(),
    );
    const remoteScopes = buildHomeProjectScopes({
      projects,
      environmentId: remoteEnvironmentId,
      projectGroupingMode: "separate",
    });
    const remoteScratch = remoteScopes.find((scope) => scope.representative.isScratch)!;
    expect(remoteScratch.key).toBe(scratchScope.key);
    expect(remoteScratch.projectRefs).toEqual([
      { environmentId: remoteEnvironmentId, projectId: projects[1]!.id },
    ]);
    expect(
      buildThreadListItems({
        threads,
        environmentId: remoteEnvironmentId,
        projectRefs: remoteScratch.projectRefs,
        searchQuery: "",
        now: "2026-06-01T00:00:00.000Z",
      }).items.map((item) => item.thread.id),
    ).toEqual([threads[1]!.id]);
  });

  it("does not merge unrelated repositories that share a title", () => {
    const environmentId = EnvironmentId.make("environment-1");
    const projects = ["one", "two"].map((name) =>
      makeProject({
        environmentId,
        id: ProjectId.make(`project-${name}`),
        title: "app",
        repositoryIdentity: {
          canonicalKey: `github.com/example/${name}`,
          locator: {
            source: "git-remote" as const,
            remoteName: "origin",
            remoteUrl: `git@github.com:example/${name}.git`,
          },
        },
      }),
    );

    expect(
      buildHomeProjectScopes({
        projects,
        environmentId: null,
        projectGroupingMode: "repository",
      }),
    ).toHaveLength(2);
  });
});

describe("a project on several machines", () => {
  const laptop = EnvironmentId.make("laptop");
  const server = EnvironmentId.make("server");
  const on = (environmentId: EnvironmentId, workspaceRoot: string, title: string) =>
    makeProject({
      environmentId,
      id: ProjectId.make(`${environmentId}:${title}`),
      title,
      workspaceRoot,
      repositoryIdentity: {
        canonicalKey: "github.com/acme/shop",
        displayName: "acme/shop",
        rootPath: workspaceRoot,
        locator: {
          source: "git-remote" as const,
          remoteName: "origin",
          remoteUrl: "https://github.com/acme/shop.git",
        },
      },
    });
  const shop = on(laptop, "/home/me/shop", "shop");
  const store = on(server, "/srv/store", "store");
  const notes = makeProject({
    environmentId: laptop,
    id: ProjectId.make("notes"),
    title: "notes",
  });
  const projects = [notes, shop, store];

  it("is one entry in pickers and search, most recent first, naming its machines", () => {
    const thread = makeThread({
      environmentId: server,
      projectId: store.id,
      id: ThreadId.make("thread"),
      title: "thread",
      updatedAt: "2026-06-02T00:00:00.000Z",
    });
    const scopes = projectScopesAcrossMachines({ projects, threads: [thread] });
    expect(scopes.map((scope) => scope.projects)).toEqual([[shop, store], [notes]]);
    expect(
      scopes.map((scope) =>
        projectPlace(scope, (copy) => (copy.environmentId === laptop ? "MacBook" : "Homelab")),
      ),
    ).toEqual(["Homelab, MacBook", "/workspaces/notes"]);
    // Agent activity that leaves the order alone is no change for the lists that show it.
    const again = projectScopesAcrossMachines({
      projects,
      threads: [{ ...thread, updatedAt: "2026-06-03T00:00:00.000Z" }],
    });
    expect(sameHomeProjectScopes(scopes, again)).toBe(true);
    expect(
      sameHomeProjectScopes(scopes, projectScopesAcrossMachines({ projects: [shop], threads: [] })),
    ).toBe(false);
  });

  it("is one filter entry that a filter saved for one machine finds, over a list that keeps its folders", () => {
    const grouping = { environmentId: null, projectGroupingMode: "separate" as const };
    const listScopes = buildHomeProjectScopes({ projects, ...grouping });
    const filterScopes = buildHomeProjectScopes({ projects, ...grouping, acrossMachines: true });
    expect(listScopes).toHaveLength(3);
    expect(filterScopes).toHaveLength(2);

    const savedForServer = listScopes.find((scope) => scope.representative === store)!.key;
    const filterScope = resolveHomeProjectFilterScope(filterScopes, projects, {
      selectedProjectKey: savedForServer,
      projectGroupingMode: "separate",
    });
    expect(filterScope?.projects).toEqual([shop, store]);
    expect(
      buildBoringProjectFolderScopes({ projectScopes: listScopes, threads: [], filterScope }).map(
        (scope) => scope.projects,
      ),
    ).toEqual([[shop], [store]]);
    expect(
      resolveHomeProjectFilterScope(filterScopes, projects, {
        selectedProjectKey: "gone",
        projectGroupingMode: "separate",
      }),
    ).toBeNull();
  });
});
