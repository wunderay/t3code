import { CloudSessionError } from "@t3tools/contracts/cloudSession";
import type { PermissionResult } from "@anthropic-ai/claude-agent-sdk";
import * as PtyAdapter from "@t3tools/shared/PtyAdapter";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import { SESSION_URL, TRUST_PROMPT } from "../coordinator/cloud/claudeCloud.ts";
import { claudeLaunchPrompt } from "../linkedFiles.ts";
import * as ProcessRunner from "../processRunner.ts";
import { isSelfHostedClaudeKind } from "./cloudEnvironments.ts";

const ONBOARDING = "Choose the text style";
const MAX_EVENTS_BYTES = 8 * 1024 * 1024;
const ESCAPES = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;

export interface ClaudeLaunch {
  readonly binary: string;
  readonly env: NodeJS.ProcessEnv;
}

export const CloudEvent = Schema.Struct({
  event_id: Schema.String,
  event_type: Schema.String,
  sequence_num: Schema.optional(Schema.String),
  created_at: Schema.String,
  payload: Schema.Unknown,
});
export type CloudEvent = typeof CloudEvent.Type;

const EventPage = Schema.fromJsonString(Schema.Struct({ data: Schema.Array(CloudEvent) }));
const decodeEventPage = Schema.decodeOption(EventPage);
const SendReply = Schema.fromJsonString(Schema.Struct({ ok: Schema.Boolean }));
const decodeSendReply = Schema.decodeOption(SendReply);

const failure = (message: string, cause?: unknown) =>
  new CloudSessionError({ message, ...(cause === undefined ? {} : { cause }) });

const unavailable = (message: string, cause?: unknown) =>
  new CloudSessionError({ message, cause, retryable: true });

const tail = (text: string) => text.replace(ESCAPES, "").trim().slice(-300);

/** The cloud's Claude needs no terminal answers here: a prompt this did not expect fails the launch. */
const launchEnv = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const next: NodeJS.ProcessEnv = { ...env, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  delete next.CCR_FORCE_BUNDLE;
  delete next.CCR_ENABLE_BUNDLE;
  return next;
};

/**
 * A self-hosted environment is named with `--environment`; an Anthropic-hosted one becomes
 * this session's default, as `/remote-env` would set it.
 */
export const environmentArgs = (
  environment: { readonly id: string; readonly kind?: string | null | undefined } | undefined,
): ReadonlyArray<string> =>
  environment === undefined
    ? []
    : isSelfHostedClaudeKind(environment.kind)
      ? ["--environment", environment.id]
      : ["--settings", JSON.stringify({ remote: { defaultEnvironmentId: environment.id } })];

/**
 * Claude Code cloud through the official CLI: `claude --cloud <description>` creates a
 * session (it needs a terminal) and `claude -p --cloud <id>` sends to one. The CLI cannot
 * stream a cloud session's replies, so they are read from the session's events, which are
 * the CLI's own stream-json messages, with the CLI's sign-in.
 */
