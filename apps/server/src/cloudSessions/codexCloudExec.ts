import * as HostProcess from "@t3tools/shared/HostProcess";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { codexRepository } from "./cloudEnvironments.ts";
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
      command: Schema.optional(Schema.String),
      aggregated_output: Schema.optional(Schema.String),
      exit_code: Schema.optional(Schema.NullOr(Schema.Number)),
      status: Schema.optional(Schema.String),
      query: Schema.optional(Schema.String),
      message: Schema.optional(Schema.String),
      server: Schema.optional(Schema.String),
      tool: Schema.optional(Schema.String),
      changes: Schema.optional(
        Schema.Array(Schema.Struct({ path: Schema.String, kind: Schema.String })),
      ),
      items: Schema.optional(
        Schema.Array(Schema.Struct({ text: Schema.String, completed: Schema.Boolean })),
      ),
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
  readonly effort?: string | undefined;

  readonly environment?: string | undefined;
  readonly images?: ReadonlyArray<string> | undefined;
  readonly onEvent: (event: CodexExecEvent) => void;
}

/**
 * Runs one turn with `codex exec --cloud` (Codex CLI 0.175 and later). Without an
 * environment, Codex picks the cloud project from the folder's GitHub remote. The prompt
 * goes on stdin so no shell quoting touches it.
 */
const runTurn = (runner: ProcessRunner.ProcessRunner["Service"], input: CodexCloudTurnInput) => {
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

        ...(resume === undefined && input.effort ? ["--effort", input.effort] : []),
        ...(resume === undefined && input.environment ? ["--env", input.environment] : []),
        ...(resume === undefined && input.model ? ["-m", input.model] : []),
        ...(input.images ?? []).flatMap((image) => ["--image", image]),
        ...(resume === undefined ? [] : ["resume", resume]),
        "-",
      ],
      cwd: input.cwd,
      env: input.launch.env,
      // Cloud rejects local sandbox flags. A read-only terminal can have a writable editor.
      stdin: `${input.prompt}\n\nT3 Code cloud: For authorized file edits use the native apply_patch editor and verify the saved bytes. Check shell writes separately before builds. Respect read-only tasks and permission denials.`,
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

/** Codex CLI 0.177 rejects saved web environment IDs. Let it infer the repository
 * from an isolated origin without changing the user's checkout or retrying a prompt. */
export const makeRunTurnWith = Effect.fn("CodexCloud.makeRunTurn")(function* (
  resolve: typeof codexRepository,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  return (runner: ProcessRunner.ProcessRunner["Service"], input: CodexCloudTurnInput) => {
    if (!input.environment || input.resume !== undefined) return runTurn(runner, input);
    const id = input.environment;
    const codexHome = input.launch.env.CODEX_HOME || path.join(home, ".codex");
    return Effect.scoped(
      Effect.gen(function* () {
        const repo = yield* resolve(codexHome, id).pipe(
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.provide(FetchHttpClient.layer),
          Effect.orElseSucceed(() => undefined),
        );
        if (!repo) return yield* runTurn(runner, input);
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-codex-cloud-" });
        const git = path.join(cwd, ".git");
        yield* fs.makeDirectory(path.join(git, "objects"), { recursive: true });
        yield* fs.makeDirectory(path.join(git, "refs"));
        yield* fs.writeFileString(path.join(git, "HEAD"), "ref: refs/heads/main\n");
        yield* fs.writeFileString(
          path.join(git, "config"),
          '[remote "origin"]\n\turl = https://github.com/' + repo + ".git\n",
        );
        return yield* runTurn(runner, { ...input, cwd, environment: undefined });
      }),
    ).pipe(
      Effect.catchTags({
        PlatformError: () =>
          Effect.succeed({ code: 1, problem: "Could not prepare the Codex cloud repository." }),
      }),
    );
  };
});

export const makeRunTurn = makeRunTurnWith(codexRepository);
