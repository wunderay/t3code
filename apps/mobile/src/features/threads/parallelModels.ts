import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { sandboxDefaults } from "@t3tools/shared/serverSettings";
import { makeTurnCommandMetadata } from "../../lib/commandMetadata";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import type { ModelOption } from "../../lib/modelOptions";

export function parallelModels(
  options: readonly ModelOption[],
  primary: ModelSelection | null,
  mode: QueuedThreadMessage["runtimeMode"],
) {
  return options.filter(
    (option) =>
      !option.isUnavailable &&
      !option.isHidden &&
      !option.providerUpdateRequired?.updateRequiredModels?.some(
        (gated) => gated.slug === option.selection.model,
      ) &&
      (option.selection.instanceId !== primary?.instanceId ||
        option.selection.model !== primary.model) &&
      (!mode ||
        !option.supportedRuntimeModes?.length ||
        option.supportedRuntimeModes.includes(mode)),
  );
}

export function parallelTask(
  message: QueuedThreadMessage,
  modelSelection: ModelSelection,
): QueuedThreadMessage {
  if (
    message.creation?.workspaceMode !== "worktree" ||
    message.creation.pullRequestReference ||
    message.creation.worktreePath
  )
    throw new Error("Parallel tasks require a new worktree");
  const metadata = makeTurnCommandMetadata();
  const { isolation, ...creation } = message.creation;
  const defaults = sandboxDefaults(isolation);
  return {
    ...message,
    commandId: CommandId.make(metadata.commandId),
    threadId: ThreadId.make(metadata.threadId),
    messageId: MessageId.make(metadata.messageId),
    createdAt: metadata.createdAt,
    modelSelection,
    creation: {
      ...creation,
      balanceAccount: false,
      ...(Object.keys(defaults).length ? { isolation: defaults } : {}),
    },
  };
}
