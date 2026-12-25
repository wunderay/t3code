import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import { describe, expect, it } from "vite-plus/test";

import {
  CHAT_CONTENT_WIDE_MAX_WIDTH,
  DEFAULT_INTERFACE_TUNING,
  chatContentMaxWidth,
  chatWidthApplies,
  resolveComposerEffortBars,
  resolveInterfaceTuning,
  sanitizeInterfaceTuning,
  tuneThemeVariables,
} from "./interfaceTuning";
import { ANDROID_READING_MAX_WIDTH, CHAT_CONTENT_MAX_WIDTH } from "./layout";
import type { MobileThemeVariables } from "./mobileTheme";

const palette = (overrides: Record<string, string>) =>
  ({
    "--color-screen": "#ffffff",
    "--color-foreground": "#000000",
    "--color-border": "#808080",
    "--color-glass-surface": "rgba(255, 255, 255, 0.6)",
    "--color-composer-panel": "not-a-color",
    ...overrides,
  }) as unknown as MobileThemeVariables;

describe("resolveInterfaceTuning", () => {
  it("keeps web's defaults except the mobile pane motion, and reads stored values", () => {
    expect(DEFAULT_INTERFACE_TUNING).toEqual({
      appearanceContrast: 100,
      glassOpacity: 80,
      chatWidth: "comfortable",
      effortDisplay: "label",
      panelAnimationDurationMs: 260,
      environmentIdentificationMode: "artwork",
      persistComposerContextStrip: false,
    });
    expect(
      resolveInterfaceTuning({ chatWidth: "full", panelAnimationDurationMs: 0, glassOpacity: 40 }),
    ).toMatchObject({ chatWidth: "full", panelAnimationDurationMs: 0, glassOpacity: 40 });
  });
});

describe("chatContentMaxWidth", () => {
  it("keeps each platform's reading width when comfortable and widens or lifts it otherwise", () => {
    const width = (
      platform: string,
      splitLayout: boolean,
      chatWidth: "comfortable" | "wide" | "full",
    ) => chatContentMaxWidth({ platform, splitLayout, chatWidth });
    expect(width("android", false, "comfortable")).toBe(ANDROID_READING_MAX_WIDTH);
    expect(width("ios", true, "comfortable")).toBe(CHAT_CONTENT_MAX_WIDTH);
    expect(width("ios", false, "comfortable")).toBeUndefined();
    expect(width("android", false, "wide")).toBe(CHAT_CONTENT_WIDE_MAX_WIDTH);
    expect(width("ios", true, "wide")).toBe(CHAT_CONTENT_WIDE_MAX_WIDTH);
    expect(width("ios", false, "wide")).toBeUndefined();
    expect(width("android", true, "full")).toBeUndefined();
  });
});

describe("tuneThemeVariables", () => {
  it("returns the palette untouched at the defaults", () => {
    const variables = palette({});
    expect(
      tuneThemeVariables(variables, "light", { appearanceContrast: 100, glassOpacity: 80 }),
    ).toBe(variables);
  });

  it("fades text toward its surface and borders toward transparent below 100%", () => {
    const tuned = tuneThemeVariables(palette({}), "light", {
      appearanceContrast: 50,
      glassOpacity: 80,
    });
    expect(tuned["--color-foreground"]).toBe("#808080");
    expect(tuned["--color-border"]).toBe("rgba(128, 128, 128, 0.5)");
    expect(tuned["--color-glass-surface"]).toBe("rgba(255, 255, 255, 0.6)");
  });

  it("moves dark text toward white and borders toward the foreground above 100%", () => {
    const tuned = tuneThemeVariables(
      palette({
        "--color-screen": "#000000",
        "--color-foreground": "#808080",
        "--color-border": "#000000",
      }),
      "dark",
      { appearanceContrast: 200, glassOpacity: 80 },
    );
    expect(tuned["--color-foreground"]).toBe("#ffffff");
    expect(tuned["--color-border"]).toBe("#202020");
  });

  it("makes glass solid at 100% and thinner below the default, leaving unparsed colors alone", () => {
    const solid = tuneThemeVariables(palette({}), "light", {
      appearanceContrast: 100,
      glassOpacity: 100,
    });
    expect(solid["--color-glass-surface"]).toBe("#ffffff");
    expect(solid["--color-composer-panel"]).toBe("not-a-color");
    expect(solid["--color-foreground"]).toBe("#000000");
    const thin = tuneThemeVariables(palette({}), "light", {
      appearanceContrast: 100,
      glassOpacity: 40,
    });
    expect(thin["--color-glass-surface"]).toBe("rgba(255, 255, 255, 0.3)");
  });
});

