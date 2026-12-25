import { useAtomValue } from "@effect/atom-react";
import type { ComponentProps } from "react";
import {
  MAX_APPEARANCE_CONTRAST,
  MAX_GLASS_OPACITY,
  MAX_PANEL_ANIMATION_DURATION_MS,
  MIN_APPEARANCE_CONTRAST,
  MIN_GLASS_OPACITY,
  MIN_PANEL_ANIMATION_DURATION_MS,
  type ChatWidth,
  type EffortDisplay,
} from "@t3tools/contracts/settings";
import Constants from "expo-constants";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Platform, useWindowDimensions } from "react-native";

import { Menu } from "../../../../components/ui/Menu";
import { SliderRow } from "../../../../components/ui/SliderRow";
import { chatWidthApplies } from "../../../../lib/interfaceTuning";
import { resolveMobileStageLabel } from "../../../../lib/mobileBranding";
import { NATIVE_WORKSPACE_COLUMNS_SUPPORTED } from "../../../../native/NativeWorkspaceColumns";
import {
  interfaceTuningAtom,
  mobilePreferencesAtom,
  saveMobilePreferences,
} from "../../../../state/preferences";
import { useAtomCommand } from "../../../../state/use-atom-command";
import { SettingsRow } from "../../components/SettingsRow";
import { SettingsSection } from "../../components/SettingsSection";
import { SettingsSwitchRow } from "../../components/SettingsSwitchRow";

const CHAT_WIDTH_CHOICES: ReadonlyArray<{ readonly id: ChatWidth; readonly label: string | Msg }> =
  [
    { id: "comfortable", label: msg("Comfortable") },
    { id: "wide", label: msg("Wide") },
    { id: "full", label: msg({ context: "chat width" })`Full` },
  ];

const EFFORT_DISPLAY_CHOICES: ReadonlyArray<{
  readonly id: EffortDisplay;
  readonly label: string | Msg;
}> = [
  { id: "label", label: msg({ context: "show effort as a word" })`Word` },
  { id: "bars", label: msg({ context: "show effort as bars" })`Bars` },
];

// Glass is translucent only on iOS; Android paints these surfaces opaque.
const SHOWS_GLASS_OPACITY = Platform.OS === "ios";
// UIKit animates the native iPad columns itself; only the React Native panes use this.
const SHOWS_ANIMATION_SPEED =
  Platform.OS === "android" ||
  (Platform.OS === "ios" && Platform.isPad && !NATIVE_WORKSPACE_COLUMNS_SUPPORTED);
// Mobile has no channel artwork, only the Dev or Nightly badge beside the title.
const STAGE_LABEL = resolveMobileStageLabel(Constants.expoConfig?.extra?.appVariant);
const ANIMATION_SPEED_STEP = 20;

function ChoiceMenuRow<Id extends string>(props: {
  readonly disabled: boolean;
  readonly icon: ComponentProps<typeof SettingsRow>["icon"];
  readonly label: string;
  readonly choices: ReadonlyArray<{ readonly id: Id; readonly label: string | Msg }>;
  readonly selected: Id;
  readonly onSelect: (id: Id) => void;
}) {
  const m = useMessages();
  const selected = props.choices.find((choice) => choice.id === props.selected);
  return (
    <Menu
      title={props.label}
      actions={props.choices.map((choice) => ({
        id: choice.id,
        title: m(choice.label),
        state: choice.id === props.selected ? ("on" as const) : ("off" as const),
      }))}
      onPressAction={({ nativeEvent }) => {
        const choice = props.choices.find((item) => item.id === nativeEvent.event);
        if (choice) props.onSelect(choice.id);
      }}
    >
      <SettingsRow
        disabled={props.disabled}
        icon={props.icon}
        label={props.label}
        valuePosition="trailing"
        value={selected === undefined ? undefined : m(selected.label)}
      />
    </Menu>
  );
}

export function InterfaceAppearanceSection() {
  const gt = useGT();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const disabled = !AsyncResult.isSuccess(useAtomValue(mobilePreferencesAtom));
  const tuning = useAtomValue(interfaceTuningAtom);
  const showsChatWidth = chatWidthApplies({
    platform: Platform.OS,
    isPad: Platform.OS === "ios" && Platform.isPad,
    windowWidth: useWindowDimensions().width,
  });

  return (
    <SettingsSection title={gt`Interface`}>
      <SliderRow
        disabled={disabled}
        icon="circle.inset.filled"
        label={gt`Contrast`}
        min={MIN_APPEARANCE_CONTRAST}
        max={MAX_APPEARANCE_CONTRAST}
        step={5}
        value={tuning.appearanceContrast}
        valueLabel={gt`${{ percent: tuning.appearanceContrast }}%`}
        onChange={(appearanceContrast) => void savePreferences({ appearanceContrast })}
      />
      {SHOWS_GLASS_OPACITY ? (
        <SliderRow
          disabled={disabled}
          icon="square.on.square"
          label={gt`Glass opacity`}
          min={MIN_GLASS_OPACITY}
          max={MAX_GLASS_OPACITY}
          step={5}
          value={tuning.glassOpacity}
          valueLabel={gt`${{ percent: tuning.glassOpacity }}%`}
          onChange={(glassOpacity) => void savePreferences({ glassOpacity })}
        />
      ) : null}
      {showsChatWidth ? (
        <ChoiceMenuRow
          disabled={disabled}
          icon="arrow.left.arrow.right"
          label={gt`Chat width`}
          choices={CHAT_WIDTH_CHOICES}
          selected={tuning.chatWidth}
          onSelect={(chatWidth) => void savePreferences({ chatWidth })}
        />
      ) : null}
      <ChoiceMenuRow
        disabled={disabled}
        icon="brain"
        label={gt`Effort display`}
        choices={EFFORT_DISPLAY_CHOICES}
        selected={tuning.effortDisplay}
        onSelect={(effortDisplay) => void savePreferences({ effortDisplay })}
      />
      {SHOWS_ANIMATION_SPEED ? (
        <SliderRow
          disabled={disabled}
          icon="timer"
          label={gt`Animation speed`}
          min={MIN_PANEL_ANIMATION_DURATION_MS}
          max={MAX_PANEL_ANIMATION_DURATION_MS}
          step={ANIMATION_SPEED_STEP}
          value={tuning.panelAnimationDurationMs}
          valueLabel={
            tuning.panelAnimationDurationMs === 0
              ? gt({ context: "animations turned off" })`Off`
              : gt`${{ duration: tuning.panelAnimationDurationMs }} ms`
          }
          onChange={(panelAnimationDurationMs) =>
            void savePreferences({ panelAnimationDurationMs })
          }
        />
      ) : null}
      {STAGE_LABEL === null ? null : (
        <SettingsSwitchRow
          disabled={disabled}
          icon="tag"
          label={gt`Environment labels`}
          subtitle={gt`Show the ${{ stage: STAGE_LABEL }} badge beside the T3 Code title.`}
          value={tuning.environmentIdentificationMode !== "none"}
          onValueChange={(show) =>
            void savePreferences({ environmentIdentificationMode: show ? "artwork" : "none" })
          }
        />
      )}
      <SettingsSwitchRow
        disabled={disabled}
        icon="arrow.triangle.branch"
        label={gt`Keep composer context visible`}
        subtitle={gt`Keep the checkout and branch above the composer after a thread starts.`}
        value={tuning.persistComposerContextStrip}
        onValueChange={(persistComposerContextStrip) =>
          void savePreferences({ persistComposerContextStrip })
        }
      />
    </SettingsSection>
  );
}
