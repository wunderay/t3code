import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import type { DraftComposerAttachment } from "../../lib/composerImages";
import { IncomingShareInbox } from "../sharing/incoming-share-inbox";
import type { IncomingShareDraft } from "../sharing/incoming-share-model";
import {
  mergeComposerDraftContentState,
  undoComposerDraftMergeState,
  type ComposerDraft,
} from "../../state/use-composer-drafts";
import { importIncomingShareIntoThread } from "../sharing/incoming-share-thread";
import {
  makeIncomingShareImports,
  type ShareImportDeps,
  type ShareImportPhase,
  type ShareImportTarget,
} from "./incomingShareImport";

const destination = { environmentId: "env-1", projectId: "project-1" };

/** The draft store's own undo, applied to the test's draft map. */
function undoInto(
  drafts: Map<string, ComposerDraft>,
  draftKey: string,
  snapshot: ComposerDraft,
  merged: ComposerDraft,
): void {
  const next = undoComposerDraftMergeState(Object.fromEntries(drafts), draftKey, snapshot, merged);
  drafts.clear();
  for (const [key, draft] of Object.entries(next)) drafts.set(key, draft);
}

function mergeInto(
  drafts: Map<string, ComposerDraft>,
  draftKey: string,
  content: {
    readonly text: string;
    readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  },
): void {
  // Like the store, merging nothing leaves the draft as it is.
  if (content.text === "" && content.attachments.length === 0) return;
  const existing = drafts.get(draftKey) ?? { text: "", attachments: [] };
  drafts.set(draftKey, {
    text: `${existing.text}\n${content.text}`,
    attachments: [...existing.attachments, ...content.attachments],
  });
}

function fileAttachment(id: string): DraftComposerAttachment {
  return {
    id,
    type: "file",
    name: `${id}.txt`,
    mimeType: "text/plain",
    sizeBytes: 4,
    fileUri: `file:///${id}.txt`,
  };
}

function share(attachments: ReadonlyArray<DraftComposerAttachment> = []): IncomingShareDraft {
  return {
    schemaVersion: 1,
    id: "share-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    text: "shared text",
    attachments,
    warnings: [],
  };
}

function importTarget(overrides: Partial<ShareImportTarget> = {}): ShareImportTarget {
  return {
    flowKey: "flow-a",
    routeKey: "route-a",
    draftKey: "draft-a",
    destination,
    shareId: "share-1",
    ...overrides,
  };
}

function setup(overrides: Partial<ShareImportDeps> = {}) {
  const drafts = new Map<string, ComposerDraft>([["draft-a", { text: "mine", attachments: [] }]]);
  const inbox = new Map<string, IncomingShareDraft>([["share-1", share()]]);
  const calls: Array<string> = [];
  const registry = overrides.registry ?? AtomRegistry.make();
  const deps: ShareImportDeps = {
    registry,
    getShare: (shareId) => inbox.get(shareId) ?? null,
    reserve: vi.fn(async () => {
      calls.push("reserve");
    }),
    release: vi.fn(async () => {
      calls.push("release");
    }),
    consume: vi.fn(async () => {
      calls.push("consume");
    }),
    readDraft: (draftKey) => drafts.get(draftKey) ?? { text: "", attachments: [] },
    findDraftHoldingShare: async (shareId) =>
      [...drafts].find(([, draft]) => draft.importedShareIds?.includes(shareId))?.[0] ?? null,
    undoMerge: vi.fn(async (draftKey, snapshot, merged) => {
      calls.push("undo");
      undoInto(drafts, draftKey, snapshot, merged);
    }),
    mergeIntoDraft: vi.fn(async (draftKey, content) => {
      calls.push("merge");
      mergeInto(drafts, draftKey, content);
      return { skippedAttachmentCount: 0 };
    }),
    selectAttachments: (incoming) => ({
      status: "ready",
      attachments: incoming.attachments,
      warnings: [],
    }),
    releaseUnusedAttachments: vi.fn(),
    onWarnings: vi.fn(),
    onImportFailure: vi.fn(),
    onCancelFailure: vi.fn(),
    leave: vi.fn(),
    onHeldElsewhere: vi.fn(),
    ...overrides,
  };
  const imports = makeIncomingShareImports(deps);
  const watch = (target: ShareImportTarget) => {
    const atom = imports.phaseAtom(target);
    const unmount = registry.mount(atom);
    registry.get(atom);
    return { phase: (): ShareImportPhase => registry.get(atom), unmount };
  };
  return { imports, deps, drafts, inbox, calls, watch, registry };
}

