import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import { stashPrompt, takeStashedPrompt, usePromptStash } from "../../state/promptStash";
import { MAX_PROMPT_STASH_ENTRIES, stashPreview } from "../../state/promptStash.logic";
import {
  captureComposerDraftInsertion,
  getComposerDraftSnapshot,
  insertComposerDraftContext,
  insertComposerDraftText,
  setComposerDraftContext,
  setComposerDraftText,
  useComposerDraft,
} from "../../state/use-composer-drafts";

export interface ComposerStash {
  readonly canStash: boolean;
  /** Why a prompt with text cannot be stashed, shown on the disabled item. */
  readonly stashBlockedReason: string | null;
  readonly entries: ReadonlyArray<{ readonly id: string; readonly preview: string }>;
  readonly onStash: () => void;
  readonly onRestore: (id: string) => void;
  readonly onDelete: (id: string) => void;
}

/** Sets a prompt aside and brings it back later in any composer on this device, like web. */
export function useComposerStash(draftKey: string | null): ComposerStash | null {
  const gt = useGT();
  const entries = usePromptStash();
  const draft = useComposerDraft(draftKey);
  if (draftKey === null) return null;
  const hasText = draft.text.trim().length > 0;
  return {
    // Attachments stay with their draft; only text and context chips are stashed.
    canStash: hasText && draft.attachments.length === 0,
    stashBlockedReason:
      hasText && draft.attachments.length > 0
        ? gt`Remove the attachments to stash this prompt`
        : null,
    entries: entries.map((entry) => ({ id: entry.id, preview: stashPreview(entry.text) })),
    onStash: () => {
      const current = getComposerDraftSnapshot(draftKey);
      if (!stashPrompt(current.text.trimEnd(), current.context)) {
        Dialog.alert(
          gt`Stash is full`,
          gt`Restore or delete a stashed prompt first. The stash holds ${{ max: MAX_PROMPT_STASH_ENTRIES }}.`,
        );
        return;
      }
      setComposerDraftContext(draftKey, undefined);
      setComposerDraftText(draftKey, "");
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    },
    onRestore: (id) => {
      const entry = takeStashedPrompt(id);
      if (entry === null) return;
      if (entry.context) {
        if (!insertComposerDraftContext(draftKey, { text: entry.text, context: entry.context })) {
          stashPrompt(entry.text, entry.context);
          Dialog.alert(
            gt`Could not restore the prompt`,
            gt`This message has no room for its context. Remove some context and try again.`,
          );
        }
      } else {
        insertComposerDraftText(draftKey, entry.text, captureComposerDraftInsertion(draftKey));
      }
    },
    onDelete: (id) => {
      takeStashedPrompt(id);
    },
  };
}
