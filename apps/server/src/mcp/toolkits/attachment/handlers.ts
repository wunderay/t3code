import { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as ServerConfig from "../../../config.ts";
import * as CloudFiles from "../../../cloudSessions/cloudFiles.ts";
import { resolveAttachmentPath } from "../../../attachmentStore.ts";
import * as Hex from "effect/encoding/Hex";
import type * as Tool from "effect/ai/Tool";
import * as AssetSigner from "../../../assets/AssetSigner.ts";
import * as PendingUploadOwners from "../../../assets/PendingUploadOwners.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as Upload from "../../../assets/AttachmentUpload.ts";
import * as Claims from "../../../orchestration-v2/AttachmentClaims.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  isThreadManagementError,
  stableCommandId,
  threadManagementFailure,
} from "../../OrchestratorMcpService.ts";
import {
  assertSendableThread,
  assertFullAccess,
  assertLiveCaller,
  ownsOffload,
  dispatchFailure,
  newCommandId,
  readThread,
  unavailable,
} from "../../threadAccess.ts";
import { AttachmentToolkit } from "./tools.ts";

const attachmentSendIds = Effect.fn("mcp.attachmentSendIds")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  threadId: string,
  input: Tool.Parameters<typeof AttachmentToolkit.tools.t3_thread_send_attachments>,
) {
  if (input.clientRequestId === undefined) {
    const commandId = yield* newCommandId();
    return { commandId, messageId: MessageId.make(commandId) };
  }
  const commandId = stableCommandId({
    scope,
    requestKey: input.clientRequestId,
    operation: "thread-send-attachments",
  });
  // A key identifies one command. Hash the request into its message id before claims replace the upload ids.
  const crypto = yield* Digest.Digest;
  const bytes = new TextEncoder().encode(
    stableStringify([commandId, threadId, input.message ?? "", input.attachments]),
  );
  const digest = yield* crypto.digest(Digest.sha256, bytes).pipe(Effect.mapError(unavailable));
  return { commandId, messageId: MessageId.make(`message:mcp:attachments:${Hex.encode(digest)}`) };
});

export function resolveAttachmentReferences(
  requested: ReadonlyArray<ChatAttachment>,
  stored: ReadonlyArray<ChatAttachment>,
) {
  const owned = new Map(stored.map((attachment) => [attachment.id, attachment]));
  return Effect.forEach(requested, (attachment) => {
    const canonical = Claims.attachmentIsPendingUpload(attachment)
      ? attachment
      : owned.get(attachment.id);
    return canonical === undefined
      ? Effect.fail(
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Attachments must be pending uploads or already belong to the target thread.",
          }),
        )
      : Effect.succeed(canonical);
  });
}

