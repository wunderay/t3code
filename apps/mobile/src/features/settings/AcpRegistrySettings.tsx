import { useAtomValue } from "@effect/atom-react";
import {
  AcpRegistryOperationError,
  type AcpRegistryConfigurableProvider,
  type AcpRegistryListSessionsResult,
  type AcpRegistrySession,
  type EnvironmentId,
  type ProjectId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useProjects } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsError, SettingsTextInput } from "./ProviderSettingsPage";
import { acpProviderHeaders } from "./provider-instance-settings";
import { settingsActionOptions, useSettingsAction } from "./useSettingsAction";

const isOperationError = Schema.is(AcpRegistryOperationError);

type Props = {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly disabled: boolean;
};
export function AcpRegistrySettings({
  environmentId,
  provider: current,
  disabled,
}: Omit<Props, "provider"> & { readonly provider: ServerProvider | undefined }) {
  const gt = useGT();
  const projects = useProjects().filter((project) => project.environmentId === environmentId);
  const [selected, setSelected] = useState<ProjectId>();
  const project = projects.find((item) => item.id === selected) ?? projects[0];
  const [generation, setGeneration] = useState(0);
  const action = useSettingsAction();
  const accept = useAtomCommand(serverEnvironment.acceptAcpRegistryUrlAuth, settingsActionOptions);
  const logout = useAtomCommand(serverEnvironment.logoutAcpRegistry, settingsActionOptions);
  const canLogout = useAtomValue(serverEnvironment.logoutAcpRegistry.permissionAtom(environmentId));
  const canAccept = useAtomValue(
    serverEnvironment.acceptAcpRegistryUrlAuth.permissionAtom(environmentId),
  );
  // Refresh can withdraw the entire provider snapshot before the write returns.
  const [writing, setWriting] = useState<ServerProvider>();
  const provider = writing ?? current;
  if (!provider) return null;
  const auth = provider.auth.action;
  const instanceId = provider.instanceId;
  const showLogout = provider.auth.canLogout && !provider.setup?.canAuthenticate;
  const changingProvider = writing !== undefined;
  const showProjects = provider.nativeSessions?.canList || provider.configurableProviders;
  if (!auth && !showLogout && !showProjects) return null;
  const signIn = async () => {
    const url = auth?.url;
    if (!auth || !url) return;
    if (!/^https?:\/\//i.test(url)) {
      action.setError(gt`Could not open the sign-in page.`);
      return;
    }
    const result = await action.run(() =>
      accept({ environmentId, input: { instanceId, elicitationId: auth.elicitationId } }),
    );
    if (!result) return;
    if (!result.accepted || !(await tryOpenExternalUrl(url, "provider-auth")))
      action.setError(gt`Could not open the sign-in page.`);
  };
  return (
    <SettingsSection title={gt`ACP Registry`}>
      {auth ? (
        <>
          <Text selectable className="px-4 py-2 text-foreground-muted">
            {auth.message}
            {"\n"}
            {auth.url}
          </Text>
          <ListActionRow
            label={gt`Open sign-in page`}
            disabled={disabled || action.pending || !canAccept}
            onPress={() => void signIn()}
          />
        </>
      ) : null}
      {showLogout ? (
        <ListActionRow
          label={gt`Sign out`}
          tone="danger"
          disabled={disabled || changingProvider || action.pending || !canLogout}
          onPress={() =>
            Dialog.alert(gt`Sign out?`, provider.displayName ?? provider.driver, [
              { text: gt`Cancel`, style: "cancel" },
              {
                text: gt`Sign out`,
                style: "destructive",
                onPress: () =>
                  void action
                    .run(() => logout({ environmentId, input: { instanceId } }))
                    .then((result) => {
                      if (result) setGeneration((value) => value + 1);
                    }),
              },
            ])
          }
        />
      ) : null}
      <SettingsError message={action.error} />
      {showProjects ? (
        project ? (
          <>
            <Menu
              accessible
              accessibilityRole="button"
              accessibilityLabel={project.title}
              title={gt`Projects`}
              actions={projects.map((item) => ({
                id: item.id,
                title: item.title,
                subtitle: item.workspaceRoot,
                attributes: { disabled: changingProvider },
              }))}
              onPressAction={({ nativeEvent }) =>
                setSelected(projects.find((item) => item.id === nativeEvent.event)?.id)
              }
            >
              <ListRowLayout
                label={project.title}
                description={project.workspaceRoot}
                accessory={<ControlPill label={gt`Change`} variant="pill" />}
              />
            </Menu>
            <ProjectAcp
              key={JSON.stringify([project.id, project.workspaceRoot, generation])}
              environmentId={environmentId}
              provider={provider}
              disabled={disabled || action.pending}
              projectId={project.id}
              setChangingProvider={(pending) => setWriting(pending ? provider : undefined)}
            />
          </>
        ) : (
          <Text className="px-4 py-3 text-foreground-muted">{gt`Add a project before importing sessions.`}</Text>
        )
      ) : null}
    </SettingsSection>
  );
}

