import { CommandId, MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  deriveRevertTurnCountByUserMessageId,
  deriveUnsettledRunId,
  restoredPrompt,
  restoreRevertedPrompt,
  revertConfirmationStale,
  revertedPrompt,
  rollbackWitnessRunId,
  runThreadRevert,
  threadRollbackOutcome,
  type RevertDraft,
} from "./threadRevert.logic";

// Each run's prompt sits at ordinal run * 10, its reply just after it.
const item = (ordinal: number, visibility: "local" | "inherited", type = "user_message") => ({
  visibility,
  item: { type, ordinal },
});
const user = (run: number, visibility: "local" | "inherited" = "local") => ({
  type: "message" as const,
  message: {
    id: MessageId.make(`user-${run}`),
    role: "user" as const,
    runId: RunId.make(`run-${run}`),
    inputIntent: "turn_start" as const,
    visibility,
    projectedItem: item(run * 10, visibility),
  },
});
const reply = (run: number) => ({
  type: "message" as const,
  message: {
    id: MessageId.make(`reply-${run}`),
    role: "assistant" as const,
    runId: RunId.make(`run-${run}`),
    visibility: "local" as const,
    projectedItem: item(run * 10 + 1, "local", "assistant_message"),
  },
});
const notification = (run: number) => ({
  type: "activity-group" as const,
  activities: [
    { runId: RunId.make(`run-${run}`), projectedItem: item(run * 10 + 2, "local", "notification") },
  ],
});
const checkpoint = (run: number, status: "ready" | "stale" = "ready") => ({
  runId: RunId.make(`run-${run}`),
  appRunOrdinal: run,
  status,
});

function targets(input: Partial<Parameters<typeof deriveRevertTurnCountByUserMessageId>[0]>) {
  return Object.fromEntries(
    deriveRevertTurnCountByUserMessageId({
      entries: [user(1), reply(1), user(2), reply(2), user(3), reply(3)],
      checkpoints: [1, 2, 3, 4, 5].map((run) => checkpoint(run)),
      historyGaps: [],
      threadStartCheckpointAvailable: true,
      availableRevertTurnCounts: new Set([0, 1, 2, 3, 4, 5]),
      unsettledRunId: null,
      ...input,
    }),
  );
}

describe("deriveRevertTurnCountByUserMessageId", () => {
  it("reverts each prompt to the checkpoint of the run before it", () => {
    expect(targets({})).toEqual({ "user-1": 0, "user-2": 1, "user-3": 2 });
  });

  it("offers the first prompt only when the thread start is loaded", () => {
    expect(targets({ threadStartCheckpointAvailable: false })).toEqual({
      "user-2": 1,
      "user-3": 2,
    });
  });

  it("skips targets the provider cannot roll back to and stale checkpoints", () => {
    expect(targets({ availableRevertTurnCounts: new Set([0, 2]) })).toEqual({
      "user-1": 0,
      "user-3": 2,
    });
    expect(targets({ checkpoints: [checkpoint(1, "stale"), checkpoint(2)] })).toEqual({
      "user-1": 0,
      "user-3": 2,
    });
  });

  it("leaves inherited history, steering messages and the unsettled run uneditable", () => {
    expect(
      targets({
        entries: [
          user(1, "inherited"),
          user(2),
          {
            type: "message",
            message: { ...user(2).message, id: MessageId.make("steer-2"), inputIntent: "steer" },
          },
          user(3),
        ],
        unsettledRunId: RunId.make("run-3"),
      }),
    ).toEqual({ "user-2": 0 });
  });

  it("never reaches back across runs a history gap hides", () => {
    // Runs 3 and 4 loaded around a far-back match; the gap before run 8 hides runs 5 to 7.
    expect(
      targets({
        entries: [user(3), reply(3), user(4), reply(4), user(8), reply(8), user(9)],
        checkpoints: [3, 4, 8].map((run) => checkpoint(run)),
        historyGaps: [{ seamItemId: "user-8", ordinal: 80 }],
        threadStartCheckpointAvailable: false,
        availableRevertTurnCounts: new Set([0, 3, 4, 8]),
      }),
    ).toEqual({ "user-4": 3, "user-9": 8 });
  });

  it("orders runs by their notifications as well as their messages", () => {
    expect(targets({ entries: [user(1), reply(1), notification(2), user(3)] })).toEqual({
      "user-1": 0,
      "user-3": 2,
    });
  });
});

const image = {
  version: 1 as const,
  contextId: "image-1",
  kind: "image" as const,
  label: "shot.png",
  attachmentId: "attachment-1",
  name: "shot.png",
  mimeType: "image/png",
  sizeBytes: 1,
};
const thread = {
  version: 1 as const,
  contextId: "thread-1",
  kind: "thread" as const,
  label: "Other",
};
const sent = {
  text: "See ![shot.png](t3-context://v1/image/image-1) and [Other](t3-context://v1/thread/thread-1) now",
  context: { version: 1 as const, records: [image, thread] as never },
};
const copy = { id: "draft-1", name: "shot.png", mimeType: "image/png", sizeBytes: 2 };

