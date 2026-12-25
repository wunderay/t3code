import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { pullRequestFilterProjects } from "@t3tools/client-runtime/pull-request-project-filter";

const cups = EnvironmentId.make("env-cups");
const nucbox = EnvironmentId.make("env-nucbox");
const labels = new Map([
  [cups, "cups"],
  [nucbox, "nucbox-1"],
]);

function project(id: string, environmentId = nucbox, title = "t3code"): EnvironmentProject {
  return {
    id: ProjectId.make(id),
    environmentId,
    title,
    workspaceRoot: `/work/${id}`,
    repositoryIdentity: {
      canonicalKey: `github.com/pingdotgg/${title}`,
      locator: { source: "git-remote", remoteName: "origin", remoteUrl: "" },
    },
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("pull request project filter choices", () => {
  it("lists a repository once and picks a copy whose server can answer", () => {
    const projects = [
      project("main"),
      project("worktree-1"),
      project("worktree-2"),
      project("main", cups),
      project("docs", cups, "docs"),
    ];
    const pick = (input: Partial<Parameters<typeof pullRequestFilterProjects>[2]>) =>
      pullRequestFilterProjects(projects, labels, {
        selected: undefined,
        canAnswer: () => true,
        ...input,
      }).map(({ id, environmentId, title }) => ({ id, environmentId, title }));
    const docs = { id: "docs", environmentId: cups, title: "docs" };

    expect(pick({})).toEqual([docs, { id: "main", environmentId: nucbox, title: "t3code" }]);
    expect(pick({ canAnswer: (copy) => copy.environmentId === cups })).toEqual([
      docs,
      { id: "main", environmentId: cups, title: "t3code" },
    ]);
    expect(pick({ selected: projects[2] })).toEqual([
      docs,
      { id: "worktree-2", environmentId: nucbox, title: "t3code" },
    ]);
  });

  it("does not let a folder of the same name answer for a repository", () => {
    const repository = project("api");
    const folder = { ...project("api", cups), workspaceRoot: "/tmp/api", repositoryIdentity: null };
    const picked = pullRequestFilterProjects(
      [folder, { ...repository, workspaceRoot: "/h/api" }],
      labels,
      {
        selected: undefined,
        canAnswer: () => true,
      },
    );
    expect(picked.map((choice) => choice.environmentId).sort()).toEqual([cups, nucbox].sort());
  });
});
