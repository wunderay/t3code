import { expect, it } from "vite-plus/test";

import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { IssueListInput } from "@t3tools/contracts/issue";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import {
  issueProjectChoiceKey,
  issueProjectChoices,
  issueProjectTargets,
  issueSearchQuery,
  selectedIssueProject,
  unofferedIssueFilters,
} from "./issueList.ts";
import type { EnvironmentProject } from "./state/models.ts";

const filterProject = (
  project: Pick<
    EnvironmentProject,
    "id" | "environmentId" | "title" | "workspaceRoot" | "repositoryIdentity" | "isScratch"
  >,
): EnvironmentProject => ({
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
  ...project,
});
const repository = (name: string, rootPath?: string) => ({
  canonicalKey: `github.com/acme/${name}`,
  locator: { source: "git-remote" as const, remoteName: "origin", remoteUrl: "" },
  ...(rootPath ? { rootPath } : {}),
});

it("keeps the picks the listed scopes no longer offer", () => {
  const offered = { labels: [{ name: "bug" }], assignees: [{ login: "alice" }] };
  expect(
    unofferedIssueFilters(
      { labels: ["bug", "gone"], assignee: { login: "bob", name: "Bob" } },
      offered,
    ),
  ).toEqual({ labels: ["gone"], assignee: { login: "bob", name: "Bob" } });
  expect(
    unofferedIssueFilters({ labels: ["bug"], assignee: { login: "alice", name: null } }, offered),
  ).toEqual({ labels: [], assignee: null });
});

it("searches a pasted wall of text by its start within the server's limit", () => {
  const decode = Schema.decodeUnknownExit(IssueListInput);
  const words = issueSearchQuery(`  ${"word ".repeat(60)}`);
  expect(words).toBe("word ".repeat(40).trim());
  expect(Exit.isSuccess(decode({ state: "open", query: words }))).toBe(true);
  expect(issueSearchQuery(`${"a".repeat(199)}😀 tail`)).toBe("a".repeat(199));
});

it("lists each checkout on one machine, keeping scratch and selected projects", () => {
  const local = EnvironmentId.make("env-local");
  const remote = EnvironmentId.make("env-remote");
  const offline = EnvironmentId.make("env-offline");
  const projects = [
    {
      id: ProjectId.make("p1"),
      environmentId: local,
      title: "app",
      workspaceRoot: "/work/app-a",
      repositoryIdentity: repository("app"),
    },
    {
      id: ProjectId.make("p2"),
      environmentId: local,
      title: "app",
      workspaceRoot: "/work/app-b",
      repositoryIdentity: repository("app"),
    },
    {
      id: ProjectId.make("scratch"),
      environmentId: local,
      title: "No project",
      workspaceRoot: "/tmp/scratch",
      isScratch: true as const,
      repositoryIdentity: null,
    },
    {
      id: ProjectId.make("p3"),
      environmentId: remote,
      title: "api",
      workspaceRoot: "/srv/api",
      repositoryIdentity: null,
    },
    {
      id: ProjectId.make("p4"),
      environmentId: offline,
      title: "legacy",
      workspaceRoot: "/old/legacy",
      repositoryIdentity: null,
    },
  ].map(filterProject);
  const labels = new Map([
    [local, "MacBook"],
    [remote, "Linux"],
    [offline, "Old"],
  ]);
  const choices = issueProjectChoices(projects, {
    environmentLabels: labels,
    servesIssues: (id) => id === local,
    selected: { environmentId: offline, projectId: ProjectId.make("p4") },
  });
  expect(choices.map((project) => [project.environmentId, project.id, project.title])).toEqual([
    [local, "p1", "app · MacBook · /work/app-a"],
    [local, "p2", "app · MacBook · /work/app-b"],
    [offline, "p4", "legacy"],
    [local, "scratch", "No project"],
  ]);
  expect(issueProjectChoiceKey(local, ProjectId.make("p1"))).toBe('["env-local","p1"]');
});

it("lists a project on two machines once and asks each machine for its own copy", () => {
  const laptop = EnvironmentId.make("laptop");
  const build = EnvironmentId.make("build");
  const shop = (environmentId: EnvironmentId, rootPath: string) =>
    filterProject({
      id: ProjectId.make(`shop-${environmentId}`),
      environmentId,
      title: "shop",
      workspaceRoot: rootPath,
      repositoryIdentity: repository("shop", rootPath),
    });
  const choices = issueProjectChoices([shop(laptop, "/home/me/shop"), shop(build, "/srv/shop")], {
    environmentLabels: new Map([
      [laptop, "Laptop"],
      [build, "Build"],
    ]),
    servesIssues: () => true,
    selected: null,
  });
  expect(choices.map((choice) => choice.title)).toEqual(["shop"]);
  // A choice saved from either machine finds it.
  const saved = { environmentId: build, projectId: ProjectId.make("shop-build") };
  const chosen = selectedIssueProject(choices, saved);
  expect(chosen).toBe(choices[0]);
  const machines = [laptop, build, EnvironmentId.make("other")].map((environmentId) => ({
    environmentId,
  }));
  const input = { state: "open" } as IssueListInput;
  expect(issueProjectTargets(machines, chosen!.copies, input)).toEqual([
    { environmentId: laptop, input: { state: "open", projectId: "shop-laptop" } },
    { environmentId: build, input: { state: "open", projectId: "shop-build" } },
  ]);
  expect(issueProjectTargets(machines, null, input)).toHaveLength(3);
  expect(selectedIssueProject(choices, null)).toBeUndefined();
});
