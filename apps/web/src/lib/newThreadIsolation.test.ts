import { describe, expect, it, vi } from "vite-plus/test";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

const state = vi.hoisted(() => ({ allowed: false, patch: null as unknown }));

vi.mock("../rpc/atomRegistry", () => ({
  appAtomRegistry: {
    get: () =>
      new Map([["env", { threadIsolation: {}, settings: { threadIsolationOverrides: {} } }]]),
  },
}));
vi.mock("../state/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../state/server")>()),
  environmentServerConfigsAtom: {},
}));
vi.mock("../state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../state/session")>()),
  readEnvironmentScope: () => state.allowed,
}));
vi.mock("./newThreadPicks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./newThreadPicks")>()),
  newThreadIsolationPatch: () => state.patch,
}));

const { saveNewThreadIsolation } = await import("./newThreadIsolation");
const { startAfterNewThreadIsolation } = await import("./newThreadPicks");
vi.mock("../components/ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: { add: vi.fn(() => "toast"), close: vi.fn() },
}));
vi.mock("../localApi", () => ({ readLocalApi: () => null }));
vi.mock("../composerDraftStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../composerDraftStore")>()),
  useComposerDraftStore: { getState: () => ({}) },
}));
const { startFanoutThread } = await import("../components/chat/chatViewSend");

const environmentId = "env" as EnvironmentId;
const threadId = "thread" as ThreadId;
const patch = { threadIsolationOverrides: { [threadId]: { sandbox: true } } };
const success = { _tag: "Success", value: undefined } as never;

describe("saveNewThreadIsolation", () => {
  it("is a no-op for an empty patch, even without the settings scope", async () => {
    const save = vi.fn(async () => success);
    state.patch = null;
    state.allowed = false;
    expect(await saveNewThreadIsolation(environmentId, threadId, save)).toBeNull();
    expect(save).not.toHaveBeenCalled();
  });

  it("fails visibly when a needed write is not permitted, and starts no thread on either send path", async () => {
    const save = vi.fn(async () => success);
    state.patch = patch;
    state.allowed = false;

    const failure = await saveNewThreadIsolation(environmentId, threadId, save);
    expect(failure?._tag).toBe("Failure");
    expect(save).not.toHaveBeenCalled();

    const start = vi.fn(async () => success);
    const single = await startAfterNewThreadIsolation(
      () => saveNewThreadIsolation(environmentId, threadId, save),
      start,
    );
    expect(single).toMatchObject({ _tag: "Failure" });

    const opened = vi.fn();
    const started = await startFanoutThread({
      retryKey: "key",
      model: "sonnet",
      uncertainSubmissions: new Map(),
      prepare: (id) => saveNewThreadIsolation(environmentId, id, save),
      start,
      openThread: opened,
    });
    expect(started).toBeNull();
    expect(start).not.toHaveBeenCalled();
    expect(opened).not.toHaveBeenCalled();
  });

  it("saves the patch when permitted", async () => {
    const save = vi.fn(async () => success);
    state.patch = patch;
    state.allowed = true;
    expect(await saveNewThreadIsolation(environmentId, threadId, save)).toBeNull();
    expect(save).toHaveBeenCalledExactlyOnceWith({ environmentId, input: { patch } });
  });
});
