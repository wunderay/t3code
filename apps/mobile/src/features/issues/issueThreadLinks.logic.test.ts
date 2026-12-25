import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind } from "@t3tools/contracts/issue";
import { describe, expect, it } from "vite-plus/test";

import { issueLinkCandidates } from "./issueThreadLinks.logic";

const here = EnvironmentId.make("here");
const issue = {
  tracker: IssueTrackerKind.make("github"),
  host: "github.com",
  scope: "acme/app",
  key: "42",
};
const thread = (id: string, updatedAt: string, extra: object = {}) => ({
  id,
  title: `Thread ${id}`,
  environmentId: here,
  archivedAt: null as string | null,
  updatedAt,
  ...extra,
});

describe("issueLinkCandidates", () => {
  it("offers this environment's active threads that do not link the issue, newest first", () => {
    const candidates = issueLinkCandidates(
      [
        thread("old", "2026-01-01T00:00:00.000Z"),
        thread("new", "2026-03-01T00:00:00.000Z"),
        thread("archived", "2026-04-01T00:00:00.000Z", { archivedAt: "2026-04-02T00:00:00.000Z" }),
        thread("elsewhere", "2026-04-01T00:00:00.000Z", {
          environmentId: EnvironmentId.make("other"),
        }),
        thread("linked", "2026-04-01T00:00:00.000Z", { issues: [issue] }),
      ],
      here,
      issue,
      "",
      () => undefined,
    );
    expect(candidates.map((candidate) => candidate.id)).toEqual(["new", "old"]);
  });

  it("matches the query against the title and the project, ignoring case", () => {
    const threads = [
      thread("api", "2026-01-01T00:00:00.000Z", { title: "Fix the API" }),
      thread("web", "2026-01-02T00:00:00.000Z", { title: "Polish" }),
      thread("docs", "2026-01-03T00:00:00.000Z", { title: "Docs" }),
    ];
    const ids = (query: string) =>
      issueLinkCandidates(threads, here, issue, query, (candidate) =>
        candidate.id === "web" ? "Api client" : undefined,
      ).map((candidate) => candidate.id);
    expect(ids(" api ")).toEqual(["web", "api"]);
  });
});
