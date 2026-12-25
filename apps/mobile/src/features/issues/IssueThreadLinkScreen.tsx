import { LegendList } from "@legendapp/list/react-native";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { Platform } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { EmptyState } from "../../components/ui/EmptyState";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { ListSection } from "../../components/ui/ListSection";
import { SkeletonRows } from "../../components/ui/Loading";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { issueEnvironment } from "../../state/issues";
import { useThreadSearch } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { PullRequestSearchSheet } from "../pull-requests/PullRequestSearchSheet";
import { issueTarget, type IssueParams } from "./issueParams";
import { issueCommandError } from "./issuePresentation";
import { issueLinkCandidates } from "./issueThreadLinks.logic";

/** Search over the environment's active threads, to link one to the issue, like web's picker. */
export function IssueThreadLinkScreen({ route }: StaticScreenProps<IssueParams>) {
  const gt = useGT();
  const navigation = useNavigation();
  const target = issueTarget(route.params);
  const { environmentId, input } = target;
  const { data: detail, error: detailError } = useEnvironmentQuery(issueEnvironment.detail(target));
  const shells = useVisibleThreadShells();
  const projects = useProjects();
  const link = useAtomCommand(threadEnvironment.linkIssue, { reportFailure: false });
  const [query, setQuery] = useState("");
  const [linking, setLinking] = useState<ThreadId | null>(null);
  // Mounts older settled threads matching the query, which shells may leave out.
  useThreadSearch([environmentId], query, { titlesOnly: true });
  const projectNames = new Map(
    projects.map((project) => [
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      project.title,
    ]),
  );
  const key = detail
    ? { tracker: input.tracker, host: detail.host, scope: input.scope, key: input.key }
    : null;
  const candidates =
    key === null
      ? []
      : issueLinkCandidates(shells, environmentId, key, query, (thread) =>
          projectNames.get(
            scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId)),
          ),
        );

  const linkTo = async (threadId: ThreadId) => {
    if (linking !== null || detail == null || key === null) return;
    setLinking(threadId);
    const result = await link({
      environmentId,
      input: {
        threadId,
        ...key,
        projectId: input.projectId,
        url: detail.url,
        displayKey: detail.displayKey,
        title: detail.title,
        source: "manual",
      },
    });
    setLinking(null);
    const failure = issueCommandError(result);
    if (failure !== null) {
      Dialog.alert(gt`Could not link the issue`, failure);
      return;
    }
    appAtomRegistry.refresh(issueEnvironment.linkedThreads({ environmentId, input: key }));
    navigation.goBack();
  };

  return (
    <PullRequestSearchSheet
      title={gt`Link to thread`}
      placeholder={gt`Search threads or projects`}
      closeAccessibilityLabel={gt`Close thread picker`}
      clearAccessibilityLabel={gt`Clear search`}
      query={query}
      onQueryChange={setQuery}
    >
      {({ paddingBottom }) => (
        <LegendList
          renderScrollComponent={NativeScrollView}
          data={candidates}
          keyExtractor={(thread) => thread.id}
          extraData={linking}
          estimatedItemSize={64}
          recycleItems
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
          keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 16, paddingBottom }}
          renderItem={({ item, index }) => {
            const project = projectNames.get(
              scopedProjectKey(scopeProjectRef(item.environmentId, item.projectId)),
            );
            return (
              <SelectionRow
                title={item.title || gt`Untitled thread`}
                {...(project ? { subtitle: project } : {})}
                selected={false}
                disabled={linking !== null}
                leading={linking === item.id ? <AppActivityIndicator size="small" /> : undefined}
                isFirst={index === 0}
                isLast={index === candidates.length - 1}
                onPress={() => void linkTo(item.id)}
              />
            );
          }}
          ListEmptyComponent={
            detail === null && detailError === null ? (
              <ListSection>
                <SkeletonRows label={gt`Loading threads…`} detail />
              </ListSection>
            ) : (
              <EmptyState
                title={
                  query.trim().length > 0 ? gt`No matching threads` : gt`No active threads to link`
                }
                detail={
                  query.trim().length > 0
                    ? gt`Try another title or project.`
                    : gt`Only this environment's unarchived threads can be linked.`
                }
                variant="plain"
              />
            )
          }
        />
      )}
    </PullRequestSearchSheet>
  );
}
