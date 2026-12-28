import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isActiveSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import type { ThreadFeedEntry } from "@t3tools/client-runtime/work-log/thread-feed";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import { useMessages } from "gt-react-native";
import type { ReactNode } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { environmentThreadDetails } from "../../state/threads";
import { subagentCardElapsed, subagentCardHeader } from "./subagent-card-presentation";
import { SubagentProviderMark, useSubagentProvider } from "./SubagentRow";
import { useVisibleElapsedClock } from "./use-visible-second-clock";
import { WorkLogBlock } from "./work-log-layout";

type SubagentItem = Extract<OrchestrationV2TurnItem, { type: "subagent" }>;

function CardAvatar({ environmentId, item }: { environmentId: EnvironmentId; item: SubagentItem }) {
  return (
    <View className="h-7 w-7 items-center justify-center rounded-full border border-border bg-card">
      <SubagentProviderMark provider={useSubagentProvider(environmentId, item)} size={15} />
    </View>
  );
}

/** One card per subagent batch, a single agent included, with its rows inside (the owner's choice). */
export function ThreadSubagentCard(props: {
  readonly entry: Extract<ThreadFeedEntry, { type: "activity-group" }>;
  readonly environmentId: EnvironmentId;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly children: ReactNode;
}) {
  const messages = useMessages();
  const locale = useFormattingLocale();
  const members = props.entry.activities.flatMap(({ projectedItem }) =>
    projectedItem.item.type === "subagent" ? [projectedItem.item] : [],
  );
  const liveAgents = useAtomValue(
    environmentThreadDetails.threadOutlineAtom(
      scopeThreadRef(props.environmentId, members[0]!.threadId),
    ),
    (thread) => thread?.projection.subagents,
  );
  const agents = members.map((item) => {
    const live = liveAgents?.find((agent) => agent.id === item.subagentId);
    return {
      item,
      status: live?.status ?? item.status,
      startedAt: live?.startedAt ?? item.startedAt,
      completedAt: live?.completedAt ?? item.completedAt,
    };
  });
  const header = subagentCardHeader(agents, messages);
  const starts = agents.flatMap(({ startedAt }) =>
    startedAt ? [DateTime.toEpochMillis(startedAt)] : [],
  );
  const nowMs = useVisibleElapsedClock(
    props.environmentId,
    starts.length > 0 && agents.some(({ status }) => isActiveSubagentStatus(status))
      ? Math.min(...starts)
      : null,
  );
  const elapsed = subagentCardElapsed(agents, nowMs, messages, locale);
  return (
    <WorkLogBlock continues={props.entry.continuesWorkLog}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={header.label}
        accessibilityValue={{ text: header.summary }}
        accessibilityState={{ expanded: props.expanded }}
        onPress={props.onToggle}
        className="min-h-14 flex-row items-center gap-3 rounded-lg py-2 active:bg-subtle"
      >
        <View className="flex-row items-center">
          {header.avatars.map(({ item }, index) => (
            <View key={item.id} style={{ marginLeft: index === 0 ? 0 : -7 }}>
              <CardAvatar environmentId={props.environmentId} item={item} />
            </View>
          ))}
          {header.overflow > 0 ? (
            <View className="-ml-2 h-7 w-7 items-center justify-center rounded-full border border-border bg-card">
              <Text className="text-2xs text-foreground-muted">+{header.overflow}</Text>
            </View>
          ) : null}
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text numberOfLines={1} className="font-t3-medium text-sm text-foreground">
            {header.label}
          </Text>
          <Text
            numberOfLines={1}
            className={cn("text-2xs text-foreground-muted", header.summaryClassName)}
          >
            {header.summary}
          </Text>
        </View>
        {elapsed ? (
          <Text className="shrink-0 text-xs tabular-nums text-foreground-muted">{elapsed}</Text>
        ) : null}
        <SymbolView
          name={props.expanded ? "chevron.up" : "chevron.down"}
          size={11}
          tintColorClassName="accent-icon-subtle"
        />
      </Pressable>
      {props.expanded ? (
        <View className="mb-1 rounded-xl border border-border bg-card/30 p-1">
          {props.children}
        </View>
      ) : null}
    </WorkLogBlock>
  );
}
