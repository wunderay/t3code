import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useEnvironments } from "../../state/environments";
import { ThreadIsolationSection } from "../settings/components/ThreadIsolationSection";
import {
  BACKEND_CHOICES,
  NETWORK_CHOICES,
  NETWORK_DESCRIPTIONS,
  FALLBACK_DESCRIPTION,
  threadIsolationStatusText,
  unisolatedChoice,
} from "@t3tools/client-runtime/threadIsolation";
import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ThreadId,
  type ThreadIsolationOverride,
  isManagedSettingPath,
  isThreadIsolationRequired,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { Pressable, ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { draftIsolation, rememberIsolation } from "../../lib/newThreadIsolation";
import { useEnvironmentServerConfig } from "../../state/entities";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { IsolationAccessFields } from "../settings/components/IsolationAccessFields";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsError, useEnvironmentSettingsWrite } from "../settings/ProviderSettingsPage";
import { isolationMode } from "../settings/thread-isolation-settings";

export type ThreadIsolationTarget = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId | null;
  readonly draftId?: ThreadId | undefined;
};

function useThreadIsolation({ environmentId, threadId, draftId }: ThreadIsolationTarget) {
  const config = useEnvironmentServerConfig(environmentId);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const saved = AsyncResult.isSuccess(preferences)
    ? preferences.value.newThreadIsolation
    : undefined;
  const stored = saved?.[environmentId];
  const value: ThreadIsolationOverride =
    (threadId === null
      ? draftIsolation(saved, environmentId, draftId)
      : config?.settings.threadIsolationOverrides[threadId]) ?? {};
  const canOptOut =
    config?.threadIsolation?.supportsOptOut === true &&
    !isThreadIsolationRequired(config.managedPolicy);
  const enabled = config?.settings.threadIsolation === true && !(canOptOut && value.disabled);
  const reason = threadId ? config?.threadIsolation?.threads?.[threadId] : undefined;
  return { config, preferences, stored, value, canOptOut, enabled, reason };
}

export function ThreadIsolationButton(
  props: ThreadIsolationTarget & { readonly onPress: () => void },
) {
  const gt = useGT();
  const { config, value, enabled, reason } = useThreadIsolation(props);
  if (!config) return null;
  const requireIsolation =
    value.refuseUnisolated ?? config.settings.threadIsolationPolicy.refuseUnisolated;
  const label = enabled ? gt`Sandbox` : gt`No sandbox`;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityValue={
        enabled ? { text: requireIsolation ? gt`Require` : gt`Prefer` } : undefined
      }
      accessibilityHint={
        reason
          ? gt`This thread's last session started without isolation: ${{ reason }}.`
          : gt`Sandbox options for this thread`
      }
      className="min-h-[48px] max-w-[48%] shrink-0 flex-row items-center justify-center gap-1.5 rounded-2xl px-2 active:bg-subtle"
      onPress={props.onPress}
    >
      <SymbolView
        name={reason ? "exclamationmark.shield" : enabled ? "shield" : "shield.slash"}
        size={18}
        tintColorClassName={reason || !enabled ? "accent-warning-foreground" : "accent-primary"}
        type="monochrome"
      />
      <Text
        numberOfLines={2}
        className={`min-w-0 shrink text-sm font-t3-medium ${reason || !enabled ? "text-warning-foreground" : "text-foreground"}`}
      >
        {label}
      </Text>
      <SymbolView name="chevron.down" size={10} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
}

export function ThreadIsolationRouteScreen({ route }: StaticScreenProps<ThreadIsolationTarget>) {
  const navigation = useNavigation();
  const gt = useGT();
  return (
    <>
      <AppBar title={gt`Thread isolation`} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ThreadIsolationEditor {...route.params} />
      </ScreenContent>
    </>
  );
}

