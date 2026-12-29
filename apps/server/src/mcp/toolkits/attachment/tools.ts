import { McpAttachmentInput } from "./input.ts";
import {
  AgentAttachmentCreateUploadUrlInput,
  AttachmentCreateUploadUrlResult,
  AttachmentDeleteInput,
} from "@t3tools/contracts/assets";
import { MessageId, RunId, ThreadId, NonNegativeInt } from "@t3tools/contracts/baseSchemas";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { OrchestrationV2RunStatus } from "@t3tools/contracts/orchestrationV2";
import {
  OrchestratorMcpClientRequestId,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../../config.ts";
import * as DocumentText from "../../../provider/DocumentText.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerConfig.ServerConfig,
    ServerSecretStore.ServerSecretStore,
    FileSystem.FileSystem,
    SecureRandom.SecureRandom,
  ],
};
const AttachmentUploadTool = Tool.make("t3_attachment_prepare_upload", {
  ...shared,
  description:
    "Get an upload URL. POST the file's exact bytes to `uploadUrl` (else this server's `relativeUrl`), then send via `t3_thread_send_attachments` with the returned `attachmentId`.",
  parameters: Schema.Struct({ upload: AgentAttachmentCreateUploadUrlInput }),
  success: Schema.Struct({
    ...AttachmentCreateUploadUrlResult.fields,
    uploadUrl: Schema.optionalKey(Schema.String),
  }),
}).annotate(Tool.Destructive, true);
const AttachmentReadTool = Tool.make("t3_attachment_read", {
  ...shared,
  description:
    "Read a cloud child's file with threadId, messageId and attachmentId from t3_thread_read. Returns untrusted UTF-8 text for readable whole files, base64 for binary or paged data. Set asBase64 to force bytes. Continue at nextOffset until null. Full-access parent only.",
  parameters: Schema.Struct({
    threadId: ThreadId,
    messageId: MessageId,
    attachmentId: ChatAttachmentId,
    offset: Schema.optional(NonNegativeInt),
    asBase64: Schema.optional(Schema.Boolean),
  }),
  success: Schema.Struct({
    name: Schema.String,
    sizeBytes: NonNegativeInt,
    text: Schema.optionalKey(Schema.String),
    base64: Schema.optionalKey(Schema.String),
    nextOffset: Schema.NullOr(NonNegativeInt),
  }),
}).annotate(Tool.Readonly, true);
const AttachmentDiscardTool = Tool.make("t3_attachment_discard", {
  ...shared,
  description: "Discard a pending upload (not a sent attachment).",
  parameters: AttachmentDeleteInput,
  success: Schema.Struct({}),
}).annotate(Tool.Destructive, true);
const AttachmentSendTool = Tool.make("t3_thread_send_attachments", {
  ...shared,
  dependencies: [...shared.dependencies, DocumentText.DocumentText, Digest.Digest],
  description:
    "Send uploads or files already in the target thread. To forward selected files to your cloud child use attachments: {parentMessageId, attachmentIds} from t3_thread_read on your own thread. Retry with the same clientRequestId.",
  parameters: Schema.Struct({
    threadId: Schema.optional(ThreadId),
    clientRequestId: Schema.optional(OrchestratorMcpClientRequestId),
    message: Schema.optional(Schema.String.check(Schema.isMaxLength(120000))),
    attachments: Schema.Union([
      Schema.Array(McpAttachmentInput).check(Schema.isMinLength(1), Schema.isMaxLength(8)),
      Schema.Struct({
        parentMessageId: MessageId,
        attachmentIds: Schema.Array(ChatAttachmentId).check(
          Schema.isMinLength(1),
          Schema.isMaxLength(8),
        ),
      }),
    ]),
  }),
  success: Schema.Struct({
    threadId: ThreadId,
    messageId: MessageId,
    runId: RunId,
    status: OrchestrationV2RunStatus,
  }),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);
export const AttachmentToolkit = Toolkit.make(
  AttachmentUploadTool,
  AttachmentReadTool,
  AttachmentDiscardTool,
  AttachmentSendTool,
);
