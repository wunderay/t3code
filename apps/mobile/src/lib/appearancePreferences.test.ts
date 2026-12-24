import { describe, expect, it } from "vite-plus/test";

import {
  DEFAULT_BASE_FONT_SIZE,
  MAX_BASE_FONT_SIZE,
  MIN_BASE_FONT_SIZE,
  resolveAppearance,
  resolveAppearancePreferences,
  sanitizePromptTypography,
} from "./appearancePreferences";

describe("prompt font size", () => {
  it("follows the text size until one is chosen", () => {
    const appearance = resolveAppearance(resolveAppearancePreferences({ baseFontSize: 19 }));
    expect(appearance.promptFontSize).toBe(19);
    expect(appearance.isPromptFontSizeCustom).toBe(false);
  });

  it("keeps a chosen size apart from the text size", () => {
    const appearance = resolveAppearance(
      resolveAppearancePreferences({ baseFontSize: 19, promptFontSize: 13 }),
    );
    expect(appearance.promptFontSize).toBe(13);
    expect(appearance.baseFontSize).toBe(19);
    expect(appearance.isPromptFontSizeCustom).toBe(true);
  });

  it("clamps a stored size to the text size range and drops one that is not a number", () => {
    expect(resolveAppearancePreferences({ promptFontSize: 99 }).promptFontSize).toBe(
      MAX_BASE_FONT_SIZE,
    );
    expect(resolveAppearancePreferences({ promptFontSize: 2 }).promptFontSize).toBe(
      MIN_BASE_FONT_SIZE,
    );
    expect(resolveAppearancePreferences({ promptFontSize: Number.NaN }).promptFontSize).toBeNull();
    expect(resolveAppearance(resolveAppearancePreferences(null)).promptFontSize).toBe(
      DEFAULT_BASE_FONT_SIZE,
    );
  });
});

describe("sanitizePromptTypography", () => {
  it("keeps a valid stored prompt font and size, including a cleared size", () => {
    expect(sanitizePromptTypography({ promptFontId: "mono", promptFontSize: 14 })).toEqual({
      promptFontId: "mono",
      promptFontSize: 14,
    });
    expect(sanitizePromptTypography({ promptFontId: "text", promptFontSize: null })).toEqual({
      promptFontId: "text",
      promptFontSize: null,
    });
  });

  it("drops an unknown font or a size that is not a number", () => {
    expect(sanitizePromptTypography({ promptFontId: "serif", promptFontSize: "14" })).toEqual({});
    expect(sanitizePromptTypography({})).toEqual({});
  });
});
