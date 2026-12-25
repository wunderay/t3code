import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Haptics from "expo-haptics";
import { useNavigation } from "@react-navigation/native";
import { useGT, useMessages } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { TOOL_CALL_VISIBILITY_OPTIONS } from "../settings/appearance/sections/ToolCallsAppearanceSection";

import * as Dialog from "../../components/ui/Dialog";
import type { AppBarMenu, AppBarMenuItem } from "../../components/ui/AppBar.types";
import { useProject, useThreadShell } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { openThreadFind } from "./threadFind";
import { openThreadUsageLimits, useThreadUsageLimitsAvailable } from "./threadUsageLimits";

/** The thread bar's menu of actions on the thread itself. */
export function useThreadActionsMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}): AppBarMenu | null {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const visibility = AsyncResult.isSuccess(preferences)
    ? (preferences.value.toolCallVisibility ?? "showAll")
    : null;
  const thread = useThreadShell(scopeThreadRef(props.environmentId, props.threadId));
  const project = useProject(
    thread ? scopeProjectRef(props.environmentId, thread.projectId) : null,
  );
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const stopSession = useAtomCommand(threadEnvironment.stopSession, { reportFailure: false });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const threadKey = scopedThreadKey(props.environmentId, props.threadId);
  const usageLimitsAvailable = useThreadUsageLimitsAvailable(threadKey);
  if (!thread) return null;

  // Skills, plugins and MCP servers load when a session starts, so a restart picks up new ones.
  const restartSession = async () => {
    if (thread.runtime !== null) {
      const stopped = await stopSession({
        environmentId: props.environmentId,
        input: { threadId: thread.id },
      });
      if (stopped._tag === "Failure") {
        Dialog.alert(
          gt`Could not restart the agent session`,
          errorDisplayMessage(squashAtomCommandFailure(stopped), m) ?? gt`Try again.`,
        );
        return;
      }
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    if (!project) return;
    const refreshed = await refreshProviders({
      environmentId: props.environmentId,
      input: {
        instanceId: thread.runtime?.providerInstanceId ?? thread.modelSelection.instanceId,
        cwd: thread.worktreePath ?? project.workspaceRoot,
        fresh: true,
      },
    });
    if (refreshed._tag === "Failure") {
      Dialog.alert(
        gt`Could not reload skills, plugins and MCP servers`,
        errorDisplayMessage(squashAtomCommandFailure(refreshed), m) ?? gt`Try again.`,
      );
    }
  };

  const currentVisibility = TOOL_CALL_VISIBILITY_OPTIONS.find(
    (option) => option.value === visibility,
  );
  const items: AppBarMenuItem[] = [
    {
      id: "thread-tool-calls",
      icon: "terminal",
      title: [gt`Tool calls in chat`, currentVisibility ? m(currentVisibility.label) : null]
        .filter(Boolean)
        .join(" · "),
      items: TOOL_CALL_VISIBILITY_OPTIONS.map((option) => ({
        id: `tool-calls-${option.value}`,
        title: m(option.label),
        subtitle: {
          showAll: gt`Show commands, edits, and searches.`,
          hideSuccessful: gt`Keep failures visible.`,
          hideAll: gt`Hide tool calls and keep chat messages.`,
          zen: gt`Show only final answers and requests for input.`,
        }[option.value],
        selected: visibility === option.value,
        disabled: visibility === null,
        onPress: () => void savePreferences({ toolCallVisibility: option.value }),
      })),
    },
    {
      id: "thread-find",
      title: gt`Find in thread`,
      icon: "magnifyingglass",
      onPress: () => openThreadFind(threadKey),
    },
    ...(usageLimitsAvailable
      ? [
          {
            id: "thread-usage-limits",
            title: gt`Usage limits`,
            icon: "chart.bar.xaxis",
            onPress: () => openThreadUsageLimits(threadKey),
          } satisfies AppBarMenuItem,
        ]
      : []),
    {
      id: "thread-family",
      title: gt`Thread family`,
      icon: "arrow.triangle.branch",
      onPress: () =>
        navigation.navigate("ThreadFamily", {
          environmentId: props.environmentId,
          threadId: props.threadId,
        }),
    },
    {
      id: "thread-browser",
      title: gt({ context: "screen title" })`Browser`,
      icon: "globe",
      onPress: () =>
        navigation.navigate("ThreadBrowserPreview", {
          environmentId: props.environmentId,
          threadId: props.threadId,
          manage: true,
        }),
    },
    {
      id: "thread-devices",
      title: gt({ context: "screen title" })`Devices`,
      icon: "iphone",
      onPress: () =>
        navigation.navigate("ThreadDevicePreview", {
          environmentId: props.environmentId,
          threadId: props.threadId,
          manage: true,
        }),
    },
    {
      id: "thread-automations",
      title: gt`Automations`,
      icon: "calendar.badge.clock",
      onPress: () =>
        navigation.navigate("ThreadAutomations", {
          environmentId: props.environmentId,
          threadId: props.threadId,
        }),
    },
    {
      id: "thread-restart-session",
      title: gt`Restart agent session`,
      icon: "arrow.clockwise",
      subtitle: gt`Reloads skills, plugins and MCP servers`,
      disabled: !canOperate,
      onPress: () =>
        Dialog.confirm({
          title: gt`Restart agent session?`,
          message: gt`A running turn is stopped. Your next message restarts the agent. This conversation is kept.`,
          confirmText: gt({ context: "verb, confirm button" })`Restart`,
          onConfirm: () => void restartSession(),
        }),
    },
  ];
  return {
    title: gt({ context: "menu of actions on the open thread" })`Thread`,
    icon: "ellipsis.circle",
    separateBackground: false,
    items,
  };
}
