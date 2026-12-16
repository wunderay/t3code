import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { isThreadIsolationRequired } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react-native";
import { useMemo, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, { ReduceMotion, SlideInLeft } from "react-native-reanimated";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { useEnvironmentServerConfig } from "../../state/entities";
import { buildModelOptions } from "../../lib/modelOptions";
import { RUNTIME_MODE_CHOICES } from "../threads/thread-settings-options";

export const createDrawerPan = () => Gesture.Pan().maxPointers(1).runOnJS(true);

export function ThreadDrawer(props: {
  readonly title: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const { onClose } = props;
  const close = useMemo(
    () =>
      createDrawerPan()
        .activeOffsetX(-22)
        .failOffsetY([-14, 14])
        .onEnd((event) => {
          if (event.translationX < -64 || event.velocityX < -600) onClose();
        }),
    [onClose],
  );
  return (
    <Modal transparent statusBarTranslucent onRequestClose={props.onClose}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <SafeAreaProvider>
          <Pressable
            accessible={false}
            className="absolute inset-0 bg-black/40"
            onPress={props.onClose}
          />
          <GestureDetector gesture={close}>
            <Animated.View
              accessibilityViewIsModal
              entering={SlideInLeft.duration(180).reduceMotion(ReduceMotion.System)}
              className="h-full w-[86%] max-w-[380px] bg-drawer"
            >
              <SafeAreaView style={{ flex: 1 }} edges={["left", "top", "bottom"]}>
                <View className="min-h-14 flex-row items-center pl-5 pr-2">
                  <Text
                    accessibilityRole="header"
                    className="flex-1 text-xl font-t3-bold text-foreground"
                  >
                    {props.title}
                  </Text>
                  <Pressable
                    accessibilityLabel={gt`Close`}
                    accessibilityRole="button"
                    className="size-[48px] items-center justify-center rounded-full active:bg-subtle"
                    onPress={props.onClose}
                  >
                    <SymbolView name="xmark" size={19} tintColorClassName="accent-icon" />
                  </Pressable>
                </View>
                <ScrollView
                  contentContainerClassName="gap-4 px-4 pb-6"
                  keyboardShouldPersistTaps="handled"
                >
                  {props.children}
                </ScrollView>
              </SafeAreaView>
            </Animated.View>
          </GestureDetector>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </Modal>
  );
}

export function ThreadDetailsDrawer(props: {
  readonly thread: EnvironmentThreadShell;
  readonly project: string;
  readonly environment: string | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const { thread } = props;
  const labels = useSavedEnvironmentLabels();
  const config = useEnvironmentServerConfig(thread.environmentId);
  const selection = thread.modelSelection;
  const model = buildModelOptions(
    config,
    selection,
    selection.instanceId,
    thread.projectId,
    true,
  ).find(
    (option) =>
      option.selection.instanceId === selection.instanceId &&
      option.selection.model === selection.model,
  );
  const override = config?.settings.threadIsolationOverrides[thread.id];
  const canOptOut =
    config?.threadIsolation?.supportsOptOut && !isThreadIsolationRequired(config.managedPolicy);
  const mode = RUNTIME_MODE_CHOICES.find((choice) => choice.mode === thread.runtimeMode);
  const reason = config?.threadIsolation?.threads?.[thread.id];
  const isolation = !config
    ? gt`Disconnected`
    : !config.settings.threadIsolation || (canOptOut && override?.disabled)
      ? gt`Off`
      : (override?.refuseUnisolated ?? config.settings.threadIsolationPolicy.refuseUnisolated)
        ? gt`Require`
        : gt`Prefer`;
  const fields = [
    [gt`Project`, props.project],
    [
      gt`Environment`,
      props.environment ?? labels.get(thread.environmentId) ?? thread.environmentId,
    ],
    [gt`Permissions`, mode ? m(mode.label) : thread.runtimeMode],
    [gt`Thread isolation`, isolation],
    [gt`Model`, model?.shortName ?? model?.label ?? selection.model],
    [gt`Branch`, thread.branch],
    [gt`Worktree`, thread.worktreePath],
  ] as const;
  return (
    <ThreadDrawer title={gt`Details`} onClose={props.onClose}>
      <Text className="px-1 text-lg font-t3-medium text-foreground">{thread.title}</Text>
      <View className="overflow-hidden rounded-2xl bg-grouped-card px-4">
        {fields.map(([label, value]) =>
          value ? (
            <View key={label} className="gap-1 border-b border-border-subtle py-3">
              <Text className="text-xs font-t3-medium text-foreground-muted">{label}</Text>
              <Text selectable className="text-base text-foreground">
                {value}
              </Text>
            </View>
          ) : null,
        )}
      </View>
      {reason ? (
        <Text className="text-sm text-danger-foreground">{gt`This thread's last session started without isolation: ${{ reason }}.`}</Text>
      ) : null}
    </ThreadDrawer>
  );
}
