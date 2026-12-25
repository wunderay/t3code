import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";

import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { issueHiddenProjectCount } from "./IssueListFilterPickers.logic";
import { issueFilterProjects, issueListTargets, issueProjectKeys } from "./issuesSearch.logic";

describe("issueListTargets", () => {
  it("leaves hidden projects out and skips an environment with every project hidden", () => {
    const laptop = EnvironmentId.make("laptop");
    const vps = EnvironmentId.make("vps");
    const projects = [
      { environmentId: laptop, id: ProjectId.make("web") },
      { environmentId: laptop, id: ProjectId.make("api") },
      { environmentId: vps, id: ProjectId.make("docs") },
    ];
    const input = { state: "open" } as const;
    const hidden = [
      [laptop, ProjectId.make("api")],
      [laptop, ProjectId.make("removed")],
      [vps, ProjectId.make("docs")],
    ] as const;
    expect(issueListTargets([laptop, vps], projects, hidden, input)).toEqual([
      { environmentId: laptop, input: { state: "open", excludeProjectIds: ["api"] } },
    ]);
    // Before the project list loads, the saved choice still leaves its projects out.
    expect(issueListTargets([laptop, vps], [], hidden, input)).toEqual([
      { environmentId: laptop, input: { state: "open", excludeProjectIds: ["api", "removed"] } },
      { environmentId: vps, input: { state: "open", excludeProjectIds: ["docs"] } },
    ]);
    expect(issueListTargets([laptop, vps], projects, undefined, input)).toEqual([
      { environmentId: laptop, input },
      { environmentId: vps, input },
    ]);
  });
});

it("lists a project once with its copies on every machine, and counts it hidden once", () => {
  const laptop = EnvironmentId.make("laptop");
  const vps = EnvironmentId.make("vps");
  const project = (environmentId: EnvironmentId, name: string): EnvironmentProject => ({
    id: ProjectId.make(name),
    environmentId,
    title: name,
    workspaceRoot: `/${environmentId}/${name}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
  const choices = issueFilterProjects(
    [project(laptop, "shop"), project(vps, "shop"), project(vps, "docs")],
    new Map(),
  );
  const shop = [
    [laptop, ProjectId.make("shop")],
    [vps, ProjectId.make("shop")],
  ] as const;

  expect(choices.map(({ title, copyKeys }) => [title, copyKeys])).toEqual([
    ["docs", ['["vps","docs"]']],
    ["shop", [...issueProjectKeys(shop)]],
  ]);
  expect(issueHiddenProjectCount(choices, issueProjectKeys(shop))).toBe(1);
  expect(
    issueHiddenProjectCount(
      choices,
      issueProjectKeys([...shop, [vps, ProjectId.make("docs")], [vps, ProjectId.make("removed")]]),
    ),
  ).toBe(3);
});
