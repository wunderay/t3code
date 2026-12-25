import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";
import {
  balancesNewThreadAccount,
  resolveComposerRuntimeMode,
  resolveNewThreadModelSelectionOverride,
} from "./chatThreadActions";

const PROJECT_DEFAULT_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "project-default",
};
const CARRIED_SELECTION: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "carried-model",
};

describe("chatThreadActions", () => {
  it("shows a new thread's reseeded permissions over the composer's older copy", () => {
    expect(
      resolveComposerRuntimeMode({
        isServerThread: false,
        draftRuntimeMode: "approval-required",
        composerRuntimeMode: "full-access",
        threadRuntimeMode: undefined,
        defaultRuntimeMode: "full-access",
      }),
    ).toBe("approval-required");
  });

  it("keeps a started thread's composer pick over its stored permissions", () => {
    expect(
      resolveComposerRuntimeMode({
        isServerThread: true,
        draftRuntimeMode: undefined,
        composerRuntimeMode: "auto",
        threadRuntimeMode: "full-access",
        defaultRuntimeMode: "full-access",
      }),
    ).toBe("auto");
  });

  it("does not carry a non-explicit model from the destination draft back into itself", () => {
    expect(
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: null,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-a",
        hasStickyPick: false,
      }),
    ).toBeNull();
  });

  it("leaves the last picked model above the open thread's model", () => {
    expect(
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: null,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: null,
        destinationDraftId: "draft-b",
        hasStickyPick: true,
      }),
    ).toBeNull();
  });

  it("keeps the project default above any carried selection", () => {
    expect(
      resolveNewThreadModelSelectionOverride({
        projectDefaultSelection: PROJECT_DEFAULT_SELECTION,
        carrySelection: CARRIED_SELECTION,
        carrySourceDraftId: "draft-a",
        destinationDraftId: "draft-b",
        hasStickyPick: true,
      }),
    ).toEqual(PROJECT_DEFAULT_SELECTION);
  });

  it.each([
    ["a new thread with a default account", true, false, true],
    ["a new thread whose account the user picked", true, true, false],
    ["an existing thread", false, false, false],
  ])("balances the account of %s: %s", (_name, isLocalDraftThread, explicit, expected) => {
    const draft = {
      activeProvider: PROJECT_DEFAULT_SELECTION.instanceId,
      modelSelectionByProvider: {
        [PROJECT_DEFAULT_SELECTION.instanceId]: PROJECT_DEFAULT_SELECTION,
      },
      modelSelectionExplicit: explicit,
    };
    expect(balancesNewThreadAccount(draft, isLocalDraftThread)).toBe(expected);
  });
});
