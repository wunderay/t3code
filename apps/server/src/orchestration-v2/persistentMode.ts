import {
  CommandId,
  type MessageId,
  type ProviderTurnId,
  type RunId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2PersistentMode,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  PERSISTENT_MODE_HOURS,
} from "@t3tools/contracts/orchestrationV2";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { OutputRejection } from "./runOutput.ts";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";

const CheckpointText = TrimmedNonEmptyString.check(Schema.isMaxLength(600));
const PersistentReport = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("continue"),
    progress: CheckpointText,
    next: CheckpointText,
  }),
  Schema.Struct({
    status: Schema.Literal("wait"),
    progress: CheckpointText,
    next: CheckpointText,
    seconds: Schema.Int.check(Schema.isBetween({ minimum: 15, maximum: 86400 })),
    resultReady: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ status: Schema.Literals(["blocked", "done"]), progress: CheckpointText }),
]);

const decodePersistentReport = Schema.decodeUnknownOption(Schema.fromJsonString(PersistentReport));
const isReport = Schema.is(PersistentReport);

export function checkPersistentReport(json: string): Result.Result<Schema.Json, OutputRejection> {
  const report = decodePersistentReport(json);
  return Option.isSome(report)
    ? Result.succeed(report.value)
    : Result.fail({
        problem:
          "Report status (continue, wait, blocked or done) and progress. For continue or wait include next, and for wait include seconds (15–86400). Use up to 600 characters per field.",
      });
}

export const persistentReady = { status: "ready", turns: 0 } as const;

export function persistentDeadline(now: DateTime.Utc) {
  return DateTime.formatIso(DateTime.add(now, { hours: PERSISTENT_MODE_HOURS }));
}

export function persistentDeadlineReached(mode: OrchestrationV2PersistentMode, now: DateTime.Utc) {
  return (
    mode.deadlineAt !== undefined &&
    DateTime.isGreaterThanOrEqualTo(now, DateTime.makeUnsafe(mode.deadlineAt))
  );
}

// A request can span many runs. The original deadline survives steering and server restarts.
export function persistentDeadlineEffects(
  thread: OrchestrationV2AppThread,
  mode: OrchestrationV2AppThread["persistentMode"],
): readonly PendingOrchestrationEffectV2[] {
  if (
    !mode?.deadlineAt ||
    !mode.runId ||
    !mode.requestId ||
    (mode.deadlineAt === thread.persistentMode?.deadlineAt &&
      mode.requestId === thread.persistentMode.requestId)
  )
    return [];
  const key = `persistent.deadline:${thread.id}:${mode.requestId}:${mode.deadlineAt}`;
  return [
    {
      id: `effect:${key}`,
      commandId: CommandId.make(`command:${key}`),
      threadId: thread.id,
      availableAt: DateTime.makeUnsafe(mode.deadlineAt),
      request: { type: "persistent.advance", runId: mode.runId, trigger: "deadline" },
    },
  ];
}

export function isPersistentTurn(
  mode: OrchestrationV2AppThread["persistentMode"],
  runId: RunId,
): mode is OrchestrationV2PersistentMode & {
  readonly runId: RunId;
  readonly status: "working" | "verifying";
} {
  return mode?.runId === runId && (mode.status === "working" || mode.status === "verifying");
}

export function pausePersistentMode(
  mode: OrchestrationV2PersistentMode,
  reason?: OrchestrationV2PersistentMode["pauseReason"],
): OrchestrationV2PersistentMode {
  const { wakeAt: _, ...rest } = mode;
  return { ...rest, status: "paused", pauseReason: reason };
}

