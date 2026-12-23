/** Builds of T3 Code that replace the running server, each once a person approved it. */
import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const LiveBuild = Schema.Struct({
  /** Over every file: an approval is for exactly these. */
  hash: TrimmedNonEmptyString,
  /** The folder it was copied from. */
  folder: Schema.String,
  /** Over the files of its web client alone, for the desktop app to know them by. */
  clientHash: Schema.optionalKey(Schema.String),
});
export type LiveBuild = typeof LiveBuild.Type;

export const LiveBuildChange = Schema.Struct({
  /** Null: the installed build. */
  build: Schema.NullOr(LiveBuild),
  /** `approval` waits for a person; `trial` runs it apart; `handover` makes it the server. */
  step: Schema.Literals(["approval", "trial", "handover"]),
  /** For `approval`: goes up each time someone asks, so that a closed question comes back. */
  asked: Schema.optionalKey(Schema.Int),
});
export type LiveBuildChange = typeof LiveBuildChange.Type;

export const LiveBuildStatus = Schema.Struct({
  /** Null: the installed build. */
  running: Schema.NullOr(LiveBuild),
  /** What a rollback of `running` returns to. Null: the installed build. */
  before: Schema.optionalKey(Schema.NullOr(LiveBuild)),
  change: Schema.NullOr(LiveBuildChange),
  /** Why the last change, or a part of it, did not happen; gone when the next one is asked for. */
  problem: Schema.NullOr(Schema.String),
  /** Replaced builds that still finish the work they began. */
  finishing: Schema.Int,
  /** Threads whose agents a replaced build still runs, each until a later message finds it quiet. */
  oldThreads: Schema.optionalKey(Schema.Array(ThreadId)),
});
export type LiveBuildStatus = typeof LiveBuildStatus.Type;

export const LiveBuildRequestInput = Schema.Struct({ folder: TrimmedNonEmptyString });
export type LiveBuildRequestInput = typeof LiveBuildRequestInput.Type;

export const LiveBuildAnswerInput = Schema.Struct({
  hash: TrimmedNonEmptyString,
  approve: Schema.Boolean,
});
export type LiveBuildAnswerInput = typeof LiveBuildAnswerInput.Type;

export class LiveBuildError extends Schema.TaggedError<LiveBuildError>()(
  "LiveBuildError",
  { reason: Schema.String },
  { httpApiStatus: 409 },
) {
  override get message(): string {
    return this.reason;
  }
}
