import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";

import { ListActionRow } from "../../../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../../../components/ui/ListChoiceRow";
import { SliderRow } from "../../../../components/ui/SliderRow";
import {
  BACKGROUND_RANGES,
  backgroundLayout,
  backgroundOption,
  type BackgroundLayout,
  withBackgroundOption,
} from "../../../../lib/backgroundImage";
import { pickBackgroundImage, removeBackgroundImages } from "../../../../lib/backgroundImageFile";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../../../state/preferences";
import { useAtomCommand } from "../../../../state/use-atom-command";
import { SettingsSection } from "../../components/SettingsSection";

/** The picture behind the chat, with the framing and effects a phone can show. */
export function BackgroundAppearanceSection() {
  const gt = useGT();
  const m = useMessages();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const save = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = AsyncResult.isSuccess(preferences) && !preferences.waiting;
  const background = ready ? (preferences.value.backgroundImage ?? null) : null;

  const choose = async () => {
    setPicking(true);
    setError(null);
    const picked = await pickBackgroundImage(m);
    setPicking(false);
    if (picked === null) return;
    if ("error" in picked) setError(picked.error);
    else void save({ backgroundImage: picked.background });
  };
  const layouts: ReadonlyArray<readonly [BackgroundLayout, string]> = [
    ["cover", gt`Fill`],
    ["contain", gt`Fit`],
    ["stretch", gt`Stretch`],
  ];
  const sliders = [
    ["x", "arrow.left.arrow.right", gt`Horizontal position`],
    ["y", "arrow.up", gt`Vertical position`],
    ["opacity", "eye", gt`Opacity`],
    ["blur", "circle.dashed", gt`Blur`],
  ] as const;

  return (
    <SettingsSection
      title={gt`Background`}
      footer={
        error ??
        gt`Shown behind the chat. Brightness, contrast, saturation and tiling set on the web show only there.`
      }
    >
      <ListActionRow
        icon="photo"
        label={background === null ? gt`Choose background` : gt`Change background`}
        disabled={!ready}
        loading={picking}
        onPress={() => void choose()}
      />
      {background === null ? null : (
        <>
          {layouts.map(([layout, label]) => (
            <ListChoiceRow
              key={layout}
              label={label}
              selected={backgroundLayout(background.options) === layout}
              onPress={() =>
                void save({ backgroundImage: withBackgroundOption(background, "layout", layout) })
              }
            />
          ))}
          {sliders.map(([key, icon, label]) => {
            const [min, max] = BACKGROUND_RANGES[key];
            const value = backgroundOption(background.options, key);
            return (
              <SliderRow
                key={key}
                icon={icon}
                label={label}
                valueLabel={key === "blur" ? `${value}px` : `${value}%`}
                min={min}
                max={max}
                step={1}
                value={value}
                onChange={(next) =>
                  void save({ backgroundImage: withBackgroundOption(background, key, next) })
                }
              />
            );
          })}
          <ListActionRow
            icon="trash"
            tone="danger"
            label={gt`Remove background`}
            onPress={() => {
              void save({ backgroundImage: null });
              removeBackgroundImages();
            }}
          />
        </>
      )}
    </SettingsSection>
  );
}