export function persistentModeForRun(
  thread: OrchestrationV2AppThread,
  runId: RunId,
  messageId: MessageId,
  message: Pick<
    OrchestrationV2ConversationMessage,
    "createdBy" | "creationSource" | "scheduledTaskId" | "text" | "attachments" | "context"
  >,
  options: {
    readonly now: DateTime.Utc;
    readonly providerControlled: boolean;
    readonly firstRun?: boolean;
    readonly freshContext?: boolean;
    readonly step?: OrchestrationV2PersistentMode | undefined;
    readonly recoveryOf?: RunId | undefined;
  },
): OrchestrationV2AppThread["persistentMode"] {
  const mode = thread.persistentMode;
  if (!mode) return mode;
  const { providerControlled, step, recoveryOf, now } = options;
  if (step) return { ...step, runId };
  if (
    recoveryOf &&
    mode.runId === recoveryOf &&
    !providerControlled &&
    mode.status !== "complete"
  ) {
    if (persistentDeadlineReached(mode, now)) return pausePersistentMode(mode, "limit");
    return {
      ...mode,
      runId,
      status: mode.status === "verifying" ? "verifying" : "working",
      wakeAt: undefined,
      pauseReason: undefined,
    };
  }
  const userRequest =
    message.createdBy === "user" &&
    (message.creationSource === "web" || message.creationSource === "mobile");
  const launched =
    options.firstRun &&
    mode.status === "ready" &&
    thread.creationSource === "mcp" &&
    message.creationSource === "mcp";
  if (
    (!userRequest && !launched) ||
    message.scheduledTaskId !== undefined ||
    message.context?.guest !== undefined ||
    thread.interactionMode === "plan" ||
    thread.workflowRun !== undefined ||
    thread.lineage.relationshipToParent === "subagent" ||
    providerControlled ||
    isSlashCommand(message)
  ) {
    return mode.status === "ready" ? mode : persistentReady;
  }
  if (
    !options.freshContext &&
    mode.requestId &&
    (mode.status === "waiting" ||
      mode.status === "blocked" ||
      mode.status === "working" ||
      mode.status === "verifying")
  ) {
    return {
      status: "working",
      turns: mode.turns + 1,
      deadlineAt:
        mode.deadlineAt && !persistentDeadlineReached(mode, now)
          ? mode.deadlineAt
          : persistentDeadline(now),
      runId,
      requestId: mode.requestId,
      guidanceId: messageId,
      progress: mode.progress,
      next: mode.next,
    };
  }
  return {
    status: "working",
    turns: 1,
    runId,
    requestId: messageId,
    deadlineAt: persistentDeadline(now),
  };
}

const excerpt = (text: string) =>
  JSON.stringify(text.slice(0, splitsSurrogatePair(text, 2000) ? 1999 : 2000));

export function persistentInstructions(
  mode: OrchestrationV2PersistentMode,
  supportsTools: boolean,
  request?: string,
  guidance?: string,
) {
  return [
    "[T3 Code · Persistent mode for this turn]",
    "Own the user's request through completion. Track outstanding work across turns, including earlier requests unless the user changes direction. Take the best available next step, try alternatives when blocked, and verify the result. New user guidance takes precedence. Respect scope, permissions and stop conditions. Never invent extra work.",
    "Share progress and useful results promptly. If the result is ready but monitoring remains, deliver it now and keep monitoring. Finish independent work before waiting for an external change. Use T3's timed check for these waits. T3 will wake you.",
    mode.status === "verifying"
      ? "Verification pass: re-read the request and later guidance. Challenge the previous result, check evidence against each requirement and fix real gaps. Do not repeat side effects. Finish only when further work would add no meaningful value."
      : "Before stopping, ask what you would do if the user said ‘keep going’. Do it now if it would materially improve the outcome.",
    request ? `Original request (excerpt): ${excerpt(request)}` : "",
    guidance ? `Later user guidance (excerpt): ${excerpt(guidance)}` : "",
    mode.progress ? `Previous progress: ${JSON.stringify(mode.progress)}` : "",
    mode.next ? `Next check: ${JSON.stringify(mode.next)}` : "",
    `Turn ${mode.turns}. Finish as soon as the request is satisfied and verified. The ${PERSISTENT_MODE_HOURS}-hour limit is a ceiling. Respect any earlier deadline the user gives.`,
    mode.deadlineAt
      ? `Stop by ${mode.deadlineAt}. Time spent waiting counts toward the limit.`
      : "",
    "Reply to the user and report once at the end. Keep each field under 600 characters. Wait 15–86400 seconds between checks.",
    ...(supportsTools
      ? [
          "Call t3_submit_output with json set to one of these as JSON text.",
          '{"status":"continue","progress":"what changed","next":"concrete remaining work"}',
          '{"status":"wait","progress":"what changed","next":"what to check","seconds":300,"resultReady":false} (set resultReady true if delivered)',
          '{"status":"blocked","progress":"what you need from the user or why no safe step remains"}',
          '{"status":"done","progress":"evidence that the request is satisfied"}',
          "If the tool is unavailable, finish with one of these plain lines instead.",
        ]
      : ["Finish with one of these exact plain lines, replacing placeholders."]),
    "Up next: <remaining action>",
    "Recheck in <seconds>s: <what to check>",
    "Result ready. Recheck in <seconds>s: <remaining check after delivery>",
    "Blocked: <what you need from the user or why no safe step remains>",
    "Verified: <evidence the request is satisfied>",
    "[End of T3 Code instructions]",
  ]
    .filter(Boolean)
    .join("\n");
}

