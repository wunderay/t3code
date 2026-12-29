import * as Schema from "effect/Schema";

import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const CloudSessionCloud = Schema.Literals(["claude", "codex"]);
export type CloudSessionCloud = typeof CloudSessionCloud.Type;

/** `finished`: Codex has a diff ready, or a Claude session's worker went idle awaiting input. */
export const CloudSessionStatus = Schema.Literals([
  "running",
  "finished",
  "failed",
  "archived",
  "unknown",
]);
export type CloudSessionStatus = typeof CloudSessionStatus.Type;

export const CloudSession = Schema.Struct({
  /** A Claude `session_…` id or a Codex cloud thread id. */
  id: Schema.String,
  cloud: CloudSessionCloud,
  title: Schema.String,
  url: Schema.NullOr(Schema.String),
  status: CloudSessionStatus,
  projectId: Schema.NullOr(ProjectId),
  threadId: Schema.optionalKey(ThreadId),
  providerInstanceId: Schema.NullOr(ProviderInstanceId),
  /** Epoch milliseconds. */
  startedAt: Schema.NullOr(Schema.Number),
  updatedAt: Schema.NullOr(Schema.Number),
  /** Why the last status read or Codex run failed, if one did. */
  problem: Schema.NullOr(Schema.String),
});
export type CloudSession = typeof CloudSession.Type;

export const CloudSessionListResult = Schema.Struct({
  sessions: Schema.Array(CloudSession),
  /** Epoch milliseconds of the last status refresh, null before the first. */
  refreshedAt: Schema.NullOr(Schema.Number),
});
export type CloudSessionListResult = typeof CloudSessionListResult.Type;

export const CloudSessionStartInput = Schema.Struct({
  cloud: CloudSessionCloud,
  projectId: ProjectId,
  prompt: TrimmedNonEmptyString.check(Schema.isMaxLength(100_000)),
  /** The Claude or Codex provider instance whose binary and sign-in are used; default the ambient one. */
  providerInstanceId: Schema.optional(ProviderInstanceId),
  /** Codex only: a saved Codex cloud environment id; default the one for the project's GitHub repository. */
  environment: Schema.optional(TrimmedNonEmptyString),
  model: Schema.optional(TrimmedNonEmptyString),
});
export type CloudSessionStartInput = typeof CloudSessionStartInput.Type;

export const CloudSessionForgetInput = Schema.Struct({
  cloud: CloudSessionCloud,
  id: Schema.String,
});
export type CloudSessionForgetInput = typeof CloudSessionForgetInput.Type;

export class CloudSessionError extends Schema.TaggedError<CloudSessionError>()(
  "CloudSessionError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
    retryable: Schema.optionalKey(Schema.Boolean),
  },
) {}

/** A cloud environment as Claude Code or Codex lists it for the signed-in account. */
export const CloudEnvironment = Schema.Struct({
  cloud: CloudSessionCloud,
  id: Schema.String,
  name: Schema.String,
  /** Claude: the environment's kind as Claude lists it (Anthropic-hosted or self-hosted). */
  kind: Schema.NullOr(Schema.String),
  /** Codex: whether the environment is pinned in Codex. */
  pinned: Schema.Boolean,
});
export type CloudEnvironment = typeof CloudEnvironment.Type;

export const CloudEnvironmentListInput = Schema.Struct({
  cloud: CloudSessionCloud,
  providerInstanceId: Schema.optional(ProviderInstanceId),
});
export type CloudEnvironmentListInput = typeof CloudEnvironmentListInput.Type;

export const CloudEnvironmentListResult = Schema.Struct({
  environments: Schema.Array(CloudEnvironment),
  /** Why a cloud's environments could not be listed, per cloud. */
  problems: Schema.Array(Schema.Struct({ cloud: CloudSessionCloud, message: Schema.String })),
});
export type CloudEnvironmentListResult = typeof CloudEnvironmentListResult.Type;

export const CloudOffload = Schema.Struct({
  /** Relative to the thread's workspace. Never a machine-specific absolute path. */
  folder: Schema.String,
  repository: TrimmedNonEmptyString,
  branch: TrimmedNonEmptyString,
  base: TrimmedNonEmptyString,
  resultBranch: TrimmedNonEmptyString,
  reason: Schema.Literals(["requested", "cpu", "memory", "storage"]),
});
export type CloudOffload = typeof CloudOffload.Type;

/** Where a thread runs instead of this machine: a Claude Code or Codex cloud environment. */
export const ThreadCloudRun = Schema.Struct({
  /** The account that chose this environment; another account may not reach it. */
  instanceId: Schema.optionalKey(ProviderInstanceId),
  cloud: CloudSessionCloud,
  environmentId: Schema.String,
  environmentName: Schema.String,
  offload: Schema.optionalKey(CloudOffload),
  /** Claude: the environment's kind, which decides how Claude Code is told to use it. */
  kind: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type ThreadCloudRun = typeof ThreadCloudRun.Type;
