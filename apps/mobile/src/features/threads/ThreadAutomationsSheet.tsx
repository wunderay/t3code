import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScheduledTask,
  type ThreadId,
} from "@t3tools/contracts";
import { T, useGT, useLocale, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { SkeletonRows } from "../../components/ui/Loading";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { openSettings } from "../settings/settings-navigation";
import { describeSchedule } from "../settings/SettingsScheduledTasksRouteScreen";
import { formatNextScheduledTaskRun } from "../settings/scheduledTaskPresentation";

type AutomationsTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/** The automations that run in this thread, paused, resumed or run from here like on web. */
export function ThreadAutomationsSheet({ route }: StaticScreenProps<AutomationsTarget>) {
  const { environmentId, threadId } = route.params;
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const [now] = useState(Date.now);
  const tasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.runScheduledTaskNow.permissionAtom(environmentId),
  );
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "thread automation toggle",
    reportFailure: false,
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "thread automation run now",
    reportFailure: false,
  });
  const bound = (tasks.data?.tasks ?? []).filter((task) => task.threadId === threadId);
  const [busyTaskId, setBusyTaskId] = useState<ScheduledTask["id"] | null>(null);

  const report = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      Dialog.alert(
        title,
        errorDisplayMessage(squashAtomCommandFailure(result), m) ?? gt`Try again.`,
      );
    }
  };
  const act = async (task: ScheduledTask, action: "run" | "toggle") => {
    if (busyTaskId !== null || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
      return;
    setBusyTaskId(task.id);
    if (action === "run") {
      report(gt`Could not run task`, await runNow({ environmentId, input: { id: task.id } }));
    } else {
      report(
        gt`Could not update task`,
        await setEnabled({ environmentId, input: { id: task.id, enabled: !task.enabled } }),
      );
    }
    setBusyTaskId(null);
  };
  const scheduleLine = (task: ScheduledTask) => {
    const schedule = describeSchedule(task, tasks.data?.timeZone, m, locale);
    if (!task.enabled) return gt`${{ schedule }} · Paused`;
    if (task.nextRunAt === null) return schedule;
    return gt`${{ schedule }} · ${{ nextRun: formatNextScheduledTaskRun(task.nextRunAt, now, m) }}`;
  };

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Automations`} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="px-5 pb-6"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          {tasks.error !== null && tasks.data === null ? (
            <Text className="pt-6 text-center text-sm text-danger-foreground">{tasks.error}</Text>
          ) : tasks.data === null ? (
            <SkeletonRows label={gt`Loading tasks…`} mark detail className="min-h-16 px-0" />
          ) : bound.length === 0 ? (
            <Text className="pt-6 text-center text-sm text-foreground-muted">
              <T>No automations run in this thread.</T>
            </Text>
          ) : (
            bound.map((task) => (
              <View
                key={task.id}
                className="flex-row items-center gap-3 border-b border-border py-3.5"
              >
                <SymbolView
                  name="calendar.badge.clock"
                  size={15}
                  tintColorClassName="accent-foreground-muted"
                  type="monochrome"
                />
                <View className="min-w-0 flex-1">
                  <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
                    {task.title}
                  </Text>
                  <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                    {task.blockedByPolicy ?? scheduleLine(task)}
                  </Text>
                </View>
                <Menu
                  actions={[
                    {
                      id: "toggle",
                      title: task.enabled ? gt`Pause` : gt`Resume`,
                      attributes: { disabled: !canOperate || busyTaskId !== null },
                    },
                    ...(task.schedule.type === "webhook"
                      ? []
                      : [
                          {
                            id: "run",
                            title: gt`Run now`,
                            attributes: {
                              disabled:
                                !canOperate ||
                                busyTaskId !== null ||
                                task.lastRunStatus === "running",
                            },
                          },
                        ]),
                  ]}
                  onPressAction={({ nativeEvent }) => {
                    if (nativeEvent.event === "toggle" || nativeEvent.event === "run") {
                      void act(task, nativeEvent.event);
                    }
                  }}
                >
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={gt`Actions for ${{ title: task.title }}`}
                    className="h-11 w-11 items-center justify-center"
                  >
                    <SymbolView
                      name="ellipsis"
                      size={18}
                      tintColorClassName="accent-icon"
                      type="monochrome"
                    />
                  </Pressable>
                </Menu>
              </View>
            ))
          )}
          <Pressable
            accessibilityRole="link"
            onPress={() => openSettings(navigation, "SettingsScheduledTasks")}
            className="mt-4 flex-row items-center justify-center gap-1.5 py-2 active:opacity-70"
          >
            <SymbolView
              name="slider.horizontal.3"
              size={13}
              tintColorClassName="accent-foreground-muted"
            />
            <Text className="text-sm font-t3-medium text-foreground-secondary">
              <T>Manage scheduled tasks</T>
            </Text>
          </Pressable>
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
