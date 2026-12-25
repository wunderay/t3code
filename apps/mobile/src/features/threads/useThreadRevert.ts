import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import { clampFileAttachmentUploadBytes } from "@t3tools/client-runtime/state/attachments";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ThreadHistoryGapSeam } from "@t3tools/client-runtime/state/thread-history-merge";
import { rewindFileRestore } from "@t3tools/client-runtime/state/thread-repositories";
import {
  deriveAvailableRevertTurnCounts,
  findRevertCheckpoint,
} from "@t3tools/client-runtime/state/thread-revert";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  CommandId,
  type EnvironmentId,
  type MessageId,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ChatFileAttachment, type ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Haptics from "expo-haptics";
import { getMessages, msg, part, plural, useGT, useMessages } from "gt-react-native";
import { useEffectEvent, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import {
  downloadAttachmentForPreview,
  type AttachmentPreviewFile,
} from "../../lib/attachmentDownload";
import {
  createComposerFileAttachment,
  createComposerImageAttachment,
  removePersistedComposerAttachmentFile,
  type DraftComposerAttachment,
} from "../../lib/composerImages";
import { uuidv4 } from "../../lib/uuid";
import type {
  ThreadFeedLatestRun,
  ThreadFeedMessage,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { appAtomRegistry } from "../../state/atom-registry";
import { assetEnvironment } from "../../state/assets";
import { startComposerDraftOperation } from "../../state/composerDraftOperations";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import {
  appendComposerDraftAttachments,
  getComposerDraftSnapshot,
  insertComposerDraftContext,
  insertComposerDraftText,
} from "../../state/use-composer-drafts";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import {
  deriveRevertTurnCountByUserMessageId,
  deriveUnsettledRunId,
  restoreRevertedPrompt,
  revertFeedEntries,
  revertConfirmationStale,
  rollbackWitnessRunId,
  runThreadRevert,
  threadRollbackOutcome,
  type ThreadRollbackOutcome,
} from "./threadRevert.logic";

const isFileAttachment = Schema.is(ChatFileAttachment);
const NO_TARGETS: ReadonlyMap<MessageId, number> = new Map();
// Web's wait for the same rewind.
const ROLLBACK_TIMEOUT_MS = 120_000;

export interface ThreadRevert {
  readonly turnCountByMessageId: ReadonlyMap<MessageId, number>;
  readonly onRevert: (message: ThreadFeedMessage, turnCount: number) => void;
  /** From a confirmed revert until its outcome; the composer holds still meanwhile, as on web. */
  readonly reverting: boolean;
}

interface PreparedAttachments {
  /** Draft copies keyed by the sent attachment's id. */
  readonly restored: ReadonlyMap<string, DraftComposerAttachment>;
  readonly failed: ReadonlyArray<string>;
  readonly signal: AbortSignal;
  readonly finish: () => void;
}

function waitForRollback(ref: ScopedThreadRef, requestId: CommandId, witnessRunId: RunId) {
  const atom = environmentThreadDetails.quietThreadAtom(ref);
  return new Promise<ThreadRollbackOutcome>((resolve) => {
    let settled = false;
    let unsubscribe = () => {};
    const finish = (outcome: ThreadRollbackOutcome) => {
      if (settled) return;
      settled = true;
      globalThis.clearTimeout(timeout);
      unsubscribe();
      resolve(outcome);
    };
    const inspect = () => {
      const structure = appAtomRegistry.get(atom)?.projection;
      const outcome = structure ? threadRollbackOutcome(structure, requestId, witnessRunId) : null;
      if (outcome !== null) finish(outcome);
    };
    const timeout = globalThis.setTimeout(
      () =>
        void getMessages().then((m) =>
          finish({ failure: m(msg("Timed out waiting for the thread to rewind.")) }),
        ),
      ROLLBACK_TIMEOUT_MS,
    );
    unsubscribe = appAtomRegistry.subscribe(atom, inspect);
    inspect();
  });
}

/** Copies a downloaded attachment into the composer's own files, then drops the download. */
async function draftCopyOf(
  attachment: ChatAttachment,
  downloaded: AttachmentPreviewFile,
  maxFileAttachmentBytes: number | undefined,
): Promise<DraftComposerAttachment> {
  try {
    if (attachment.type === "image") {
      return await createComposerImageAttachment({
        uri: downloaded.uri,
        name: attachment.name,
        mimeType: attachment.mimeType,
      });
    }
    if (maxFileAttachmentBytes === undefined) throw new Error("files not accepted");
    const copy = await createComposerFileAttachment({
      uri: downloaded.uri,
      name: attachment.name,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
      maxBytes: clampFileAttachmentUploadBytes(maxFileAttachmentBytes),
    });
    return isFileAttachment(attachment) && attachment.source !== undefined
      ? { ...copy, source: attachment.source }
      : copy;
  } finally {
    downloaded.dispose();
  }
}

function discardAttachments(attachments: Iterable<DraftComposerAttachment>) {
  for (const attachment of attachments) {
    if (attachment.fileUri !== undefined) {
      void removePersistedComposerAttachmentFile(attachment.fileUri);
    }
  }
}

/** Edit from here: rewinds the thread to before a prompt, after web's confirmation. */
export function useThreadRevert(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly detailRef: ScopedThreadRef | null;
  readonly hasMoreHistory: boolean;
  readonly historyGaps: ReadonlyArray<ThreadHistoryGapSeam>;
  readonly latestRun: ThreadFeedLatestRun | null;
  /** False while a turn runs or sends, offline, read-only, or the provider cannot roll back. */
  readonly enabled: boolean;
  readonly composerDraftKey: string | null;
  /** The environment's file upload limit; undefined when it takes no files. */
  readonly maxFileAttachmentBytes: number | undefined;
}): ThreadRevert {
  const gt = useGT();
  const messages = useMessages();
  const canOperate = useEnvironmentScope(input.environmentId, AuthOrchestrationOperateScope);
  const structure =
    useQuietThreadStructure(input.enabled && canOperate ? input.detailRef : null)?.projection ??
    null;
  const connection = usePreparedConnection(input.environmentId);
  const httpBaseUrl = Option.isSome(connection) ? connection.value.httpBaseUrl : null;
  const revertCheckpoint = useAtomCommand(threadEnvironment.revertCheckpoint, {
    reportFailure: false,
  });
  const readTaskFolder = useAtomQueryRunner(filesystemEnvironment.taskFolder, {
    reportFailure: false,
  });
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    refresh: true,
    reportFailure: false,
  });
  const [reverting, setReverting] = useState(false);

  const availableTargets =
    structure === null
      ? NO_TARGETS
      : deriveRevertTurnCountByUserMessageId({
          entries: revertFeedEntries(structure.visibleTurnItems),
          checkpoints: structure.checkpoints,
          historyGaps: input.historyGaps,
          // A paged history window cannot identify the first loaded run as the thread start.
          threadStartCheckpointAvailable:
            !input.hasMoreHistory && findRevertCheckpoint(structure, 0) !== undefined,
          availableRevertTurnCounts: new Set(deriveAvailableRevertTurnCounts(structure).values()),
          unsettledRunId: deriveUnsettledRunId(input.latestRun),
        });
  // The confirmation dialog captured the screen as it was; a revert reads it as it is now.
  const readCurrent = useEffectEvent((messageId: MessageId) => {
    const turnCount = availableTargets.get(messageId);
    return {
      turnCount,
      witnessRunId:
        structure === null || turnCount === undefined
          ? null
          : rollbackWitnessRunId(structure.runs, turnCount),
      structure,
      detailRef: input.detailRef,
      draftKey: input.composerDraftKey,
      httpBaseUrl,
      maxFileAttachmentBytes: input.maxFileAttachmentBytes,
    };
  });

  const copyAttachment = async (
    attachment: ChatAttachment,
    signal: AbortSignal,
    current: ReturnType<typeof readCurrent>,
  ): Promise<DraftComposerAttachment> => {
    if (attachment.type !== "image" && attachment.type !== "file") {
      throw new Error("unknown attachment type");
    }
    if (current.httpBaseUrl === null) throw new Error("not connected");
    const result = await createAssetUrl(
      {
        environmentId: input.environmentId,
        input: {
          resource: {
            _tag: "attachment",
            attachmentId: attachment.id,
            fileName: attachment.name,
            mimeType: attachment.mimeType,
          },
        },
      },
      { signal },
    );
    const url =
      result._tag === "Success"
        ? resolveAssetUrl(current.httpBaseUrl, result.value.relativeUrl)
        : null;
    if (url === null) throw new Error("no attachment url");
    const downloaded = await downloadAttachmentForPreview({ url, attachment, signal });
    if (downloaded === null) throw new Error("aborted");
    return draftCopyOf(attachment, downloaded, current.maxFileAttachmentBytes);
  };

  const prepareAttachments = async (
    message: ThreadFeedMessage,
    draftKey: string,
  ): Promise<PreparedAttachments> => {
    const operation = startComposerDraftOperation(draftKey);
    const current = readCurrent(message.id);
    const settled = await Promise.allSettled(
      message.attachments.map((attachment) =>
        copyAttachment(attachment, operation.signal, current),
      ),
    );
    const restored = new Map<string, DraftComposerAttachment>();
    const failed: string[] = [];
    settled.forEach((outcome, index) => {
      const attachment = message.attachments[index]!;
      if (outcome.status === "fulfilled") restored.set(attachment.id, outcome.value);
      else failed.push(attachment.name);
    });
    return { restored, failed, signal: operation.signal, finish: operation.finish };
  };

  /** Puts the prompt back and returns what to tell the user about it. */
  const restore = (
    draftKey: string,
    message: ThreadFeedMessage,
    prepared: PreparedAttachments | null,
  ): Array<{ readonly title: string; readonly message: string }> => {
    if (prepared?.signal.aborted) {
      discardAttachments(prepared.restored.values());
      return [];
    }
    const restored = prepared?.restored ?? new Map<string, DraftComposerAttachment>();
    const result = restoreRevertedPrompt(
      {
        text: () => getComposerDraftSnapshot(draftKey).text,
        insertText: (text, at) => insertComposerDraftText(draftKey, text, at),
        insertContext: (content, at) => insertComposerDraftContext(draftKey, content, at),
        appendAttachments: (attachments) =>
          appendComposerDraftAttachments(draftKey, attachments, {
            skipImageReferencesWithoutText: true,
          }),
      },
      message,
      restored,
    );
    const notices: { title: string; message: string }[] = [];
    if (result.contextDropped) {
      notices.push({
        title: gt`Restored without context`,
        message: gt`The composer has no room for this prompt's context. Its text is back without it.`,
      });
    }
    const lost = result.lostAttachments;
    if (lost.length > 0) {
      notices.push({
        title: gt`Some attachments were not restored`,
        message: gt`${plural(
          { count: lost.length },
          {
            one: part`${{ names: lost.join(", ") }} could not be restored. Attach it again if you need it.`,
            other: part`${{ names: lost.join(", ") }} could not be restored. Attach them again if you need them.`,
          },
        )}`,
      });
    }
    return notices;
  };

  const revert = async (
    message: ThreadFeedMessage,
    confirmed: { readonly turnCount: number; readonly witnessRunId: RunId | null },
    restoreFiles: boolean,
  ) => {
    const commandId = CommandId.make(uuidv4());
    const { draftKey } = readCurrent(message.id);
    const staleReason = () => {
      const current = readCurrent(message.id);
      return current.structure === null ||
        current.detailRef === null ||
        revertConfirmationStale(confirmed, current)
        ? gt`The thread changed while you were confirming. Check it and choose Edit from here again.`
        : null;
    };
    const outcome = await runThreadRevert<PreparedAttachments | null>({
      staleReason,
      setReverting,
      prepare: () =>
        draftKey === null || message.attachments.length === 0
          ? Promise.resolve(null)
          : prepareAttachments(message, draftKey),
      prepareFailure: (prepared) =>
        prepared === null || prepared.failed.length === 0
          ? null
          : gt`${plural(
              { count: prepared.failed.length },
              {
                one: part`${{ names: prepared.failed.join(", ") }} could not be downloaded, so the thread was not reverted. Try again.`,
                other: part`${{ names: prepared.failed.join(", ") }} could not be downloaded, so the thread was not reverted. Try again.`,
              },
            )}`,
      rewind: async () => {
        const current = readCurrent(message.id);
        // staleReason has just checked both.
        if (current.structure === null || current.detailRef === null) {
          return { failure: gt`Try again.` };
        }
        const checkpoint = findRevertCheckpoint(current.structure, confirmed.turnCount);
        const result = await revertCheckpoint({
          environmentId: input.environmentId,
          input: {
            commandId,
            threadId: input.threadId,
            turnCount: confirmed.turnCount,
            restoreFiles,
            ...(checkpoint === undefined
              ? {}
              : { checkpointId: checkpoint.id, scopeId: checkpoint.scopeId }),
          },
        });
        if (result._tag === "Failure") {
          return {
            failure:
              errorDisplayMessage(squashAtomCommandFailure(result), messages) ?? gt`Try again.`,
          };
        }
        return confirmed.witnessRunId === null
          ? { unrestored: [] }
          : waitForRollback(current.detailRef, commandId, confirmed.witnessRunId);
      },
      discard: (prepared) => {
        if (prepared === null) return;
        discardAttachments(prepared.restored.values());
        prepared.finish();
      },
    });
    if ("stale" in outcome) {
      Dialog.alert(gt`The thread changed`, outcome.stale);
      return;
    }
    if ("failure" in outcome) {
      Dialog.alert(gt`Could not revert the thread`, outcome.failure);
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    const prepared = outcome.prepared ?? null;
    const notices = draftKey === null ? [] : restore(draftKey, message, prepared);
    prepared?.finish();
    const repositories = outcome.unrestored;
    if (repositories.length > 0) {
      notices.push({
        title: gt`Some repositories were not rewound`,
        message: gt`${plural(
          { count: repositories.length },
          {
            one: part`${{ repositories: repositories.join(", ") }} had no snapshot from before these turns, so it keeps the changes. Check the uncommitted changes there.`,
            other: part`${{ repositories: repositories.join(", ") }} had no snapshot from before these turns, so they keep the changes. Check the uncommitted changes there.`,
          },
        )}`,
      });
    }
    // Android shows one dialog at a time, so a second alert would replace the first.
    const [first] = notices;
    if (first === undefined) return;
    if (notices.length === 1) Dialog.alert(first.title, first.message);
    else Dialog.alert(gt`Thread rewound`, notices.map((notice) => notice.message).join("\n\n"));
  };

  const onRevert = async (message: ThreadFeedMessage, turnCount: number) => {
    if (structure === null) return;
    const confirmed = { turnCount, witnessRunId: rollbackWitnessRunId(structure.runs, turnCount) };
    const checkpoint = findRevertCheckpoint(structure, turnCount);
    const worktreePath = structure.thread.worktreePath;
    // Only a missing snapshot depends on the task folder: its repositories may still restore.
    const taskFolder =
      worktreePath !== null && checkpoint?.status === "missing"
        ? await readTaskFolder({
            environmentId: input.environmentId,
            input: { worktreePath },
          }).then((result) => (result._tag === "Success" ? result.value.taskFolder : undefined))
        : undefined;
    // The server refuses to restore files outside an isolated worktree.
    const fileRestore =
      worktreePath === null
        ? null
        : rewindFileRestore({ projection: structure, checkpoint, taskFolder });
    const description =
      fileRestore === "repositories"
        ? gt`Rewind chat to before this message. Your prompt returns to the composer. “Revert repositories too” also undoes your own edits in this thread’s repository worktrees. Files in the project folder itself stay as they are.`
        : fileRestore === "files"
          ? gt`Rewind chat to before this message. Your prompt returns to the composer. “Revert files too” also undoes your own edits.`
          : gt`Rewind chat to before this message. Your prompt returns to the composer.`;
    Dialog.alert(gt`Edit from here?`, description, [
      { text: gt`Cancel`, style: "cancel" },
      ...(fileRestore === null
        ? []
        : [
            {
              text:
                fileRestore === "repositories" ? gt`Revert repositories too` : gt`Revert files too`,
              style: "destructive" as const,
              onPress: () => void revert(message, confirmed, true),
            },
          ]),
      {
        text: gt`Revert and keep changes`,
        onPress: () => void revert(message, confirmed, false),
      },
    ]);
  };

  return {
    turnCountByMessageId: reverting ? NO_TARGETS : availableTargets,
    onRevert: (message, turnCount) => void onRevert(message, turnCount),
    reverting,
  };
}
