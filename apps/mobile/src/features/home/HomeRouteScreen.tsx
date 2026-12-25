import { useAtomValue } from "@effect/atom-react";
import { uuidv4 } from "../../lib/uuid";
import { use, useEffect, useMemo, useState, useRef } from "react";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { useNavigation } from "@react-navigation/native";
import { Platform } from "react-native";
import { useGT, useMessages } from "gt-react-native";

import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import {
  enterThreadSelection,
  exitThreadSelection,
  IDLE_THREAD_SELECTION,
  type ThreadSelectionState,
} from "@t3tools/client-runtime/state/thread-selection";
import { useRememberThreadSearch } from "./useThreadSearchHistory";

import { useProjects } from "../../state/entities";
import { readNewThreadProject } from "../../state/new-thread-project";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import {
  searchThreadShellsAtom,
  steadyNavigationThreadShellsAtom,
  useThreadListOnScreen,
} from "../../state/threads";
import { useLaunchingThreads, usePendingNewTasks } from "../../state/use-pending-new-tasks";
import { useWorkspaceState } from "../../state/workspace";
import {
  useAdaptiveWorkspaceLayout,
  useWorkspacePaneState,
} from "../layout/AdaptiveWorkspaceLayout";
import { reviewPrompt } from "../app-store/reviewPrompt";
import { HomeScreen } from "./HomeScreen";
import { useHomeListOptions } from "./home-list-options";
import {
  runWhenHomeCovered,
  useAtomValueWhileVisible,
  useHomeRouteVisible,
} from "./home-route-visibility";
import {
  buildHomeProjectScopes,
  resolveHomeProjectFilterScope,
  sortHomeProjectScopes,
} from "./homeThreadList";
import { usePendingTaskListActions } from "./usePendingTaskListActions";
import { useThreadListActions } from "./useThreadListActions";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../layout/workspace/WorkspaceTabsContext";
import { openSettings } from "../settings/settings-navigation";
import { useSelectWorkspaceTab } from "../layout/workspace/useSelectWorkspaceTab";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { WorkspaceListEmptyDetail } from "../layout/workspace/WorkspaceListEmptyDetail";
import { WorkspaceListHeader } from "../layout/workspace/WorkspaceListHeader";
import { buildHomeListFilterMenuItems, homeListFilterEnvironments } from "./home-list-filter-menu";
import { openNewThreadInGroup } from "../threads/threadGroupActions";

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEnvironments } from "../../state/environments";
import { coordinatorEnvironment, rememberCoordinatorLabels } from "../../state/coordinator";
import { useEnvironmentQuery } from "../../state/query";

import { isConnectionError } from "@t3tools/client-runtime/state/runtime";
import { ThreadFilterDrawer } from "./ThreadFilterDrawer";

// Startup selection is consumed once per app session, not each time Home regains focus.
let coordinatorStartupConsumed = false;

