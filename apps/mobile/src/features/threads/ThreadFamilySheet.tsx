import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  DEFAULT_THREAD_FAMILY_SORT,
  THREAD_FAMILY_SORT_LABELS,
  threadFamilyRows,
  ThreadFamilySort,
  type ThreadFamilyRelationship,
} from "@t3tools/client-runtime/state/thread-family-sort";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { RelativeTime } from "../../components/RelativeTime";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { orchestrationEnvironment } from "../../state/orchestration";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";

const RELATIONSHIP = {
  root: {
    icon: "bubble.left",
    label: msg({ context: "the thread a family of threads began from" })`Original thread`,
    of: undefined,
  },
  fork: {
    icon: "arrow.triangle.branch",
    label: msg({ context: "noun, a forked thread" })`Fork`,
    of: (parent: string) => msg({ context: "noun, a forked thread" })`Fork of ${{ parent }}`,
  },
  subagent: {
    icon: "person.2",
    label: msg("Subagent"),
    of: (parent: string) => msg`Subagent of ${{ parent }}`,
  },
  sideChat: {
    icon: "bubble.left.and.bubble.right",
    label: msg("Side chat"),
    of: (parent: string) => msg`Side chat of ${{ parent }}`,
  },
} as const satisfies Record<ThreadFamilyRelationship, unknown>;

type FamilyTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/** The thread's root, forks, subagents and side chats, in the chosen order; a tap opens one. */
export function ThreadFamilySheet({ route }: StaticScreenProps<FamilyTarget>) {
  const target = route.params;
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const gt = useGT();
  const m = useMessages();
  const family = useEnvironmentQuery(
    orchestrationEnvironment.threadFamily({
      environmentId: target.environmentId,
      input: { threadId: target.threadId },
    }),
  );
  const preferences = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const sort =
    (AsyncResult.isSuccess(preferences) ? preferences.value.threadFamilySort : undefined) ??
    DEFAULT_THREAD_FAMILY_SORT;
  const rows = threadFamilyRows(family.data?.threads ?? [], sort);
  const open = (threadId: ThreadId) => {
    void Haptics.selectionAsync();
    // A thread replaces the leaf sheet so workspace back navigation still works.
    navigation.dispatch(
      StackActions.replace("Thread", { environmentId: target.environmentId, threadId }),
    );
  };
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader
        title={gt`Thread family`}
        onClose={() => navigation.goBack()}
        menus={
          rows.length > 1
            ? [
                {
                  title: gt`Sort threads`,
                  icon:
                    sort === DEFAULT_THREAD_FAMILY_SORT
                      ? "line.3.horizontal.decrease.circle"
                      : "line.3.horizontal.decrease.circle.fill",
                  items: ThreadFamilySort.literals.map((id) => ({
                    id,
                    title: m(THREAD_FAMILY_SORT_LABELS[id]),
                    selected: id === sort,
                    onPress: () => void savePreferences({ threadFamilySort: id }),
                  })),
                },
              ]
            : undefined
        }
      />
      <ScreenContent>
        <LegendList
          // A new order starts at its top.
          key={sort}
          renderScrollComponent={NativeScrollView}
          nestedScrollEnabled
          data={rows.length > 1 ? rows : []}
          keyExtractor={(row) => row.thread.id}
          estimatedItemSize={64}
          recycleItems
          contentInsetAdjustmentBehavior="automatic"
          contentContainerStyle={{
            paddingHorizontal: 20,
            paddingBottom: Math.max(insets.bottom, 16) + 8,
          }}
          ListEmptyComponent={
            family.isPending && family.data === null ? (
              <View className="items-center pt-6">
                <AppActivityIndicator />
              </View>
            ) : (
              <Text className="pt-6 text-center text-sm text-foreground-muted">
                {family.error !== null && family.data === null ? (
                  family.error
                ) : (
                  <T>This thread has no forks, subagents or side chats.</T>
                )}
              </Text>
            )
          }
          renderItem={({ item: row }) => {
            const current = row.thread.id === target.threadId;
            const { icon, label, of } = RELATIONSHIP[row.relationship];
            // The tree already shows whose it is.
            const parent = sort === "tree" ? null : row.parent;
            const relationship = m(of && parent ? of(parent.title || gt`Untitled thread`) : label);
            const content = (
              <View
                className="flex-row items-center gap-3 border-b border-border py-3.5"
                style={{ paddingLeft: row.depth * 16 }}
              >
                <SymbolView
                  name={icon}
                  size={15}
                  tintColorClassName="accent-foreground-muted"
                  type="monochrome"
                />
                <View className="min-w-0 flex-1">
                  <Text className="font-t3-medium text-sm text-foreground" numberOfLines={2}>
                    {row.thread.title || gt`Untitled thread`}
                  </Text>
                  <Text
                    className="text-xs text-foreground-muted"
                    // Keeps "this thread" at the end of a long line.
                    ellipsizeMode="middle"
                    numberOfLines={1}
                  >
                    {current ? gt`${{ relationship }} · this thread` : relationship}
                  </Text>
                </View>
                <Text className="text-xs tabular-nums text-foreground-muted">
                  <RelativeTime timestamp={row.time} />
                </Text>
                {current ? (
                  <View className="w-3" />
                ) : (
                  <SymbolView
                    name="chevron.right"
                    size={12}
                    tintColorClassName="accent-icon-subtle"
                  />
                )}
              </View>
            );
            return current ? (
              <View accessible>{content}</View>
            ) : (
              <Pressable
                accessibilityRole="link"
                onPress={() => open(row.thread.id)}
                className="active:opacity-70"
              >
                {content}
              </Pressable>
            );
          }}
        />
      </ScreenContent>
    </View>
  );
}
