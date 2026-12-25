import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CLIENT_SWAP_EVENT } from "@t3tools/shared/clientSwap";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { DraftId } from "../composerDraftStore";

const environmentId = EnvironmentId.make("environment");
const threadRef: ScopedThreadRef = { environmentId, threadId: ThreadId.make("thread") };
const codex = ProviderInstanceId.make("codex");
const session = new Map<string, string>();

/** Loads every feature module again, as the page after a reload does. */
async function openPage() {
  vi.resetModules();
  vi.stubGlobal("document", undefined);
  vi.stubGlobal("window", Object.assign(new EventTarget(), { document: undefined }));
  const page = {
    swap: await import("./clientSwap"),
    drafts: (await import("../composerDraftStore")).useComposerDraftStore,
    uploads: (await import("./attachmentUploadQueue")).useAttachmentUploadStore,
    registry: (await import("../rpc/atomRegistry")).appAtomRegistry,
    sends: await import("../components/chat/chatViewSend"),
    freshSessions: await import("../components/chat/freshSessionArms"),
    selection: (await import("../threadSelectionStore")).useThreadSelectionStore,
    draftWork: (await import("../components/chat/pendingDraftWork")).pendingDraftWork,
    keys: await import("../components/chat/pendingKeys"),
    preparing: await import("../components/chat/preparingComposerImages"),
    files: await import("../components/files/projectFilesQueryState"),
    questions: await import("../questionAttachments"),
    popouts: (await import("../threadPopoutStore")).useThreadPopoutStore,
    stash: (await import("../promptStashStore")).usePromptStashStore,
    themes: (await import("../components/settings/themeEditorStore")).useThemeEditorStore,
    timeline: await import("../components/chat/timelineScrollAnchoring"),
    diffs: await import("../components/diffs/useCodeViewScrollRestore"),
    panels: (await import("../rightPanelStore")).useRightPanelStore,
    terminals: await import("./terminalFocus"),
    drawers: (await import("../terminalUiStateStore")).useTerminalUiStateStore,
    typing: await import("../components/chat/composerFocusRedirect"),
  };
  vi.stubGlobal("document", { activeElement: null, querySelector: () => null });
  page.swap.startClientSwap();
  return page;
}
type Page = Awaited<ReturnType<typeof openPage>>;
const askToSwap = () => window.dispatchEvent(new Event(CLIENT_SWAP_EVENT, { cancelable: true }));

function changeKeys(page: Page, keys: Parameters<typeof page.keys.appendPendingKeys>[1]) {
  let update!: ReturnType<typeof page.keys.usePendingKeys>[1];
  renderToStaticMarkup(
    createElement(() => {
      [, update] = page.keys.usePendingKeys("draft", "draft");
      return null;
    }),
  );
  update(() => page.keys.appendPendingKeys([], keys));
}

const file = (name: string, type: string) => new File(["report"], name, { type });

