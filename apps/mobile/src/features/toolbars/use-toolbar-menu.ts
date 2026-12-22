import { useNavigation } from "@react-navigation/native";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import type { ToolbarName } from "../../persistence/mobile-preferences";

/** Opens the bar's menu: its buttons that are off the bar, then the way to customise it. */
export function useToolbarMenu(name: ToolbarName) {
  const gt = useGT();
  const navigation = useNavigation();
  const customize = {
    text: gt`Customize toolbar…`,
    onPress: () => navigation.navigate("CustomizeToolbar", { bar: name }),
  };
  return {
    customize,
    open: (offBar: ReadonlyArray<{ readonly text: string; readonly onPress: () => void }> = []) => {
      void Haptics.selectionAsync();
      void Dialog.choose(gt({ context: "noun, a bar of buttons in the app" })`Toolbar`, [
        ...offBar,
        customize,
      ]);
    },
  };
}
