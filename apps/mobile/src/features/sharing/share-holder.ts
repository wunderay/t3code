import type { DraftComposerAttachment } from "../../lib/composerImages";
import type { ComposerDraft } from "../../state/use-composer-drafts";
import type { IncomingShareDraft } from "./incoming-share-model";

export interface ShareHolderDeps {
  /** Merges and saves; rejects when the save fails, even though the merge already shows. */
  readonly mergeIntoDraft: (
    draftKey: string,
    content: {
      readonly text: string;
      readonly attachments: ReadonlyArray<DraftComposerAttachment>;
      readonly sourceShareId: string;
    },
  ) => Promise<{ readonly skippedAttachmentCount: number }>;
  readonly readDraft: (draftKey: string) => ComposerDraft;
  readonly consume: (shareId: string) => Promise<void>;
  /** Sweeps files no draft retained; the sweep re-checks ownership. */
  readonly releaseUnusedAttachments: (attachments: ReadonlyArray<DraftComposerAttachment>) => void;
}

/**
 * The only way a route lets the inbox drop a share. A draft's receipt shows
 * before its save finishes, so the holder is saved again first: until that
 * succeeds the inbox stays the share's durable copy.
 */
export async function persistHolderThenConsume(
  deps: ShareHolderDeps,
  share: IncomingShareDraft,
  holderKey: string,
): Promise<void> {
  await deps.mergeIntoDraft(holderKey, { text: "", attachments: [], sourceShareId: share.id });
  await deps.consume(share.id);
  const retainedIds = new Set(
    deps.readDraft(holderKey).attachments.map((attachment) => attachment.id),
  );
  deps.releaseUnusedAttachments(
    share.attachments.filter((attachment) => !retainedIds.has(attachment.id)),
  );
}
