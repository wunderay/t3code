import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { useGT, useMessages } from "gt-react-native";
import {
  buildTraitsTriggerDisplay,
  getPromptControlledTraits,
} from "@t3tools/client-runtime/model-traits";
import type { ModelOption } from "../lib/modelOptions";
import { resolveProviderOptionDescriptors } from "../lib/providerOptions";
import { AppText as Text } from "./ui/AppText";
import { ProviderIcon, ProviderInstanceIcon, providerInstanceNameLabel } from "./ProviderIcon";
import { useAtomValue } from "@effect/atom-react";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { resolveComposerEffortBars } from "../lib/interfaceTuning";
import { interfaceTuningAtom } from "../state/preferences";
import { Pressable, View } from "react-native";
import { SymbolView } from "./ui/AppSymbol";
import { RUNTIME_MODE_CHOICES } from "../features/threads/thread-settings-options";

export function ComposerModelControl(props: {
  readonly modelOption: ModelOption | null;
  readonly selection: ModelSelection | null;
  readonly provider: ProviderDriverKind | undefined;
  readonly reportedSelection?: ModelSelection | null | undefined;
  readonly prompt: string;
  readonly surfaceColor: string;
  readonly runtimeMode: RuntimeMode;
  readonly size?: "regular" | "large";
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const descriptors = resolveProviderOptionDescriptors({
    capabilities: props.modelOption?.capabilities,
    selections: props.selection?.options,
  });
  const promptTraits = getPromptControlledTraits(descriptors, props.prompt);
  const traitsInput = {
    descriptors,
    primarySelectDescriptorId: promptTraits.primarySelectDescriptor?.id ?? null,
    ultrathinkPromptControlled: promptTraits.ultrathinkPromptControlled,
    modelSelection: props.selection,
    reportedModelSelection: props.reportedSelection,
  };
  const effortBars =
    useAtomValue(interfaceTuningAtom).effortDisplay === "bars" && props.provider
      ? resolveComposerEffortBars(traitsInput)
      : null;
  const summary = props.provider
    ? buildTraitsTriggerDisplay(
        { ...traitsInput, descriptors: effortBars?.descriptors ?? descriptors },
        m,
      ).label
    : "";
  const badge = props.modelOption?.providerBadge;
  const label = props.modelOption?.label ?? props.selection?.model ?? gt`Choose model`;
  const providerNameLabel = badge
    ? providerInstanceNameLabel({
        provider: props.modelOption?.providerDriver,
        iconUrl: props.modelOption?.providerIconUrl,
        displayName: badge.displayName,
        showBadge: badge.showBadge,
      })
    : null;
  const shortLabel = props.modelOption?.shortName ?? label;
  const size = props.size === "large" ? 22 : 18;
  const runtime = RUNTIME_MODE_CHOICES.find((choice) => choice.mode === props.runtimeMode);
  const settings = [effortBars?.label, summary, runtime ? m(runtime.label) : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <Pressable
      accessibilityLabel={[
        gt`Model and reasoning settings`,
        label,
        badge?.showBadge ? badge.displayName : null,
        settings,
      ]
        .filter(Boolean)
        .join(", ")}
      accessibilityRole="button"
      className="min-h-[48px] min-w-0 flex-1 flex-row items-center gap-2 rounded-2xl px-2 py-1 active:bg-subtle"
      onPress={props.onPress}
    >
      {badge?.showBadge ? (
        <ProviderInstanceIcon
          iconUrl={props.modelOption?.providerIconUrl}
          provider={props.modelOption?.providerDriver}
          displayName={badge.displayName}
          accentColor={badge.accentColor}
          badgeText={badge.initials}
          showBadge
          surfaceColor={props.surfaceColor}
          size={size}
        />
      ) : (
        <ProviderIcon
          iconUrl={props.modelOption?.providerIconUrl}
          provider={props.modelOption?.providerDriver}
          size={size}
        />
      )}
      <View className="min-w-0 shrink">
        <View className="flex-row items-center gap-1.5">
          <Text numberOfLines={1} className="min-w-0 shrink text-sm font-t3-medium text-foreground">
            {shortLabel}
          </Text>
          {providerNameLabel ? (
            <Text
              numberOfLines={1}
              ellipsizeMode="middle"
              className="max-w-[45%] shrink text-xs text-foreground-muted"
            >
              {providerNameLabel}
            </Text>
          ) : null}
          <SymbolView name="chevron.down" size={10} tintColorClassName="accent-icon-muted" />
        </View>
        {settings ? (
          <View className="flex-row items-center gap-1.5">
            {effortBars ? <EffortBars count={effortBars.count} filled={effortBars.filled} /> : null}
            {summary || runtime ? (
              <Text className="min-w-0 shrink text-xs text-foreground-muted" numberOfLines={2}>
                {summary}
                {summary && runtime ? " · " : null}
                {runtime ? (
                  <Text
                    className={
                      props.runtimeMode === "full-access"
                        ? "text-xs text-warning-foreground"
                        : "text-xs text-foreground-muted"
                    }
                  >
                    {m(runtime.label)}
                  </Text>
                ) : null}
              </Text>
            ) : null}
          </View>
        ) : null}
      </View>
    </Pressable>
  );
}

/** Rising bars on whole pixels, filled up to the current level; the web composer's glyph. */
function EffortBars(props: { readonly count: number; readonly filled: number }) {
  const maxBar = 10;
  const step = Math.max(1, Math.round(maxBar / 2 / Math.max(props.count - 1, 1)));
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="flex-row items-end"
      style={{ height: maxBar, gap: 2 }}
    >
      {Array.from({ length: props.count }, (_, index) => (
        <View
          key={index}
          className="bg-foreground-muted"
          style={{
            width: 2,
            height: maxBar - (props.count - 1 - index) * step,
            opacity: index < props.filled ? 1 : 0.4,
          }}
        />
      ))}
    </View>
  );
}
