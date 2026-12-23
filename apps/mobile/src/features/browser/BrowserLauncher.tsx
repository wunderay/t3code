import { useAtomValue } from "@effect/atom-react";
import { useIsFocused, useNavigation } from "@react-navigation/native";
import {
  type EnvironmentId,
  type ScopedProjectRef,
  type ThreadId,
  type PreviewSessionSnapshot,
  DEFAULT_BROWSER_PROFILE_ID,
} from "@t3tools/contracts";
import { mergeServers } from "@t3tools/shared/preview";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { BrowserSearch } from "./BrowserSearch";
import { AsyncResult } from "effect/reactivity";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { ListSection } from "../../components/ui/ListSection";
import { LoadingLine } from "../../components/ui/Loading";
import { useAppForeground } from "../../lib/appState";
import {
  useEnvironmentPreviewTunnelOff,
  useEnvironmentServerConfig,
  useProject,
} from "../../state/entities";
import { mobilePreferencesAtom } from "../../state/preferences";
import { previewEnvironment } from "../../state/preview";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  browserAddress,
  typedLoopbackUrl,
  browserTabTitle,
  browserTabUrl,
  loopbackUrlForDevice,
  configuredLoopbackUrls,
  canStopThreadServer,
  recentPreviewUrls,
  type PreviewHistoryChange,
} from "./browserTabs";
import { PreviewControls, PreviewField, previewSucceeded } from "./PreviewControls";
import { BrowserProfiles } from "./BrowserProfiles";

