import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { Pressable, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useEnvironmentQuery } from "../../state/query";
import { threadFamilyRows, type ThreadFamilyRelationship } from "./threadFamily.logic";

const RELATIONSHIP = {
  root: {
    icon: "bubble.left",
    label: msg({ context: "the thread a family of threads began from" })`Original thread`,
  },
  fork: { icon: "arrow.triangle.branch", label: msg({ context: "noun, a forked thread" })`Fork` },
  subagent: { icon: "person.2", label: msg("Subagent") },
  sideChat: { icon: "bubble.left.and.bubble.right", label: msg("Side chat") },
} as const satisfies Record<ThreadFamilyRelationship, unknown>;

type FamilyTarget = { readonly environmentId: EnvironmentId; readonly threadId: ThreadId };

/** The thread's root, forks, subagents and side chats, as a tree that opens any of them. */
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
  const rows = threadFamilyRows(family.data?.threads ?? []);
  const open = (threadId: ThreadId) => {
    void Haptics.selectionAsync();
    // A thread replaces the leaf sheet so workspace back navigation still works.
    navigation.dispatch(
      StackActions.replace("Thread", { environmentId: target.environmentId, threadId }),
    );
  };
  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <SheetHeader title={gt`Thread family`} onClose={() => navigation.goBack()} />
      <ScreenContent>
        <ScrollView
          nestedScrollEnabled
          className="flex-1"
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="px-5 pb-6"
          contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 8 }}
        >
          {family.isPending && family.data === null ? (
            <View className="items-center pt-6">
              <AppActivityIndicator />
            </View>
          ) : family.error !== null && family.data === null ? (
            <Text className="pt-6 text-center text-sm text-foreground-muted">{family.error}</Text>
          ) : rows.length <= 1 ? (
            <Text className="pt-6 text-center text-sm text-foreground-muted">
              <T>This thread has no forks, subagents or side chats.</T>
            </Text>
          ) : (
            rows.map((row) => {
              const current = row.thread.id === target.threadId;
              const relationship = RELATIONSHIP[row.relationship];
              const title = row.thread.title || gt`Untitled thread`;
              const content = (
                <View
                  className="flex-row items-center gap-3 border-b border-border py-3.5"
                  style={{ paddingLeft: row.depth * 16 }}
                >
                  <SymbolView
                    name={relationship.icon}
                    size={15}
                    tintColorClassName="accent-foreground-muted"
                    type="monochrome"
                  />
                  <View className="min-w-0 flex-1">
                    <Text className="font-t3-medium text-sm text-foreground" numberOfLines={2}>
                      {title}
                    </Text>
                    <Text className="text-xs text-foreground-muted">
                      {current
                        ? gt`${{ relationship: m(relationship.label) }} · this thread`
                        : m(relationship.label)}
                    </Text>
                  </View>
                  {current ? null : (
                    <SymbolView
                      name="chevron.right"
                      size={12}
                      tintColorClassName="accent-icon-subtle"
                    />
                  )}
                </View>
              );
              return current ? (
                <View key={row.thread.id} accessible>
                  {content}
                </View>
              ) : (
                <Pressable
                  key={row.thread.id}
                  accessibilityRole="link"
                  accessibilityLabel={gt`Open thread ${{ title }}`}
                  onPress={() => open(row.thread.id)}
                  className="active:opacity-70"
                >
                  {content}
                </Pressable>
              );
            })
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
