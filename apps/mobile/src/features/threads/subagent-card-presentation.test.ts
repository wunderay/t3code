import {
  buildThreadFeed,
  deriveThreadFeedPresentation,
} from "@t3tools/client-runtime/work-log/thread-feed";
import { MessageId, NodeId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";
import {
  SUBAGENT_CARDS_ON_MOBILE,
  subagentCardElapsed,
  subagentCardHeader,
} from "./subagent-card-presentation";

describe("subagent card", () => {
  const start = DateTime.makeUnsafe("2026-09-21T12:00:00Z");
  const end = DateTime.makeUnsafe("2026-09-21T12:01:00Z");
  const later = DateTime.makeUnsafe("2026-09-21T12:02:00Z");
  const done = { status: "completed" as const, startedAt: start, completedAt: end };

  it("counts live work but never uses a settled agent's age as its duration", () => {
    const unfinished = { ...done, completedAt: null };
    expect(
      subagentCardElapsed([unfinished], DateTime.toEpochMillis(later), undefined, "en"),
    ).toBeNull();
    expect(
      subagentCardElapsed(
        [{ ...unfinished, status: "running" }],
        DateTime.toEpochMillis(later),
        undefined,
        "en",
      ),
    ).toBe("2m 0s");
    expect(
      subagentCardElapsed(
        [{ ...unfinished, status: "idle" }],
        DateTime.toEpochMillis(later),
        undefined,
        "en",
      ),
    ).toBeNull();
    expect(
      subagentCardElapsed(
        [{ ...done, startedAt: null }],
        DateTime.toEpochMillis(later),
        undefined,
        "en",
      ),
    ).toBeNull();
  });

  it("spans a batch from its first start to its last finish, or to now while one runs", () => {
    const second = { ...done, startedAt: end, completedAt: later };
    expect(subagentCardElapsed([second, done], 0, undefined, "en")).toBe("2m 0s");
    const running = { ...second, status: "running" as const, completedAt: null };
    const now = DateTime.toEpochMillis(later) + 60_000;
    expect(subagentCardElapsed([done, running], now, undefined, "en")).toBe("3m 0s");
  });

  const agents = (...statuses: ReadonlyArray<OrchestrationV2TurnItem["status"]>) =>
    statuses.map((status, index) => ({ id: index, status }));

  it("shows three avatars, then the rest as +N", () => {
    const one = subagentCardHeader(agents("completed"));
    expect([one.avatars.map(({ id }) => id), one.overflow]).toEqual([[0], 0]);
    const four = subagentCardHeader(agents("completed", "completed", "failed", "running"));
    expect([four.avatars.map(({ id }) => id), four.overflow]).toEqual([[0, 1, 2], 1]);
  });

  it("counts one agent and four agents in the label", () => {
    expect(subagentCardHeader(agents("completed")).label).toBe("1 subagent");
    expect(subagentCardHeader(agents("completed", "failed", "idle", "running")).label).toBe(
      "4 subagents",
    );
  });

  it("colours the status line blue while one runs, red once one failed, else plain", () => {
    const tone = (...statuses: ReadonlyArray<OrchestrationV2TurnItem["status"]>) =>
      subagentCardHeader(agents(...statuses)).summaryClassName;
    expect(tone("failed", "running")).toBe("text-adaptive-sky-600-400");
    expect(tone("completed", "failed")).toBe("text-adaptive-rose-600-400");
    expect(tone("completed", "interrupted")).toBeUndefined();
    expect(subagentCardHeader(agents("completed", "failed")).summary).toBe("1 done · 1 failed");
  });

  it("gives the mobile card every agent of an open run, with no Show more", () => {
    const threadId = ThreadId.make("thread-1");
    const runId = RunId.make("run-1");
    const at = DateTime.makeUnsafe("2026-06-20T00:00:01.000Z");
    const item = (id: string, ordinal: number) => ({
      id: TurnItemId.make(id),
      threadId,
      runId,
      nodeId: null,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal,
      status: "completed" as const,
      title: null,
      startedAt: at,
      completedAt: at,
      updatedAt: at,
    });
    const items: OrchestrationV2TurnItem[] = [
      {
        ...item("user", 0),
        type: "user_message",
        messageId: MessageId.make("user"),
        createdBy: "user",
        creationSource: "mobile",
        inputIntent: "turn_start",
        text: "Check",
        attachments: [],
      },
      ...["a", "b", "c", "d"].map((id, index): OrchestrationV2TurnItem => ({
        ...item(id, index + 1),
        type: "subagent",
        subagentId: NodeId.make(id),
        origin: "app_owned",
        driver: ProviderDriverKind.make("codex"),
        providerInstanceId: ProviderInstanceId.make("codex"),
        childThreadId: threadId,
        prompt: id,
        result: null,
      })),
      {
        ...item("answer", 5),
        type: "assistant_message",
        messageId: MessageId.make("answer"),
        text: "Done",
        streaming: false,
      },
    ];
    const feed = buildThreadFeed(
      items.map((entry, position) => ({
        position,
        visibility: "local",
        sourceThreadId: threadId,
        sourceItemId: entry.id,
        item: entry,
      })),
    );
    const latestRun = {
      runId,
      status: "completed" as const,
      startedAt: "2026-06-20T00:00:00.000Z",
      completedAt: "2026-06-20T00:00:02.000Z",
    };
    const groups = deriveThreadFeedPresentation(
      feed,
      latestRun,
      new Set([runId]),
      new Set(),
      null,
      false,
      undefined,
      {
        hasSubagents: true,
        subagentCards: SUBAGENT_CARDS_ON_MOBILE,
        toolCallVisibility: "showAll",
        revealedMessageId: null,
      },
    ).flatMap((entry) =>
      entry.type === "activity-group"
        ? [{ ids: entry.activities.map((a) => a.projectedItem.item.id), toggle: entry.agentToggle }]
        : [],
    );
    expect(groups).toEqual([{ ids: ["a", "b", "c", "d"], toggle: undefined }]);
  });
});