/** A draft store whose saves can fail after the merge already shows, like the real one. */
function savingStore(drafts: () => Map<string, ComposerDraft>, calls: Array<string>) {
  let failingSaves = 0;
  return {
    failNextSaves: (count: number) => {
      failingSaves = count;
    },
    mergeIntoDraft: async (
      draftKey: string,
      content: Parameters<ShareImportDeps["mergeIntoDraft"]>[1],
    ) => {
      calls.push(`merge ${draftKey}`);
      const next = mergeComposerDraftContentState(Object.fromEntries(drafts()), draftKey, content);
      for (const [key, draft] of Object.entries(next)) drafts().set(key, draft);
      if (failingSaves > 0) {
        failingSaves -= 1;
        throw new Error("save failed");
      }
      return { skippedAttachmentCount: 0 };
    },
  };
}

describe("a share whose first draft save failed", () => {
  const threadA = { shareId: "share-1", environmentId: "env-1", draftKey: "env-1:thread-a" };

  function failedThreadImport() {
    const calls: Array<string> = [];
    let drafts = new Map<string, ComposerDraft>();
    const store = savingStore(() => drafts, calls);
    const context = setup({
      mergeIntoDraft: store.mergeIntoDraft,
      consume: async (shareId) => {
        calls.push("consume");
        context.inbox.delete(shareId);
      },
    });
    drafts = context.drafts;
    return { ...context, calls, store };
  }

  it("keeps the inbox entry when New task finds it until the holder really saves", async () => {
    const attachment = fileAttachment("log");
    const run = failedThreadImport();
    run.inbox.set("share-1", share([attachment]));
    run.store.failNextSaves(1);
    await expect(importIncomingShareIntoThread(run.deps, threadA)).rejects.toThrow("save failed");

    run.store.failNextSaves(1);
    const target = importTarget();
    const watched = run.watch(target);
    await run.imports.settled(target);
    expect(watched.phase()).toBe("failed");
    expect(run.inbox.has("share-1")).toBe(true);

    run.imports.retry(target);
    await run.imports.settled(target);
    expect(watched.phase()).toBe("done");
    expect(run.inbox.has("share-1")).toBe(false);
    expect(run.drafts.get("draft-a")).toEqual({ text: "mine", attachments: [] });
    expect(run.drafts.get(threadA.draftKey)?.attachments).toEqual([attachment]);
  });

  it("keeps the inbox entry when another thread is chosen until the holder really saves", async () => {
    const run = failedThreadImport();
    run.store.failNextSaves(1);
    await expect(importIncomingShareIntoThread(run.deps, threadA)).rejects.toThrow("save failed");

    const threadB = { ...threadA, draftKey: "env-1:thread-b" };
    run.store.failNextSaves(1);
    await expect(importIncomingShareIntoThread(run.deps, threadB)).rejects.toThrow("save failed");
    expect(run.inbox.has("share-1")).toBe(true);

    const result = await importIncomingShareIntoThread(run.deps, threadB);
    expect(result).toMatchObject({ status: "imported", draftKey: threadA.draftKey });
    expect(run.inbox.has("share-1")).toBe(false);
    expect(run.drafts.has(threadB.draftKey)).toBe(false);
  });
});

