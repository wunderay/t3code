import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type * as ProcessRunner from "../processRunner.ts";

/** Codex cloud threads have no page of their own that is known; this opens the Codex web app. */
export const CODEX_CLOUD_URL = "https://chatgpt.com/codex";

export interface CodexCloudLaunch {
  readonly binary: string;
  readonly env: NodeJS.ProcessEnv;
}

/** One line of `codex exec --json`; only what a cloud turn reports is kept. */
export const CodexExecEvent = Schema.Struct({
  type: Schema.String,
  thread_id: Schema.optional(Schema.String),
  item: Schema.optional(
    Schema.Struct({
      id: Schema.String,
      type: Schema.String,
      text: Schema.optional(Schema.String),
      phase: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  error: Schema.optional(Schema.Struct({ message: Schema.String })),
  message: Schema.optional(Schema.String),
});
export type CodexExecEvent = typeof CodexExecEvent.Type;
const decodeEvent = Schema.decodeOption(Schema.fromJsonString(CodexExecEvent));

export interface CodexCloudTurnInput {
  readonly launch: CodexCloudLaunch;
  readonly cwd: string;
  readonly prompt: string;
  /** The cloud thread to continue; a new one is started without it. */
  readonly resume?: string | undefined;
  /** New threads only: Codex cloud keeps a thread's model and environment. */
  readonly model?: string | undefined;
  readonly environment?: string | undefined;
  readonly images?: ReadonlyArray<string> | undefined;
  readonly onEvent: (event: CodexExecEvent) => void;
}

/**
 * Runs one turn with `codex exec --cloud` (Codex CLI 0.175 and later). Without an
 * environment, Codex picks the cloud project from the folder's GitHub remote. The prompt
 * goes on stdin so no shell quoting touches it.
 */
export const runTurn = (
  runner: ProcessRunner.ProcessRunner["Service"],
  input: CodexCloudTurnInput,
) => {
  const decoder = new TextDecoder();
  let pending = "";
  const emit = (line: string) => {
    const event = decodeEvent(line.trim());
    if (Option.isSome(event)) input.onEvent(event.value);
  };
  const resume = input.resume;
  return runner
    .run({
      command: input.launch.binary,
      args: [
        "exec",
        "--cloud",
        "--json",
        ...(resume === undefined && input.environment ? ["--env", input.environment] : []),
        ...(resume === undefined && input.model ? ["-m", input.model] : []),
        ...(input.images ?? []).flatMap((image) => ["--image", image]),
        ...(resume === undefined ? [] : ["resume", resume]),
        "-",
      ],
      cwd: input.cwd,
      env: input.launch.env,
      stdin: input.prompt,
      // A cloud turn runs as long as a local one, which has no deadline either.
      timeout: Duration.infinity,
      outputMode: "truncate",
      onStdoutChunk: (chunk) => {
        pending += decoder.decode(chunk, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) emit(line);
      },
    })
    .pipe(
      Effect.tap(() => Effect.sync(() => pending.trim() && emit(pending))),
      Effect.map((output) => ({
        code: output.code,
        problem: output.stderr.trim().split("\n").at(-1)?.slice(-300) ?? "",
      })),
    );
};