export function BrowserLauncher({
  environmentId,
  threadId,
  tabs,
  projectRef,
  updateHistory,
  onSelect,
  onClose,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  tabs: readonly PreviewSessionSnapshot[];
  projectRef: ScopedProjectRef | null;
  updateHistory: (change: PreviewHistoryChange) => void;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const navigation = useNavigation();
  const focused = useIsFocused();
  const foreground = useAppForeground();
  const config = useEnvironmentServerConfig(environmentId);
  const project = useProject(projectRef);
  const configuredUrls =
    config && project
      ? configuredLoopbackUrls(resolveProjectScripts(config.settings, project))
      : [];
  const discovered = useEnvironmentQuery(
    focused && foreground
      ? previewEnvironment.discoveredServers({
          environmentId,
          input: configuredUrls.length ? { configuredUrls } : {},
        })
      : null,
  );
  const servers = mergeServers({
    scanner: (discovered.data?.servers ?? []).map((server) => ({
      ...server,
      requestedUrl: server.url,
    })),
    configuredUrls,
    configuredUrlProbing: discovered.data?.configuredUrlProbing === true,
  });
  const open = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const stop = useAtomCommand(previewEnvironment.stopLocalServer, { reportFailure: false });
  const report = useAtomCommand(previewEnvironment.reportProfiles, { reportFailure: false });
  const [stopping, setStopping] = useState<number | null>(null);
  const canStop = useAtomValue(previewEnvironment.stopLocalServer.permissionAtom(environmentId));
  const canOpen = useAtomValue(previewEnvironment.open.permissionAtom(environmentId));
  const supportsBrowser = config?.environment.capabilities.serverBrowser === true;
  const tunnelOff = useEnvironmentPreviewTunnelOff(environmentId);
  const [address, setAddress] = useState("");
  const [opening, setOpening] = useState(false);
  const preferences = useAtomValue(mobilePreferencesAtom);
  const saved = AsyncResult.isSuccess(preferences)
    ? preferences.value.browserProfilesByEnvironment?.[environmentId]
    : undefined;
  const recents =
    projectRef && AsyncResult.isSuccess(preferences)
      ? recentPreviewUrls(preferences.value.browserRecents, projectRef).slice(0, 8)
      : [];
  const disabled = opening || !canOpen || !AsyncResult.isSuccess(preferences);
  const local = supportsBrowser && !tunnelOff ? typedLoopbackUrl(address) : null;
  const launch = async (url: string | null) => {
    if (disabled) return;
    if (url === null) {
      Dialog.alert(gt`Could not open this address`, gt`Enter an http or https URL.`);
      return;
    }
    if (!supportsBrowser) {
      navigation.navigate("ThreadLocalPreview", { environmentId, url });
      return;
    }
    setOpening(true);
    if (saved && !previewSucceeded(await report({ environmentId, input: saved }))) {
      setOpening(false);
      return;
    }
    const result = await open({
      environmentId,
      input: {
        threadId,
        url,
        runtime: "server",
        profileId: saved?.defaultProfileId ?? DEFAULT_BROWSER_PROFILE_ID,
      },
    });
    setOpening(false);
    if (previewSucceeded(result)) {
      updateHistory({ visit: url, profileId: result.value.profileId ?? saved?.defaultProfileId });
      onSelect(result.value.tabId);
    }
  };
  const submit = () => {
    if (AsyncResult.isSuccess(preferences)) void launch(browserAddress(address, preferences.value));
  };
  return (
    <PreviewControls title={gt({ context: "screen title" })`Browser`} onClose={onClose}>
      {supportsBrowser || !tunnelOff ? (
        <View className="gap-3">
          <PreviewField
            label={gt`Address`}
            placeholder={gt`Search or enter URL`}
            keyboardType="url"
            returnKeyType="go"
            value={address}
            onChangeText={setAddress}
            onSubmitEditing={submit}
          />
          <Button
            label={supportsBrowser ? gt`New tab` : gt`Open on this device`}
            fullWidth
            tone="primary"
            loading={opening}
            disabled={disabled || !address.trim()}
            onPress={submit}
          />
          {local ? (
            <Button
              label={gt`Open on this device`}
              fullWidth
              tone="secondary"
              disabled={disabled}
              onPress={() =>
                navigation.navigate("ThreadLocalPreview", { environmentId, url: local })
              }
            />
          ) : null}
        </View>
      ) : null}
      {(supportsBrowser || !tunnelOff) && AsyncResult.isSuccess(preferences) ? (
        <BrowserSearch preferences={preferences.value} disabled={disabled} />
      ) : null}
      {tabs.length > 0 ? (
        <ListSection title={gt({ context: "browser tabs menu" })`Tabs`}>
          {tabs.map((tab) => (
            <ListActionRow
              key={tab.tabId}
              label={browserTabTitle(tab, resolve)}
              description={browserTabUrl(tab)}
              disabled={opening}
              onPress={() => onSelect(tab.tabId)}
            />
          ))}
        </ListSection>
      ) : null}
      {recents.length > 0 && supportsBrowser ? (
        <ListSection title={gt`Recently used`}>
          {recents.map((url) => (
            <View key={url} className="flex-row items-center pr-3">
              <View className="min-w-0 flex-1">
                <ListActionRow label={url} disabled={disabled} onPress={() => void launch(url)} />
              </View>
              <Button
                label={gt`Remove`}
                size="compact"
                tone="text"
                onPress={() => updateHistory({ remove: url })}
              />
            </View>
          ))}
        </ListSection>
      ) : null}
      <ListSection title={gt`Local servers`}>
        {discovered.error ? (
          <ListActionRow
            label={gt`Retry`}
            description={discovered.error}
            onPress={discovered.refresh}
          />
        ) : !discovered.data && discovered.isPending ? (
          <LoadingLine label={gt`Loading…`} className="p-4" />
        ) : !servers.length ? (
          <ListRowLayout label={gt`No servers found`} />
        ) : null}
        {servers.map((server) => {
          const { pid, port, requestedUrl } = server;
          const url = loopbackUrlForDevice(requestedUrl);
          const process = [server.processName, pid].filter(Boolean).join(" · ");
          return (
            <View key={requestedUrl} className="flex-row items-center pr-3">
              <View className="min-w-0 flex-1">
                <ListActionRow
                  label={requestedUrl}
                  description={process}
                  disabled={!url || disabled || (!supportsBrowser && tunnelOff)}
                  onPress={() => url && void launch(url)}
                />
              </View>
              {canStop &&
              pid !== null &&
              canStopThreadServer(
                server,
                threadId,
                config?.environment.capabilities.localServerStop,
              ) ? (
                <Button
                  label={gt`Stop server`}
                  size="compact"
                  disabled={stopping !== null}
                  loading={stopping === port}
                  tone="text"
                  onPress={() =>
                    Dialog.confirm({
                      title: gt`Stop server`,
                      message: requestedUrl + "\n" + process,
                      destructive: true,
                      confirmText: gt`Stop server`,
                      onConfirm: () => {
                        setStopping(port);
                        void stop({ environmentId, input: { pid, port } })
                          .then(previewSucceeded)
                          .finally(() => setStopping(null));
                      },
                    })
                  }
                />
              ) : null}
            </View>
          );
        })}
      </ListSection>
      {supportsBrowser && canOpen && AsyncResult.isSuccess(preferences) ? (
        <BrowserProfiles environmentId={environmentId} saved={saved} disabled={opening} />
      ) : null}
    </PreviewControls>
  );
}