describe("incoming share imports", () => {
  it("finishes a share a thread already holds instead of copying it into the new task", async () => {
    const attachment = fileAttachment("log");
    const { deps, calls, drafts, inbox, imports, watch } = setup();
    inbox.set("share-1", share([attachment]));
    const threadKey = "env-1:thread-a";
    const threadImport = importIncomingShareIntoThread(
      {
        ...deps,
        mergeIntoDraft: async (draftKey, content) => {
          const next = mergeComposerDraftContentState(
            Object.fromEntries(drafts),
            draftKey,
            content,
          );
          for (const [key, draft] of Object.entries(next)) drafts.set(key, draft);
          return { skippedAttachmentCount: 0 };
        },
        consume: async () => {
          throw new Error("disk full");
        },
      },
      { shareId: "share-1", environmentId: "env-1", draftKey: threadKey },
    );
    await expect(threadImport).rejects.toThrow("disk full");

    const target = importTarget();
    const watched = watch(target);
    await imports.settled(target);

    expect(watched.phase()).toBe("done");
    expect(calls).toEqual(["merge", "consume"]);
    expect(drafts.get("draft-a")).toEqual({ text: "mine", attachments: [] });
    expect(drafts.get(threadKey)?.attachments).toEqual([attachment]);
    expect(deps.onHeldElsewhere).toHaveBeenCalledWith(target, threadKey);
  });

  it("reserves, attaches and consumes once, releasing files the draft did not keep", async () => {
    const kept = fileAttachment("kept");
    const skipped = fileAttachment("skipped");
    const { deps, calls, drafts, inbox, imports, watch } = setup({
      selectAttachments: () => ({ status: "ready", attachments: [kept], warnings: ["too big"] }),
    });
    inbox.set("share-1", share([kept, skipped]));
    const target = importTarget();
    const watched = watch(target);

    expect(watched.phase()).toBe("reserving");
    await imports.settled(target);
    expect(watched.phase()).toBe("done");

    expect(calls).toEqual(["reserve", "merge", "merge", "consume"]);
    expect(drafts.get("draft-a")?.attachments).toEqual([kept]);
    expect(deps.releaseUnusedAttachments).toHaveBeenCalledWith([skipped]);
    expect(deps.onWarnings).toHaveBeenCalledWith(["too big"]);
  });

  it("runs once when its atom node is removed and rebuilt", async () => {
    const { imports, deps } = setup();
    const tasks: Array<() => void> = [];
    const registry = AtomRegistry.make({
      scheduleTask: (task) => {
        tasks.push(task);
        return () => undefined;
      },
    });
    const atom = imports.phaseAtom(importTarget());

    registry.get(atom);
    tasks.splice(0).forEach((task) => task());
    expect(registry.getNodes().size).toBe(0);
    const unmount = registry.mount(atom);
    await imports.settled(importTarget());
    expect(registry.get(atom)).toBe("done");
    unmount();

    expect(deps.reserve).toHaveBeenCalledTimes(1);
    expect(deps.consume).toHaveBeenCalledTimes(1);
  });

  it("cancel after a failed consume restores the draft, releases the reservation and leaves", async () => {
    const { deps, calls, drafts, watch, imports } = setup({
      consume: vi.fn(async () => {
        throw new Error("disk full");
      }),
    });
    const target = importTarget();
    const watched = watch(target);
    await imports.settled(target);
    expect(watched.phase()).toBe("failed");
    expect(deps.onImportFailure).toHaveBeenCalledWith(target, new Error("disk full"));

    await imports.cancel(target);

    expect(watched.phase()).toBe("cancelled");
    expect(calls).toEqual(["reserve", "merge", "merge", "undo", "release"]);
    expect(drafts.get("draft-a")).toEqual({ text: "mine", attachments: [] });
    // Unconsumed: the inbox still owns the files.
    expect(deps.releaseUnusedAttachments).not.toHaveBeenCalled();
    expect(deps.leave).toHaveBeenCalledWith(target);
  });

  it("cancel frees a share that an interrupted import reserved for another project", async () => {
    let stored: ReadonlyArray<IncomingShareDraft> = [
      { ...share(), destination: { environmentId: "env-1", projectId: "project-2" } },
    ];
    const inbox = new IncomingShareInbox({
      loadDrafts: async () => stored,
      writeDraft: async (draft) => {
        stored = [draft];
      },
      removeDraft: async () => {
        stored = [];
      },
      getPayloads: () => [],
      clearPayloads: () => undefined,
      buildDraft: () => Promise.reject(new Error("no native payloads")),
      idForPayloads: async () => "unused",
      now: () => "2026-01-01T00:00:00.000Z",
    });
    const { imports, watch } = setup({
      getShare: () => stored[0] ?? null,
      reserve: async (shareId, target) => void (await inbox.reserve(shareId, target)),
      release: async (shareId, target) => void (await inbox.releaseReservation(shareId, target)),
      consume: async (shareId) => void (await inbox.consume(shareId)),
    });
    const target = importTarget();
    const watched = watch(target);
    await imports.settled(target);
    expect(watched.phase()).toBe("failed");

    await imports.cancel(target);

    expect(watched.phase()).toBe("cancelled");
    expect(stored).toEqual([share()]);
  });

  it("stops before consuming once its route leaves the stack", async () => {
    const mergeStarted = Promise.withResolvers<void>();
    const merged = Promise.withResolvers<{ readonly skippedAttachmentCount: number }>();
    const { deps, imports, watch } = setup({
      mergeIntoDraft: () => {
        mergeStarted.resolve();
        return merged.promise;
      },
    });
    const watched = watch(importTarget());
    await mergeStarted.promise;
    expect(watched.phase()).toBe("attaching");

    const pruned = imports.prune(new Set(["flow-b"]));
    merged.resolve({ skippedAttachmentCount: 0 });
    await pruned;

    expect(deps.consume).not.toHaveBeenCalled();
    expect(deps.onImportFailure).not.toHaveBeenCalled();
    watched.unmount();
  });
});
