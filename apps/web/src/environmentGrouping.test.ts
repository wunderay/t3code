import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";
import {
  buildPhysicalToLogicalProjectKeyMap,
  buildSidebarProjectPickerEntries,
  buildSidebarProjectSnapshots,
  filterSidebarProjectScopeKeysByEnvironment,
  resolveSidebarProjectScope,
  buildSettingsProjectGroups,
  projectSettingsKey,
  sidebarProjectSettingsKey,
} from "./sidebarProjectGrouping";
import type { Project } from "./types";
import { derivePhysicalProjectKey } from "@t3tools/client-runtime/state/project-grouping";

const primaryEnvironmentId = EnvironmentId.make("env-primary");
const remoteEnvironmentId = EnvironmentId.make("env-remote");
const repositoryIdentity = {
  canonicalKey: "github.com/example/shared-repo",
  locator: {
    source: "git-remote" as const,
    remoteName: "origin",
    remoteUrl: "https://github.com/example/shared-repo.git",
  },
};
const defaultGroupingSettings = {
  sidebarProjectGroupingMode: "repository" as const,
  sidebarProjectGroupingOverrides: {},
};

function makeProject(overrides: Partial<Project> = {}): Project {
  return {
    id: ProjectId.make("project-1"),
    environmentId: primaryEnvironmentId,
    title: "shared-repo",
    workspaceRoot: "/tmp/shared-repo",
    repositoryIdentity: null,
    defaultModelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5-codex",
    },
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
    ...overrides,
  };
}