export function ThreadIsolationEditor({ environmentId, threadId, draftId }: ThreadIsolationTarget) {
  const gt = useGT();
  const messages = useMessages();
  const { environments } = useEnvironments();
  const insets = useSafeAreaInsets();
  const { config, preferences, stored, value, canOptOut, enabled, reason } = useThreadIsolation({
    environmentId,
    threadId,
    draftId,
  });
  const remember = useAtomCommand(saveMobilePreferences);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const { write, pending, error } = useEnvironmentSettingsWrite(environmentId);
  if (!config) return <Text className="p-4 text-foreground">{gt`Disconnected`}</Text>;
  if (!canWrite || !canManage)
    return (
      <Text className="p-4 text-foreground">{gt`Connect with permission to manage providers and settings.`}</Text>
    );
  if (!config.settings.threadIsolation) {
    const environment = environments.find((item) => item.environmentId === environmentId);
    if (!environment || environment.connection.phase !== "connected")
      return <Text className="p-4 text-foreground">{gt`Disconnected`}</Text>;
    return (
      <ScrollView
        contentContainerClassName="gap-3 p-4"
        contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
      >
        <Text className="text-foreground">{gt`This changes the default for new sessions across all threads on ${{ environment: environment.label }}. Prefer allows a session to run without isolation if needed. Require blocks it.`}</Text>
        <ThreadIsolationSection
          target={{ ...environment, serverConfig: config }}
          showLabel
          confirmEnvironmentChange
        />
      </ScrollView>
    );
  }
  const status = config.threadIsolation;
  const policy = config.settings.threadIsolationPolicy;
  const recent = threadId === null || stored?.recent.includes(threadId);
  const disabled =
    pending ||
    !AsyncResult.isSuccess(preferences) ||
    isManagedSettingPath(config.managedPolicy, "threadIsolationOverrides");
  const rules = { ...policy, ...value };
  const mode = isolationMode(enabled, rules.refuseUnisolated);
  const save = async (next: ThreadIsolationOverride) => {
    if (disabled) return;
    if (
      threadId !== null &&
      !(await write({
        threadIsolationOverrides: { [threadId]: Object.keys(next).length ? next : null },
      }))
    )
      return;
    if (recent)
      await remember({
        transform: (current) => ({
          newThreadIsolation: rememberIsolation(
            current.newThreadIsolation,
            environmentId,
            threadId,
            next,
            draftId,
          ),
        }),
      });
  };
  const reset = (...keys: (keyof ThreadIsolationOverride)[]) => {
    const next = { ...value };
    for (const key of keys) delete next[key];
    void save(next);
  };
  const resetButton = (...keys: (keyof ThreadIsolationOverride)[]) =>
    keys.some((key) => value[key] !== undefined) ? (
      <Button
        tone="text"
        disabled={disabled}
        label={gt`Use settings defaults`}
        onPress={() => reset(...keys)}
      />
    ) : null;
  return (
    <ScrollView
      className="flex-1 bg-sheet"
      keyboardShouldPersistTaps="handled"
      contentContainerClassName="px-4 pt-3 gap-4"
      contentContainerStyle={{ paddingBottom: insets.bottom + 24 }}
    >
      <Text className="text-sm text-foreground-muted">
        {gt`Changes apply to the next session. Unchanged options follow Settings.`}
        {recent
          ? " " +
            gt`No sandbox applies only to this thread. Other choices carry over to new threads on this machine.`
          : ""}
      </Text>
      {reason ? (
        <Text className="text-sm text-danger-foreground">{gt`This thread's last session started without isolation: ${{ reason }}.`}</Text>
      ) : null}
      <SettingsError message={error} />
      <SettingsSection
        title={gt`Isolation`}
        footer={
          enabled
            ? messages(FALLBACK_DESCRIPTION[unisolatedChoice(rules.refuseUnisolated)])
            : gt`New sessions run without isolation.`
        }
      >
        {(
          [
            ["off", gt`No sandbox`],
            ["prefer", gt`Prefer`],
            ["require", gt`Require`],
          ] as const
        ).map(([id, label], i) => (
          <ListChoiceRow
            key={id}
            separated={i > 0}
            selected={mode === id}
            label={label}
            disabled={disabled || (!canOptOut && id === "off")}
            onPress={() => {
              if (id === "off") {
                void save({ ...value, disabled: true });
                return;
              }
              const next = { ...value, refuseUnisolated: id === "require" };
              delete next.disabled;
              void save(next);
            }}
          />
        ))}
        {resetButton("disabled", "refuseUnisolated")}
      </SettingsSection>
      {enabled ? (
        <>
          <SettingsSection
            title={gt`Network access`}
            footer={messages(NETWORK_DESCRIPTIONS[rules.network])}
          >
            {NETWORK_CHOICES.map((choice, i) => (
              <ListChoiceRow
                key={choice.value}
                label={messages(choice.label)}
                separated={i > 0}
                selected={rules.network === choice.value}
                disabled={
                  disabled ||
                  isManagedSettingPath(config.managedPolicy, "threadIsolationPolicy.network")
                }
                onPress={() => void save({ ...value, network: choice.value })}
              />
            ))}
            {resetButton("network")}
          </SettingsSection>
          <IsolationAccessFields
            policy={policy}
            override={value}
            disabled={(key) =>
              disabled || isManagedSettingPath(config.managedPolicy, "threadIsolationPolicy." + key)
            }
            onChange={(patch) => void save({ ...value, ...patch })}
            reset={reset}
          />
          <SettingsSection
            title={gt`Sandbox runtime`}
            footer={status ? threadIsolationStatusText(status, messages) : undefined}
          >
            {BACKEND_CHOICES.map((choice, i) => (
              <ListChoiceRow
                key={choice.value}
                label={messages(choice.label)}
                separated={i > 0}
                selected={rules.backend === choice.value}
                disabled={
                  disabled ||
                  isManagedSettingPath(config.managedPolicy, "threadIsolationPolicy.backend")
                }
                onPress={() => void save({ ...value, backend: choice.value })}
              />
            ))}
            {resetButton("backend")}
          </SettingsSection>
        </>
      ) : null}
      <Button
        label={gt`Use settings defaults`}
        disabled={disabled || !Object.keys(value).length}
        onPress={() => void save({})}
      />
    </ScrollView>
  );
}
