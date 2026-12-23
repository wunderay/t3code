import type { IpcMain, IpcMainInvokeEvent, WebFrameMain } from "electron";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { receiveAllowed, sendAllowed } from "./allowClient.ts";

afterEach(() => vi.unstubAllGlobals());

it("sends the approval only while the person clicks or types", async () => {
  const invoke = vi.fn(() => Promise.resolve());
  const allow = sendAllowed({ invoke });
  vi.stubGlobal("navigator", { userActivation: { isActive: false } });
  await allow("ab12");
  expect(invoke).not.toHaveBeenCalled();
  vi.stubGlobal("navigator", { userActivation: { isActive: true } });
  await allow("ab12");
  expect(invoke).toHaveBeenCalledExactlyOnceWith("t3:allow-client", "ab12");
});

it("takes the approval only from the app's own page", () => {
  const frame = (url: string) => ({ url }) as WebFrameMain;
  const window = { mainFrame: frame("t3code://app/thread/1"), ipc: { handle: vi.fn() } };
  const allow = vi.fn();
  receiveAllowed(window, "t3code://app/", allow);
  const [channel, listener] = window.ipc.handle.mock.calls[0] as Parameters<IpcMain["handle"]>;
  expect(channel).toBe("t3:allow-client");
  const send = (senderFrame: WebFrameMain | null, hash: unknown) =>
    listener({ senderFrame } as IpcMainInvokeEvent, hash);

  send(frame("t3code://app/inner"), "ab12");
  send(null, "ab12");
  send(window.mainFrame, 12);
  window.mainFrame = frame("https://example.com/");
  send(window.mainFrame, "ab12");
  expect(allow).not.toHaveBeenCalled();

  window.mainFrame = frame("t3code://app/");
  send(window.mainFrame, "ab12");
  expect(allow).toHaveBeenCalledExactlyOnceWith("ab12");
});