function ProjectAcp({
  environmentId,
  provider,
  disabled,
  projectId,
  setChangingProvider,
}: Props & {
  readonly projectId: ProjectId;
  readonly setChangingProvider: (pending: boolean) => void;
}) {
  const gt = useGT();
  const input = { instanceId: provider.instanceId, projectId };
  const target = { environmentId, input };
  const [sessions, setSessions] = useState<AcpRegistryListSessionsResult>();
  const [providers, setProviders] = useState<readonly AcpRegistryConfigurableProvider[]>();
  const action = useSettingsAction();
  const busy = disabled || action.pending;
  // What the pending action is, so only its own control shows progress.
  const [running, setRunning] = useState<string | null>(null);
  const isRunning = (id: string) => action.pending && running === id;
  const list = useAtomCommand(serverEnvironment.listAcpRegistrySessions, settingsActionOptions);
  const load = useAtomCommand(serverEnvironment.importAcpRegistrySession, settingsActionOptions);
  const remove = useAtomCommand(serverEnvironment.deleteAcpRegistrySession, settingsActionOptions);
  const listProviders = useAtomCommand(
    serverEnvironment.listAcpRegistryProviders,
    settingsActionOptions,
  );
  const save = useAtomCommand(serverEnvironment.setAcpRegistryProvider, settingsActionOptions);
  const disable = useAtomCommand(
    serverEnvironment.disableAcpRegistryProvider,
    settingsActionOptions,
  );
  const canList = useAtomValue(
    serverEnvironment.listAcpRegistrySessions.permissionAtom(environmentId),
  );
  const canImport = useAtomValue(
    serverEnvironment.importAcpRegistrySession.permissionAtom(environmentId),
  );
  const canDelete = useAtomValue(
    serverEnvironment.deleteAcpRegistrySession.permissionAtom(environmentId),
  );
  const canView = useAtomValue(
    serverEnvironment.listAcpRegistryProviders.permissionAtom(environmentId),
  );
  const canSave = useAtomValue(
    serverEnvironment.setAcpRegistryProvider.permissionAtom(environmentId),
  );
  const canDisable = useAtomValue(
    serverEnvironment.disableAcpRegistryProvider.permissionAtom(environmentId),
  );
  const cursor = sessions?.nextCursor ?? sessions?.longNextCursor;
  const browse = async (next?: string) => {
    setRunning(next === undefined ? "browse" : "more");
    const result = await action.run(() =>
      list({ environmentId, input: { ...input, ...(next === undefined ? {} : { cursor: next }) } }),
    );
    if (result)
      setSessions({
        ...result,
        sessions:
          next === undefined
            ? result.sessions
            : [...(sessions?.sessions ?? []), ...result.sessions],
      });
  };
  const editSession = (id: string, change: Partial<AcpRegistrySession> | null) =>
    setSessions(
      (current) =>
        current && {
          ...current,
          sessions: current.sessions.flatMap((row) =>
            row.sessionId !== id ? [row] : change ? [{ ...row, ...change }] : [],
          ),
        },
    );
  const importSession = async ({ sessionId, title, updatedAt }: AcpRegistrySession) => {
    setRunning(sessionId);
    const result = await action.run(
      () => load({ environmentId, input: { ...input, sessionId, title, updatedAt } }),
      (cause) => {
        if (isOperationError(cause) && cause.threadId)
          editSession(sessionId, { importedThreadId: cause.threadId, nativeHistoryPending: true });
      },
    );
    if (result)
      editSession(sessionId, { importedThreadId: result.threadId, nativeHistoryPending: false });
  };
  const refresh = async () => {
    setRunning("providers");
    const result = await action.run(() => listProviders(target));
    if (result) setProviders(result.providers);
  };
  const changeProvider = (change: () => Promise<unknown>) => {
    setChangingProvider(true);
    return change()
      .then(async (result) => {
        if (result) await refresh();
        return Boolean(result);
      })
      .finally(() => setChangingProvider(false));
  };
  return (
    <>
      {provider.nativeSessions?.canList && canList ? (
        <ListActionRow
          label={gt`Native sessions`}
          description={gt`Resume agent-owned conversations as T3 threads.`}
          loading={isRunning("browse")}
          disabled={busy}
          onPress={() => void browse()}
        />
      ) : null}
      {sessions?.sessions.map((session) => {
        const { sessionId, importedThreadId, nativeHistoryPending } = session;
        const name = session.title ?? sessionId;
        return (
          <View key={sessionId} className="border-t border-border-subtle">
            <ListRowLayout
              label={name}
              description={
                importedThreadId && !nativeHistoryPending
                  ? gt`Imported`
                  : (session.updatedAt ?? session.cwd)
              }
            />
            <View className="flex-row flex-wrap justify-end gap-2 px-4 pb-2">
              {(!importedThreadId || nativeHistoryPending) &&
              canImport &&
              (sessions.canLoad || sessions.canResume) ? (
                <ControlPill
                  variant="pill"
                  label={nativeHistoryPending ? gt`Retry` : gt`Import`}
                  loading={isRunning(sessionId)}
                  disabled={busy}
                  onPress={() => void importSession(session)}
                />
              ) : null}
              {canDelete && sessions.canDelete && !importedThreadId ? (
                <ControlPill
                  variant="danger"
                  icon="trash"
                  accessibilityLabel={gt`Delete`}
                  loading={isRunning(`delete:${sessionId}`)}
                  disabled={busy}
                  onPress={() =>
                    Dialog.alert(
                      gt`Permanently delete native ACP session "${{ session: name }}"?`,
                      session.cwd,
                      [
                        { text: gt`Cancel`, style: "cancel" },
                        {
                          text: gt`Delete`,
                          style: "destructive",
                          onPress: () => {
                            setRunning(`delete:${sessionId}`);
                            void action
                              .run(() => remove({ environmentId, input: { ...input, sessionId } }))
                              .then((result) => {
                                if (result) editSession(sessionId, null);
                              });
                          },
                        },
                      ],
                    )
                  }
                />
              ) : null}
            </View>
          </View>
        );
      })}
      {sessions?.sessions.length === 0 ? <ListRowLayout label={gt`No results`} /> : null}
      {cursor !== undefined ? (
        <ListActionRow
          label={gt`Load more`}
          loading={isRunning("more")}
          disabled={busy}
          onPress={() => void browse(cursor)}
        />
      ) : null}
      {provider.configurableProviders && canView ? (
        <ListActionRow
          label={gt`Configure providers`}
          loading={isRunning("providers")}
          disabled={busy}
          onPress={() => void refresh()}
        />
      ) : null}
      {providers?.length === 0 ? <ListRowLayout label={gt`No results`} /> : null}
      {providers?.map((entry) => (
        <AcpProvider
          key={JSON.stringify([entry.providerId, entry.current])}
          provider={entry}
          disabled={busy || !canSave}
          canDisable={canDisable}
          onSave={(fields) =>
            changeProvider(() =>
              action.run(() =>
                save({
                  environmentId,
                  input: { ...input, providerId: entry.providerId, ...fields },
                }),
              ),
            )
          }
          onDisable={() =>
            void changeProvider(() =>
              action.run(() =>
                disable({ environmentId, input: { ...input, providerId: entry.providerId } }),
              ),
            )
          }
        />
      ))}
      {action.pending ? <ListRowLayout label={gt`Working…`} /> : null}
      <SettingsError message={action.error} />
    </>
  );
}

