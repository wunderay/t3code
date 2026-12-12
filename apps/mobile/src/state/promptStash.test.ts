import { describe, expect, it } from "vite-plus/test";

import {
  decodePromptStash,
  MAX_PROMPT_STASH_ENTRIES,
  stashPreview,
  withStashedPrompt,
} from "./promptStash.logic";

const entry = (id: string, text = `prompt ${id}`) => ({ id, createdAt: "2026-12-01", text });

describe("withStashedPrompt", () => {
  it("puts the newest prompt on top", () => {
    expect(withStashedPrompt([entry("a")], entry("b"))?.map((item) => item.id)).toEqual(["b", "a"]);
  });

  it("refuses an empty prompt and a full stash rather than dropping one", () => {
    expect(withStashedPrompt([], entry("blank", "  \n"))).toBeNull();
    const full = Array.from({ length: MAX_PROMPT_STASH_ENTRIES }, (_, index) => entry(`${index}`));
    expect(withStashedPrompt(full, entry("extra"))).toBeNull();
  });
});

describe("decodePromptStash", () => {
  it("keeps every entry that decodes when one does not", () => {
    expect(
      decodePromptStash({ entries: [entry("a"), { id: 7 }, entry("b")] }).map((item) => item.id),
    ).toEqual(["a", "b"]);
  });
});

describe("stashPreview", () => {
  it("shows chips by their labels and only the first line", () => {
    expect(stashPreview("Fix [api.ts](t3-context://v1/file/file-1) now\nand more")).toBe(
      "Fix api.ts now",
    );
    expect(stashPreview("x".repeat(80))).toHaveLength(60);
  });
});
