import { describe, expect, it, vi } from "vite-plus/test";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";

vi.mock("../ui/toast", () => ({
  stackedThreadToast: (toast: unknown) => toast,
  toastManager: { add: vi.fn(() => "toast"), close: vi.fn() },
}));
vi.mock("../../localApi", () => ({ readLocalApi: () => null }));
vi.mock("../../composerDraftStore", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../composerDraftStore")>()),
  useComposerDraftStore: { getState: () => ({}) },
}));

const { startFanoutThread } = await import("./chatViewSend");

const failure = { _tag: "Failure", cause: new Error("settings not saved") } as never;
const success = { _tag: "Success", value: undefined } as never;

describe("startFanoutThread", () => {
  it("leaves retrying free when the isolation save fails before the turn is sent", async () => {
    const uncertainSubmissions = new Map<string, ThreadId>();
    const start = vi.fn(async () => success);
    const send = (prepare: () => Promise<unknown>) =>
      startFanoutThread({
        retryKey: "key",
        model: "sonnet",
        uncertainSubmissions,
        prepare: prepare as never,
        start,
        openThread: () => undefined,
      });

    expect(await send(async () => failure)).toBeNull();
    expect(start).not.toHaveBeenCalled();
    expect(uncertainSubmissions.size).toBe(0);

    const started = await send(async () => null);
    expect(start).toHaveBeenCalledExactlyOnceWith(started);
  });
});
