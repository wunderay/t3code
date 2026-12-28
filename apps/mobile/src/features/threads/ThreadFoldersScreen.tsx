import { useAtomValue } from "@effect/atom-react";
import type { StaticScreenProps } from "@react-navigation/native";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import {
  threadIsolationChoice,
  threadIsolationWrite,
} from "@t3tools/client-runtime/threadIsolation";
import {
  appendBrowsePathSegment,
  ensureBrowseDirectoryPath,
  isWindowsPlatform,
} from "@t3tools/client-runtime/state/projects";
import { AuthFilesystemReadScope, AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ThreadIsolationOverride } from "@t3tools/contracts/settings";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { appAtomRegistry } from "../../state/atom-registry";
import {
  useEnvironmentServerConfig,
  useProject,
  useThreadShell,
  useThreadIsolationOverride,
} from "../../state/entities";
import { environmentThreadShells } from "../../state/threads";
import { environmentServerConfigsAtom, serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { FolderBrowser, ProjectPathInput } from "../projects/AddProjectScreen";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { changeSandboxFolder, resetSandboxFolders, sandboxFolderPath } from "./sandboxFolders";

export function ThreadFoldersScreen({ route }: StaticScreenProps<ScopedThreadRef>) {
  const { environmentId, threadId } = route.params;
  const gt = useGT();
  const thread = useThreadShell(route.params);
  const config = useEnvironmentServerConfig(environmentId);
  const project = useProject(thread ? scopeProjectRef(environmentId, thread.projectId) : null);
  const permitted = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canBrowse = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const save = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
    reportDefect: false,
  });
  const [address, setAddress] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [savingLabel, setSavingLabel] = useState<string | null>(null);
  const saving = savingLabel !== null;
  const [message, setMessage] = useState<string | null>(null);
  const title = gt`Sandbox folders`;
  const policy = config?.settings.threadIsolationPolicy;
  const own = useThreadIsolationOverride(environmentId, threadId, config);
  const locked = [
    "threadIsolationOverrides",
    "threadIsolationPolicy.readableFolders",
    "threadIsolationPolicy.writableFolders",
  ].some((key) => isManagedSettingPath(config?.managedPolicy, key));
  const unavailable = !thread || !config || !policy || !permitted || !canManage || locked;
  if (
    unavailable ||
    !config.settings.threadIsolation ||
    own?.disabled ||
    config.threadIsolation?.bridge
  ) {
    return (
      <SettingsScreen title={title}>
        <Text className="p-5">
          {unavailable
            ? gt`Folder settings are unavailable for this connection.`
            : gt`Enable thread isolation on the host before choosing sandbox folders.`}
        </Text>
      </SettingsScreen>
    );
  }

  const platform = config.environment.platform.os;
  const windows = isWindowsPlatform(platform);
  const input = address ?? project?.workspaceRoot ?? config.settings.addProjectBaseDirectory ?? "";
  const path = sandboxFolderPath(input, windows);
  const browseable =
    path !== null || (windows ? /^[a-z]:[\\/]?$/i.test(input.trim()) : input.trim() === "/");
  const override = own ?? {};
  const confirm = (label: string, detail: string, next: ThreadIsolationOverride | null) => {
    if (saving) return;
    Dialog.confirm({
      title: label,
      message: detail,
      confirmText: label,
      onConfirm: async () => {
        const current = appAtomRegistry
          .get(environmentServerConfigsAtom)
          .get(environmentId)?.settings;
        if (
          !current?.threadIsolation ||
          JSON.stringify([
            current.threadIsolationPolicy,
            threadIsolationChoice(
              threadId,
              current.threadIsolationOverrides,
              appAtomRegistry.get(
                environmentThreadShells.environmentThreadIndexAtom(environmentId),
              ),
            ),
          ]) !== JSON.stringify([policy, own])
        ) {
          setMessage(gt`Folder settings changed. Review them and try again.`);
          return;
        }
        setSavingLabel(label);
        const result = await save({
          environmentId,
          input: {
            patch: {
              threadIsolationOverrides: {
                [threadId]: threadIsolationWrite(next ?? {}, thread.lineage.parentThreadId),
              },
            },
          },
        });
        setSavingLabel(null);
        if (result._tag !== "Success") {
          setMessage(gt`Could not save folder access. Check the connection and try again.`);
          return;
        }
        setOpen(false);
        setMessage(gt`Saved for the next session.`);
      },
    });
  };
  const browse = () => {
    if (canBrowse && browseable) setOpen(true);
  };
  const read = gt`Read only`;
  const write = gt`Read and write`;
  const remove = gt`Remove`;
  const reset = gt`Use default folders`;
  return (
    <SettingsScreen title={title}>
      <ScreenScrollView
        className="flex-1"
        contentContainerClassName="gap-4 p-4 pb-16"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
      >
        <View className="gap-1">
          <Text className="font-t3-bold">{thread.title}</Text>
          <Text className="text-sm text-foreground-muted">{config.environment.label}</Text>
          <Text className="text-sm text-foreground-secondary">
            {gt`Extra folders for this thread only. Changes apply to the next session. Adding a folder requires that session to run sandboxed.`}
          </Text>
          {config.threadIsolation?.threads?.[threadId] ? (
            <Text className="text-sm text-warning-foreground">{gt`The last session ran without isolation.`}</Text>
          ) : null}
        </View>
        <ProjectPathInput
          value={input}
          onChangeText={(value) => {
            setAddress(value);
            setOpen(false);
            setMessage(null);
          }}
          onSubmit={browse}
        />
        <Text selectable className="font-mono text-xs text-foreground-secondary">
          {input}
        </Text>
        <View className="flex-row flex-wrap gap-2">
          {!open && canBrowse ? (
            <Button
              icon="folder"
              label={gt`Browse folders`}
              onPress={browse}
              disabled={!browseable || saving}
            />
          ) : null}
          {(["readableFolders", "writableFolders"] as const).map((field) => {
            const label = field === "readableFolders" ? read : write;
            return (
              <Button
                key={field}
                label={label}
                loading={savingLabel === label}
                disabled={!path || saving}
                onPress={() => {
                  if (path)
                    confirm(
                      label,
                      [thread.title, config.environment.label, path].join("\n"),
                      changeSandboxFolder(policy, override, path, field),
                    );
                }}
              />
            );
          })}
        </View>
        {message ? <Text accessibilityLiveRegion="polite">{message}</Text> : null}
        {open && canBrowse ? (
          <FolderBrowser
            environment={{ environmentId, platform }}
            pathInput={ensureBrowseDirectoryPath(input)}
            onClose={() => setOpen(false)}
            navigateToBrowsePath={({ browseDirectoryPath, selectedDirectoryName }) => {
              setAddress(
                selectedDirectoryName
                  ? appendBrowsePathSegment(browseDirectoryPath, selectedDirectoryName)
                  : browseDirectoryPath,
              );
              setMessage(null);
            }}
          />
        ) : null}
        {(["readableFolders", "writableFolders"] as const).map((field) => (
          <View key={field} className="gap-2">
            <Text className="font-t3-medium">{field === "readableFolders" ? read : write}</Text>
            {(override[field] ?? policy[field]).map((folder) => (
              <View key={folder} className="gap-2 rounded-2xl bg-grouped-card p-3">
                <Text selectable className="font-mono text-sm">
                  {folder}
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  <Button
                    size="compact"
                    label={gt`Choose folder`}
                    disabled={saving}
                    onPress={() => {
                      setAddress(folder);
                      setOpen(false);
                      setMessage(null);
                    }}
                  />
                  <Button
                    size="compact"
                    tone="danger"
                    label={remove}
                    disabled={saving}
                    onPress={() =>
                      confirm(remove, folder, changeSandboxFolder(policy, override, folder, null))
                    }
                  />
                </View>
              </View>
            ))}
            {(override[field] ?? policy[field]).length === 0 ? (
              <Text className="text-foreground-muted">{gt`None`}</Text>
            ) : null}
          </View>
        ))}
        {override.readableFolders || override.writableFolders ? (
          <Button
            label={reset}
            loading={savingLabel === reset}
            disabled={saving}
            fullWidth
            onPress={() =>
              confirm(
                reset,
                [read, ...policy.readableFolders, write, ...policy.writableFolders].join("\n"),
                resetSandboxFolders(override),
              )
            }
          />
        ) : null}
      </ScreenScrollView>
    </SettingsScreen>
  );
}