describe("revertedPrompt", () => {
  it("drops the chips and records it is told to", () => {
    const prompt = revertedPrompt(sent, (record) => "attachmentId" in record);
    expect(prompt.text).toBe("See and [Other](t3-context://v1/thread/thread-1) now");
    expect(prompt.context?.records.map((record) => record.contextId)).toEqual(["thread-1"]);
  });

  it("drops every chip for the no-room fallback", () => {
    expect(revertedPrompt(sent, () => true)).toEqual({ text: "See and now", context: undefined });
  });
});

describe("restoredPrompt", () => {
  it("keeps the previous profile out of the reopened draft", () => {
    const profile = { kind: "personalization", contextId: "personalization_1" };
    const prompt = restoredPrompt(
      {
        text: sent.text + "\n\n[Profile](t3-context://v1/personalization/personalization_1)",
        context: { version: 1, records: [image, thread, profile] as never },
      },
      new Map([["attachment-1", copy]]),
    );
    expect(prompt).toEqual(restoredPrompt(sent, new Map([["attachment-1", copy]])));
  });

  it("points a restored attachment chip at its draft copy and drops one not restored", () => {
    const prompt = restoredPrompt(sent, new Map([["attachment-1", copy]]));
    expect(prompt.text).toBe(sent.text);
    expect(prompt.context?.records[0]).toMatchObject({
      contextId: "image-1",
      attachmentId: "draft-1",
      sizeBytes: 2,
    });
    expect(restoredPrompt(sent, new Map()).text).toBe(
      "See and [Other](t3-context://v1/thread/thread-1) now",
    );
  });
});

describe("restoreRevertedPrompt", () => {
  function fakeDraft(text: string, options: { contextFits?: boolean; rejects?: number } = {}) {
    const calls: Array<{
      readonly kind: string;
      readonly text?: string;
      readonly at?: unknown;
      readonly ids?: string[];
    }> = [];
    const draft: RevertDraft<typeof copy> = {
      text: () => text,
      insertText: (value, at) => calls.push({ kind: "text", text: value, at }),
      insertContext: (content, at) => {
        calls.push({
          kind: "context",
          text: content.text,
          at,
          ids: content.attachments.map((a) => a.id),
        });
        return options.contextFits ?? true;
      },
      appendAttachments: (attachments) => {
        calls.push({ kind: "attachments", ids: attachments.map((a) => a.id) });
        return options.rejects ?? 0;
      },
    };
    return { draft, calls };
  }

  it("appends after a half-written draft instead of replacing it", () => {
    const { draft, calls } = fakeDraft("Half written");
    const result = restoreRevertedPrompt(draft, sent, new Map([["attachment-1", copy]]));
    expect(calls).toEqual([
      {
        kind: "context",
        text: `\n\n${sent.text}`,
        at: { text: "Half written", start: 12, end: 12 },
        ids: ["draft-1"],
      },
    ]);
    expect(result).toEqual({ contextDropped: false, lostAttachments: [] });
  });

  it("falls back to plain text and reports the attachments when the context has no room", () => {
    const { draft, calls } = fakeDraft("", { contextFits: false });
    const result = restoreRevertedPrompt(draft, sent, new Map([["attachment-1", copy]]));
    expect(calls.at(-1)).toMatchObject({ kind: "text", text: "See and now" });
    expect(result).toEqual({ contextDropped: true, lostAttachments: ["shot.png"] });
  });

  it("adds attachments without a chip to the draft and names those it refused", () => {
    const { draft, calls } = fakeDraft("", { rejects: 1 });
    const result = restoreRevertedPrompt(
      draft,
      { text: "Look", context: undefined },
      new Map([["attachment-1", copy]]),
    );
    expect(calls).toEqual([
      { kind: "text", text: "Look", at: { text: "", start: 0, end: 0 } },
      { kind: "attachments", ids: ["draft-1"] },
    ]);
    expect(result.lostAttachments).toEqual(["shot.png"]);
  });
});

describe("revertConfirmationStale", () => {
  const confirmed = { turnCount: 2, witnessRunId: RunId.make("run-3") };
  it("holds only while the thread offers the same rewind", () => {
    expect(revertConfirmationStale(confirmed, { ...confirmed })).toBe(false);
    expect(revertConfirmationStale(confirmed, { ...confirmed, turnCount: undefined })).toBe(true);
    expect(revertConfirmationStale(confirmed, { ...confirmed, turnCount: 1 })).toBe(true);
    expect(
      revertConfirmationStale(confirmed, { ...confirmed, witnessRunId: RunId.make("run-4") }),
    ).toBe(true);
  });
});