describe("environment grouping", () => {
  it("reuses a grouping index only for the same project snapshot and grouping inputs", () => {
    const projects = [
      makeProject({ repositoryIdentity }),
      makeProject({ repositoryIdentity, environmentId: remoteEnvironmentId }),
    ];
    const input = { projects, settings: defaultGroupingSettings, primaryEnvironmentId };
    const initial = buildPhysicalToLogicalProjectKeyMap(input);
    expect(new Set(initial.values()).size).toBe(1);
    expect(buildPhysicalToLogicalProjectKeyMap({ ...input, settings: { ...input.settings } })).toBe(
      initial,
    );
    const split = buildPhysicalToLogicalProjectKeyMap({
      ...input,
      settings: { ...input.settings, sidebarProjectGroupingMode: "separate" },
    });
    expect(new Set(split.values()).size).toBe(2);
    expect(
      buildPhysicalToLogicalProjectKeyMap({ ...input, projects: projects.slice(0, 1) }).size,
    ).toBe(1);
    const current = buildPhysicalToLogicalProjectKeyMap(input);
    const differentOptions = {
      ...input,
      settings: { ...input.settings, sidebarProjectGroupingOverrides: {} },
    };
    const changed = buildPhysicalToLogicalProjectKeyMap(differentOptions);
    expect(changed).not.toBe(current);
    expect(
      buildPhysicalToLogicalProjectKeyMap({ ...differentOptions, primaryEnvironmentId: null }),
    ).not.toBe(changed);
  });

  it("keeps the project when switching hosts through an empty selection", () => {
    const input = {
      projects: [
        makeProject({ repositoryIdentity }),
        makeProject({ environmentId: remoteEnvironmentId, repositoryIdentity }),
      ],
      settings: defaultGroupingSettings,
      primaryEnvironmentId,
      resolveEnvironmentLabel: () => null,
    };
    const environmentIds = [primaryEnvironmentId, remoteEnvironmentId];
    const groups = buildSidebarProjectSnapshots({
      ...input,
      excludedEnvironmentIds: new Set([remoteEnvironmentId]),
    });
    const keys = [groups[0]!.projectKey];
    const { projects, settings } = input;
    const change = { groups, keys, environmentIds, projects, settings };
    expect(
      filterSidebarProjectScopeKeysByEnvironment({
        ...change,
        excludedEnvironmentIds: new Set([primaryEnvironmentId]),
      }),
    ).toEqual([]);
    const empty = new Set(environmentIds);
    const saved = filterSidebarProjectScopeKeysByEnvironment({
      ...change,
      excludedEnvironmentIds: empty,
    });
    expect(saved).toEqual(keys);
    const hidden = buildSidebarProjectSnapshots({ ...input, excludedEnvironmentIds: empty });
    const remoteOnly = new Set([primaryEnvironmentId]);
    const restored = filterSidebarProjectScopeKeysByEnvironment({
      ...change,
      groups: hidden,
      keys: saved,
      excludedEnvironmentIds: remoteOnly,
    });
    const scope = resolveSidebarProjectScope({
      groups: buildSidebarProjectSnapshots({ ...input, excludedEnvironmentIds: remoteOnly }),
      keys: restored,
      projects,
      settings,
    });
    expect(scope.projectScopeKeys).toEqual(keys);
    expect(scope.scopedProjectKeys).toEqual(new Set(["env-remote:project-1"]));
  });

  it("keeps a filtered project when only its folder on another machine is shown", () => {
    const projects = [
      makeProject({ repositoryIdentity }),
      makeProject({ environmentId: remoteEnvironmentId }),
      makeProject({ id: ProjectId.make("other"), workspaceRoot: "/tmp/other", title: "other" }),
    ];
    for (const sidebarProjectGroupingMode of ["repository", "separate"] as const) {
      const settings = { ...defaultGroupingSettings, sidebarProjectGroupingMode };
      const snapshots = (excluded: EnvironmentId[]) =>
        buildSidebarProjectSnapshots({
          projects,
          settings: { ...settings, acrossMachines: true },
          primaryEnvironmentId,
          resolveEnvironmentLabel: () => null,
          excludedEnvironmentIds: new Set(excluded),
        });
      const saved = snapshots([]).find((group) => group.memberProjects.length === 2)!.projectKey;
      const scope = resolveSidebarProjectScope({
        groups: snapshots([primaryEnvironmentId]),
        keys: [saved],
        projects,
        settings,
      });
      expect(scope.scopedProjectKeys).toEqual(new Set(["env-remote:project-1"]));
    }
  });

  it.each(["repository", "repository_path", "separate"] as const)(
    "lists a repository on two machines once in Settings, and namesakes apart (%s)",
    (sidebarProjectGroupingMode) => {
      const settings = { ...defaultGroupingSettings, sidebarProjectGroupingMode };
      const here = makeProject({ repositoryIdentity });
      const there = makeProject({
        environmentId: remoteEnvironmentId,
        workspaceRoot: "/srv/shared-repo",
        repositoryIdentity,
      });
      // Renaming or removing this one there must not reach a folder that only shares its name.
      const namesake = makeProject({ id: ProjectId.make("copy"), workspaceRoot: "/x/shared-repo" });
      const projects = [here, there, namesake];
      const build = (rules: typeof settings, copies = projects) => {
        const { groups, choices } = buildSettingsProjectGroups({
          projects: copies,
          settings: rules,
          primaryEnvironmentId,
          resolveEnvironmentLabel: () => null,
        });
        const rootsOf = (key: string) =>
          groups
            .find((group) => group.projectKey === key)
            ?.memberProjects.map((copy) => copy.workspaceRoot);
        return { choices, rootsOf, offered: choices.map((group) => rootsOf(group.projectKey)) };
      };
      const all = projects.map((copy) => copy.workspaceRoot);
      const [hereRoot, thereRoot, namesakeRoot] = all as [string, string, string];
      const { choices, rootsOf, offered } = build(settings);
      expect(offered).toEqual([[hereRoot, thereRoot], [namesakeRoot]]);
      // A row that joins every copy opens them all.
      expect(sidebarProjectSettingsKey(choices[0]!, settings, projects)).toBe(
        choices[0]!.projectKey,
      );

      // A row of the sidebar opens its own copies.
      const sidebarRows = buildSidebarProjectSnapshots({
        projects,
        settings,
        primaryEnvironmentId,
        resolveEnvironmentLabel: () => null,
      });
      expect(sidebarRows.map((row) => sidebarProjectSettingsKey(row, settings, projects))).toEqual(
        sidebarRows.map((row) => row.projectKey),
      );

      // A copy's own link opens what the sidebar groups it with, also when it was the only one.
      const apart = sidebarProjectGroupingMode === "separate";
      expect(rootsOf(projectSettingsKey(here, settings, [here]))).toEqual(
        apart ? [hereRoot] : [hereRoot, thereRoot],
      );
      expect(build(settings, [here]).choices.map((group) => group.projectKey)).toEqual([
        projectSettingsKey(here, settings, [here]),
      ]);

      // A copy with its own "Keep separate" is left out of the others' entry.
      const kept = {
        ...settings,
        sidebarProjectGroupingOverrides: { [derivePhysicalProjectKey(there)]: "separate" as const },
      };
      const elsewhere = makeProject({
        environmentId: EnvironmentId.make("env-third"),
        workspaceRoot: "/third/shared-repo",
        repositoryIdentity,
      });
      const withRule = build(kept, [...projects, elsewhere]);
      expect(withRule.offered).toHaveLength(3);
      expect(withRule.offered).toContainEqual([hereRoot, elsewhere.workspaceRoot]);
      expect(withRule.offered).toContainEqual([thereRoot]);
    },
  );

  it("dedupes stale project rows before logical grouping", () => {
    const staleWithoutRepositoryIdentity = makeProject({
      id: ProjectId.make("project-stale"),
      repositoryIdentity: null,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const canonical = makeProject({
      id: ProjectId.make("project-canonical"),
      repositoryIdentity,
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    const remote = makeProject({
      id: ProjectId.make("project-remote"),
      environmentId: remoteEnvironmentId,
      repositoryIdentity,
    });

    const snapshots = buildSidebarProjectSnapshots({
      projects: [staleWithoutRepositoryIdentity, canonical, remote],
      settings: defaultGroupingSettings,
      primaryEnvironmentId,
      resolveEnvironmentLabel: (environmentId) =>
        environmentId === remoteEnvironmentId ? "remote" : "primary",
    });

    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.projectKey).toBe(repositoryIdentity.canonicalKey);
    expect(snapshots[0]?.memberProjects.map((project) => project.id)).toEqual([
      canonical.id,
      remote.id,
    ]);
    expect(snapshots[0]?.memberProjectRefs).toEqual([
      {
        environmentId: primaryEnvironmentId,
        projectId: staleWithoutRepositoryIdentity.id,
      },
      { environmentId: primaryEnvironmentId, projectId: canonical.id },
      { environmentId: remoteEnvironmentId, projectId: remote.id },
    ]);

    const [pickerEntry] = buildSidebarProjectPickerEntries({
      groups: snapshots,
      preferredProjectRef: {
        environmentId: primaryEnvironmentId,
        projectId: staleWithoutRepositoryIdentity.id,
      },
    });
    expect(pickerEntry?.isPreferred).toBe(true);
    expect(pickerEntry?.targetProject.id).toBe(canonical.id);
  });

  it("keeps the current environment when available and falls back otherwise", () => {
    const currentPrimary = makeProject({ repositoryIdentity });
    const currentRemote = makeProject({
      id: ProjectId.make("current-remote"),
      environmentId: remoteEnvironmentId,
      repositoryIdentity,
    });
    const destinationRepositoryIdentity = {
      canonicalKey: "github.com/example/destination",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "https://github.com/example/destination.git",
      },
    };
    const destinationPrimary = makeProject({
      id: ProjectId.make("destination-primary"),
      title: "destination",
      workspaceRoot: "/tmp/destination",
      repositoryIdentity: destinationRepositoryIdentity,
    });
    const destinationRemoteIdentity = {
      ...destinationRepositoryIdentity,
      rootPath: "/remote/destination",
    };
    const destinationRemoteSubfolder = makeProject({
      id: ProjectId.make("destination-remote-subfolder"),
      environmentId: remoteEnvironmentId,
      title: "destination-app",
      workspaceRoot: "/remote/destination/app",
      repositoryIdentity: destinationRemoteIdentity,
    });
    const destinationRemote = makeProject({
      id: ProjectId.make("destination-remote"),
      environmentId: remoteEnvironmentId,
      title: "destination",
      workspaceRoot: "/remote/destination",
      repositoryIdentity: destinationRemoteIdentity,
    });
    const fallbackPrimary = makeProject({
      id: ProjectId.make("fallback-primary"),
      title: "fallback",
      workspaceRoot: "/tmp/fallback",
    });
    const groups = buildSidebarProjectSnapshots({
      projects: [
        currentPrimary,
        currentRemote,
        destinationPrimary,
        destinationRemoteSubfolder,
        destinationRemote,
        fallbackPrimary,
      ],
      settings: defaultGroupingSettings,
      primaryEnvironmentId,
      resolveEnvironmentLabel: () => null,
    });

    const entries = buildSidebarProjectPickerEntries({
      groups,
      preferredProjectRef: {
        environmentId: remoteEnvironmentId,
        projectId: currentRemote.id,
      },
    });
    const destination = entries.find(
      (entry) => entry.group.projectKey === destinationRepositoryIdentity.canonicalKey,
    );
    const fallback = entries.find((entry) => entry.group.displayName === "fallback");

    expect(destination?.targetProject).toMatchObject({
      environmentId: remoteEnvironmentId,
      id: destinationRemote.id,
    });
    expect(fallback?.targetProject).toMatchObject({
      environmentId: primaryEnvironmentId,
      id: fallbackPrimary.id,
    });
  });
});
