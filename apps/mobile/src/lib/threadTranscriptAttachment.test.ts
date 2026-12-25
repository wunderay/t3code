import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  threadTranscriptAttachment,
  threadTranscriptImportCandidates,
  threadTranscriptImportEnvironments,
} from "./threadTranscriptAttachment";

const source = EnvironmentId.make("laptop");

describe("threadTranscriptAttachment", () => {
  it("writes a header line then one JSON line per item, under a safe file name", () => {
    const file = threadTranscriptAttachment(source, {
      threadId: ThreadId.make("thread-1"),
      title: "Fix: login/logout?",
      updatedAt: DateTime.makeUnsafe("2026-12-01T00:00:00.000Z"),
      items: [],
    });
    expect(file.name).toMatch(/^Fix_ login_logout_-.{16}\.jsonl$/);
    expect(file.mimeType).toBe("application/x-ndjson");
    const [header, ...rest] = file.text.split("\n");
    expect(JSON.parse(header!)).toMatchObject({
      title: "Fix: login/logout?",
      environmentId: "laptop",
      threadId: "thread-1",
    });
    expect(rest).toEqual([""]);
  });
});

describe("threadTranscriptImportCandidates", () => {
  const here = EnvironmentId.make("here");
  const linked = EnvironmentId.make("linked");
  const offline = EnvironmentId.make("offline");
  const thread = (
    id: string,
    environmentId: EnvironmentId,
    updatedAt: string,
    archived = false,
  ) => ({
    id,
    title: `Thread ${id}`,
    environmentId,
    updatedAt,
    archivedAt: archived ? updatedAt : null,
  });

  it("offers every active thread on other connected, unlinked environments, newest first", () => {
    const environments = threadTranscriptImportEnvironments([here, linked, source], {
      environmentId: here,
      linked: new Set([linked]),
    });
    expect(environments).toEqual([source]);
    const threads = [
      thread("own", here, "2026-12-05"),
      thread("linked", linked, "2026-12-05"),
      thread("offline", offline, "2026-12-05"),
      thread("old", source, "2026-12-01"),
      thread("new", source, "2026-12-03"),
      thread("archived", source, "2026-12-04", true),
    ];
    const labels = new Map([[source, "Laptop"]]);
    expect(threadTranscriptImportCandidates(threads, labels, "").map((t) => t.id)).toEqual([
      "new",
      "old",
    ]);
    expect(threadTranscriptImportCandidates(threads, labels, " old ").map((t) => t.id)).toEqual([
      "old",
    ]);
    expect(threadTranscriptImportCandidates(threads, labels, "laptop")).toHaveLength(2);
  });
});