/** Each starts work that a reload would lose, and returns what ends it. */
const work: Record<string, (page: Page) => () => void> = {
  "a file whose upload failed": ({ drafts }) => {
    const report = file("report.pdf", "application/pdf");
    drafts.getState().addFiles(threadRef, [
      {
        type: "file",
        id: "report",
        name: report.name,
        mimeType: report.type,
        sizeBytes: report.size,
        file: report,
      },
    ]);
    return () => drafts.getState().setFileUpload(threadRef, "report", environmentId, "uploaded");
  },
  "an image that storage does not hold": ({ drafts }) => {
    const shot = file("shot.png", "image/png");
    drafts.getState().addImages(threadRef, [
      {
        type: "image",
        id: "shot",
        name: shot.name,
        mimeType: shot.type,
        sizeBytes: shot.size,
        previewUrl: "blob:shot",
        file: shot,
      },
    ]);
    drafts.setState(({ draftsByThreadKey }) => ({
      draftsByThreadKey: Object.fromEntries(
        Object.entries(draftsByThreadKey).map(([key, draft]) => [
          key,
          { ...draft, nonPersistedImageIds: ["shot"] },
        ]),
      ),
    }));
    return () => drafts.getState().removeImage(threadRef, "shot");
  },
  "an upload": ({ uploads }) => {
    uploads.setState({
      uploadsByImageId: { shot: { status: "uploading", environmentId, progress: 0.5 } },
    });
    return () => uploads.setState({ uploadsByImageId: {} });
  },
  "a message being sent": ({ sends }) => {
    const { sendInFlight } = sends.draftSendState("draft");
    sendInFlight.current = true;
    return () => (sendInFlight.current = false);
  },
  "a rewound message on its way back": ({ drafts }) => {
    drafts.setState({ rewindingThreadKeys: new Set(["thread"]) });
    return () => drafts.setState({ rewindingThreadKeys: new Set() });
  },
  "a paste being read": ({ draftWork }) => {
    draftWork.begin("draft");
    return () => draftWork.end("draft");
  },
  "a pasted key": (page) => {
    changeKeys(page, [{ name: "TOKEN", value: "secret" } as never]);
    return () => changeKeys(page, []);
  },
  "an image being compressed": ({ preparing }) => {
    const image = { id: "shot", name: "shot.png", file: file("shot.png", "image/png") };
    preparing.addPreparingComposerImages("draft", [{ ...image, hidden: false }]);
    return () => preparing.removePreparingComposerImages("draft", new Set(["shot"]));
  },
  "an unsaved file": ({ files }) => {
    files.setProjectFileQueryData(environmentId, "/repo", "notes.md", "after", "before");
    return () => files.clearProjectFileQueryData(environmentId, "/repo", "notes.md");
  },
  "an attachment to an answer": ({ questions }) =>
    questions.holdQuestionAttachmentPreparation(DraftId.make("question")).release,
  "a thread window": ({ popouts }) => {
    popouts.setState({ popouts: [{ key: "thread" } as never] });
    return () => popouts.setState({ popouts: [] });
  },
  "a stashed image being encoded": ({ stash }) => {
    stash.getState().stashEntry({
      id: "stashed",
      createdAt: "2026-12-22T00:00:00.000Z",
      prompt: "Compare",
      attachments: [],
      droppedImageNames: [],
      pendingImageCount: 1,
    });
    return () =>
      stash.getState().finalizeEntryImages("stashed", {
        sourceImageIds: [],
        attachments: [],
        droppedImageNames: [],
        unreadableImageNames: [],
      });
  },
  "an open theme editor": ({ themes }) => {
    themes.getState().openThemeEditor({
      editingThemeId: null,
      seedThemeId: null,
      seedName: null,
      initialAppearance: "dark",
    });
    return () => themes.getState().closeThemeEditor();
  },
};

/** Enters a thread without a terminal, as the page does when it opens on one. */
function opensOnComposer(page: Page) {
  const focusComposer = vi.fn();
  const root = { ownerDocument: new EventTarget() } as unknown as HTMLElement;
  page.terminals.restoreFocusOnThreadEnter(
    { environmentId, threadId: ThreadId.make("other") },
    { root, focusComposer },
  );
  return focusComposer.mock.calls.length > 0;
}
const typesToComposer = (page: Page) =>
  page.typing.shouldTypeToFocusComposer({
    key: "l",
    target: null,
    composedPath: () => [],
  } as never);