// A quoted example or an earlier progress note must not schedule a wake.
function finalLineReport(text: string) {
  const trimmed = text.trimEnd();
  const last = trimmed.slice(trimmed.lastIndexOf("\n") + 1);
  const match =
    /^(Up next|(?:Result ready\. )?Recheck in (\d{1,5})s|Blocked|Verified): (\S.{0,599})$/u.exec(
      last,
    );
  if (!match) return;
  const detail = match[3]!.trim();
  if (match[1] === "Blocked") return { status: "blocked", progress: detail } as const;
  if (match[1] === "Verified") return { status: "done", progress: detail } as const;
  const summary = trimmed.slice(0, -last.length).trim();
  const progress =
    summary.slice(splitsSurrogatePair(summary, summary.length - 600) ? -599 : -600).trim() ||
    detail;
  if (match[2] === undefined) return { status: "continue", progress, next: detail } as const;
  const seconds = Number(match[2]);
  if (seconds >= 15 && seconds <= 86400)
    return {
      status: "wait",
      seconds,
      progress,
      next: detail,
      resultReady: last.startsWith("Result ready."),
    } as const;
}

export function persistentStepAfterTurn(
  mode: OrchestrationV2PersistentMode,
  run: OrchestrationV2Run,
  providerTurnId: ProviderTurnId | undefined,
  items: readonly OrchestrationV2TurnItem[],
  now: DateTime.Utc,
) {
  const steer = items.findLast(
    (item) =>
      item.type === "user_message" &&
      item.createdBy === "user" &&
      (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer") &&
      item.status === "completed",
  );
  const answer = items.findLast(
    (item) =>
      item.type === "assistant_message" &&
      item.providerTurnId === providerTurnId &&
      item.providerThreadId === run.providerThreadId &&
      item.parentItemId === null &&
      item.status === "completed" &&
      !item.streaming &&
      item.delivery !== "async" &&
      (item.phase === undefined || item.phase === "final_answer"),
  );
  // A steer can arrive after the model reported success, even during verification.
  const current = (at: DateTime.Utc) => !steer || DateTime.isGreaterThan(at, steer.updatedAt);
  return nextPersistentStep(
    steer?.type === "user_message"
      ? { ...mode, guidanceId: steer.messageId, status: "working", resultReady: undefined }
      : mode,
    run.output && current(DateTime.makeUnsafe(run.output.submittedAt))
      ? run.output.value
      : undefined,
    answer?.type === "assistant_message" && current(answer.updatedAt) ? answer.text : "",
    now,
  );
}

export function nextPersistentStep(
  mode: OrchestrationV2PersistentMode,
  output: unknown,
  assistant: string,
  now: DateTime.Utc,
): OrchestrationV2PersistentMode {
  const report = isReport(output) ? output : finalLineReport(assistant);
  const base = {
    runId: mode.runId,
    requestId: mode.requestId,
    guidanceId: mode.guidanceId,
    deadlineAt: mode.deadlineAt,
    turns: mode.turns,
    progress: report?.progress ?? mode.progress,
  };
  if (report?.status === "blocked") return { ...base, status: "blocked" };
  if (mode.status === "verifying") {
    if (report?.status === "done") return { ...base, status: "complete" };
    if (!report) return { ...base, status: "paused", pauseReason: "unconfirmed" };
  }
  if (persistentDeadlineReached(mode, now))
    return {
      ...base,
      status: "paused",
      pauseReason: "limit",
      next: report && "next" in report ? report.next : mode.next,
    };
  if (report?.status === "wait") {
    const wake = DateTime.add(now, { seconds: report.seconds });
    return {
      ...base,
      status: "waiting",
      next: report.next,
      // The deadline effect pauses the request when the next check would be too late.
      wakeAt: persistentDeadlineReached(mode, wake) ? undefined : DateTime.formatIso(wake),
      ...(report.resultReady || mode.resultReady ? { resultReady: true } : {}),
    };
  }
  if (report?.status === "continue") {
    if (report.progress === mode.progress && report.next === mode.next)
      return { ...base, status: "paused", pauseReason: "stalled", next: report.next };
    return { ...base, status: "working", turns: mode.turns + 1, next: report.next };
  }
  return { ...base, status: "verifying", turns: mode.turns + 1 };
}
