import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { saveMobilePreferences, usageLimitsShowUsedAtom } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useGT } from "gt-react-native";
import { Platform } from "react-native";
import { AndroidNavigationAppearanceSection } from "./appearance/sections/AndroidNavigationAppearanceSection";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SettingsRow } from "./components/SettingsRow";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { BackgroundAppearanceSection } from "./appearance/sections/BackgroundAppearanceSection";
import { CodeAppearanceSection } from "./appearance/sections/CodeAppearanceSection";
import { InterfaceAppearanceSection } from "./appearance/sections/InterfaceAppearanceSection";
import { PromptAppearanceSection } from "./appearance/sections/PromptAppearanceSection";
import { TerminalAppearanceSection } from "./appearance/sections/TerminalAppearanceSection";
import { TextAppearanceSection } from "./appearance/sections/TextAppearanceSection";
import { ThemeAppearanceSection } from "./appearance/sections/ThemeAppearanceSection";
import { ToolCallsAppearanceSection } from "./appearance/sections/ToolCallsAppearanceSection";

export function SettingsAppearanceRouteScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const showUsed = useAtomValue(usageLimitsShowUsedAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);

  return (
    <SettingsScreen title={gt`Appearance`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{
          paddingBottom: Math.max(insets.bottom, 18) + 18,
        }}
      >
        <ThemeAppearanceSection />
        <BackgroundAppearanceSection />
        {Platform.OS === "android" ? <AndroidNavigationAppearanceSection /> : null}
        <InterfaceAppearanceSection />
        <TextAppearanceSection />
        <PromptAppearanceSection />
        <TerminalAppearanceSection />
        <CodeAppearanceSection />
        <ToolCallsAppearanceSection />
        <SettingsSection>
          <SettingsSwitchRow
            label={gt`Show usage consumed`}
            subtitle={gt`Fill usage limit bars from 0% to 100% used instead of draining the remaining allowance.`}
            disabled={showUsed === null}
            value={showUsed === true}
            onValueChange={(value) => void savePreferences({ usageLimitsShowUsed: value })}
          />
          <SettingsRow icon="text.alignleft" label={gt`Thread rows`} target="SettingsThreadRows" />
        </SettingsSection>
        <SettingsSection
          title={gt`Toolbars`}
          footer={gt`Choose the buttons on each bar and their order. Buttons you take off stay in a menu.`}
        >
          <SettingsRow
            icon="house"
            label={gt`Home toolbar`}
            onPress={() => navigation.navigate("CustomizeToolbar", { bar: "home" })}
          />
          <SettingsRow
            icon="text.bubble"
            label={gt`Thread toolbar`}
            onPress={() => navigation.navigate("CustomizeToolbar", { bar: "thread" })}
          />
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}