export const layer = McpToolAccess.toLayer(
  AttachmentToolkit,
  Effect.gen(function* () {
    const sendToThread = yield* ThreadMessageIntake.makeAttachmentSender;
    const assetSigner = yield* AssetSigner.AssetSigner;
    const uploadOwners = yield* PendingUploadOwners.PendingUploadOwners;
    return {
      // A pending upload belongs to its caller until a send claims it, so
      // linked callers may stage the uploads their own sends need.
      t3_attachment_prepare_upload: McpToolAccess.writes(
        (input) =>
          Effect.gen(function* () {
            const result = yield* Upload.issueAttachmentUploadUrl(input.upload).pipe(
              Effect.provideService(AssetSigner.AssetSigner, assetSigner),
              Effect.mapError(unavailable),
            );
            const scope = yield* McpInvocationContext.McpInvocationContext;
            yield* uploadOwners.record(
              result.attachmentId,
              McpInvocationContext.pendingUploadOwner(scope),
            );
            const { origin } = scope;
            return origin === undefined
              ? result
              : { ...result, uploadUrl: `${origin}${result.relativeUrl}` };
          }),
        { linkedCallers: "allowed" },
      ),
      t3_attachment_read: McpToolAccess.reads((input) =>
        Effect.gen(function* () {
          const context = yield* readThread(input.threadId, ["messages"], {
            messageIds: [input.messageId],
          });
          yield* assertLiveCaller(context);
          yield* assertFullAccess(context, "Only a full-access parent may read the cloud result.");
          if (!(yield* ownsOffload(context)))
            return yield* new OrchestratorMcpFailure({
              code: "capability_denied",
              message: "This thread does not own that cloud child.",
            });
          const { attachmentsDir } = yield* ServerConfig.ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          const message = context.projection.messages.find(
            (m) => m.id === input.messageId && m.role === "assistant",
          );
          const attachment = message?.attachments.find((a) => a.id === input.attachmentId);
          const path = attachment && resolveAttachmentPath({ attachmentsDir, attachment });
          const offset = input.offset ?? 0;
          const bad = () =>
            new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "The cloud file or offset is unavailable.",
            });
          if (!attachment || !path || offset >= attachment.sizeBytes) return yield* bad();
          const file = yield* fs.open(path).pipe(Effect.mapError(bad));
          const block = yield* file
            .readAlloc(Math.min(24 * 1024, attachment.sizeBytes - offset), {
              position: BigInt(offset),
            })
            .pipe(Effect.mapError(bad));
          if (Option.isNone(block) || !block.value.length) return yield* bad();
          const next = offset + block.value.length;
          return {
            name: attachment.name,
            sizeBytes: attachment.sizeBytes,
            ...CloudFiles.fileContent(
              Buffer.from(block.value),
              attachment.sizeBytes,
              input.asBase64,
            ),
            nextOffset: next < attachment.sizeBytes ? next : null,
          };
        }).pipe(Effect.scoped),
      ),
      t3_attachment_discard: McpToolAccess.writes(
        (input) =>
          Effect.gen(function* () {
            const scope = yield* McpInvocationContext.McpInvocationContext;
            if (
              !uploadOwners.owns(input.attachmentId, McpInvocationContext.pendingUploadOwner(scope))
            ) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "Only the caller that prepared a pending upload can discard it.",
              });
            }
            yield* Upload.deletePendingAttachment(input.attachmentId);
            yield* uploadOwners.forget(input.attachmentId);
            return {};
          }),
        { linkedCallers: "allowed" },
      ),
      t3_thread_send_attachments: McpToolAccess.writesThreads(
        (input) => [input.threadId],
        (input) =>
          Effect.gen(function* () {
            const context = yield* readThread(
              input.threadId,
              ["messages"],
              "parentMessageId" in input.attachments ||
                input.attachments.every(Claims.attachmentIsPendingUpload)
                ? { messageIds: [] }
                : undefined,
            );
            const { caller, projection, scope } = context;
            yield* assertSendableThread(projection.thread, caller?.id);
            if (projection.thread.archivedAt !== null)
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "Unarchive the target thread before sending attachments.",
              });
            const requested = input.attachments;
            const attachments = yield* "parentMessageId" in requested
              ? Effect.gen(function* () {
                  yield* assertLiveCaller(context);
                  yield* assertFullAccess(context, "Only a full-access parent may forward files.");
                  if (!caller || !(yield* ownsOffload(context)))
                    return yield* new OrchestratorMcpFailure({
                      code: "capability_denied",
                      message: "Files may only be forwarded to this thread's cloud child.",
                    });
                  const source = yield* context.threads
                    .getThreadRecords(caller.id, ["messages"], {
                      messageIds: [requested.parentMessageId],
                    })
                    .pipe(Effect.mapError(unavailable));
                  const message = source.messages.find((m) => m.id === requested.parentMessageId);
                  return yield* CloudFiles.copyInputs(
                    yield* FileSystem.FileSystem,
                    (yield* ServerConfig.ServerConfig).attachmentsDir,
                    projection.thread.id,
                    requested.attachmentIds,
                    message?.attachments ?? [],
                  );
                })
              : resolveAttachmentReferences(
                  requested,
                  projection.messages.flatMap((message) => message.attachments),
                );
            const { commandId, messageId } = yield* attachmentSendIds(
              scope,
              projection.thread.id,
              input,
            );
            const result = yield* sendToThread({
              retryable: input.clientRequestId !== undefined,
              projectId: projection.thread.projectId,
              threadId: projection.thread.id,
              commandId,
              messageId,
              ...(caller === undefined ? {} : { senderThreadId: caller.id }),
              // A linked environment's agent has no thread here; the link names it.
              ...(caller === undefined && scope.client?.senderThread !== undefined
                ? { linkedSender: scope.client.senderThread }
                : {}),
              text: input.message ?? "",
              attachments,
              mode: "auto",
              createdBy: "agent",
              creationSource: "mcp",
            }).pipe(
              Effect.mapError((error) => {
                switch (error._tag) {
                  case "AttachmentSendConflictError":
                    return new OrchestratorMcpFailure({
                      code: "invalid_request",
                      message: error.message,
                    });
                  case "AttachmentClaimError":
                    return new OrchestratorMcpFailure({
                      code: "orchestration_error",
                      message: error.message,
                    });
                  default:
                    return isThreadManagementError(error)
                      ? threadManagementFailure(error)
                      : dispatchFailure(error);
                }
              }),
            );
            return {
              threadId: projection.thread.id,
              messageId,
              runId: result.run.id,
              status: result.run.status,
            };
          }),
      ),
    };
  }),
);