export const make = Effect.gen(function* () {
  const pty = yield* PtyAdapter.PtyAdapter;
  const runner = yield* ProcessRunner.ProcessRunner;
  const http = yield* HttpClient.HttpClient;

  const create = Effect.fn("ClaudeCloudClient.create")(function* (input: {
    readonly launch: ClaudeLaunch;
    readonly cwd: string;
    readonly prompt: string;
    readonly promptWithoutLinks?: string;
    readonly name: string;
    readonly model?: string | undefined;
    readonly effort?: string | undefined;
    readonly branch?: string | undefined;
    readonly permissionMode?: "acceptEdits" | "auto" | undefined;
    /** The environment to run in; Claude Code's own default without one. */
    readonly environment?: { readonly id: string; readonly kind?: string | null | undefined };
  }) {
    // A prompt that starts with "-" would otherwise parse as an option.
    const prefix = input.prompt.startsWith("-") ? "Task:\n" : "";
    const binary = yield* resolveSpawnCommand(input.launch.binary, [], { env: input.launch.env });
    const args = [
      ...binary.args,
      ...(input.branch ? ["--ref", input.branch] : []),
      ...(input.permissionMode ? ["--permission-mode", input.permissionMode] : []),
      ...(input.model ? ["--model", input.model] : []),
      ...(input.effort ? ["--effort", input.effort] : []),
      ...environmentArgs(input.environment),
      "--name",
      input.name,
      "--cloud",
    ];
    const prompt = yield* claudeLaunchPrompt(
      [binary.command, ...args],
      prefix + input.prompt,
      input.promptWithoutLinks === undefined ? undefined : prefix + input.promptWithoutLinks,
    );
    const child = yield* pty
      .spawn({
        shell: binary.command,
        args: [...args, prompt],
        cwd: input.cwd,
        cols: 200,
        rows: 50,
        env: launchEnv(input.launch.env),
      })
      .pipe(Effect.mapError((cause) => failure("Claude Code could not be started.", cause)));
    const done = yield* Deferred.make<"url" | "trust" | "onboarding" | "exit">();
    let text = "";
    const stopData = child.onData((data) => {
      text += data;
      if (text.includes(TRUST_PROMPT)) Deferred.doneUnsafe(done, Exit.succeed("trust"));
      else if (text.includes(ONBOARDING)) Deferred.doneUnsafe(done, Exit.succeed("onboarding"));
      else if (SESSION_URL.test(text) && text.includes("--teleport"))
        Deferred.doneUnsafe(done, Exit.succeed("url"));
    });
    const stopExit = child.onExit(() => Deferred.doneUnsafe(done, Exit.succeed("exit")));
    const outcome = yield* Deferred.await(done).pipe(
      Effect.timeout("180 seconds"),
      Effect.orElseSucceed(() => "exit" as const),
      Effect.ensuring(
        Effect.sync(() => {
          stopData();
          stopExit();
          child.kill();
        }),
      ),
    );
    if (outcome === "trust")
      return yield* failure(
        `Claude Code does not trust ${input.cwd} yet. Run claude in it once and accept the trust prompt, then try again.`,
      );
    if (outcome === "onboarding")
      return yield* failure(
        "Claude Code has not finished its first-run setup. Run claude once in a terminal, then try again.",
      );
    const url = SESSION_URL.exec(text);
    if (!url)
      return yield* failure(
        `Claude Code did not start a cloud session: ${tail(text) || "no output"}`,
      );
    return {
      id: url[1]!,
      url: url[0],
      ...(prompt === prefix + input.prompt ? {} : { omittedLinkedFiles: true }),
    };
  });

  const send = Effect.fn("ClaudeCloudClient.send")(function* (input: {
    readonly launch: ClaudeLaunch;
    readonly cwd: string;
    readonly sessionId: string;
    readonly text: string;
  }) {
    const output = yield* runner
      .run({
        command: input.launch.binary,
        args: ["-p", "--cloud", input.sessionId, "--output-format", "json"],
        stdin: input.text,
        cwd: input.cwd,
        env: launchEnv(input.launch.env),
        timeout: "120 seconds",
      })
      .pipe(Effect.mapError((cause) => failure("Claude Code could not be run.", cause)));
    const reply = decodeSendReply(output.stdout.trim());
    if (output.code !== 0 || reply._tag === "None" || !reply.value.ok)
      return yield* failure(
        `Claude Code did not send the message: ${tail(output.stderr || output.stdout) || `exit ${String(output.code)}`}`,
      );
  });

  /** A saved sequence reads forward. Only legacy sessions need a last-page baseline. */
  const events = Effect.fn("ClaudeCloudClient.events")(
    function* (input: {
      readonly token: string;
      readonly sessionId: string;
      readonly limit: number;
      readonly cursor?: string | undefined;
    }) {
      const response = yield* (
        http
          .execute(
            HttpClientRequest.get(
              `https://api.anthropic.com/v1/code/sessions/${input.sessionId}/events`,
            ).pipe(
              HttpClientRequest.setUrlParams({
                limit: String(input.limit),
                ...(input.cursor === undefined
                  ? { sort_order: "desc" }
                  : { sort_order: "asc", cursor: input.cursor }),
              }),
              HttpClientRequest.setHeaders({
                authorization: `Bearer ${input.token}`,
                "anthropic-version": "2023-06-01",
                "anthropic-client-platform": "claude_code_cli",
              }),
            ),
          )
          // The token must never follow a redirect.
          .pipe(
            Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
            Effect.mapError((cause) => unavailable("Claude did not answer.", cause)),
          )
      );
      if (response.status !== 200) {
        const message = `Claude answered HTTP ${response.status} for the session's events.`;
        return yield* response.status === 408 || response.status === 429 || response.status >= 500
          ? unavailable(message)
          : failure(message);
      }
      const body = yield* response.text.pipe(
        Effect.mapError((cause) => unavailable("Claude's answer could not be read.", cause)),
      );
      const page = body.length > MAX_EVENTS_BYTES ? undefined : decodeEventPage(body);
      if (page === undefined || page._tag === "None")
        return yield* failure("Claude's answer held no session events.");
      return input.cursor === undefined ? page.value.data.toReversed() : page.value.data;
    },
    Effect.timeoutOrElse({
      duration: "30 seconds",
      orElse: () => Effect.fail(unavailable("Claude did not answer in time.")),
    }),
  );

  const respond = Effect.fn("ClaudeCloudClient.respond")(function* (input: {
    readonly token: string;
    readonly sessionId: string;
    readonly requestId: string;
    readonly uuid: string;
    readonly result: PermissionResult;
  }) {
    const event = {
      type: "control_response",
      uuid: input.uuid,
      response: { subtype: "success", request_id: input.requestId, response: input.result },
    };
    const response = yield* http
      .execute(
        HttpClientRequest.post(
          `https://api.anthropic.com/v1/code/sessions/${encodeURIComponent(input.sessionId)}/events`,
        ).pipe(
          HttpClientRequest.setHeaders({
            authorization: `Bearer ${input.token}`,
            "anthropic-version": "2023-06-01",
            "anthropic-client-platform": "claude_code_cli",
          }),
          HttpClientRequest.bodyJsonUnsafe({
            events: [{ event_id: input.uuid, event_type: event.type, payload: event }],
          }),
        ),
      )
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.timeout("30 seconds"),
        Effect.mapError(() => failure("Claude did not acknowledge the cloud response.")),
      );
    if (response.status < 200 || response.status >= 300)
      return yield* failure(`Claude answered HTTP ${response.status} for the cloud response.`);
  });

  return { create, send, events, respond };
});

export type ClaudeCloudClient = Effect.Success<typeof make>;