describe("runThreadRevert", () => {
  function steps(input: {
    stale?: Array<string | null>;
    outcome?: { failure: string } | { unrestored: string[] };
    prepareFailure?: string;
  }) {
    const log: string[] = [];
    const stale = [...(input.stale ?? [])];
    return {
      log,
      steps: {
        staleReason: () => stale.shift() ?? null,
        setReverting: (value: boolean) => log.push(`reverting:${value}`),
        prepare: async () => {
          log.push("prepare");
          return "files";
        },
        rewind: async () => {
          log.push("rewind");
          return input.outcome ?? { unrestored: [] };
        },
        prepareFailure: () => input.prepareFailure ?? null,
        discard: (prepared: string) => log.push(`discard:${prepared}`),
      },
    };
  }

  it("locks the composer from before the downloads until the rewind settles", async () => {
    const { log, steps: run } = steps({});
    expect(await runThreadRevert(run)).toEqual({ unrestored: [], prepared: "files" });
    expect(log).toEqual(["reverting:true", "prepare", "rewind", "reverting:false"]);
  });

  it("unlocks and discards the downloads when the rewind fails", async () => {
    const { log, steps: run } = steps({ outcome: { failure: "No" } });
    expect(await runThreadRevert(run)).toEqual({ failure: "No" });
    expect(log).toEqual([
      "reverting:true",
      "prepare",
      "rewind",
      "discard:files",
      "reverting:false",
    ]);
  });

  it("leaves the thread as it is when an attachment could not be downloaded", async () => {
    const { log, steps: run } = steps({ prepareFailure: "lost.png" });
    expect(await runThreadRevert(run)).toEqual({ failure: "lost.png" });
    expect(log).toEqual(["reverting:true", "prepare", "discard:files", "reverting:false"]);
  });

  it("aborts a confirmation the thread outgrew, before or after the downloads", async () => {
    const before = steps({ stale: ["changed"] });
    expect(await runThreadRevert(before.steps)).toEqual({ stale: "changed" });
    expect(before.log).toEqual([]);
    const after = steps({ stale: [null, "changed"] });
    expect(await runThreadRevert(after.steps)).toEqual({ stale: "changed" });
    expect(after.log).toEqual(["reverting:true", "prepare", "discard:files", "reverting:false"]);
  });
});

describe("rollbackWitnessRunId", () => {
  const run = (ordinal: number, status: string) => ({
    id: RunId.make(`run-${ordinal}`),
    ordinal,
    status,
  });
  it("picks the newest settled run after the target, never the target run itself", () => {
    const runs = [
      run(1, "completed"),
      run(2, "completed"),
      run(3, "failed"),
      run(4, "rolled_back"),
    ] as never;
    expect(rollbackWitnessRunId(runs, 2)).toBe("run-3");
    expect(rollbackWitnessRunId(runs, 3)).toBe(null);
  });
});

describe("deriveUnsettledRunId", () => {
  const runId = RunId.make("run-1");
  it("holds back the latest run until it settles with a completion time", () => {
    expect(deriveUnsettledRunId(null)).toBe(null);
    expect(
      deriveUnsettledRunId({ runId, status: "completed", completedAt: "2026-12-01" } as never),
    ).toBe(null);
    expect(deriveUnsettledRunId({ runId, status: "completed", completedAt: null } as never)).toBe(
      runId,
    );
    expect(
      deriveUnsettledRunId({ runId, status: "waiting", completedAt: "2026-12-01" } as never),
    ).toBe(runId);
  });
});

describe("threadRollbackOutcome", () => {
  const requestId = CommandId.make("revert-1");
  const witness = RunId.make("run-3");
  const projection = (input: {
    readonly status: "completed" | "rolled_back";
    readonly failure?: string;
    readonly unrestoredBy?: string;
  }) =>
    ({
      thread: {
        rollbackFailure: input.failure === undefined ? null : { requestId, message: input.failure },
        rollbackUnrestored:
          input.unrestoredBy === undefined
            ? null
            : { requestId: CommandId.make(input.unrestoredBy), repositories: ["api"] },
      },
      runs: [{ id: witness, status: input.status }],
    }) as never;

  it("waits for the discarded run, then reports only its own rewind's unrestored repositories", () => {
    expect(threadRollbackOutcome(projection({ status: "completed" }), requestId, witness)).toBe(
      null,
    );
    expect(
      threadRollbackOutcome(
        projection({ status: "rolled_back", unrestoredBy: "revert-1" }),
        requestId,
        witness,
      ),
    ).toEqual({ unrestored: ["api"] });
    expect(
      threadRollbackOutcome(
        projection({ status: "rolled_back", unrestoredBy: "revert-0" }),
        requestId,
        witness,
      ),
    ).toEqual({ unrestored: [] });
    expect(
      threadRollbackOutcome(projection({ status: "completed", failure: "No" }), requestId, witness),
    ).toEqual({ failure: "No" });
  });
});
