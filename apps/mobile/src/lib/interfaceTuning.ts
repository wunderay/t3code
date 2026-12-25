import {
  AppearanceContrast,
  ChatWidth,
  DEFAULT_CLIENT_SETTINGS,
  EffortDisplay,
  EnvironmentIdentificationMode,
  GlassOpacity,
  PanelAnimationDurationMs,
} from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";

import {
  getDescriptorStringValue,
  isReasoningSelect,
  resolveEffortGlyph,
} from "@t3tools/client-runtime/model-traits";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";

import { ANDROID_READING_MAX_WIDTH, CHAT_CONTENT_MAX_WIDTH } from "./layout";
import type {
  MobileThemeAppearance,
  MobileThemeVariable,
  MobileThemeVariables,
} from "./mobileTheme";

/** The web client's Interface settings, stored on the phone under the same field names. */
export interface InterfaceTuning {
  readonly appearanceContrast: AppearanceContrast;
  readonly glassOpacity: GlassOpacity;
  readonly chatWidth: ChatWidth;
  readonly effortDisplay: EffortDisplay;
  readonly panelAnimationDurationMs: PanelAnimationDurationMs;
  readonly environmentIdentificationMode: EnvironmentIdentificationMode;
  readonly persistComposerContextStrip: boolean;
}

const DEFAULT_APPEARANCE_CONTRAST = DEFAULT_CLIENT_SETTINGS.appearanceContrast;
const DEFAULT_GLASS_OPACITY = DEFAULT_CLIENT_SETTINGS.glassOpacity;
// The motion mobile panes had before this was a setting; web defaults to none.
export const DEFAULT_MOBILE_PANEL_ANIMATION_DURATION_MS = 260;
// Web's Wide chat width, 72rem.
export const CHAT_CONTENT_WIDE_MAX_WIDTH = 1152;

const INTERFACE_TUNING_GUARDS = {
  appearanceContrast: Schema.is(AppearanceContrast),
  glassOpacity: Schema.is(GlassOpacity),
  chatWidth: Schema.is(ChatWidth),
  effortDisplay: Schema.is(EffortDisplay),
  panelAnimationDurationMs: Schema.is(PanelAnimationDurationMs),
  environmentIdentificationMode: Schema.is(EnvironmentIdentificationMode),
  persistComposerContextStrip: Schema.is(Schema.Boolean),
} satisfies { readonly [Key in keyof InterfaceTuning]: (value: unknown) => boolean };

/** The stored Interface fields that still match the contract schemas; others are dropped. */
export function sanitizeInterfaceTuning(parsed: Partial<Record<keyof InterfaceTuning, unknown>>) {
  const valid: Partial<Record<keyof InterfaceTuning, unknown>> = {};
  for (const key of Object.keys(INTERFACE_TUNING_GUARDS) as Array<keyof InterfaceTuning>) {
    if (INTERFACE_TUNING_GUARDS[key](parsed[key])) valid[key] = parsed[key];
  }
  return valid as Partial<InterfaceTuning>;
}

export const DEFAULT_INTERFACE_TUNING = resolveInterfaceTuning(null);

export function resolveInterfaceTuning(
  preferences: Partial<InterfaceTuning> | null,
): InterfaceTuning {
  return {
    appearanceContrast: preferences?.appearanceContrast ?? DEFAULT_APPEARANCE_CONTRAST,
    glassOpacity: preferences?.glassOpacity ?? DEFAULT_GLASS_OPACITY,
    chatWidth: preferences?.chatWidth ?? DEFAULT_CLIENT_SETTINGS.chatWidth,
    effortDisplay: preferences?.effortDisplay ?? DEFAULT_CLIENT_SETTINGS.effortDisplay,
    panelAnimationDurationMs:
      preferences?.panelAnimationDurationMs ?? DEFAULT_MOBILE_PANEL_ANIMATION_DURATION_MS,
    environmentIdentificationMode:
      preferences?.environmentIdentificationMode ??
      DEFAULT_CLIENT_SETTINGS.environmentIdentificationMode,
    persistComposerContextStrip:
      preferences?.persistComposerContextStrip ??
      DEFAULT_CLIENT_SETTINGS.persistComposerContextStrip,
  };
}

