import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { scopedThreadKey } from "../../lib/scopedEntities";
import type {
  captureComposerDraftInsertion,
  insertComposerDraftText,
  updateComposerDraftSettings,
} from "../../state/use-composer-drafts";

export type SideChatMessage = Pick<
  StartThreadTurnInput["message"],
  "text" | "attachments" | "context"
> & {
  readonly titleSeed: string;
  readonly draftAttachments: ReadonlyArray<{ readonly id: string }>;
};

/** What a side chat starts with: a message it sends, or a prompt left unsent in its composer. */
export type SideChatStart =
  | { readonly message: SideChatMessage; readonly draft?: undefined }
  | { readonly draft: string; readonly message?: undefined };

export type SideChatSettings = Pick<StartThreadTurnInput, "runtimeMode" | "accountPinned"> & {
  readonly modelSelection: ModelSelection;
};

export interface ComposerDrafts {
  readonly captureComposerDraftInsertion: typeof captureComposerDraftInsertion;
  readonly insertComposerDraftText: typeof insertComposerDraftText;
  readonly updateComposerDraftSettings: typeof updateComposerDraftSettings;
}

/** Leaves `draft` unsent in the side chat's own composer, never the parent's. */
export function leaveSideChatDraft(
  drafts: ComposerDrafts,
  sideChat: ScopedThreadRef,
  draft: string,
  modelSelection: ModelSelection,
  accountPinned?: boolean,
) {
  const key = scopedThreadKey(sideChat.environmentId, sideChat.threadId);
  drafts.updateComposerDraftSettings(key, {
    modelSelection,
    ...(accountPinned ? { pinnedInstanceId: modelSelection.instanceId } : {}),
  });
  drafts.insertComposerDraftText(key, draft, drafts.captureComposerDraftInsertion(key));
}
