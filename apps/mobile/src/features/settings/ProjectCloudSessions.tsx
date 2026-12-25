import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type {
  CloudEnvironment,
  CloudSessionCloud,
  CloudSessionStatus,
} from "@t3tools/contracts/cloudSession";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Keyboard, Pressable, ScrollView, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../components/ui/AppText";
import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";
import { ProviderIcon } from "../../components/ProviderIcon";
import { PaneSheet } from "../../components/ui/PaneSheet";
import { KeyboardSheetBody } from "../../components/ui/KeyboardSheetBody";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsError } from "./ProviderSettingsPage";
import { settingsActionOptions, useSettingsAction } from "./useSettingsAction";

type Props = {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  environmentLabel: string;
  projectTitle: string;
};
const driver = { codex: "codex", claude: "claudeAgent" } as const;
const names = { codex: "Codex", claude: "Claude Code" } as const;

export function ProjectCloudSessions(props: Props) {
  const { environmentId, projectId } = props;
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const canStart = useAtomValue(serverEnvironment.startCloudSession.permissionAtom(environmentId));
  const statusLabel = {
    running: gt`Running`,
    finished: gt`Finished`,
    archived: gt`Archived`,
    failed: gt`Failed`,
    unknown: gt`Unknown`,
  } satisfies Record<CloudSessionStatus, string>;
  const query = useEnvironmentQuery(
    serverEnvironment.cloudSessionsLive({ environmentId, input: {} }),
  );
  const refresh = useAtomCommand(serverEnvironment.refreshCloudSessions, settingsActionOptions);
  const forget = useAtomCommand(serverEnvironment.forgetCloudSession, settingsActionOptions);
  const canRefresh = useAtomValue(
    serverEnvironment.refreshCloudSessions.permissionAtom(environmentId),
  );
  const canForget = useAtomValue(
    serverEnvironment.forgetCloudSession.permissionAtom(environmentId),
  );
  const action = useSettingsAction();

  const sessions = query.data?.sessions
    .filter((item) => item.projectId === projectId)
    .sort((a, b) => (b.updatedAt ?? b.startedAt ?? 0) - (a.updatedAt ?? a.startedAt ?? 0));
  return (
    <SettingsSection
      title={gt`Cloud sessions`}
      trailing={
        canRefresh ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Refresh`}
            disabled={action.pending}
            onPress={() => void action.run(() => refresh({ environmentId, input: {} }))}
            className="size-11 items-center justify-center active:opacity-60"
          >
            {action.pending ? (
              <AppActivityIndicator colorClassName="accent-icon-muted" />
            ) : (
              <SymbolView name="arrow.clockwise" size={18} tintColorClassName="accent-icon-muted" />
            )}
          </Pressable>
        ) : null
      }
    >
      {canStart ? (
        <Pressable
          accessibilityRole="button"
          onPress={() => setOpen(true)}
          className="flex-row items-center gap-3 px-4 py-4 active:bg-row-hover"
        >
          <View className="size-9 items-center justify-center rounded-full bg-primary">
            <SymbolView name="plus" size={20} tintColorClassName="accent-primary-foreground" />
          </View>
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="font-t3-medium text-base">{gt`New cloud session`}</Text>
            <Text numberOfLines={1} className="text-sm text-foreground-muted">
              {props.environmentLabel}
            </Text>
          </View>
          <SymbolView name="chevron.right" size={16} tintColorClassName="accent-icon-muted" />
        </Pressable>
      ) : null}
      {open && canStart ? <LaunchForm {...props} close={() => setOpen(false)} /> : null}
      <SettingsError message={action.error ?? query.error} />
      {!query.error && sessions === undefined ? (
        <View className="py-4">
          <AppActivityIndicator colorClassName="accent-icon-muted" />
        </View>
      ) : null}
      {sessions?.length === 0 ? (
        <Text className="px-4 py-4 text-sm text-foreground-muted">{gt`No cloud sessions yet.`}</Text>
      ) : null}
      {(all ? sessions : sessions?.slice(0, 3))?.map(
        ({ cloud, id, title, status, problem, url }) => (
          <View key={JSON.stringify([cloud, id])}>
            <View className="mx-4 h-px bg-separator" />
            <View className="flex-row items-center pl-4 pr-1">
              <Pressable
                disabled={!url?.startsWith("https://")}
                accessibilityRole={url?.startsWith("https://") ? "link" : "text"}
                className="min-w-0 flex-1 flex-row items-center gap-3 py-3.5 active:opacity-60"
                onPress={async () => {
                  if (url?.startsWith("https://") && !(await tryOpenExternalUrl(url)))
                    action.setError(gt`Could not open link.`);
                }}
              >
                <View className="size-9 items-center justify-center rounded-full bg-card">
                  <ProviderIcon provider={driver[cloud]} size={20} />
                </View>
                <View className="min-w-0 flex-1 gap-1">
                  <Text className="font-t3-medium text-base" numberOfLines={2}>
                    {title || id}
                  </Text>
                  <View className="flex-row flex-wrap items-center gap-2">
                    <Text className="text-xs text-foreground-muted">{names[cloud]}</Text>
                    <View
                      className={`size-1.5 rounded-full ${status === "running" ? "bg-primary" : status === "finished" ? "bg-emerald-500" : status === "failed" ? "bg-danger-foreground" : "bg-icon-muted"}`}
                    />
                    <Text className="text-xs text-foreground-muted">{statusLabel[status]}</Text>
                  </View>
                </View>
              </Pressable>
              {canForget ? (
                <Menu
                  accessibilityLabel={gt`More options`}
                  accessibilityRole="button"
                  actions={[
                    {
                      id: "forget",
                      title: gt`Forget`,
                      attributes: { destructive: true, disabled: action.pending },
                    },
                  ]}
                  onPressAction={({ nativeEvent }) => {
                    if (nativeEvent.event === "forget")
                      Dialog.confirm({
                        title: gt`Forget`,
                        message: title || id,
                        confirmText: gt`Forget`,
                        destructive: true,
                        onConfirm: () =>
                          void action.run(() => forget({ environmentId, input: { cloud, id } })),
                      });
                  }}
                >
                  <View className="size-12 items-center justify-center">
                    <SymbolView name="ellipsis" size={20} tintColorClassName="accent-icon-muted" />
                  </View>
                </Menu>
              ) : null}
            </View>
            <SettingsError message={problem} />
          </View>
        ),
      )}
      {sessions && sessions.length > 3 ? (
        <Pressable
          accessibilityRole="button"
          className="min-h-12 items-center justify-center"
          onPress={() => setAll(!all)}
        >
          <Text className="font-t3-medium text-primary-text">
            {all ? gt`Show less` : gt`Show all`}
          </Text>
        </Pressable>
      ) : null}
    </SettingsSection>
  );
}

function LaunchForm({
  environmentId,
  projectId,
  environmentLabel,
  projectTitle,
  close,
}: Props & { close: () => void }) {
  const [editing, setEditing] = useState<"account" | "environment" | "model" | null>(null);
  const gt = useGT();
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const [cloud, setCloud] = useState<CloudSessionCloud>("codex");
  const [account, setAccount] = useState<ProviderInstanceId>();
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState("");
  const [choices, setChoices] = useState<readonly CloudEnvironment[]>([]);
  const [selected, setSelected] = useState<string>();
  const action = useSettingsAction();
  const list = useAtomCommand(serverEnvironment.listCloudEnvironments, settingsActionOptions);
  const canList = useAtomValue(
    serverEnvironment.listCloudEnvironments.permissionAtom(environmentId),
  );
  const start = useAtomCommand(serverEnvironment.startCloudSession, settingsActionOptions);
  const accounts =
    providers?.filter(
      (provider) =>
        provider.driver === (cloud === "codex" ? "codex" : "claudeAgent") && provider.enabled,
    ) ?? [];
  const missing =
    account !== undefined && !accounts.some((provider) => provider.instanceId === account);
  const choose = (next: CloudSessionCloud, instance?: ProviderInstanceId) => {
    setEditing(null);
    if (next === cloud && instance === account) return;
    setCloud(next);
    setAccount(instance);
    setSelected(undefined);
    setChoices([]);
    setModel("");
    action.setError(null);
  };
  const browse = async () => {
    const result = await action.run(() =>
      list({ environmentId, input: { cloud, providerInstanceId: account } }),
    );
    if (!result) return;
    const entries = result.environments.filter((item) => item.cloud === cloud);
    setChoices(entries);
    if (!entries.some((entry) => entry.id === selected)) setSelected(undefined);
    action.setError(
      result.problems.find((item) => item.cloud === cloud)?.message ??
        (entries.length ? null : gt`No environments yet.`),
    );
  };
  const launch = async () => {
    if (!prompt.trim() || missing) return;
    const result = await action.run(() =>
      start({
        environmentId,
        input: {
          cloud,
          projectId,
          prompt: prompt.trim(),
          ...(account ? { providerInstanceId: account } : {}),
          ...(model.trim() ? { model: model.trim() } : {}),
          ...(cloud === "codex" && selected ? { environment: selected } : {}),
        },
      }),
    );
    if (result) close();
  };
  const ready = !!prompt.trim() && !missing && !action.pending;
  const row = (
    id: NonNullable<typeof editing>,
    icon: AppSymbolName,
    label: string,
    detail: string,
  ) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: editing === id }}
      disabled={action.pending}
      className="min-h-14 flex-row items-center gap-3 px-4 py-3 active:bg-row-hover"
      onPress={() => {
        Keyboard.dismiss();
        const next = editing === id ? null : id;
        setEditing(next);
        if (next === "environment") void browse();
      }}
    >
      <SymbolView name={icon} size={19} tintColorClassName="accent-icon-muted" />
      <Text className="shrink text-base">{label}</Text>
      <Text numberOfLines={1} className="min-w-0 flex-1 text-right text-sm text-foreground-muted">
        {detail}
      </Text>
      <SymbolView
        name={editing === id ? "chevron.up" : "chevron.down"}
        size={14}
        tintColorClassName="accent-icon-muted"
      />
    </Pressable>
  );
  const choice = (label: string, checked: boolean, select: () => void, key: string) => (
    <Pressable
      key={key}
      accessibilityRole="radio"
      accessibilityState={{ checked }}
      disabled={action.pending}
      className="min-h-12 flex-row items-center gap-2 pl-12 pr-4 active:bg-row-hover"
      onPress={select}
    >
      <Text
        className={`min-w-0 flex-1 text-sm ${checked ? "font-t3-medium text-primary-text" : "text-foreground"}`}
      >
        {label}
      </Text>
      {checked ? (
        <SymbolView name="checkmark" size={17} tintColorClassName="accent-primary-text" />
      ) : null}
    </Pressable>
  );
  return (
    <PaneSheet
      isOpen
      detents={[0.92]}
      onDismiss={close}
      onNativeDismiss={close}
      preventNativeDismiss={action.pending}
    >
      <View className="flex-row items-center px-4 pb-3 pt-4">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`Close`}
          disabled={action.pending}
          onPress={close}
          className="size-11 items-center justify-center"
        >
          <SymbolView name="xmark" tintColorClassName="accent-icon" size={20} />
        </Pressable>
        <View className="min-w-0 flex-1 items-center gap-1">
          <Text className="font-t3-bold text-lg">{gt`New cloud session`}</Text>
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {projectTitle} · {environmentLabel}
          </Text>
        </View>
        <View className="size-11" />
      </View>
      <KeyboardSheetBody
        toolbar={
          <Pressable
            accessibilityRole="button"
            disabled={!ready}
            accessibilityState={{ disabled: !ready, busy: action.pending }}
            onPress={() => void launch()}
            className={`min-h-12 flex-1 flex-row items-center justify-center gap-2 rounded-2xl px-3 ${ready ? "bg-foreground active:opacity-80" : "bg-grouped-card"}`}
          >
            {action.pending && editing !== "environment" ? (
              <AppActivityIndicator colorClassName="accent-icon-muted" />
            ) : null}
            <Text
              className={`font-t3-medium text-base ${ready ? "text-screen" : "text-foreground-muted"}`}
            >{gt`Start cloud session`}</Text>
            <SymbolView
              name="arrow.up"
              size={17}
              tintColorClassName={ready ? "accent-screen" : "accent-icon-muted"}
            />
          </Pressable>
        }
      >
        <ScrollView
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ gap: 18, paddingBottom: 24 }}
        >
          <View className="flex-row rounded-2xl bg-grouped-card p-1">
            {(["codex", "claude"] as const).map((kind) => (
              <Pressable
                key={kind}
                accessibilityRole="radio"
                accessibilityState={{ checked: cloud === kind }}
                disabled={action.pending}
                onPress={() => {
                  if (kind !== cloud) choose(kind);
                }}
                className={`min-h-11 min-w-0 flex-1 flex-row items-center justify-center gap-2 rounded-xl px-2 ${kind === cloud ? "bg-card" : ""}`}
              >
                <ProviderIcon provider={driver[kind]} size={18} />
                <Text
                  className={`shrink text-sm ${kind === cloud ? "font-t3-medium text-foreground" : "text-foreground-muted"}`}
                >
                  {names[kind]}
                </Text>
              </Pressable>
            ))}
          </View>
          <AppTextInput
            multiline
            maxLength={100000}
            textAlignVertical="top"
            accessibilityLabel={gt`Prompt`}
            placeholder={gt`What should we work on?`}
            placeholderTextColorClassName="accent-foreground-muted"
            className="max-h-64 min-h-36 rounded-2xl border border-border bg-input px-4 py-4 text-base text-foreground"
            value={prompt}
            onChangeText={setPrompt}
            editable={!action.pending}
            onFocus={() => setEditing(null)}
          />
          <View className="overflow-hidden rounded-2xl bg-grouped-card">
            {row(
              "account",
              "person.crop.circle",
              gt`Account`,
              missing
                ? gt`Account unavailable`
                : accounts.find((p) => p.instanceId === account)?.displayName ||
                    account ||
                    gt`Default account`,
            )}
            {editing === "account" ? (
              <>
                {choice(gt`Default account`, !account, () => choose(cloud), "default")}
                {accounts.map((item) =>
                  choice(
                    item.displayName || item.instanceId,
                    account === item.instanceId,
                    () => choose(cloud, item.instanceId),
                    item.instanceId,
                  ),
                )}
              </>
            ) : null}
            {cloud === "codex" && canList && !missing ? (
              <>
                <View className="mx-4 h-px bg-separator" />
                {row(
                  "environment",
                  "cloud",
                  gt`Environment`,
                  choices.find((item) => item.id === selected)?.name ?? gt`Automatic`,
                )}
                {editing === "environment" ? (
                  action.pending ? (
                    <View className="py-3">
                      <AppActivityIndicator colorClassName="accent-icon-muted" />
                    </View>
                  ) : (
                    <>
                      {choice(
                        gt`Automatic`,
                        !selected,
                        () => {
                          setSelected(undefined);
                          setEditing(null);
                        },
                        "auto",
                      )}
                      {choices.map((item) =>
                        choice(
                          item.name,
                          item.id === selected,
                          () => {
                            setSelected(item.id);
                            setEditing(null);
                          },
                          item.id,
                        ),
                      )}
                    </>
                  )
                ) : null}
              </>
            ) : null}
            <View className="mx-4 h-px bg-separator" />
            {row("model", "slider.horizontal.3", gt`Model`, model.trim() || gt`Default`)}
            {editing === "model" ? (
              <View className="px-4 pb-4">
                <AppTextInput
                  accessibilityLabel={gt`Model (optional)`}
                  placeholder={gt`Model (optional)`}
                  value={model}
                  autoCapitalize="none"
                  autoCorrect={false}
                  onChangeText={setModel}
                  editable={!action.pending}
                  onSubmitEditing={() => setEditing(null)}
                  className="min-h-12 rounded-xl bg-input px-3 text-base text-foreground"
                />
              </View>
            ) : null}
          </View>
          <SettingsError message={missing ? gt`Account unavailable` : action.error} />
        </ScrollView>
      </KeyboardSheetBody>
    </PaneSheet>
  );
}
