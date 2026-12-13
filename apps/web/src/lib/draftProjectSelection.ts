import { type DraftId, useComposerDraftStore } from "../composerDraftStore";

const latestSelections = new Map<DraftId | null, symbol>();

export function invalidateDraftProjectSelection(draftId: DraftId): void {
  latestSelections.delete(draftId);
}

/** A late folder, clone or no-project result must not replace a newer selection. */
export function captureDraftProjectSelection(draftId: DraftId | null) {
  const request = Symbol();
  const claim = () => {
    latestSelections.set(draftId, request);
  };
  claim();
  const assignment =
    draftId === null ? null : useComposerDraftStore.getState().getDraftSession(draftId);
  let changed = draftId !== null && (assignment === null || assignment.promotedTo != null);
  const unsubscribe =
    draftId === null
      ? undefined
      : useComposerDraftStore.subscribe((state) => {
          const draft = state.getDraftSession(draftId);
          changed ||=
            draft?.environmentId !== assignment?.environmentId ||
            draft?.projectId !== assignment?.projectId ||
            draft?.promotedTo != null;
        });
  return {
    claim,
    isCurrent: () => !changed && latestSelections.get(draftId) === request,
    [Symbol.dispose]: () => {
      unsubscribe?.();
      if (latestSelections.get(draftId) === request) latestSelections.delete(draftId);
    },
  };
}
