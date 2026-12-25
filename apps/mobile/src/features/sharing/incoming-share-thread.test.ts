import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { DraftComposerAttachment } from "../../lib/composerImages";
import {
  mergeComposerDraftContentState,
  type ComposerDraft,
} from "../../state/use-composer-drafts";
import type { IncomingShareDestination, IncomingShareDraft } from "./incoming-share-model";
import {
  importIncomingShareIntoThread,
  shareThreadRows,
  type ShareThreadImportDeps,
} from "./incoming-share-thread";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");

function thread(
  environmentId: EnvironmentId,
  id: string,
  overrides: Partial<{
    readonly title: string;
    readonly updatedAt: string;
    readonly archivedAt: string | null;
    readonly subagent: boolean;
  }> = {},
) {
  return {
    environmentId,
    id: ThreadId.make(id),
    projectId: "project-1",
    title: overrides.title ?? id,
    updatedAt: overrides.updatedAt ?? "2026-12-01T00:00:00.000Z",
    archivedAt: overrides.archivedAt ?? null,
    delegatedFrom: null,
    handoff: null,
    lineage: {
      rootThreadId: ThreadId.make(id),
      parentThreadId: overrides.subagent ? ThreadId.make("parent") : null,
      relationshipToParent: overrides.subagent ? ("subagent" as const) : null,
    },
  };
}

const context = {
  projects: [
    { environmentId: envA, id: "project-1", title: "Web app" },
    { environmentId: envB, id: "project-1", title: "Server" },
  ],
  environments: [
    { environmentId: envA, environmentLabel: "Laptop", connectionState: "connected" },
    { environmentId: envB, environmentLabel: "Desktop", connectionState: "offline" },
  ],
  query: "",
  untitledTitle: "Untitled thread",
};

describe("shareThreadRows", () => {
  it("lists listed, unarchived threads newest first with project and machine", () => {
    const rows = shareThreadRows(
      [
        thread(envA, "old", { updatedAt: "2026-11-01T00:00:00.000Z" }),
        thread(envB, "new", { updatedAt: "2026-12-10T00:00:00.000Z", title: "  " }),
        thread(envA, "archived", { archivedAt: "2026-12-02T00:00:00.000Z" }),
        thread(envA, "child", { subagent: true }),
      ],
      context,
    );
    expect(rows).toEqual([
      {
        key: "env-b:new",
        environmentId: envB,
        threadId: ThreadId.make("new"),
        title: "Untitled thread",
        projectTitle: "Server",
        environmentLabel: "Desktop",
        connected: false,
      },
      {
        key: "env-a:old",
        environmentId: envA,
        threadId: ThreadId.make("old"),
        title: "old",
        projectTitle: "Web app",
        environmentLabel: "Laptop",
        connected: true,
      },
    ]);
  });

  it("leaves the machine out when every thread is on one", () => {
    const [row] = shareThreadRows([thread(envA, "only")], context);
    expect(row?.environmentLabel).toBeNull();
  });

  it("matches the query against title, project and machine", () => {
    const threads = [thread(envA, "Fix login"), thread(envB, "Add cache")];
    const titles = (query: string) =>
      shareThreadRows(threads, { ...context, query }).map((row) => row.title);
    expect(titles("login")).toEqual(["Fix login"]);
    expect(titles("server")).toEqual(["Add cache"]);
    expect(titles("laptop")).toEqual(["Fix login"]);
  });
});

const image: DraftComposerAttachment = {
  id: "share-1-image-0",
  type: "image",
  name: "screen.png",
  mimeType: "image/png",
  sizeBytes: 10,
  fileUri: "file:///shared/screen.png",
  previewUri: "file:///shared/screen.png",
};
const file: DraftComposerAttachment = {
  id: "share-1-file-1",
  type: "file",
  name: "log.txt",
  mimeType: "text/plain",
  sizeBytes: 10,
  fileUri: "file:///shared/log.txt",
};
const share: IncomingShareDraft = {
  schemaVersion: 1,
  id: "share-1",
  createdAt: "2026-12-18T00:00:00.000Z",
  text: "look at this",
  attachments: [image, file],
  warnings: ["'clip.mov' is empty or could not be read."],
};
const draftKey = "env-a:thread-1";