describe("resolveComposerEffortBars", () => {
  const effort = (currentValue: string): ProviderOptionDescriptor => ({
    id: "effort",
    label: "Reasoning",
    type: "select",
    options: ["low", "medium", "high", "max"].map((id) => ({ id, label: id })),
    currentValue,
  });
  const fastMode = (on: boolean): ProviderOptionDescriptor => ({
    id: "fastMode",
    label: "Fast mode",
    type: "boolean",
    currentValue: on,
  });
  const bars = (descriptors: ReadonlyArray<ProviderOptionDescriptor>, ultrathink = false) =>
    resolveComposerEffortBars({
      descriptors,
      primarySelectDescriptorId: "effort",
      ultrathinkPromptControlled: ultrathink,
      modelSelection: null,
    });

  it("turns the level into bars and leaves the other traits", () => {
    expect(bars([effort("medium"), fastMode(true)])).toEqual({
      count: 3,
      filled: 2,
      label: "medium",
      descriptors: [fastMode(true)],
    });
  });

  it("drops fast mode when it is off, so no Normal stands beside the bars", () => {
    expect(bars([effort("high"), fastMode(false)])?.descriptors).toEqual([]);
  });

  it("keeps named levels and prompt-controlled Ultrathink as words", () => {
    expect(bars([effort("max")])).toBeNull();
    expect(bars([fastMode(true)])).toBeNull();
    expect(
      bars(
        [{ ...effort("high"), promptInjectedValues: ["ultrathink"] } as ProviderOptionDescriptor],
        true,
      ),
    ).toBeNull();
  });
});

describe("chatWidthApplies", () => {
  it("shows Chat width only where the reading column can grow", () => {
    expect(chatWidthApplies({ platform: "android", isPad: false, windowWidth: 412 })).toBe(false);
    expect(chatWidthApplies({ platform: "android", isPad: false, windowWidth: 640 })).toBe(false);
    expect(chatWidthApplies({ platform: "android", isPad: false, windowWidth: 915 })).toBe(true);
    expect(chatWidthApplies({ platform: "ios", isPad: false, windowWidth: 932 })).toBe(false);
    expect(chatWidthApplies({ platform: "ios", isPad: true, windowWidth: 744 })).toBe(true);
  });
});

describe("sanitizeInterfaceTuning", () => {
  const roundTrip = (value: object) => sanitizeInterfaceTuning(JSON.parse(JSON.stringify(value)));

  it("keeps every stored Interface field through a save and load", () => {
    const stored = {
      appearanceContrast: 150,
      glassOpacity: 40,
      chatWidth: "wide",
      effortDisplay: "bars",
      panelAnimationDurationMs: 0,
      environmentIdentificationMode: "none",
      persistComposerContextStrip: true,
    } as const;
    expect(roundTrip({ ...stored, themeMode: "dark" })).toEqual(stored);
  });

  it("drops each field outside its contract schema", () => {
    expect(
      roundTrip({
        appearanceContrast: 300,
        glassOpacity: 7,
        chatWidth: "huge",
        effortDisplay: "dots",
        panelAnimationDurationMs: 12.5,
        environmentIdentificationMode: "banner",
        persistComposerContextStrip: "yes",
      }),
    ).toEqual({});
  });
});
