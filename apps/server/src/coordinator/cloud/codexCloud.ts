import { CoordinatorError } from "@t3tools/contracts/coordinator";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as ProcessRunner from "../../processRunner.ts";
import { makeRunTurn } from "../../cloudSessions/codexCloudExec.ts";
import {
  type CloudCollected,
  type CloudDriver,
  git,
  remoteHead,
  withWorktree,
} from "./CloudDriver.ts";

const FENCE = "```diff\n";

/** The last ```diff block of a message, or "" when it has none. */
export const finalDiff = (message: string) => {
  const text = message.replace(/\r\n/g, "\n");
  const start = text.lastIndexOf(FENCE);
  if (start < 0) return "";
  const body = text.slice(start + FENCE.length);
  const end = body.lastIndexOf("```");
  return end < 0 ? "" : body.slice(0, end);
};

const briefFor = (input: { brief: string; base: string; sourceBranch: string }) =>
  [
    input.brief,
    "",
    `Verify HEAD is commit ${input.base} of branch ${input.sourceBranch}. If needed and permitted, fetch and check out that commit before editing. Stop if the base cannot be verified.`,
    `Commit if permitted but do not push. Return the full \`git diff --binary ${input.base}\` including uncommitted changes. Include new untracked files with \`git diff --no-index --binary /dev/null PATH\`. Put all changes together in one fenced block that opens with \`\`\`diff.`,
  ].join("\n");

// A cloud thread id; anything else could not name a ref.
const THREAD = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const refs = (handle: string) => `refs/t3/codex-cloud/${handle}`;

/**
 * `codex exec --cloud` (Codex CLI 0.175 and later) has no status or diff command: each run
 * is followed by its own process here, and its diff comes from its final message. The end of
 * a run is kept as a ref in the repository, so a restart after it can still collect it. Codex
 * cloud cannot push to our branch: the diff is applied and pushed here.
 */
export const make = Effect.gen(function* () {
  const runTurn = yield* makeRunTurn;
  const runner = yield* ProcessRunner.ProcessRunner;
  const fs = yield* FileSystem.FileSystem;
  const env = yield* HostProcess.Environment;
  const scope = yield* Effect.scope;
  const record = (repository: string, handle: string, ok: boolean, diff: string) =>
    git(runner, repository, ["hash-object", "-w", "--stdin"], diff).pipe(
      Effect.flatMap((blob) =>
        git(runner, repository, [
          "update-ref",
          `${refs(handle)}/${ok ? "ready" : "failed"}`,
          blob.trim(),
        ]),
      ),
      Effect.catch((cause) =>
        Effect.logWarning("A Codex cloud run's end could not be recorded", { handle, cause }),
      ),
    );
  return {
    submit: Effect.fn("CodexCloud.submit")(function* (input) {
      const started = yield* Deferred.make<string | undefined>();
      let handle: string | undefined;
      let message = "";
      let failed = false;
      yield* runTurn(runner, {
        launch: { binary: "codex", env },
        cwd: input.repository,
        prompt: briefFor(input),
        model: input.model ?? undefined,
        environment: input.environment || undefined,
        onEvent: (event) => {
          if (event.type === "thread.started" && event.thread_id && handle === undefined) {
            handle = THREAD.test(event.thread_id) ? event.thread_id : "";
            Deferred.doneUnsafe(started, Exit.succeed(handle));
          }
          if (event.type === "item.completed" && event.item?.type === "agent_message")
            message = event.item.text ?? "";
          if (event.type === "turn.failed" || event.type === "error") failed = true;
        },
      }).pipe(
        Effect.map((output) => output.code === 0 && !failed),
        Effect.orElseSucceed(() => false),
        Effect.flatMap((ok) =>
          handle ? record(input.repository, handle, ok, finalDiff(message)) : Effect.void,
        ),
        Effect.ensuring(Deferred.succeed(started, undefined)),
        Effect.forkIn(scope),
      );
      const thread = yield* Deferred.await(started);
      if (!thread)
        return yield* new CoordinatorError({
          operation: "codex-cloud-exec",
          reason: "destination",
        });
      return thread;
    }),
    status: Effect.fn("CodexCloud.status")(function* (run) {
      if (!THREAD.test(run.handle)) return "gone";
      // Unread or not yet recorded is still out: the run may be running.
      const ended = yield* git(runner, run.repository, [
        "for-each-ref",
        "--format=%(refname)",
        `${refs(run.handle)}/`,
      ]).pipe(Effect.orElseSucceed(() => ""));
      if (ended.includes(`${refs(run.handle)}/failed`)) return "failed";
      return ended.includes(`${refs(run.handle)}/ready`) ? "ready" : "out";
    }),
    collect: Effect.fn("CodexCloud.collect")(function* (run) {
      // An unread diff is retried; everything after it is final.
      const diff = yield* git(runner, run.repository, [
        "cat-file",
        "blob",
        `${refs(run.handle)}/ready`,
      ]);
      if (!diff.trim()) return { refused: `Codex cloud task ${run.handle} produced no diff` };
      // The branch was absent at submit and only this host pushes it: a head there is ours.
      const pushed = yield* remoteHead(runner, run.repository, run.branch);
      if (pushed) return { head: pushed };
      let step = "the worktree could not be made";
      return yield* withWorktree(runner, fs, run.repository, run.base, (folder) =>
        Effect.gen(function* () {
          step = "the diff does not apply";
          // Codex may have worked from an older snapshot of the base; git merges it three-way.
          yield* git(runner, folder, ["apply", "--index", "--3way", "--whitespace=nowarn"], diff);
          step = "the diff left nothing to commit";
          yield* git(runner, folder, ["commit", "-m", `Codex cloud task ${run.handle}`]);
          const head = (yield* git(runner, folder, ["rev-parse", "HEAD"])).trim();
          step = `${run.branch} could not be pushed`;
          // An empty lease: the push fails if anything else created the branch meanwhile.
          yield* git(runner, folder, [
            "push",
            `--force-with-lease=refs/heads/${run.branch}:`,
            "origin",
            `HEAD:refs/heads/${run.branch}`,
          ]);
          return { head } as CloudCollected;
        }),
      ).pipe(
        Effect.orElseSucceed((): CloudCollected => ({
          refused: `Codex cloud task ${run.handle}: ${step}`,
        })),
      );
    }),
  } satisfies CloudDriver;
});
