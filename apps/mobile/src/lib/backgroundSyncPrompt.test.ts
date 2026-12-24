import { mSource } from "gt-react-native";
import { describe, expect, it } from "vite-plus/test";

import { backgroundSyncQuestion } from "./backgroundSyncPrompt";

describe("backgroundSyncQuestion", () => {
  it("names the size and offers to keep, always send, or send", () => {
    const question = backgroundSyncQuestion("upload", 1_572_864, mSource);
    expect(question.title).toBe("Sync this background to your other devices? (1.5 MB)");
    expect(question.buttons.map(({ text, answer }) => [text, answer])).toEqual([
      ["Keep on this device", { accept: false, dontAskAgain: false }],
      ["Always sync", { accept: true, dontAskAgain: true }],
      ["Sync", { accept: true, dontAskAgain: false }],
    ]);
  });

  it("asks before a download, without a size when none was given", () => {
    const question = backgroundSyncQuestion("download", null, mSource);
    expect(question.title).toBe("New background from another device. Download?");
    expect(question.buttons.map(({ text, answer }) => [text, answer])).toEqual([
      ["Not now", { accept: false, dontAskAgain: false }],
      ["Always download", { accept: true, dontAskAgain: true }],
      ["Download", { accept: true, dontAskAgain: false }],
    ]);
    expect(question.dismissed).toEqual({ accept: false, dontAskAgain: false });
  });
});
