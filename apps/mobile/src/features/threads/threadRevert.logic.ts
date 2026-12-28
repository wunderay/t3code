import type {
  ThreadStructure,
  ThreadStructureVisibleTurnItem,
} from "@t3tools/client-runtime/state/shell";
import type { ThreadHistoryGapSeam } from "@t3tools/client-runtime/state/thread-history-merge";
import { isRewindableCheckpoint } from "@t3tools/client-runtime/state/thread-revert";
import type { CommandId, MessageId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import type { OrchestrationV2Checkpoint } from "@t3tools/contracts/orchestrationV2";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";

import type { DraftComposerAttachment } from "../../lib/composerImages";
import type { ComposerDraftInsertion } from "../../state/use-composer-drafts";
import type {
  ThreadFeedEntry,
  ThreadFeedLatestRun,
  ThreadFeedMessage,
} from "@t3tools/client-runtime/work-log/thread-feed";

type FeedItem = {
  readonly visibility: ThreadFeedMessage["visibility"];
  readonly item: { readonly type: string; readonly ordinal: number };
};

type RevertFeedEntry =
  | {
      readonly type: "message";
      readonly message: Pick<ThreadFeedMessage, "id" | "role" | "runId" | "inputIntent"> & {
        readonly visibility: ThreadFeedMessage["visibility"];
        readonly projectedItem?: FeedItem;
      };
    }
  | {
      readonly type: "activity-group";
      readonly activities: ReadonlyArray<{
        readonly runId: RunId | null;
        readonly projectedItem: FeedItem;
      }>;
    }
  | { readonly type: Exclude<ThreadFeedEntry["type"], "message" | "activity-group"> };

/** The timeline's rows as feed entries, without building the feed the timeline renders. */
export function revertFeedEntries(
  rows: ReadonlyArray<ThreadStructureVisibleTurnItem>,
): ReadonlyArray<RevertFeedEntry> {
  return rows.flatMap((row): RevertFeedEntry[] => {
    const { item, visibility } = row;
    if (item.type !== "user_message" && item.type !== "assistant_message") {
      return [{ type: "activity-group", activities: [{ runId: item.runId, projectedItem: row }] }];
    }
    // A queued prompt is no part of the timeline yet.
    if (
      item.type === "user_message" &&
      item.inputIntent === "queued_turn" &&
      item.status === "pending"
    )
      return [];
    return [
      {
        type: "message",
        message: {
          id: item.messageId,
          role: item.type === "user_message" ? "user" : "assistant",
          runId: item.runId,
          ...(item.type === "user_message" ? { inputIntent: item.inputIntent } : {}),
          visibility,
          projectedItem: row,
        },
      },
    ];
  });
}

/** The run whose prompt cannot be reverted yet: it still runs or waits for its checkpoint. */
export function deriveUnsettledRunId(
  latestRun: Pick<ThreadFeedLatestRun, "runId" | "status" | "completedAt"> | null,
): RunId | null {
  if (latestRun === null) return null;
  const settled =
    latestRun.completedAt !== null &&
    latestRun.status !== "running" &&
    latestRun.status !== "starting" &&
    latestRun.status !== "waiting";
  return settled ? null : latestRun.runId;
}

/**
 * The turn count each user prompt reverts to: the checkpoint of the run before its own, or the
 * thread start for the first run. Mirrors web's `deriveRevertTurnCountByUserMessageId` over the
 * mobile feed, in feed order. Runs hidden in a history gap are unknown, so the first loaded run
 * after a gap has no target.
 */
export function deriveRevertTurnCountByUserMessageId(input: {
  readonly entries: ReadonlyArray<RevertFeedEntry>;
  readonly checkpoints: ReadonlyArray<
    Pick<OrchestrationV2Checkpoint, "runId" | "appRunOrdinal" | "status">
  >;
  readonly historyGaps: ReadonlyArray<ThreadHistoryGapSeam>;
  readonly threadStartCheckpointAvailable: boolean;
  readonly availableRevertTurnCounts: ReadonlySet<number>;
  readonly unsettledRunId: RunId | null;
}): ReadonlyMap<MessageId, number> {
  const turnCountByRunId = new Map<RunId, number>();
  for (const checkpoint of input.checkpoints) {
    if (
      checkpoint.runId !== null &&
      checkpoint.appRunOrdinal !== null &&
      isRewindableCheckpoint(checkpoint)
    ) {
      turnCountByRunId.set(checkpoint.runId, checkpoint.appRunOrdinal);
    }
  }
  const targetByRunId = new Map<RunId, number | undefined>();
  const byUserMessageId = new Map<MessageId, number>();
  let nextGap = 0;
  let previousRunId: RunId | null = null;
  const visit = (projectedItem: FeedItem | undefined, runId: RunId | null) => {
    const ordinal = projectedItem?.item.ordinal;
    if (ordinal !== undefined && ordinal >= (input.historyGaps[nextGap]?.ordinal ?? Infinity)) {
      while (ordinal >= (input.historyGaps[nextGap]?.ordinal ?? Infinity)) nextGap += 1;
      previousRunId = null;
      targetByRunId.clear();
    }
    if (runId === null || targetByRunId.has(runId)) return;
    targetByRunId.set(
      runId,
      previousRunId === null
        ? nextGap === 0 && input.threadStartCheckpointAvailable
          ? 0
          : undefined
        : turnCountByRunId.get(previousRunId),
    );
    previousRunId = runId;
  };
  for (const entry of input.entries) {
    if (entry.type === "activity-group") {
      for (const activity of entry.activities) {
        // Inherited history belongs to the source thread, not this thread's checkpoints.
        if (activity.projectedItem.visibility === "inherited") continue;
        visit(
          activity.projectedItem,
          activity.projectedItem.item.type === "notification" ? activity.runId : null,
        );
      }
      continue;
    }
    if (entry.type !== "message") continue;
    const { message } = entry;
    if (message.visibility === "inherited") continue;
    visit(message.projectedItem, message.runId);
    if (message.runId === null || message.runId === input.unsettledRunId) continue;
    if (message.role !== "user") continue;
    if (message.inputIntent !== "turn_start" && message.inputIntent !== "queued_turn") continue;
    const target = targetByRunId.get(message.runId);
    if (target !== undefined && input.availableRevertTurnCounts.has(target)) {
      byUserMessageId.set(message.id, target);
    }
  }
  return byUserMessageId;
}

type ContextRecord = OrchestrationMessageContext["records"][number];
type RevertedPrompt = {
  readonly text: string;
  readonly context: OrchestrationMessageContext | undefined;
};

/** The prompt without the chips and records of `drop`. */
export function revertedPrompt(
  message: Pick<ThreadFeedMessage, "text" | "context">,
  drop: (record: ContextRecord) => boolean,
): RevertedPrompt {
  const records = message.context?.records ?? [];
  const dropped = new Set(records.filter(drop).map((record) => record.contextId));
  let text = "";
  let cursor = 0;
  for (const reference of collectComposerContextReferences(message.text)) {
    if (!dropped.has(reference.contextId)) continue;
    text += message.text.slice(cursor, reference.start);
    cursor = reference.end;
    if (text.length === 0 || /\s$/.test(text)) {
      while (message.text[cursor] === " ") cursor += 1;
    }
  }
  text = (text + message.text.slice(cursor)).trim();
  const kept = records.filter((record) => !dropped.has(record.contextId));
  return {
    text,
    context: kept.length === 0 ? undefined : { version: 1, records: kept },
  };
}

/** A draft copy of a sent attachment. */
export type RestoredAttachment = Pick<
  DraftComposerAttachment,
  "id" | "name" | "mimeType" | "sizeBytes"
>;

/**
 * The prompt a revert puts back: chips of restored attachments point at their draft copies
 * (keyed by the sent attachment's id), as on web; chips of the others are dropped.
 */
export function restoredPrompt(
  message: Pick<ThreadFeedMessage, "text" | "context">,
  restored: ReadonlyMap<string, RestoredAttachment>,
): RevertedPrompt {
  const prompt = revertedPrompt(
    message,
    (record) =>
      record.kind === "personalization" ||
      ("attachmentId" in record && !restored.has(record.attachmentId)),
  );
  if (prompt.context === undefined) return prompt;
  const records = prompt.context.records.map((record): ContextRecord => {
    if (!("attachmentId" in record)) return record;
    const copy = restored.get(record.attachmentId);
    return copy === undefined
      ? record
      : {
          ...record,
          attachmentId: copy.id,
          name: copy.name,
          mimeType: copy.mimeType,
          sizeBytes: copy.sizeBytes,
        };
  });
  return { text: prompt.text, context: { version: 1, records } };
}

/** The draft writes a restored prompt needs: the composer draft store in the app. */
export interface RevertDraft<Attachment> {
  readonly text: () => string;
  readonly insertText: (text: string, at: ComposerDraftInsertion) => void;
  readonly insertContext: (
    content: {
      readonly text: string;
      readonly context: OrchestrationMessageContext;
      readonly attachments: ReadonlyArray<Attachment>;
    },
    at: ComposerDraftInsertion,
  ) => boolean;
  /** Returns how many it could not add. */
  readonly appendAttachments: (attachments: ReadonlyArray<Attachment>) => number;
}

/**
 * Appends the reverted prompt and its restored attachments after what the draft holds, so a
 * half-written message survives, as on web. Returns the names of attachments that did not land.
 */
export function restoreRevertedPrompt<Attachment extends RestoredAttachment>(
  draft: RevertDraft<Attachment>,
  message: Pick<ThreadFeedMessage, "text" | "context">,
  restored: ReadonlyMap<string, Attachment>,
): { readonly contextDropped: boolean; readonly lostAttachments: ReadonlyArray<string> } {
  const prompt = restoredPrompt(message, restored);
  const copies = [...restored.values()];
  const chippedIds = new Set(
    (prompt.context?.records ?? []).flatMap((record) =>
      "attachmentId" in record ? [record.attachmentId] : [],
    ),
  );
  const chipped = copies.filter((copy) => chippedIds.has(copy.id));
  const loose = copies.filter((copy) => !chippedIds.has(copy.id));
  const current = draft.text();
  const at = { text: current, start: current.length, end: current.length };
  const separated = (text: string) => (current.length > 0 ? `\n\n${text}` : text);
  let contextDropped = false;
  const lost: Attachment[] = [];
  if (prompt.context !== undefined) {
    const inserted = draft.insertContext(
      { text: separated(prompt.text), context: prompt.context, attachments: chipped },
      at,
    );
    if (!inserted) {
      contextDropped = true;
      lost.push(...chipped);
      draft.insertText(separated(revertedPrompt(message, () => true).text), at);
    }
  } else if (prompt.text.length > 0) {
    draft.insertText(separated(prompt.text), at);
  }
  if (loose.length > 0) {
    const rejected = draft.appendAttachments(loose);
    if (rejected > 0) lost.push(...loose.slice(loose.length - rejected));
  }
  return { contextDropped, lostAttachments: lost.map((copy) => copy.name) };
}

/** Whether the rewind the user confirmed is no longer the one the thread offers. */
export function revertConfirmationStale(
  confirmed: { readonly turnCount: number; readonly witnessRunId: RunId | null },
  current: { readonly turnCount: number | undefined; readonly witnessRunId: RunId | null },
): boolean {
  return (
    current.turnCount !== confirmed.turnCount || current.witnessRunId !== confirmed.witnessRunId
  );
}

export type ThreadRollbackOutcome =
  | { readonly failure: string }
  | { readonly unrestored: ReadonlyArray<string> };

/**
 * Edit from here once confirmed: holds the composer from the guard check until the outcome is
 * known, prepares the prompt's attachments before the thread changes, as web does, and
 * discards them when the rewind does not happen.
 */
export async function runThreadRevert<Prepared>(steps: {
  /** Null while the confirmed rewind still holds. */
  readonly staleReason: () => string | null;
  readonly setReverting: (reverting: boolean) => void;
  readonly prepare: () => Promise<Prepared>;
  /** Why the prepared attachments cannot go back with the prompt; the thread stays as it is. */
  readonly prepareFailure: (prepared: Prepared) => string | null;
  readonly rewind: () => Promise<ThreadRollbackOutcome>;
  readonly discard: (prepared: Prepared) => void;
}): Promise<
  { readonly stale: string } | (ThreadRollbackOutcome & { readonly prepared?: Prepared })
> {
  const stale = steps.staleReason();
  if (stale !== null) return { stale };
  steps.setReverting(true);
  try {
    const prepared = await steps.prepare();
    const failure = steps.prepareFailure(prepared);
    if (failure !== null) {
      steps.discard(prepared);
      return { failure };
    }
    // Downloads take time; the thread may have moved on meanwhile.
    const staleAfterPrepare = steps.staleReason();
    if (staleAfterPrepare !== null) {
      steps.discard(prepared);
      return { stale: staleAfterPrepare };
    }
    const outcome = await steps.rewind();
    if ("failure" in outcome) {
      steps.discard(prepared);
      return outcome;
    }
    return { ...outcome, prepared };
  } finally {
    steps.setReverting(false);
  }
}

/** Settled when the rewind failed, or once the newest run it discards reads rolled back. */
export function threadRollbackOutcome(
  projection: Pick<ThreadStructure, "thread" | "runs">,
  requestId: CommandId,
  witnessRunId: RunId,
): ThreadRollbackOutcome | null {
  const { rollbackFailure, rollbackUnrestored } = projection.thread;
  if (rollbackFailure?.requestId === requestId) return { failure: rollbackFailure.message };
  if (!projection.runs.some((run) => run.id === witnessRunId && run.status === "rolled_back")) {
    return null;
  }
  return {
    unrestored: rollbackUnrestored?.requestId === requestId ? rollbackUnrestored.repositories : [],
  };
}

/** A settled run the rewind discards; the server rolls back that whole suffix in one commit. */
export function rollbackWitnessRunId(
  runs: ThreadStructure["runs"],
  turnCount: number,
): RunId | null {
  return (
    runs.findLast(
      (run) =>
        run.ordinal > turnCount &&
        (run.status === "completed" ||
          run.status === "interrupted" ||
          run.status === "failed" ||
          run.status === "cancelled"),
    )?.id ?? null
  );
}