function InitialCoordinatorCandidate({
  environmentId,
  onResolved,
}: {
  readonly environmentId: EnvironmentId;
  readonly onResolved: (environmentId: EnvironmentId, threadId: string | null) => void;
}) {
  const { data, failure, isPending } = useEnvironmentQuery(
    coordinatorEnvironment.snapshot({ environmentId, input: {} }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports asynchronous environment subscription results to startup navigation
  useEffect(() => {
    // A machine that cannot be reached yet may still answer.
    if (!data && (failure === null ? isPending : isConnectionError(failure))) return;
    if (data) rememberCoordinatorLabels(environmentId, data.configuration.labels);
    onResolved(
      environmentId,
      data?.configuration.enabled ? (data.configuration.coordinatorThreadId ?? null) : null,
    );
  }, [data, failure, isPending, environmentId, onResolved]);
  return null;
}

function InitialCoordinatorEntry() {
  const { environments, isReady } = useEnvironments();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const resolved = useRef(new Set<string>());
  const [consumed, setConsumed] = useState(
    () => coordinatorStartupConsumed || !navigation.isFocused(),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for navigation blur to cancel the one-time startup selection
  useEffect(() => {
    if (!navigation.isFocused()) coordinatorStartupConsumed = true;
    return navigation.addListener("blur", () => {
      coordinatorStartupConsumed = true;
      setConsumed(true);
    });
  }, [navigation]);
  const onResolved = (environmentId: EnvironmentId, threadId: string | null) => {
    if (coordinatorStartupConsumed || !navigation.isFocused()) return;
    resolved.current.add(String(environmentId));
    if (threadId) {
      coordinatorStartupConsumed = true;
      setConsumed(true);
      selectDetail({ name: "Thread", params: { environmentId: String(environmentId), threadId } });
    } else if (
      environments.every((environment) => resolved.current.has(String(environment.environmentId)))
    ) {
      coordinatorStartupConsumed = true;
      setConsumed(true);
    }
  };
  if (!isReady || consumed || coordinatorStartupConsumed) return null;
  return (
    <>
      {environments.map((environment) => (
        <InitialCoordinatorCandidate
          key={environment.environmentId}
          environmentId={environment.environmentId}
          onResolved={onResolved}
        />
      ))}
    </>
  );
}

export function HomeRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const nativePrimaryColumn = use(NativePrimaryColumnContext);
  const { layout, setPrimarySidebarSearchQuery, startNewTask } = useAdaptiveWorkspaceLayout();
  const { primarySidebarSearchQuery } = useWorkspacePaneState();
  const selectDetail = useSelectWorkspaceDetail();
  const projects = useProjects();
  // Stop rebuilding the streaming thread list while Thread covers Home.
  const visible = useHomeRouteVisible();
  // Split views keep the thread open beside the list, so nothing marks the end of reading it.
  const listAlone = visible && !layout.usesSplitView;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the store for its rating sheet when a finished thread closes, and drops the ask if the list is covered first
  useEffect(() => (listAlone ? reviewPrompt.threadListShown() : undefined), [listAlone]);
  const threadsTab = useWorkspaceTabsSelector((state) => state.tabs.threads);
  const [localSearchQuery, setLocalSearchQuery] = useState("");
  const [androidSearchActive, setAndroidSearchActive] = useState(false);
  const searchQuery =
    Platform.OS === "android" ? primarySidebarSearchQuery : (threadsTab?.query ?? localSearchQuery);
  const searchActive =
    Platform.OS === "android" ? androidSearchActive : threadsTab?.searchMode === "active";
  // From the query, not its setters, which the native search bar and recents bypass. Results
  // read live rows, so the held list is off screen and catches up meanwhile.
  const searching = searchQuery.trim().length > 0;
  useThreadListOnScreen(
    visible && !searching && (!layout.usesSplitView || Boolean(nativePrimaryColumn)),
  );
  const threads = useLaunchingThreads(
    useAtomValueWhileVisible(
      searching ? searchThreadShellsAtom : steadyNavigationThreadShellsAtom,
      visible,
    ),
  );
  const { environments: workspaceEnvironments, state: catalogState } = useWorkspaceState();
  const navigation = useNavigation();
  const selectTab = useSelectWorkspaceTab();
  const workspace = useWorkspaceTabControls();
  const [selection, setSelection] = useState<ThreadSelectionState>(IDLE_THREAD_SELECTION);
  const [hasSelectableThreads, setHasSelectableThreads] = useState(false);
  const setSearchQuery = (query: string) => {
    if (Platform.OS === "android") setPrimarySidebarSearchQuery(query);
    else if (workspace) workspace.dispatch({ type: "query", query, tab: "threads" });
    else setLocalSearchQuery(query);
  };
  const rememberQuery = useRememberThreadSearch();
  // Split layouts keep the query; only the stacked layout opens the thread over the list.
  // Android's search field keeps its own open state, which a cleared query would leave open.
  const clearsSearchOnOpen = Platform.OS !== "android" && !layout.usesSplitView;
  const selectThreadRoute = (params: ReactNavigation.RootParamList["Thread"]) => {
    rememberQuery(searchQuery);
    if (searchQuery !== "" && clearsSearchOnOpen && workspace)
      runWhenHomeCovered(() => workspace.cancelSearch("threads"));
    selectDetail({ name: "Thread", params });
  };
  const handleSelectThread = (thread: EnvironmentThreadShell) =>
    selectThreadRoute({ environmentId: String(thread.environmentId), threadId: String(thread.id) });
  const handleNewThreadOnBranch = (thread: EnvironmentThreadShell) => {
    selectThreadRoute({
      draft: {
        requestId: uuidv4(),
        environmentId: String(thread.environmentId),
        projectId: String(thread.projectId),
        branch: thread.branch,
        worktreePath: thread.worktreePath,
      },
    });
  };

  const threadListActions = useThreadListActions();
  const {
    archiveThread,
    confirmDeleteThread,
    settleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    setThreadAutoSettle,
    moveThread,
    renameThread,
    regenerateThreadTitle,
    unsettleThread,
  } = threadListActions;
  const pendingTasks = usePendingNewTasks();
  const { openPendingTask, confirmDeletePendingTask } =
    usePendingTaskListActions(selectThreadRoute);
  const machines = useAtomValue(
    threadListEnvironmentsAtom,
    (state) => state.machineByEnvironmentId,
  );
  const environments = homeListFilterEnvironments(workspaceEnvironments, machines);
  const availableEnvironmentIds = useMemo(
    () => new Set(environments.map((environment) => environment.environmentId)),
    [environments],
  );
  const {
    options: listOptions,
    setSelectedEnvironmentId,
    setSelectedProjectKey,
  } = useHomeListOptions(availableEnvironmentIds);
  const selectedEnvironmentId = listOptions.selectedEnvironmentId;
  const filterScopes = useMemo(
    () =>
      buildHomeProjectScopes(
        {
          projects,
          environmentId: selectedEnvironmentId,
          projectGroupingMode: listOptions.projectGroupingMode,
          acrossMachines: true,
        },
        m,
      ),
    [listOptions.projectGroupingMode, projects, selectedEnvironmentId, m],
  );
  const projectFilterOptions = useMemo(
    () =>
      pickableProjectGroups(
        sortHomeProjectScopes({
          scopes: filterScopes,
          threads,
          pendingTasks: [],
          projectSortOrder: "updated_at",
        }),
      ).map((scope) => ({
        key: scope.key,
        label: scope.title,
      })),
    [filterScopes, threads],
  );
  const selectedProjectScope = resolveHomeProjectFilterScope(filterScopes, projects, listOptions);
  const selectedProjectKey = selectedProjectScope?.key ?? null;
  const selectionResetKey = `${selectedEnvironmentId ?? "all"}:${selectedProjectKey ?? "all"}:${searchQuery.trim()}`;
  const [lastSelectionResetKey, setLastSelectionResetKey] = useState(selectionResetKey);
  const resetSelection = lastSelectionResetKey !== selectionResetKey;
  if (resetSelection) {
    setLastSelectionResetKey(selectionResetKey);
  }
  const effectiveSelection =
    (resetSelection || !visible) && selection.active ? exitThreadSelection() : selection;
  if (effectiveSelection !== selection) {
    setSelection(effectiveSelection);
  }

  if (layout.usesSplitView && !nativePrimaryColumn) {
    return (
      <>
        <InitialCoordinatorEntry />
        <WorkspaceListEmptyDetail
          hasConnections={catalogState.hasConnections}
          onAddConnection={() => openSettings(navigation, "SettingsEnvironmentNew")}
          onStartNewTask={startNewTask}
        />
      </>
    );
  }

  return (
    <>
      <InitialCoordinatorEntry />
      <WorkspaceListHeader
        accessibilityLabel={gt`T3 Code, Threads`}
        onOpenEnvironments={() => openSettings(navigation, "SettingsEnvironments")}
        search={{
          value: searchQuery,
          onChangeText: setSearchQuery,
          onActiveChange: setAndroidSearchActive,
          placeholder: gt({ context: "search field placeholder" })`Search`,
          accessibilityLabel: gt`Search threads`,
        }}
        filter={{
          customized: selectedEnvironmentId !== null || selectedProjectKey !== null,
          items: buildHomeListFilterMenuItems(
            {
              environments,
              projects: projectFilterOptions,
              selectedEnvironmentId,
              selectedProjectKey,
              onEnvironmentChange: setSelectedEnvironmentId,
              onProjectChange: setSelectedProjectKey,
              ...(hasSelectableThreads && !effectiveSelection.active
                ? { onSelectThreads: () => setSelection(enterThreadSelection()) }
                : {}),
            },
            m,
          ),
        }}
      />

      <ThreadFilterDrawer
        environments={environments}
        projects={projectFilterOptions}
        selectedEnvironmentId={selectedEnvironmentId}
        selectedProjectKey={selectedProjectKey}
        onEnvironmentChange={setSelectedEnvironmentId}
        onProjectChange={setSelectedProjectKey}
        enabled={visible && !effectiveSelection.active}
      >
        <HomeScreen
          bulkActions={threadListActions}
          catalogState={catalogState}
          environments={environments}
          onAddConnection={() => openSettings(navigation, "SettingsEnvironmentNew")}
          onArchiveThread={archiveThread}
          onDeleteThread={confirmDeleteThread}
          onSettleThread={settleThread}
          onSnoozeThread={snoozeThread}
          onUnsnoozeThread={unsnoozeThread}
          onUnsettleThread={unsettleThread}
          onPinThread={pinThread}
          onUnpinThread={unpinThread}
          onSetThreadAutoSettle={setThreadAutoSettle}
          onMoveThread={moveThread}
          onRenameThread={renameThread}
          onRegenerateThreadTitle={regenerateThreadTitle}
          onEnvironmentChange={setSelectedEnvironmentId}
          onProjectChange={setSelectedProjectKey}
          onOpenSettings={() => selectTab("settings")}
          onOpenThread={selectThreadRoute}
          onSearchQueryChange={setSearchQuery}
          onSelectThread={handleSelectThread}
          onSelectPendingTask={openPendingTask}
          onDeletePendingTask={confirmDeletePendingTask}
          onNewThreadOnBranch={handleNewThreadOnBranch}
          onNewThreadInProject={(folderProject, group) => {
            if (group) {
              openNewThreadInGroup(folderProject, group, (draft) => selectThreadRoute({ draft }));
              return;
            }
            const project = readNewThreadProject(folderProject);
            selectThreadRoute({
              draft: {
                requestId: uuidv4(),
                environmentId: String(project.environmentId),
                projectId: String(project.id),
                title: project.title,
              },
            });
          }}
          onSelectionChange={setSelection}
          onHasSelectableThreadsChange={setHasSelectableThreads}
          onStartNewTask={startNewTask}
          pendingTasks={pendingTasks}
          projectGroupingMode={listOptions.projectGroupingMode}
          projects={projects}
          projectSortOrder={listOptions.projectSortOrder}
          searchActive={searchActive}
          searchQuery={searchQuery}
          selectedEnvironmentId={selectedEnvironmentId}
          selectedProjectScope={selectedProjectScope}
          projectFilterOptions={projectFilterOptions}
          selection={effectiveSelection}
          threads={threads}
          visible={visible}
        />
      </ThreadFilterDrawer>
    </>
  );
}
