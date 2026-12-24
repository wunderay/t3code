import { msg, useGT } from "gt-react-native";

import type { MobilePromptFontId } from "../../../../lib/fontFamilies";
import {
  BASE_FONT_SIZE_STEP,
  MAX_BASE_FONT_SIZE,
  MIN_BASE_FONT_SIZE,
} from "../../../../lib/appearancePreferences";
import { SettingsSection } from "../../components/SettingsSection";
import { SettingsSwitchRow } from "../../components/SettingsSwitchRow";
import { useAppearancePreferences } from "../AppearancePreferencesProvider";
import {
  AppearancePreviewSeparator,
  PromptAppearancePreview,
} from "../components/AppearancePreviews";
import { FontSizeSliderRow } from "../components/FontSizeSliderRow";
import { FontMenuRow, type FontChoice } from "./TextAppearanceSection";

const PROMPT_FONT_CHOICES: ReadonlyArray<FontChoice<MobilePromptFontId>> = [
  {
    id: "text",
    label: msg({ context: "prompt font choice: the same font as other text" })`Text font`,
  },
  {
    id: "mono",
    label: msg({ context: "prompt font choice: the monospace font chosen above" })`Monospace font`,
  },
];

/** The box you write prompts in, like web's prompt font and size. */
export function PromptAppearanceSection() {
  const gt = useGT();
  const { isReady, appearance, promptFontId, setPromptFontId, setPromptFontSize } =
    useAppearancePreferences();
  const custom = appearance.isPromptFontSizeCustom;

  return (
    <SettingsSection
      title={gt({ context: "settings section for the box you write prompts in" })`Prompt`}
    >
      <PromptAppearancePreview fontSize={appearance.promptFontSize} />
      <AppearancePreviewSeparator />
      <FontMenuRow
        disabled={!isReady}
        icon="textformat"
        label={gt({ context: "settings row for the typeface of the prompt box" })`Font`}
        choices={PROMPT_FONT_CHOICES}
        selected={promptFontId}
        onSelect={setPromptFontId}
      />
      <SettingsSwitchRow
        disabled={!isReady}
        icon="textformat.size"
        label={gt`Custom font size`}
        onValueChange={(enabled) => setPromptFontSize(enabled ? appearance.promptFontSize : null)}
        value={custom}
      />
      {custom ? (
        <FontSizeSliderRow
          disabled={!isReady}
          icon="textformat.size"
          label={gt`Font size`}
          max={MAX_BASE_FONT_SIZE}
          min={MIN_BASE_FONT_SIZE}
          onChange={setPromptFontSize}
          step={BASE_FONT_SIZE_STEP}
          value={appearance.promptFontSize}
          valueLabel={gt`${{ size: appearance.promptFontSize }} pt`}
        />
      ) : null}
    </SettingsSection>
  );
}