describe("client swap features", () => {
  let page: Page;
  beforeAll(async () => {
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => session.get(key) ?? null,
      setItem: (key: string, value: string) => void session.set(key, value),
      removeItem: (key: string) => void session.delete(key),
    });
    page = await openPage();
  });
  afterAll(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it.each(Object.entries(work))("waits for %s", (_name, start) => {
    expect(askToSwap()).toBe(true);
    const finish = start(page);
    expect(askToSwap()).toBe(false);
    finish();
    expect(askToSwap()).toBe(true);
  });

  // They would go to an agent, with the draft, at the next Enter.
  it("keeps keys meant for a field of the page before out of a message", async () => {
    expect(typesToComposer(page) && opensOnComposer(page)).toBe(true);
    vi.stubGlobal("document", { activeElement: { matches: () => true, closest: () => null } });
    expect(askToSwap()).toBe(true);
    page = await openPage();
    expect(typesToComposer(page) || opensOnComposer(page)).toBe(false);
    window.dispatchEvent(new Event("focusin"));
    expect(typesToComposer(page) && opensOnComposer(page)).toBe(true);
  });

  it("restores the main composer over an open terminal drawer after a build change", async () => {
    const doc = Object.assign(new EventTarget(), { activeElement: null as unknown });
    const root = { ownerDocument: doc, contains: () => true } as unknown as HTMLElement;
    const leave = page.terminals.restoreFocusOnThreadEnter(threadRef, {
      root,
      focusComposer: vi.fn(),
    });
    doc.activeElement = {
      closest: (selector: string) => (selector === '[data-workspace-area="composer"]' ? {} : null),
    };
    doc.dispatchEvent(new Event("focusin"));
    leave();

    expect(askToSwap()).toBe(true);
    page = await openPage();
    page.drawers.getState().ensureTerminal(threadRef, "drawer", { open: true, active: true });
    const focusComposer = vi.fn();
    const close = page.terminals.restoreFocusOnThreadEnter(threadRef, { root, focusComposer });
    expect(focusComposer).toHaveBeenCalledOnce();
    close();
    page.drawers.getState().setTerminalOpen(threadRef, false);
  });

  it("carries positions, answers and the terminal you were in over to the next page", async () => {
    page.timeline.rememberTimelinePosition(
      "thread",
      { rowId: MessageId.make("message"), atEnd: false } as never,
      false,
    );
    const scroller = () => {
      const restore = page.diffs.createCodeViewScrollRestore();
      const viewer = {
        getHeight: () => 500,
        getScrollHeight: () => 9000,
        getScrollTop: () => 0,
        getRenderedItems: () => [{ id: "file" }],
        getTopForItem: () => 0,
      };
      const scrolledTo: unknown[] = [];
      restore.update("diff", true, null);
      restore.attach({
        getInstance: () => viewer,
        scrollTo: (target: unknown) => scrolledTo.push(target),
      } as never);
      return { restore, viewer, scrolledTo };
    };
    const before = scroller();
    before.restore.onScroll(640, before.viewer);
    const doc = Object.assign(new EventTarget(), { activeElement: null as unknown });
    const enterThread = () => {
      const root = { ownerDocument: doc, contains: () => false } as unknown as HTMLElement;
      const focusComposer = vi.fn();
      const focusTerminal = vi.fn(() => true);
      page.panels.getState().openTerminal(threadRef, "panel");
      page.terminals.restoreFocusOnThreadEnter(threadRef, { root, focusComposer });
      page.terminals.registerTerminalFocusTarget({
        threadRef,
        terminalId: "panel",
        element: { contains: () => true } as unknown as HTMLElement,
        focus: focusTerminal,
      });
      return { focusComposer, focusTerminal };
    };
    enterThread();
    doc.activeElement = {};
    doc.dispatchEvent(new Event("focusin"));
    page.questions.usePendingUserInputAnswers.setState({
      request: { question: { customAnswer: "Blue" } },
    });
    page.questions.usePendingUserInputQuestionIndex.setState({ request: 2 });
    const models = ["gpt-5.4", "gpt-5.5"].map((model) => ({ instanceId: codex, model }));
    page.registry.set(page.sends.draftFanoutSelectionsAtom("draft"), models);
    page.registry.set(page.sends.keepFullHistoryAtom("thread"), true);
    const pin = { account: codex, threadAccount: undefined };
    page.registry.set(page.sends.pinnedAccountAtom("thread"), pin);
    page.sends
      .draftSendState("draft")
      .uncertainSubmissions.current.set("retry", ThreadId.make("maybe-started"));
    page.freshSessions.armFreshSession("thread");
    page.selection.getState().toggleThread("other", "thread");

    expect(askToSwap()).toBe(true);
    page = await openPage();

    const entered = enterThread();
    expect(entered.focusTerminal).toHaveBeenCalled();
    expect(entered.focusComposer).not.toHaveBeenCalled();
    expect(page.timeline.readTimelinePosition("thread")).toMatchObject({ rowId: "message" });
    expect(scroller().scrolledTo).toEqual([
      { type: "item", id: "file", align: "start", offset: -640 },
    ]);
    expect(page.questions.usePendingUserInputAnswers.getState()).toEqual({
      request: { question: { customAnswer: "Blue" } },
    });
    expect(page.questions.usePendingUserInputQuestionIndex.getState()).toEqual({ request: 2 });
    expect(page.registry.get(page.sends.draftFanoutSelectionsAtom("draft"))).toEqual(models);
    expect(page.registry.get(page.sends.keepFullHistoryAtom("thread"))).toBe(true);
    expect(page.registry.get(page.sends.pinnedAccountAtom("thread"))).toEqual(pin);
    expect([...page.sends.draftSendState("draft").uncertainSubmissions.current]).toEqual([
      ["retry", "maybe-started"],
    ]);
    expect(page.freshSessions.readFreshSessionArm("thread")).toBeDefined();
    expect(page.selection.getState()).toMatchObject({
      selectedThreadKeys: new Set(["thread", "other"]),
      anchorThreadKey: "other",
    });
  });
});
