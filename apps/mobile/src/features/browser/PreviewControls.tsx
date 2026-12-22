import type { ReactNode } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { AppTextInput, AppText, type AppTextInputProps } from "../../components/ui/AppText";
import { View } from "react-native";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import { formatEnvironmentQueryError } from "../../state/query";
import * as Dialog from "../../components/ui/Dialog";
import { getMessages, msg } from "gt-react-native";

export function PreviewControls(props: {
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <SafeAreaView style={{ flex: 1 }} className="bg-sheet">
      <SheetHeader presentation="inline" title={props.title} onClose={props.onClose} />
      <ScreenScrollView
        className="flex-1"
        contentContainerClassName="gap-5 p-4 pb-12"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {props.children}
      </ScreenScrollView>
    </SafeAreaView>
  );
}

export function PreviewField({ label, ...props }: AppTextInputProps & { label: string }) {
  return (
    <View className="gap-1">
      <AppText textRole="footnote" className="text-foreground-muted">
        {label}
      </AppText>
      <AppTextInput
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel={label}
        {...props}
      />
    </View>
  );
}

export function previewSucceeded<A, E>(
  result: AtomCommandResult<A, E>,
): result is Extract<AtomCommandResult<A, E>, { _tag: "Success" }> {
  if (result._tag === "Failure") {
    void getMessages().then((m) =>
      Dialog.alert(
        m(msg("The environment request failed.")),
        formatEnvironmentQueryError(result.cause, m),
      ),
    );
    return false;
  }
  return true;
}
