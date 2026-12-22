import type { ModelSelection, ProviderDriverKind, RuntimeMode } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import {
  buildTraitsTriggerDisplay,
  getPromptControlledTraits,
} from "@t3tools/client-runtime/model-traits";
import type { ModelOption } from "../lib/modelOptions";
import { resolveProviderOptionDescriptors } from "../lib/providerOptions";
import { AppText as Text } from "./ui/AppText";
import { Pressable, View } from "react-native";
import { SymbolView } from "./ui/AppSymbol";
import { RUNTIME_MODE_CHOICES } from "../features/threads/thread-settings-options";
import { ProviderIcon, ProviderInstanceIcon, providerInstanceNameLabel } from "./ProviderIcon";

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
  const summary = props.provider
    ? buildTraitsTriggerDisplay(
        {
          descriptors,
          primarySelectDescriptorId: promptTraits.primarySelectDescriptor?.id ?? null,
          ultrathinkPromptControlled: promptTraits.ultrathinkPromptControlled,
          modelSelection: props.selection,
          reportedModelSelection: props.reportedSelection,
        },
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
  const settings = [summary, runtime ? m(runtime.label) : null].filter(Boolean).join(" · ");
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
          <Text className="text-xs text-foreground-muted" numberOfLines={2}>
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
    </Pressable>
  );
}
