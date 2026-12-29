import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { expect, it } from "vite-plus/test";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { leaveSideChatDraft, type ComposerDrafts } from "./sideChatDraft";

const environmentId = EnvironmentId.make("env");
const side = ThreadId.make("side");
const modelSelection = { instanceId: "codex", model: "m" } as unknown as ModelSelection;

it.each([false, true])(
  "leaves the quote and its manual account choice in the side chat (pinned: %s)",
  (accountPinned) => {
    const drafts = new Map<string, { text: string; modelSelection?: ModelSelection }>();
    const fakes: ComposerDrafts = {
      captureComposerDraftInsertion: () => ({ text: "", selection: { start: 0, end: 0 } }) as never,
      insertComposerDraftText: (key, value) => {
        drafts.set(key, { ...drafts.get(key), text: value });
      },
      updateComposerDraftSettings: (key, update) => {
        drafts.set(key, { text: "", ...drafts.get(key), ...update } as never);
      },
    };

    leaveSideChatDraft(
      fakes,
      { environmentId, threadId: side },
      "> quote ",
      modelSelection,
      accountPinned,
    );

    expect([...drafts]).toEqual([
      [
        scopedThreadKey(environmentId, side),
        {
          text: "> quote ",
          modelSelection,
          ...(accountPinned ? { pinnedInstanceId: modelSelection.instanceId } : {}),
        },
      ],
    ]);
  },
);
