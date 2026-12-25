import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { T, useGT, useMessages } from "gt-react-native";
import { useState, type ComponentProps, type ReactNode } from "react";
import { TextInput, type TextInputProps } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironments } from "../../state/environments";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import type { SettingsTarget } from "./settings-environment-filter";

const NO_PROVIDERS: ReadonlyArray<never> = [];

/**
 * The connected environment a provider page edits, its providers, and what this session may do:
 * `canWrite` changes ordinary settings such as default models, `canManage` providers and keys.
 */
export function useProviderEnvironment(environmentId: EnvironmentId) {
  const { environments } = useEnvironments();
  const environment = environments.find(
    (entry): entry is SettingsTarget =>
      entry.environmentId === environmentId &&
      entry.connection.phase === "connected" &&
      entry.serverConfig !== null,
  );
  const manageable = useEnvironmentsWithScope(
    environment ? [environment] : [],
    AuthProvidersManageScope,
  );
  const canUpdate = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const providers =
    useAtomValue(environmentPresentations.providersByEnvironmentAtom).get(environmentId) ??
    NO_PROVIDERS;
  return {
    environment,
    providers,
    canWrite: canUpdate,
    canManage: canUpdate && manageable.has(environmentId),
  };
}

export function ProviderSettingsPage(
  props: Pick<ComponentProps<typeof SettingsScreen>, "actions" | "guardBack"> & {
    readonly title: string;
    readonly connected: boolean;
    readonly children?: ReactNode;
  },
) {
  const insets = useSafeAreaInsets();
  return (
    <SettingsScreen title={props.title} actions={props.actions} guardBack={props.guardBack}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {props.connected ? (
          props.children
        ) : (
          <Text className="px-2 text-base text-foreground-muted">
            <T>Connect this environment to change its settings.</T>
          </Text>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

export function SettingsTextInput(props: TextInputProps & { readonly accessibilityLabel: string }) {
  return (
    <TextInput
      className="rounded-lg border border-border-subtle px-3 py-2 text-base text-foreground"
      placeholderTextColorClassName="accent-foreground-muted"
      autoCapitalize="none"
      autoCorrect={false}
      {...(props.secureTextEntry ? { textContentType: "none", autoComplete: "off" } : {})}
      {...props}
    />
  );
}

export function SettingsError(props: { readonly message: string | null | undefined }) {
  return props.message ? (
    <Text accessibilityRole="alert" className="px-4 pb-3 text-danger-foreground">
      {props.message}
    </Text>
  ) : null;
}

/** Saves a settings patch to one environment and keeps its failure beside the controls. */
export function useEnvironmentSettingsWrite(environmentId: EnvironmentId) {
  const gt = useGT();
  const messages = useMessages();
  const update = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
    reportDefect: false,
  });
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const write = async (patch: ServerSettingsPatch) => {
    setPending(true);
    setError(null);
    const result = await update({ environmentId, input: { patch } });
    setPending(false);
    if (result._tag === "Success") return true;
    if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? (errorDisplayMessage(failure, messages) ?? failure.message)
          : gt`Could not save settings`,
      );
    }
    return false;
  };
  return { write, pending, error };
}
