import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  createServerUpdateScreenAtoms,
  type ServerUpdateScreen,
  serverUpdateScreenText,
  type UpdateScreenText,
} from "@t3tools/client-runtime/state/updateScreen";
import { Image } from "expo-image";
import { useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { AccessibilityInfo, Keyboard, Platform, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { T3_CODE_BRAND_MARK_SOURCE } from "../../components/brandAssets";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { WindowOverlay } from "../../components/ui/WindowOverlay";
import { environmentCatalog } from "../../connection/catalog";
import { useDeadlinePassed } from "../../lib/clock";
import { serverEnvironment } from "../../state/server";
import { appRestartingAtom, hideAppRestart, UPDATE_LOGO_SIZE } from "./app-restart";

// The update is downloaded and drafts are saved, so nothing slow is left to wait for.
const SLOW_RESTART_MS = 15_000;

const { screenAtom, hiddenRunIdAtom, detailAtom } = createServerUpdateScreenAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  stateAtom: environmentCatalog.stateAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  settingsValueAtom: serverEnvironment.settingsValueAtom,
  retryNow: (registry, environmentId) => environmentCatalog.retryNow.run(registry, environmentId),
});

function UpdateScreenView({
  title,
  versions,
  step,
  lines,
  action,
}: UpdateScreenText & {
  readonly action?: { readonly label: string; readonly run: () => void } | undefined;
}) {
  const insets = useSafeAreaInsets();
  const spoken = [title, ...lines].join(" ");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- iOS leaves the keyboard above the overlay.
  useEffect(() => Keyboard.dismiss(), []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- VoiceOver has no live regions.
  useEffect(() => {
    if (Platform.OS === "ios") AccessibilityInfo.announceForAccessibility(spoken);
  }, [spoken]);

  return (
    <WindowOverlay background={null} onRequestClose={() => action?.run()}>
      <ScrollView
        className="flex-1 bg-screen"
        contentContainerClassName="grow items-center justify-center px-6"
        contentContainerStyle={{ paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }}
      >
        <View className="w-full max-w-xs items-center">
          <Image
            source={T3_CODE_BRAND_MARK_SOURCE}
            accessibilityIgnoresInvertColors
            style={{ width: UPDATE_LOGO_SIZE, height: UPDATE_LOGO_SIZE, borderRadius: 14 }}
          />
          <Text
            accessibilityRole="header"
            accessibilityLiveRegion="polite"
            className="mt-6 text-center text-lg font-t3-medium text-foreground"
          >
            {title}
          </Text>
          {versions === undefined ? null : (
            <Text className="mt-1 text-center text-sm tabular-nums text-foreground-muted">
              {versions}
            </Text>
          )}
          {step === undefined ? null : (
            <>
              <View className="mt-4 h-1 w-full overflow-hidden rounded-full bg-skeleton">
                <View className="h-full bg-foreground" style={{ width: `${step.done * 100}%` }} />
              </View>
              <Text
                accessibilityLiveRegion="polite"
                className="mt-2 text-center text-sm tabular-nums text-foreground-muted"
              >
                {step.label}
              </Text>
            </>
          )}
          <View accessibilityLiveRegion="polite" className="mt-4 gap-2">
            {lines.map((line) => (
              <Text key={line} className="text-center text-sm text-foreground-muted">
                {line}
              </Text>
            ))}
          </View>
          {action === undefined ? null : (
            <View className="mt-6">
              <Button label={action.label} onPress={action.run} tone="contrast" />
            </View>
          )}
        </View>
      </ScrollView>
    </WindowOverlay>
  );
}

function AppRestarting() {
  const gt = useGT();
  const [slowAt] = useState(() => Date.now() + SLOW_RESTART_MS);
  const slow = useDeadlinePassed(slowAt);
  return (
    <UpdateScreenView
      title={gt`T3 Code is updating`}
      lines={[
        gt`T3 Code restarts by itself.`,
        ...(slow
          ? [
              gt`This is taking longer than usual. If nothing happens, quit T3 Code and open it again.`,
            ]
          : []),
      ]}
      action={slow ? { label: gt`Hide`, run: hideAppRestart } : undefined}
    />
  );
}

function ServerUpdating({ screen }: { readonly screen: ServerUpdateScreen }) {
  const m = useMessages();
  const hide = useAtomSet(hiddenRunIdAtom);
  const { action, ...text } = serverUpdateScreenText(screen, useAtomValue(detailAtom), m);
  return <UpdateScreenView {...text} action={{ label: action, run: () => hide(screen.runId) }} />;
}

/** This app's own restart outranks what a server says about itself. */
export default function UpdateScreen() {
  const restarting = useAtomValue(appRestartingAtom);
  const screen = useAtomValue(screenAtom);
  if (restarting) return <AppRestarting />;
  return screen === null ? null : <ServerUpdating screen={screen} />;
}
