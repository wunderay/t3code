import { useAtomValue } from "@effect/atom-react";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderAuthMethod, ChatGptHandoffInput } from "@t3tools/contracts/providerSetup";
import * as Clipboard from "expo-clipboard";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { Menu } from "../../components/ui/Menu";
import { ControlPill } from "../../components/ui/ControlPill";
import { LoadingLine } from "../../components/ui/Loading";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsError } from "./ProviderSettingsPage";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";
import { settingsActionOptions, useSettingsAction } from "./useSettingsAction";

export function ChatGptHandoff({
  environment,
  instanceId,
  methods,
}: {
  readonly environment: Pick<SettingsTarget, "environmentId" | "label">;
  readonly instanceId: ProviderInstanceId;
  readonly methods: readonly ProviderAuthMethod[];
}) {
  const gt = useGT();
  const { environmentId } = environment;
  const { availableTargets } = useSettingsEnvironmentFilter();
  const target = availableTargets.find((item) => item.environmentId === environmentId);
  const allowed = useEnvironmentsWithScope(availableTargets, AuthProvidersManageScope);
  const hosts = availableTargets.filter(
    (host) => host.environmentId !== environmentId && allowed.has(host.environmentId),
  );
  const canReconnect = useAtomValue(
    serverEnvironment.chatGptReconnectProfile.permissionAtom(environmentId),
  );
  const canImport = useAtomValue(
    serverEnvironment.chatGptImportProfile.permissionAtom(environmentId),
  );
  const reconnect = useAtomCommand(
    serverEnvironment.chatGptReconnectProfile,
    settingsActionOptions,
  );
  const transfer = useAtomCommand(serverEnvironment.chatGptImportProfile, settingsActionOptions);
  const action = useSettingsAction();
  const [source, setSource] = useState<EnvironmentId>();
  const [handoff, setHandoff] = useState<{
    environmentId: EnvironmentId;
    input: ChatGptHandoffInput;
  }>();
  const host = hosts.find((candidate) => candidate.environmentId === source);
  const query = useEnvironmentQuery(
    handoff && canImport && canReconnect ? serverEnvironment.chatGptHandoffState(handoff) : null,
  );
  const state = query.data?.phase === "auth" ? query.data.state : null;
  const url =
    state?.interaction?.type === "browser" ? state.interaction.url : state?.authorizationUrl;
  const profile = query.data?.phase === "finished" ? query.data.profile : null;
  const choices = methods.filter(
    (method) =>
      method.id === "chatgpt" ||
      method.id === "chatgpt-change-account" ||
      method.id.startsWith("chatgpt-profile:"),
  );
  if (
    !canReconnect ||
    !canImport ||
    !target ||
    isManagedSettingPath(target.serverConfig.managedPolicy, `providerInstances.${instanceId}`) ||
    (!handoff && (!hosts.length || !choices.length))
  )
    return null;
  const cancel = () => {
    setHandoff(undefined);
    setSource(undefined);
    action.setError(null);
  };
  const start = (computer: SettingsTarget, methodId: string) => {
    Dialog.alert(
      gt`Sign in on ${{ host: computer.label }}?`,
      gt`Only continue if you trust ${{ host: computer.label }} with your ChatGPT credentials. Import the account on ${{ target: environment.label }} after signing in.`,
      [
        { text: gt`Cancel`, style: "cancel" },
        {
          text: gt`Continue`,
          onPress: () =>
            void action
              .run(() => reconnect({ environmentId, input: { instanceId, methodId } }))
              .then((registration) => {
                if (registration === undefined) return;
                setHandoff({
                  environmentId: computer.environmentId,
                  input: {
                    environmentId,
                    instanceId,
                    attemptId: uuidv4(),
                    returnUrl: "",
                    profile: registration,
                  },
                });
              }),
        },
      ],
    );
  };
  const label = gt`Sign in on another computer`;
  return (
    <View className="gap-2 px-4 pb-3">
      {!host && !handoff ? (
        <Menu
          accessible
          accessibilityRole="button"
          accessibilityLabel={label}
          title={label}
          actions={hosts.map((item) => ({
            id: item.environmentId,
            title: item.label,
            subtitle: item.environmentId,
          }))}
          onPressAction={({ nativeEvent }) =>
            setSource(hosts.find((item) => item.environmentId === nativeEvent.event)?.environmentId)
          }
        >
          <ControlPill label={label} variant="pill" />
        </Menu>
      ) : (
        <>
          {host ? <Text className="text-foreground">{host.label}</Text> : null}
          {!handoff && host
            ? choices.map((method) => (
                <ListActionRow
                  key={method.id}
                  label={method.name}
                  description={method.accountEmail ?? method.description ?? host.label}
                  disabled={action.pending}
                  onPress={() => start(host, method.id)}
                />
              ))
            : null}
          {handoff && !host ? (
            <Text className="text-foreground-muted">{gt`The connection dropped before this finished.`}</Text>
          ) : null}
          {profile && host ? (
            <ListActionRow
              label={gt`Import on ${{ target: environment.label }}`}
              description={profile.credentials.email ?? "ChatGPT"}
              loading={action.pending}
              onPress={() =>
                void action
                  .run(() => transfer({ environmentId, input: { instanceId, profile } }))
                  .then((result) => {
                    if (result !== undefined) cancel();
                  })
              }
            />
          ) : null}
          {state?.message ? <Text className="text-foreground-muted">{state.message}</Text> : null}
          {url && host ? (
            <>
              <Text className="text-foreground">{gt`Open this link on ${{ host: host.label }}.`}</Text>
              <Text selectable className="text-foreground-muted" numberOfLines={3}>
                {url}
              </Text>
              <ControlPill
                variant="pill"
                label={gt`Copy link`}
                onPress={() =>
                  void Clipboard.setStringAsync(url).catch(() =>
                    action.setError(gt`The environment request failed.`),
                  )
                }
              />
            </>
          ) : null}
          {query.isPending && !query.data ? <LoadingLine label={gt`Checking…`} /> : null}
          <ControlPill
            label={gt`Cancel`}
            variant="pill"
            disabled={action.pending}
            onPress={cancel}
          />
        </>
      )}
      <SettingsError message={action.error ?? query.error} />
    </View>
  );
}