/**
 * Whether Chat width can change anything: an iPhone has no reading column, and an Android window
 * no wider than its 640 px column (a portrait phone) is already narrower than every choice.
 */
export function chatWidthApplies(input: {
  readonly platform: string;
  readonly isPad: boolean;
  readonly windowWidth: number;
}): boolean {
  if (input.platform === "android") return input.windowWidth > ANDROID_READING_MAX_WIDTH;
  return input.isPad;
}

/** Comfortable keeps each platform's reading width; Full lets the chat fill its pane. */
export function chatContentMaxWidth(input: {
  readonly platform: string;
  readonly splitLayout: boolean;
  readonly chatWidth: ChatWidth;
}): number | undefined {
  if (input.chatWidth === "full") return undefined;
  if (input.platform !== "android" && !input.splitLayout) return undefined;
  if (input.chatWidth === "wide") return CHAT_CONTENT_WIDE_MAX_WIDTH;
  return input.platform === "android" ? ANDROID_READING_MAX_WIDTH : CHAT_CONTENT_MAX_WIDTH;
}

/**
 * Effort as bars, as the web composer shows it: the reasoning level becomes the glyph and the
 * other traits keep their words. Named levels such as Max or Ultrathink stay words (null here).
 */
export function resolveComposerEffortBars(input: {
  readonly descriptors: ReadonlyArray<ProviderOptionDescriptor>;
  readonly primarySelectDescriptorId: string | null;
  readonly ultrathinkPromptControlled: boolean;
  readonly modelSelection: ModelSelection | null;
  readonly reportedModelSelection?: ModelSelection | null | undefined;
}) {
  const reasoning = input.descriptors.find(isReasoningSelect);
  if (!reasoning) return null;
  const ultrathink =
    input.ultrathinkPromptControlled && reasoning.id === input.primarySelectDescriptorId;
  const glyph = resolveEffortGlyph(
    reasoning,
    ultrathink
      ? "ultrathink"
      : getDescriptorStringValue(reasoning, input.modelSelection, input.reportedModelSelection),
  );
  if (!glyph || glyph.special !== null) return null;
  // Fast mode off has no word of its own beside a level; alone it would read "Normal".
  const fast = input.descriptors.some(
    (descriptor) => descriptor.id === "fastMode" && descriptor.currentValue === true,
  );
  return {
    count: glyph.count,
    filled: glyph.filled,
    label: glyph.label,
    descriptors: input.descriptors.filter(
      (descriptor) => descriptor !== reasoning && (fast || descriptor.id !== "fastMode"),
    ),
  };
}

type Rgba = readonly [number, number, number, number];

function parseColor(color: string | undefined): Rgba | null {
  if (color === undefined) return null;
  const hex = /^#([\da-f]{2})([\da-f]{2})([\da-f]{2})([\da-f]{2})?$/i.exec(color.trim());
  if (hex) {
    const channel = (value: string) => Number.parseInt(value, 16);
    return [
      channel(hex[1]!),
      channel(hex[2]!),
      channel(hex[3]!),
      hex[4] === undefined ? 1 : channel(hex[4]) / 255,
    ];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,\s/]+([\d.]+))?\s*\)$/i.exec(
    color.trim(),
  );
  if (!rgb) return null;
  return [
    Number(rgb[1]),
    Number(rgb[2]),
    Number(rgb[3]),
    rgb[4] === undefined ? 1 : Number(rgb[4]),
  ];
}