function AcpProvider({
  provider,
  disabled,
  canDisable,
  onSave,
  onDisable,
}: {
  readonly provider: AcpRegistryConfigurableProvider;
  readonly disabled: boolean;
  readonly canDisable: boolean;
  readonly onSave: (fields: {
    apiType: string;
    baseUrl: string;
    headers?: Record<string, string>;
  }) => Promise<boolean>;
  readonly onDisable: () => void;
}) {
  const gt = useGT();
  const [apiType, setApiType] = useState(provider.current?.apiType ?? provider.supported[0] ?? "");
  const [baseUrl, setBaseUrl] = useState(provider.current?.baseUrl ?? "");
  const [draft, setDraft] = useState("");
  const headers = acpProviderHeaders(draft);
  const headerLabel = gt`${{ provider: provider.providerId }} write-only headers JSON`;
  return (
    <View className="gap-2 px-4 py-3 border-t border-border-subtle">
      <Text className="font-t3-medium text-foreground">{provider.providerId}</Text>
      <View className="flex-row flex-wrap gap-2">
        {provider.supported.map((id) => (
          <ControlPill
            key={id}
            label={id}
            variant={id === apiType ? "primary" : "pill"}
            disabled={disabled}
            onPress={() => setApiType(id)}
          />
        ))}
      </View>
      <SettingsTextInput
        accessibilityLabel={gt`Base URL`}
        placeholder={gt`Base URL`}
        value={baseUrl}
        editable={!disabled}
        onChangeText={setBaseUrl}
      />
      <SettingsTextInput
        accessibilityLabel={headerLabel}
        placeholder={headerLabel}
        secureTextEntry
        value={draft}
        editable={!disabled}
        onChangeText={setDraft}
      />
      <SettingsError
        message={headers === null ? gt`Headers must be a JSON object with string values.` : null}
      />
      <View className="flex-row flex-wrap justify-end gap-2">
        {canDisable && !provider.required && provider.current ? (
          <ControlPill
            label={gt`Disable`}
            variant="pill"
            disabled={disabled}
            onPress={() =>
              Dialog.alert(
                gt`Disable ACP provider "${{ provider: provider.providerId }}"?`,
                provider.current?.baseUrl,
                [
                  { text: gt`Cancel`, style: "cancel" },
                  { text: gt`Disable`, style: "destructive", onPress: onDisable },
                ],
              )
            }
          />
        ) : null}
        <ControlPill
          label={gt`Save`}
          variant="primary"
          disabled={disabled || !baseUrl.trim() || !apiType || headers === null}
          onPress={() =>
            void onSave({ apiType, baseUrl: baseUrl.trim(), ...(headers ? { headers } : {}) }).then(
              (saved) => {
                if (saved) setDraft("");
              },
            )
          }
        />
      </View>
    </View>
  );
}
