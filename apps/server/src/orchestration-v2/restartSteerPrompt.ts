import {
  type ChatAttachment,
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts/chatAttachment";
import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  withMessageSenderNote,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderAdapterSessionRuntime } from "@t3tools/provider-core/server/ProviderAdapter";
import {
  collectComposerContextReferences,
  projectComposerContextForProvider,
  splitPersonalizationReferences,
} from "@t3tools/shared/composerContextReferences";
import { isSlashCommand } from "@t3tools/shared/composerTrigger";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";

import { hasClaudeSkillMention } from "../provider/Drivers/ClaudeSkillDispatch.ts";
import { isSlashCommandMessage } from "./ContextHandoffDelivery.ts";
import { withMessageReferences } from "./NotificationMailbox.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { isProviderCommand } from "./runOutput.ts";

type PromptPart = Pick<OrchestrationV2ConversationMessage, "text" | "context"> &
  Parameters<typeof withMessageSenderNote>[0];

const promptPartText = (
  part: PromptPart,
  previousCreatedBy: PromptPart["createdBy"] | undefined,
  same: boolean,
) => {
  const text = withMessageSenderNote(
    part,
    projectComposerContextForProvider({
      text: same ? splitPersonalizationReferences(part.text).text : part.text,
      records: part.context?.records ?? [],
    }),
  );
  return part.createdBy === "user" && previousCreatedBy === "agent"
    ? `User message:\n${text}`
    : text;
};

function personalization(part: PromptPart) {
  const record = part.context?.records.find((item) => item.kind === "personalization");
  if (!record || !("payload" in record)) return undefined;
  return collectComposerContextReferences(part.text).some(
    (ref) => ref.kind === record.kind && ref.contextId === record.contextId,
  )
    ? record.payload
    : undefined;
}

// Labels are translated and reference IDs change on every send.
// A replacement native session needs its own copy even if the first start tried to resume.
export const providerPrompt = Effect.fn("providerPrompt")(function* (
  store: ProjectionStore.ProjectionStoreV2Shape,
  thread: OrchestrationV2ProviderThread | undefined,
  message: OrchestrationV2ConversationMessage,
  carried: ReadonlyArray<PromptPart> = [],
) {
  const parts = [...carried, message];
  const settings = parts.map(personalization);
  const nativeId = thread?.nativeThreadRef?.nativeId;
  const previous =
    thread && nativeId && settings[0] !== undefined
      ? yield* store.getLastNativeUserMessage(message.threadId, thread.id, nativeId, message.id)
      : undefined;
  const repeat = previous !== undefined && Equal.equals(settings[0], personalization(previous));
  const render = (skipFirst: boolean) =>
    parts
      .map((part, index) => {
        const same =
          index === 0
            ? skipFirst
            : settings[index] !== undefined && Equal.equals(settings[index], settings[index - 1]);
        return promptPartText(part, parts[index - 1]?.createdBy, same);
      })
      .join("\n\n");
  const promptText = render(repeat);
  return { promptText, freshPromptText: repeat ? render(false) : promptText };
});

const canJoinPrompt = (message: OrchestrationV2ConversationMessage) =>
  message.delegatedCompletion === undefined &&
  message.notification === undefined &&
  !isSlashCommand(message) &&
  !isProviderCommand(message);

