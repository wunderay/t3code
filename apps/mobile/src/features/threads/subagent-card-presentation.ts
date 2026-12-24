import {
  subagentGroupSummary,
  summarizeSubagentStatuses,
} from "@t3tools/client-runtime/state/subagent-display";
import { isActiveSubagentStatus } from "@t3tools/client-runtime/state/subagentRuntime";
import type { OrchestrationV2Subagent, OrchestrationV2TurnItemStatus } from "@t3tools/contracts";
import { formatDuration, formatLiveDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";
import { msg, part, plural } from "gt-react-native";

import { mSource } from "gt-react-native";
import type { MessageResolver } from "../../i18n/messages";

export function subagentCardElapsed(
  agents: ReadonlyArray<Pick<OrchestrationV2Subagent, "status" | "startedAt" | "completedAt">>,
  nowMs: number,
  resolve: MessageResolver = mSource,
  locale: string | undefined,
): string | null {
  const starts = agents.flatMap((agent) =>
    agent.startedAt ? [DateTime.toEpochMillis(agent.startedAt)] : [],
  );
  if (starts.length === 0) return null;
  const live = agents.some((agent) => isActiveSubagentStatus(agent.status));
  if (!live && agents.some((agent) => agent.completedAt === null)) return null;
  const ends = agents.flatMap((agent) =>
    agent.completedAt ? [DateTime.toEpochMillis(agent.completedAt)] : [],
  );
  const duration = (live ? nowMs : Math.max(...ends)) - Math.min(...starts);
  if (live) return formatLiveDuration(duration, resolve, locale);
  return duration > 0 ? formatDuration(duration, resolve) : null;
}

/** Mobile's feed shows each subagent batch as one card (the owner's choice). */
export const SUBAGENT_CARDS_ON_MOBILE = true;

const CARD_AVATARS = 3;

/** The card's header: which avatars show, the +N beyond them, its label and status line. */
export function subagentCardHeader<T extends { status: OrchestrationV2TurnItemStatus }>(
  agents: ReadonlyArray<T>,
  resolve: MessageResolver = mSource,
) {
  const count = agents.length;
  const group = subagentGroupSummary(agents, resolve);
  return {
    avatars: agents.slice(0, CARD_AVATARS),
    overflow: Math.max(count - CARD_AVATARS, 0),
    label: resolve(
      msg`${plural({ count }, { one: part`${{ count }} subagent`, other: part`${{ count }} subagents` })}`,
    ),
    summary: summarizeSubagentStatuses(
      agents.map(({ status }) => status),
      resolve,
    ),
    summaryClassName: group.active
      ? "text-adaptive-sky-600-400"
      : group.failed
        ? "text-adaptive-rose-600-400"
        : undefined,
  };
}
