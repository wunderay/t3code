import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { CloudSessionCloud } from "@t3tools/contracts/cloudSession";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Linking, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import * as Dialog from "../../../components/ui/Dialog";
import { Menu } from "../../../components/ui/Menu";
import { SkeletonRows } from "../../../components/ui/Loading";
import { useProjects } from "../../../state/entities";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsSection } from "./SettingsSection";

export function CloudSessionsSection({
  environmentId,
  label,
}: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <SettingsSection title={gt`Cloud sessions`}>
      <View className="gap-3 px-4 py-3">
        <Button
          label={label}
          icon={open ? "chevron.up" : "chevron.down"}
          onPress={() => setOpen(!open)}
          fullWidth
        />
        {open ? <Sessions environmentId={environmentId} /> : null}
      </View>
    </SettingsSection>
  );
}

function Sessions({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const projects = useProjects().filter(
    (item) => item.environmentId === environmentId && !item.archivedAt && !item.isScratch,
  );
  const query = useEnvironmentQuery(
    serverEnvironment.cloudSessionsLive({ environmentId, input: {} }),
  );
  const canStart = useAtomValue(serverEnvironment.startCloudSession.permissionAtom(environmentId));
  const canForget = useAtomValue(
    serverEnvironment.forgetCloudSession.permissionAtom(environmentId),
  );
  const start = useAtomCommand(serverEnvironment.startCloudSession, "start cloud session");
  const refresh = useAtomCommand(serverEnvironment.refreshCloudSessions, "refresh cloud sessions");
  const forget = useAtomCommand(serverEnvironment.forgetCloudSession, "forget cloud session");
  const [id, setId] = useState<ProjectId | null>(null);
  const [prompt, setPrompt] = useState("");
  const [starting, setStarting] = useState<CloudSessionCloud | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const busy = starting !== null;
  const project = projects.find((item) => item.id === id);
  const launch = (cloud: CloudSessionCloud) => {
    if (!project || !prompt.trim() || !canStart || busy) return;
    Dialog.confirm({
      title: cloud === "claude" ? "Claude Code" : "Codex",
      message: gt`Start a cloud session for ${{ project: project.title }}?`,
      confirmText: gt`Start session`,
      onConfirm: async () => {
        setStarting(cloud);
        const result = await start({
          environmentId,
          input: { projectId: project.id, cloud, prompt: prompt.trim() },
        });
        setStarting(null);
        if (result._tag === "Success") setPrompt("");
      },
    });
  };
  return (
    <>
      {canStart && projects.length ? (
        <>
          <Menu
            actions={projects.map((item) => ({ id: item.id, title: item.title }))}
            onPressAction={({ nativeEvent }) =>
              setId(projects.find((item) => item.id === nativeEvent.event)?.id ?? null)
            }
          >
            <Text className="py-3 font-t3-medium text-primary-text">
              {project?.title ?? gt`Choose project`}
            </Text>
          </Menu>
          <AppTextInput
            multiline
            editable={!busy}
            value={prompt}
            placeholder={gt`Prompt`}
            accessibilityLabel={gt`Prompt`}
            onChangeText={setPrompt}
            className="min-h-20 rounded-2xl px-4 py-3"
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              label="Claude Code"
              loading={starting === "claude"}
              disabled={!project || !prompt.trim() || busy}
              onPress={() => launch("claude")}
            />
            <Button
              label="Codex"
              loading={starting === "codex"}
              disabled={!project || !prompt.trim() || busy}
              onPress={() => launch("codex")}
            />
          </View>
        </>
      ) : null}
      <Button
        label={gt`Refresh`}
        tone="text"
        loading={refreshing}
        onPress={() => {
          setRefreshing(true);
          void refresh({ environmentId, input: {} }).finally(() => setRefreshing(false));
        }}
      />
      {query.error ? (
        <Text className="text-danger-foreground">{query.error}</Text>
      ) : query.data === null ? (
        <SkeletonRows label={gt`Loading…`} rows={2} detail className="px-0" />
      ) : null}
      {query.data?.sessions.map((session) => {
        const url = session.url;
        return (
          <View
            key={session.cloud + session.id}
            className="gap-2 border-t border-border-subtle pt-3"
          >
            <Text className="font-t3-medium">{session.title}</Text>
            <Text className="text-foreground-muted">
              {session.cloud === "claude" ? "Claude Code" : "Codex"} · {session.status}
            </Text>
            {session.problem ? (
              <Text className="text-danger-foreground">{session.problem}</Text>
            ) : null}
            <View className="flex-row flex-wrap gap-2">
              {url?.startsWith("https://") ? (
                <Button label={gt`Open`} onPress={() => void Linking.openURL(url)} />
              ) : null}
              {canForget ? (
                <Button
                  label={gt`Forget`}
                  tone="text"
                  onPress={() =>
                    Dialog.confirm({
                      title: gt`Forget session?`,
                      message: session.title,
                      confirmText: gt`Forget`,
                      onConfirm: () =>
                        void forget({
                          environmentId,
                          input: { cloud: session.cloud, id: session.id },
                        }),
                    })
                  }
                />
              ) : null}
            </View>
          </View>
        );
      })}
    </>
  );
}