/** Adds the queued steers waiting for `run` to its first prompt, in order, while they fit. */
export const joinWaitingSteers = Effect.fn("ProviderTurnStartService.joinWaitingSteers")(
  function* (input: {
    readonly run: OrchestrationV2Run;
    readonly providerMessage: OrchestrationV2ConversationMessage;
    readonly promptText: string;
    readonly freshPromptText: string;
    readonly attachments: ReadonlyArray<ChatAttachment>;
    readonly session: ProviderAdapterSessionRuntime;
  }) {
    const { run, session } = input;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const steers: Array<{
      readonly queued: OrchestrationV2Run;
      readonly message: OrchestrationV2ConversationMessage;
    }> = [];
    let { promptText, freshPromptText, attachments } = input;
    if (!canJoinPrompt(input.providerMessage))
      return { steers, promptText, freshPromptText, attachments };
    const { thread, runs } = yield* store.getThreadRecords(run.threadId, ["runs"], {
      runStatuses: ["queued"],
    });
    const waiting = runs
      .filter((queued) => queued.steerWhenReadyRunId === run.id)
      .toSorted((a, b) => (a.queuePosition ?? a.ordinal) - (b.queuePosition ?? b.ordinal));
    if (waiting.length === 0) return { steers, promptText, freshPromptText, attachments };
    const messages = yield* store.getMessagesById(
      run.threadId,
      waiting.map((queued) => queued.userMessageId),
    );
    let previous = input.providerMessage;
    for (const queued of waiting) {
      const message = messages.get(queued.userMessageId);
      if (
        message === undefined ||
        !canJoinPrompt(message) ||
        queued.freshContext === true ||
        queued.outputSchema !== undefined ||
        queued.accountPinned !== run.accountPinned ||
        !modelSelectionsEqual(
          (message.followsThreadSelection === true ? thread : queued).modelSelection,
          run.modelSelection,
        ) ||
        // Claude expands one skill per message, so a steer naming one keeps its own turn.
        (session.driver === "claudeAgent" && hasClaudeSkillMention(message.text))
      )
        break;
      const profile = personalization(message);
      const text = promptPartText(
        withMessageReferences(message, session, false),
        previous.createdBy,
        profile !== undefined && Equal.equals(profile, personalization(previous)),
      );
      const joined = [promptText, text].filter((part) => part !== "").join("\n\n");
      const freshJoined =
        freshPromptText === promptText
          ? joined
          : [freshPromptText, text].filter((part) => part !== "").join("\n\n");
      const files = [...attachments, ...message.attachments];
      if (
        Math.max(joined.length, freshJoined.length) > PROVIDER_SEND_TURN_MAX_INPUT_CHARS ||
        getProviderAttachmentLimitError(files) !== undefined
      )
        break;
      promptText = joined;
      freshPromptText = freshJoined;
      attachments = files;
      previous = message;
      steers.push({ queued, message });
    }
    return { steers, promptText, freshPromptText, attachments };
  },
);

export const restartSteerPrompt = Effect.fn("ProviderTurnStartService.restartSteerPrompt")(
  function* (input: {
    readonly attempt: OrchestrationV2RunAttempt;
    readonly attempts: ReadonlyArray<OrchestrationV2RunAttempt>;
    readonly providerMessage: OrchestrationV2ConversationMessage;
    readonly providerThread: OrchestrationV2ProviderThread | undefined;
    readonly manualResume: boolean;
    readonly session: ProviderAdapterSessionRuntime;
  }) {
    const { attempt, providerMessage } = input;
    const store = yield* ProjectionStore.ProjectionStoreV2;
    // Read after the interrupt settles so late receipts from the previous turn are visible.
    const carriedSteers =
      attempt.reason === "steering_restart" &&
      input.session.supportsRestartSteerReceipts?.() === true &&
      !input.manualResume &&
      !isSlashCommandMessage(providerMessage) &&
      !isProviderCommand(providerMessage) &&
      input.attempts.some(
        (previous) =>
          previous.runId === attempt.runId &&
          previous.attemptOrdinal === attempt.attemptOrdinal - 1 &&
          previous.providerInstanceId === attempt.providerInstanceId &&
          previous.providerThreadId === attempt.providerThreadId,
      )
        ? (yield* store.getThreadRecords(providerMessage.threadId, ["turnItems"], {
            turnItemTypes: ["user_message"],
            turnItemStatuses: ["pending"],
            turnItemRunIds: [attempt.runId],
          })).turnItems
            .flatMap((item) =>
              item.type === "user_message" &&
              item.providerThreadId === attempt.providerThreadId &&
              item.messageId !== providerMessage.id &&
              !item.textOmitted &&
              !isSlashCommandMessage({ role: "user", text: item.text }) &&
              (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer")
                ? [withMessageReferences(item, input.session, false)]
                : [],
            )
            .toSorted((a, b) => a.ordinal - b.ordinal)
        : [];
    const prompt = yield* providerPrompt(
      store,
      input.providerThread,
      providerMessage,
      carriedSteers,
    );
    const promptAttachments = [...carriedSteers, providerMessage].flatMap(
      (part) => part.attachments,
    );
    return {
      ...prompt,
      promptAttachments,
      carriedSteerMessageIds: carriedSteers.map((steer) => steer.messageId),
    };
  },
);
