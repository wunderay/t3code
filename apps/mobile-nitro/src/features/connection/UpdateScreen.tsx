import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  createServerUpdateScreenAtoms,
  type ServerUpdateScreen,
  serverUpdateScreenText,
} from "@t3tools/client-runtime/state/updateScreen";
import {
  Image,
  ScrollView,
  ScrollViewContent,
  Text,
  useRootContext,
  View,
} from "nitro-ui-renderer";

import lightMark from "../../../../mobile/assets/welcome-motion/light/mark.png";
import darkMark from "../../../../mobile/assets/welcome-motion/mark.png";
import { useMessages } from "../../i18n/messages.ts";
import {
  PresentedGroup,
  useViewControllerSize,
} from "../../navigation/createSheetStackNavigator.tsx";
import { environmentCatalog } from "../../state/environmentCatalog.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";

const { screenAtom, hiddenRunIdAtom, detailAtom } = createServerUpdateScreenAtoms({
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  stateAtom: environmentCatalog.stateAtom,
  configValueAtom: serverEnvironment.configValueAtom,
  settingsValueAtom: serverEnvironment.settingsValueAtom,
  retryNow: (registry, environmentId) => environmentCatalog.retryNow.run(registry, environmentId),
});

function UpdateScreenView(props: {
  readonly screen: ServerUpdateScreen;
  readonly onHide: () => void;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { height } = useViewControllerSize(useRootContext());
  const insets = useSafeArea("top", "left", "right");
  const bottomInset = useBottomInset();
  const { title, versions, step, lines, action } = serverUpdateScreenText(
    props.screen,
    useAtomValue(detailAtom),
    m,
  );
  const muted = {
    fontSize: 14,
    lineHeight: 19,
    color: theme.muted,
    numberOfLines: 0,
    textAlign: "center",
  } as const;
  return (
    <ScrollView style={{ background: theme.screen }} contentInsetAdjustmentBehavior="never">
      <ScrollViewContent
        layout={{
          alignItems: "center",
          justifyContent: "center",
          minHeight: height,
          paddingTop: insets.top + 24,
          paddingLeft: insets.left + 24,
          paddingRight: insets.right + 24,
          paddingBottom: bottomInset + 24,
        }}
      >
        <View layout={{ width: "100%", maxWidth: 320, alignItems: "center" }}>
          <Image
            image={theme.appearance === "dark" ? darkMark : lightMark}
            resizeMode="contain"
            layout={{ width: 64, height: 64 }}
          />
          <Text
            fontSize={18}
            lineHeight={23}
            fontWeight="medium"
            color={theme.foreground}
            numberOfLines={0}
            textAlign="center"
            layout={{ marginTop: 24 }}
          >
            {title}
          </Text>
          {versions === undefined ? null : (
            <Text {...muted} layout={{ marginTop: 4 }}>
              {versions}
            </Text>
          )}
          {step === undefined ? null : (
            <>
              <View
                layout={{ marginTop: 16, height: 4, alignSelf: "stretch", overflow: "hidden" }}
                style={{ background: theme.skeleton, cornerRadius: 2 }}
              >
                <View
                  layout={{ height: 4, width: `${step.done * 100}%` }}
                  style={{ background: theme.foreground }}
                />
              </View>
              <Text {...muted} layout={{ marginTop: 8 }}>
                {step.label}
              </Text>
            </>
          )}
          <View layout={{ marginTop: 16, gap: 8 }}>
            {lines.map((line) => (
              <Text key={line} {...muted}>
                {line}
              </Text>
            ))}
          </View>
          <View layout={{ marginTop: 24 }}>
            <Button label={action} onPress={props.onHide} tone="contrast" />
          </View>
        </View>
      </ScrollViewContent>
    </ScrollView>
  );
}

export default function UpdateScreen() {
  const screen = useAtomValue(screenAtom);
  const setHidden = useAtomSet(hiddenRunIdAtom);
  if (screen === null) return null;
  const hide = () => setHidden(screen.runId);
  return (
    <PresentedGroup presentation="fullScreenModal" detents={[]} onDismiss={hide}>
      <UpdateScreenView screen={screen} onHide={hide} />
    </PresentedGroup>
  );
}