function harness(options: {
  readonly share?: IncomingShareDraft | null;
  readonly selection?: ReturnType<ShareThreadImportDeps["selectAttachments"]>;
  readonly failConsume?: boolean;
  readonly skipped?: number;
}) {
  let drafts: Record<string, ComposerDraft> = {
    [draftKey]: { text: "draft so far", attachments: [] },
  };
  const calls: string[] = [];
  const released: DraftComposerAttachment[] = [];
  let failConsume = options.failConsume ?? false;
  const deps: ShareThreadImportDeps = {
    getShare: () => (options.share === undefined ? share : options.share),
    release: async (shareId: string, destination: IncomingShareDestination) => {
      calls.push(`release ${shareId} ${destination.projectId}`);
    },
    selectAttachments: () =>
      options.selection ?? { status: "ready", attachments: [image, file], warnings: [] },
    mergeIntoDraft: async (key, content) => {
      calls.push(`merge ${key}`);
      drafts = mergeComposerDraftContentState(drafts, key, content);
      return { skippedAttachmentCount: options.skipped ?? 0 };
    },
    readDraft: (key) => drafts[key] ?? { text: "", attachments: [] },
    findDraftHoldingShare: async (shareId) =>
      Object.entries(drafts).find(([, draft]) => draft.importedShareIds?.includes(shareId))?.[0] ??
      null,
    consume: async (shareId) => {
      calls.push(`consume ${shareId}`);
      if (failConsume) throw new Error("disk full");
    },
    releaseUnusedAttachments: (attachments) => {
      released.push(...attachments);
    },
  };
  return {
    deps,
    calls,
    released,
    draft: () => drafts[draftKey],
    readDraft: (key: string) => deps.readDraft(key),
    recoverConsume: () => {
      failConsume = false;
    },
  };
}

const target = { shareId: "share-1", environmentId: "env-a", draftKey };

describe("importIncomingShareIntoThread", () => {
  it("adds the share to the thread's draft and consumes it", async () => {
    const run = harness({
      selection: {
        status: "ready",
        attachments: [image],
        warnings: ["'log.txt' was skipped because this server does not support files."],
      },
    });
    const result = await importIncomingShareIntoThread(run.deps, target);
    expect(result).toEqual({
      status: "imported",
      draftKey,
      warnings: [
        "'clip.mov' is empty or could not be read.",
        "'log.txt' was skipped because this server does not support files.",
      ],
    });
    expect(run.calls).toEqual([`merge ${draftKey}`, `merge ${draftKey}`, "consume share-1"]);
    expect(run.draft()?.text).toContain("draft so far");
    expect(run.draft()?.text).toContain("look at this");
    expect(run.draft()?.attachments.map((attachment) => attachment.id)).toEqual([image.id]);
    expect(run.draft()?.importedShareIds).toEqual(["share-1"]);
    expect(run.released).toEqual([file]);
  });

  it("warns about files the draft had no room for", async () => {
    const run = harness({ skipped: 1 });
    const result = await importIncomingShareIntoThread(run.deps, target);
    expect(result.status === "imported" && result.warnings.at(-1)).toMatch(
      /1 shared file was skipped/,
    );
  });

  it("waits for the machine before adding files it has not described", async () => {
    const run = harness({ selection: { status: "pending" } });
    expect(await importIncomingShareIntoThread(run.deps, target)).toEqual({
      status: "needsConnection",
    });
    expect(run.calls).toEqual([]);
  });

  it("reports a share that left the inbox", async () => {
    const run = harness({ share: null });
    expect(await importIncomingShareIntoThread(run.deps, target)).toEqual({
      status: "unavailable",
    });
    expect(run.calls).toEqual([]);
  });

  it("releases a project reservation before adding to the thread", async () => {
    const run = harness({
      share: { ...share, destination: { environmentId: "env-a", projectId: "project-9" } },
    });
    await importIncomingShareIntoThread(run.deps, target);
    expect(run.calls[0]).toBe("release share-1 project-9");
  });

  it("adds nothing twice when a failed consume is retried", async () => {
    const run = harness({ failConsume: true });
    await expect(importIncomingShareIntoThread(run.deps, target)).rejects.toThrow("disk full");
    const afterFirst = run.draft();
    run.recoverConsume();
    const result = await importIncomingShareIntoThread(run.deps, target);
    expect(result.status).toBe("imported");
    expect(run.draft()).toBe(afterFirst);
  });

  it("finishes in the first draft when a retry after a failed consume picks another thread", async () => {
    const run = harness({ failConsume: true });
    await expect(importIncomingShareIntoThread(run.deps, target)).rejects.toThrow("disk full");
    run.recoverConsume();
    const other = { ...target, environmentId: "env-b", draftKey: "env-b:thread-2" };
    const result = await importIncomingShareIntoThread(run.deps, other);
    expect(result).toMatchObject({ status: "imported", draftKey });
    expect(run.readDraft("env-b:thread-2").attachments).toEqual([]);
    expect(run.draft()?.attachments.map((attachment) => attachment.id)).toEqual([
      image.id,
      file.id,
    ]);
    expect(run.calls.at(-1)).toBe("consume share-1");
  });
});
