import { useAtomValue } from "@effect/atom-react";
import { cloudSessionAccount } from "@t3tools/client-runtime/state/server";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CloudSession, CloudSessionStatus } from "@t3tools/contracts/cloudSession";
import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";

import { ProviderIcon } from "../../../components/ProviderIcon";
import { AppText as Text } from "../../../components/ui/AppText";
import { SymbolView } from "../../../components/ui/AppSymbol";
import * as Dialog from "../../../components/ui/Dialog";
import { Menu } from "../../../components/ui/Menu";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useOpenThread } from "../../threads/thread-inspector-navigation";
import { SettingsError } from "../ProviderSettingsPage";
import { settingsActionOptions, useSettingsAction } from "../useSettingsAction";

export function CloudSessionRows({
  environmentId,
  sessions,
}: {
  readonly environmentId: EnvironmentId;
  readonly sessions: readonly CloudSession[];
}) {
  const gt = useGT();
  const openThread = useOpenThread();
  const action = useSettingsAction();
  const providers = useAtomValue(serverEnvironment.providersValueAtom(environmentId));
  const canForget = useAtomValue(
    serverEnvironment.forgetCloudSession.permissionAtom(environmentId),
  );
  const forget = useAtomCommand(serverEnvironment.forgetCloudSession, settingsActionOptions);
  const statusLabel = {
    running: gt`Running`,
    finished: gt`Finished`,
    archived: gt`Archived`,
    failed: gt`Failed`,
    unknown: gt`Unknown`,
  } satisfies Record<CloudSessionStatus, string>;

  return (
    <>
      <SettingsError message={action.error} />
      {sessions.map((session) => {
        const { cloud, id, title, status, problem, url, threadId } = session;
        const account = cloudSessionAccount(session, providers);
        const name = `${title || id}, ${account}`;
        const canOpen = url?.startsWith("https://") === true;
        const openExternal = async () => {
          if (canOpen && !(await tryOpenExternalUrl(url)))
            action.setError(gt`Could not open link.`);
        };
        const link = threadId ? gt`Open thread` : canOpen ? gt`Open in browser` : null;
        return (
          <View key={JSON.stringify([cloud, id])}>
            <View className="mx-4 h-px bg-separator" />
            <View className="flex-row items-center pl-4 pr-1">
              <Pressable
                disabled={!link}
                accessibilityRole={link ? "link" : "text"}
                accessibilityLabel={[link, name, statusLabel[status]].filter(Boolean).join(", ")}
                className="min-w-0 flex-1 flex-row items-center gap-3 py-3.5 active:opacity-60"
                onPress={() =>
                  threadId ? openThread({ environmentId, threadId }) : void openExternal()
                }
              >
                <View className="size-9 items-center justify-center rounded-full bg-card">
                  <ProviderIcon provider={cloud === "claude" ? "claudeAgent" : "codex"} size={20} />
                </View>
                <View className="min-w-0 flex-1 gap-1">
                  <Text className="font-t3-medium text-base" numberOfLines={2}>
                    {title || id}
                  </Text>
                  <View className="flex-row flex-wrap items-center gap-2">
                    <Text className="text-xs text-foreground-muted">{account}</Text>
                    <View
                      className={`size-1.5 rounded-full ${status === "running" ? "bg-primary" : status === "finished" ? "bg-emerald-500" : status === "failed" ? "bg-danger-foreground" : "bg-icon-muted"}`}
                    />
                    <Text className="text-xs text-foreground-muted">{statusLabel[status]}</Text>
                  </View>
                </View>
                {link ? (
                  <SymbolView
                    name={threadId ? "chevron.right" : "arrow.up.right"}
                    size={16}
                    tintColorClassName="accent-icon-muted"
                  />
                ) : null}
              </Pressable>
              {canForget || (threadId && canOpen) ? (
                <Menu
                  accessibilityLabel={`${gt`More options`}, ${name}`}
                  accessibilityRole="button"
                  actions={[
                    ...(threadId && canOpen ? [{ id: "open", title: gt`Open in browser` }] : []),
                    ...(canForget
                      ? [
                          {
                            id: "forget",
                            title: gt`Forget`,
                            attributes: { destructive: true, disabled: action.pending },
                          },
                        ]
                      : []),
                  ]}
                  onPressAction={({ nativeEvent }) => {
                    if (nativeEvent.event === "open") void openExternal();
                    if (nativeEvent.event === "forget" && canForget)
                      Dialog.confirm({
                        title: gt`Forget session?`,
                        message: title || id,
                        confirmText: gt`Forget`,
                        destructive: true,
                        onConfirm: () =>
                          void action.run(() => forget({ environmentId, input: { cloud, id } })),
                      });
                  }}
                >
                  <View className="size-14 items-center justify-center">
                    <SymbolView name="ellipsis" size={20} tintColorClassName="accent-icon-muted" />
                  </View>
                </Menu>
              ) : null}
            </View>
            <SettingsError message={problem} />
          </View>
        );
      })}
    </>
  );
}
