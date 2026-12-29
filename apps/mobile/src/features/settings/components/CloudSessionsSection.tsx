import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { CloudSessionCloud } from "@t3tools/contracts/cloudSession";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";

import { AppText as Text, AppTextInput } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { SymbolView } from "../../../components/ui/AppSymbol";
import * as Dialog from "../../../components/ui/Dialog";
import { Menu } from "../../../components/ui/Menu";
import { SkeletonRows } from "../../../components/ui/Loading";
import { useProjects } from "../../../state/entities";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { CloudSessionRows } from "./CloudSessionRows";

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
    <View className="gap-3 pb-3">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${gt`Cloud sessions`}, ${label}`}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="mx-4 min-h-14 flex-row items-center justify-between rounded-full bg-secondary px-4 active:opacity-70"
      >
        <Text className="min-w-0 flex-1 font-t3-medium" numberOfLines={1}>
          {label}
        </Text>
        <SymbolView
          name={open ? "chevron.up" : "chevron.down"}
          size={16}
          tintColorClassName="accent-icon-muted"
        />
      </Pressable>
      {open ? <Sessions environmentId={environmentId} /> : null}
    </View>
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
  const canRefresh = useAtomValue(
    serverEnvironment.refreshCloudSessions.permissionAtom(environmentId),
  );
  const start = useAtomCommand(serverEnvironment.startCloudSession, "start cloud session");
  const refresh = useAtomCommand(serverEnvironment.refreshCloudSessions, "refresh cloud sessions");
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
      <View className="gap-3 px-4">
        {canStart && projects.length ? (
          <>
            <Menu
              accessibilityRole="button"
              accessibilityLabel={project?.title ?? gt`Choose project`}
              actions={projects.map((item) => ({ id: item.id, title: item.title }))}
              onPressAction={({ nativeEvent }) =>
                setId(projects.find((item) => item.id === nativeEvent.event)?.id ?? null)
              }
            >
              <View className="min-h-14 justify-center">
                <Text className="font-t3-medium text-primary-text">
                  {project?.title ?? gt`Choose project`}
                </Text>
              </View>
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
        {canRefresh ? (
          <Pressable
            accessibilityLabel={gt`Refresh`}
            accessibilityRole="button"
            accessibilityState={{ busy: refreshing }}
            disabled={refreshing}
            className="min-h-14 justify-center self-start px-3 active:opacity-60"
            onPress={() => {
              setRefreshing(true);
              void refresh({ environmentId, input: {} }).finally(() => setRefreshing(false));
            }}
          >
            <Text className="font-t3-medium text-primary-text">
              {refreshing ? gt`Loading…` : gt`Refresh`}
            </Text>
          </Pressable>
        ) : null}
        {query.error ? (
          <Text className="text-danger-foreground">{query.error}</Text>
        ) : query.data === null ? (
          <SkeletonRows label={gt`Loading…`} rows={2} detail className="px-0" />
        ) : null}
      </View>
      {query.data ? (
        <CloudSessionRows environmentId={environmentId} sessions={query.data.sessions} />
      ) : null}
    </>
  );
}
