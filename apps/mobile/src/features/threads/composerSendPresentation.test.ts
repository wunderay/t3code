import { describe, expect, it } from "vite-plus/test";

import { offersSendAndAdvance, resolveComposerSendPresentation } from "./composerSendPresentation";

const idle = {
  editingQueuedMessage: false,
  running: false,
  canSteer: false,
  followUpBehavior: "queue",
  deliveryDeferred: false,
} as const;

describe("resolveComposerSendPresentation", () => {
  it("never promises steering the provider cannot do", () => {
    const presentation = resolveComposerSendPresentation({
      ...idle,
      running: true,
      canSteer: false,
      followUpBehavior: "steer",
    });

    expect(presentation.label).toBe("Queue");
    expect(presentation.action).toBe("queue");
    expect(presentation.alternate).toBeNull();
    expect(presentation.offersFollowUpChoice).toBe(false);
  });
});

describe("offersSendAndAdvance", () => {
  const offered = {
    canAdvance: true,
    running: false,
    editingQueuedMessage: false,
    dictating: false,
  } as const;

  it("is offered only in an idle thread that has a list to advance through", () => {
    expect(offersSendAndAdvance(offered)).toBe(true);
    expect(offersSendAndAdvance({ ...offered, canAdvance: false })).toBe(false);
    expect(offersSendAndAdvance({ ...offered, running: true })).toBe(false);
    expect(offersSendAndAdvance({ ...offered, editingQueuedMessage: true })).toBe(false);
    expect(offersSendAndAdvance({ ...offered, dictating: true })).toBe(false);
  });
});