function formatColor([red, green, blue, alpha]: Rgba): string {
  const channels = [red, green, blue].map((value) => Math.max(0, Math.min(255, Math.round(value))));
  if (alpha >= 1) {
    return `#${channels.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
  }
  return `rgba(${channels.join(", ")}, ${Number(Math.max(0, alpha).toFixed(4))})`;
}

/** CSS color-mix in sRGB: `amount` of `to` over `from`, with premultiplied alpha. */
function mix(from: Rgba, to: Rgba, amount: number): Rgba {
  const alpha = from[3] * (1 - amount) + to[3] * amount;
  if (alpha === 0) return [0, 0, 0, 0];
  const channel = (index: 0 | 1 | 2) =>
    (from[index] * from[3] * (1 - amount) + to[index] * to[3] * amount) / alpha;
  return [channel(0), channel(1), channel(2), alpha];
}

const TEXT_ROLES: ReadonlyArray<readonly [MobileThemeVariable, MobileThemeVariable]> = [
  ["--color-foreground", "--color-screen"],
  ["--color-foreground-secondary", "--color-screen"],
  ["--color-foreground-muted", "--color-screen"],
  ["--color-foreground-tertiary", "--color-screen"],
  ["--color-placeholder", "--color-input"],
  ["--color-icon", "--color-screen"],
  ["--color-icon-muted", "--color-screen"],
  ["--color-icon-subtle", "--color-screen"],
  ["--color-header-foreground", "--color-header"],
  ["--color-secondary-foreground", "--color-secondary"],
  ["--color-md-body", "--color-screen"],
  ["--color-md-strong", "--color-screen"],
  ["--color-md-code-text", "--color-md-code-bg"],
  ["--color-drawer-foreground", "--color-drawer"],
  ["--color-drawer-foreground-muted", "--color-drawer"],
  ["--color-thread-selected-foreground", "--color-thread-selected"],
  ["--color-thread-selected-foreground-muted", "--color-thread-selected"],
];

const BORDER_ROLES: ReadonlyArray<MobileThemeVariable> = [
  "--color-border",
  "--color-border-subtle",
  "--color-separator",
  "--color-input-border",
  "--color-header-border",
  "--color-secondary-border",
  "--color-composer-border",
  "--color-md-blockquote-border",
  "--color-md-hr",
  "--color-drawer-border",
];

const GLASS_ROLES: ReadonlyArray<MobileThemeVariable> = [
  "--color-glass-surface",
  "--color-glass-fallback",
  "--color-composer-panel",
  "--color-composer-surface",
  "--color-sheet",
];

/**
 * Web's contrast and glass opacity applied to a mobile palette. Below 100% contrast text fades
 * toward its surface and borders toward transparent; above it text moves toward black or white and
 * borders toward the foreground. Glass at 100% is solid; below the 80% default it thins out.
 */
export function tuneThemeVariables(
  variables: MobileThemeVariables,
  appearance: MobileThemeAppearance,
  tuning: Pick<InterfaceTuning, "appearanceContrast" | "glassOpacity">,
): MobileThemeVariables {
  const contrast = tuning.appearanceContrast;
  const glass = tuning.glassOpacity;
  if (contrast === DEFAULT_APPEARANCE_CONTRAST && glass === DEFAULT_GLASS_OPACITY) {
    return variables;
  }
  const next: Record<string, string> = { ...variables };
  const update = (role: MobileThemeVariable, tune: (color: Rgba) => Rgba) => {
    const color = parseColor(variables[role]);
    if (color) next[role] = formatColor(tune(color));
  };
  if (contrast !== DEFAULT_APPEARANCE_CONTRAST) {
    const base = Math.min(contrast, 100) / 100;
    const boost = Math.max(contrast - 100, 0) / 100;
    const target: Rgba = appearance === "dark" ? [255, 255, 255, 1] : [0, 0, 0, 1];
    const foreground = parseColor(variables["--color-foreground"]);
    for (const [role, surfaceRole] of TEXT_ROLES) {
      const surface = parseColor(variables[surfaceRole]);
      if (!surface) continue;
      update(role, (color) => mix(mix(surface, color, base), target, boost));
    }
    for (const role of BORDER_ROLES) {
      update(role, (color) => {
        const faded: Rgba = [color[0], color[1], color[2], color[3] * base];
        return foreground ? mix(faded, foreground, boost / 4) : faded;
      });
    }
  }
  if (glass !== DEFAULT_GLASS_OPACITY) {
    for (const role of GLASS_ROLES) {
      update(role, (color) => [
        color[0],
        color[1],
        color[2],
        glass < DEFAULT_GLASS_OPACITY
          ? (color[3] * glass) / DEFAULT_GLASS_OPACITY
          : color[3] +
            ((1 - color[3]) * (glass - DEFAULT_GLASS_OPACITY)) / (100 - DEFAULT_GLASS_OPACITY),
      ]);
    }
  }
  return next as MobileThemeVariables;
}
