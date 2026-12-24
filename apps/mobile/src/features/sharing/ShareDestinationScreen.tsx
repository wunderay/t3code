import { LegendList } from "@legendapp/list/react-native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Platform, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { SelectionRow } from "../../components/ui/SelectionRow";
import { useSearchToolbarInset } from "../../components/ui/useBarInset";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { useRemoteConnectionStatus } from "../../state/use-remote-environment-registry";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { submittedThreadParams } from "../threads/thread-route-state";
import {
  addIncomingShareToThread,
  newTaskShareDetail,
  useIncomingShare,
} from "./IncomingShareProvider";
import { shareThreadRows, type ShareThreadRow } from "./incoming-share-thread";

const OFFLINE = msg({ context: "connection status" })`Offline`;

/** Where a share goes: a new task, as before, or the composer of an existing thread. */
export function ShareDestinationScreen({
  route,
}: StaticScreenProps<{ readonly incomingShareId?: string } | undefined>) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const selectDetail = useSelectWorkspaceDetail();
  const { getShare, isLoading } = useIncomingShare();
  const shareId = route.params?.incomingShareId;
  const share = shareId ? getShare(shareId) : null;
  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const search = {
    value: query,
    onChangeText: setQuery,
    placeholder: gt`Search threads`,
  };
  const searchToolbarInset = useSearchToolbarInset(search);
  const rows = shareThreadRows(threads, {
    projects,
    environments: connectedEnvironments,
    query,
    untitledTitle: gt`Untitled thread`,
  });
  const disabled = share === null || adding;

  const goBack = () => {
    if (navigation.canGoBack()) navigation.goBack();
    else navigation.getParent()?.goBack();
  };

  async function addToThread(row: ShareThreadRow): Promise<void> {
    if (!share) return;
    setAdding(true);
    let result: Awaited<ReturnType<typeof addIncomingShareToThread>>;
    try {
      result = await addIncomingShareToThread(share.id, row.environmentId, row.threadId, m);
    } catch (error) {
      setAdding(false);
      Dialog.alert(
        gt`Could not add to thread`,
        errorDisplayMessage(error, m) ?? gt`The shared content could not be saved.`,
      );
      return;
    }
    setAdding(false);
    if (result.status === "needsConnection") {
      Dialog.alert(
        gt`Could not add to thread`,
        gt`Connect to the thread's machine to add shared files, then try again.`,
      );
      return;
    }
    if (result.status === "unavailable") {
      Dialog.alert(gt`Could not add to thread`, gt`The shared content is no longer in the inbox.`);
      return;
    }
    // An earlier attempt may already have put the share in another draft.
    const holder = threads.find(
      (thread) => scopedThreadKey(thread.environmentId, thread.id) === result.draftKey,
    );
    if (holder) {
      selectDetail({
        name: "Thread",
        params: submittedThreadParams(holder.environmentId, holder.id),
      });
    } else {
      goBack();
    }
    if (result.warnings.length > 0) {
      Dialog.alert(gt`Some shared content was skipped`, result.warnings.join("\n"));
    }
  }

  const subtitleOf = (row: ShareThreadRow) =>
    [row.projectTitle, row.environmentLabel, row.connected ? null : m(OFFLINE)]
      .filter(Boolean)
      .join(" · ");

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <AppBar title={gt`Share to`} hideBottomBorder onBack={goBack} search={search} />
      <LegendList
        renderScrollComponent={NativeScrollView}
        data={rows}
        keyExtractor={(row) => row.key}
        extraData={disabled}
        estimatedItemSize={64}
        recycleItems
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets={Platform.OS === "ios"}
        keyboardDismissMode={Platform.OS === "ios" ? "interactive" : "on-drag"}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom: searchToolbarInset
            ? searchToolbarInset + 16
            : Math.max(insets.bottom, 16) + 16,
        }}
        ListHeaderComponent={
          <View className="gap-3 pb-3">
            {!isLoading && share === null ? (
              <Text className="text-center text-sm text-foreground-muted">
                {gt`The shared content is no longer in the inbox.`}
              </Text>
            ) : null}
            <SelectionRow
              icon="square.and.pencil"
              title={gt`New task`}
              subtitle={gt`Choose a project for what you shared`}
              selected={false}
              disabled={disabled}
              isFirst
              isLast
              onPress={() => {
                if (share) selectDetail(newTaskShareDetail(share.id));
              }}
            />
            {rows.length > 0 ? (
              <Text className="px-4 pt-2 text-xs font-t3-bold uppercase text-foreground-muted">
                {gt`Threads`}
              </Text>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          query.trim() ? (
            <Text className="p-5 text-center text-sm text-foreground-muted">
              <T>No matching threads</T>
            </Text>
          ) : null
        }
        renderItem={({ item, index }) => (
          <SelectionRow
            title={item.title}
            subtitle={subtitleOf(item) || undefined}
            selected={false}
            disabled={disabled}
            isFirst={index === 0}
            isLast={index === rows.length - 1}
            onPress={() => void addToThread(item)}
          />
        )}
      />
    </View>
  );
}
