import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2RunAttempt,
  withMessageSenderNote,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderAdapterSessionRuntime } from "@t3tools/provider-core/server/ProviderAdapter";
import {
  collectComposerContextReferences,
  projectComposerContextForProvider,
  splitPersonalizationReferences,
} from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";

import { isSlashCommandMessage } from "./ContextHandoffDelivery.ts";
import { withMessageReferences } from "./NotificationMailbox.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { isProviderCommand } from "./runOutput.ts";

type PromptPart = Pick<OrchestrationV2ConversationMessage, "text" | "context"> &
  Parameters<typeof withMessageSenderNote>[0];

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
        const text = withMessageSenderNote(
          part,
          projectComposerContextForProvider({
            text: same ? splitPersonalizationReferences(part.text).text : part.text,
            records: part.context?.records ?? [],
          }),
        );
        return part.createdBy === "user" && parts[index - 1]?.createdBy === "agent"
          ? `User message:\n${text}`
          : text;
      })
      .join("\n\n");
  const promptText = render(repeat);
  return { promptText, freshPromptText: repeat ? render(false) : promptText };
});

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
