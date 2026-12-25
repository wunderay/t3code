import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestListEntry } from "@t3tools/contracts/pullRequest";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import {
  canBatchClosePullRequest,
  closePullRequestBatch,
  selectedClosablePullRequests,
  toggledAllClosablePullRequests,
  toggledPullRequestKey,
} from "./pullRequestCloseSelection";
import { scopedPullRequestListKey, type EnvironmentPullRequestListEntry } from "./pullRequestList";

const writable = EnvironmentId.make("writable");
const readOnly = EnvironmentId.make("read-only");
const writableEnvironments = new Set([writable]);

function entry(
  number: number,
  patch: Partial<EnvironmentPullRequestListEntry> = {},
): EnvironmentPullRequestListEntry {
  return {
    environmentId: writable,
    number,
    provider: SourceControlProviderKind.make("github"),
    host: "github.com",
    repository: "org/repo",
    projectId: "project" as PullRequestListEntry["projectId"],
    projectTitle: "Project",
    title: `Change ${number}`,
    url: `https://github.com/org/repo/pull/${number}`,
    author: null,
    headBranch: `branch-${number}`,
    baseBranch: "main",
    state: "open",
    isDraft: false,
    mergeability: "unknown",
    additions: 0,
    deletions: 0,
    createdAt: "2026-10-01T00:00:00Z",
    updatedAt: "2026-10-01T00:00:00Z",
    observedAt: 1,
    viewerReviewRequested: false,
    labels: [],
    ...patch,
  };
}

const open = entry(1);
const draft = entry(2, { isDraft: true });
const closed = entry(3, { state: "closed" });
const merged = entry(4, { state: "merged" });
const elsewhere = entry(5, { environmentId: readOnly });
const listed = [open, draft, closed, merged, elsewhere];
const keyOf = scopedPullRequestListKey;

const scope = { writableEnvironments, busyKey: null };

describe("canBatchClosePullRequest", () => {
  it("takes only open rows on a server that allows pull request actions", () => {
    expect(listed.map((row) => canBatchClosePullRequest(row, scope))).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  it("leaves out the row whose own action is still running", () => {
    const busy = { writableEnvironments, busyKey: keyOf(draft) };
    expect(canBatchClosePullRequest(draft, busy)).toBe(false);
    expect(canBatchClosePullRequest(open, busy)).toBe(true);
    expect(toggledAllClosablePullRequests(listed, 0, busy)).toEqual(new Set([keyOf(open)]));
  });
});

describe("selectedClosablePullRequests", () => {
  it("keeps only selected rows, in list order", () => {
    expect(selectedClosablePullRequests(listed, new Set([keyOf(draft)]), scope)).toEqual([draft]);
  });

  it("drops keys whose row left the list or can no longer be closed", () => {
    const keys = new Set([keyOf(draft), keyOf(closed), keyOf(open), "gone:github.com/x#9"]);
    expect(selectedClosablePullRequests(listed, keys, scope)).toEqual([open, draft]);
  });
});

describe("toggledPullRequestKey", () => {
  it("adds a missing key and removes a present one without changing the input", () => {
    const keys = new Set(["a"]);
    expect([...toggledPullRequestKey(keys, "b")]).toEqual(["a", "b"]);
    expect([...toggledPullRequestKey(keys, "a")]).toEqual([]);
    expect([...keys]).toEqual(["a"]);
  });
});

describe("toggledAllClosablePullRequests", () => {
  it("selects every closable row while some are unselected", () => {
    expect([...toggledAllClosablePullRequests(listed, 1, scope)]).toEqual([
      keyOf(open),
      keyOf(draft),
    ]);
  });

  it("clears the selection once every closable row is selected", () => {
    expect(toggledAllClosablePullRequests(listed, 2, scope).size).toBe(0);
  });

  it("selects nothing when no row can be closed", () => {
    expect(toggledAllClosablePullRequests([closed, elsewhere], 0, scope).size).toBe(0);
  });
});

describe("closePullRequestBatch", () => {
  it("closes every entry and splits what closed from what failed", async () => {
    const sent: number[] = [];
    const pending = new Set<string>();
    const outcome = await closePullRequestBatch([open, draft, elsewhere], pending, async (row) => {
      sent.push(row.number);
      if (row.number === 5) throw new Error("Connection lost");
      return row.number === 2 ? "Not allowed" : null;
    });
    expect(sent).toEqual([1, 2, 5]);
    expect(outcome.attempted).toEqual([open, draft, elsewhere]);
    expect(outcome.failures).toEqual([
      { entry: draft, message: "Not allowed" },
      { entry: elsewhere, message: "Connection lost" },
    ]);
    expect(pending.size).toBe(0);
  });

  it("does not send a close again while the same row's close is in flight", async () => {
    const pending = new Set<string>();
    const sent: number[] = [];
    const replies: Array<(failure: string | null) => void> = [];
    const close = (row: EnvironmentPullRequestListEntry) => {
      sent.push(row.number);
      return new Promise<string | null>((resolve) => replies.push(resolve));
    };
    const first = closePullRequestBatch([open, draft], pending, close);
    const second = await closePullRequestBatch([draft], pending, close);
    expect(second).toEqual({ attempted: [], failures: [] });
    expect(sent).toEqual([1, 2]);
    for (const reply of replies) reply(null);
    expect((await first).failures).toEqual([]);
    expect(pending.size).toBe(0);
  });
});
