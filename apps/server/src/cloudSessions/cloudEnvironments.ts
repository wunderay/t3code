import type { CloudEnvironment } from "@t3tools/contracts/cloudSession";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

const MAX_BODY = 4 * 1024 * 1024;
const MAX_FILE = 1024 * 1024;

const CLAUDE_ENVIRONMENTS_URL = "https://api.anthropic.com/v1/environment_providers";
const CODEX_ENVIRONMENTS_URL = "https://chatgpt.com/backend-api/wham/environments";

const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
const text = (value: unknown) =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;

/** The list in a reply: the body itself or its first array under a usual key. */
const listOf = (body: unknown): ReadonlyArray<unknown> | undefined => {
  if (Array.isArray(body)) return body;
  const object = record(body);
  if (!object) return undefined;
  for (const key of ["environments", "data", "items", "results"])
    if (Array.isArray(object[key])) return object[key] as ReadonlyArray<unknown>;
  return undefined;
};

const parse = (body: string): unknown => {
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
};

/** Claude Code's environments, as `/remote-env` lists them: name, id and kind. */
export const parseClaudeEnvironments = (
  body: string,
): ReadonlyArray<CloudEnvironment> | undefined =>
  listOf(parse(body))?.flatMap((item): ReadonlyArray<CloudEnvironment> => {
    const entry = record(item);
    const id = text(entry?.environment_id) ?? text(entry?.id);
    if (!entry || !id) return [];
    return [
      {
        cloud: "claude",
        id,
        name: text(entry.name) ?? text(entry.display_name) ?? id,
        kind: text(entry.kind) ?? text(entry.type) ?? null,
        pinned: false,
      },
    ];
  });

/** Codex cloud environments, as the Codex app lists them: id, label and pin. */
export const parseCodexEnvironments = (body: string): ReadonlyArray<CloudEnvironment> | undefined =>
  listOf(parse(body))?.flatMap((item): ReadonlyArray<CloudEnvironment> => {
    const entry = record(item);
    const id = text(entry?.id) ?? text(entry?.environment_id);
    if (!entry || !id) return [];
    return [
      {
        cloud: "codex",
        id,
        name: text(entry.label) ?? text(entry.name) ?? id,
        kind: null,
        pinned: entry.is_pinned === true,
      },
    ];
  });

/** Self-hosted Claude environments are named with `--environment`; others become the default. */
export const isSelfHostedClaudeKind = (kind: string | null | undefined) =>
  kind !== null && kind !== undefined && /self|byoc|bridge|remote|runner|pool/i.test(kind);

const readJson = Effect.fn("CloudEnvironments.readJson")(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  const info = yield* fs.stat(file).pipe(Effect.option);
  if (info._tag === "None" || Number(info.value.size) > MAX_FILE) return undefined;
  const contents = yield* fs.readFileString(file).pipe(Effect.option);
  return contents._tag === "Some" ? record(parse(contents.value)) : undefined;
});

/** GETs a list with a sign-in token; the token never follows a redirect. */
const getList = Effect.fn("CloudEnvironments.getList")(
  function* (url: string, headers: Record<string, string>) {
    const http = yield* HttpClient.HttpClient;
    const response = yield* http
      .execute(HttpClientRequest.get(url).pipe(HttpClientRequest.setHeaders(headers)))
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "manual" }),
        Effect.mapError(() => "did not answer"),
      );
    const body = yield* response.text.pipe(Effect.mapError(() => "sent an unreadable answer"));
    if (response.status !== 200) return yield* Effect.fail(`answered HTTP ${response.status}`);
    return body.length > MAX_BODY ? "" : body;
  },
  Effect.timeoutOrElse({
    duration: "20 seconds",
    orElse: () => Effect.fail("did not answer in time"),
  }),
);

/** Lists Claude's environments with the sign-in in a Claude config folder. */
export const listClaude = Effect.fn("CloudEnvironments.listClaude")(function* (input: {
  readonly configDir: string;
  readonly token: string | undefined;
}) {
  const path = yield* Path.Path;
  if (!input.token) return yield* Effect.fail("Claude Code is not signed in to claude.ai.");
  // The organization Claude Code's sign-in belongs to, from its own config beside the folder.
  const config =
    (yield* readJson(path.join(input.configDir, ".claude.json"))) ??
    (yield* readJson(path.join(path.dirname(input.configDir), ".claude.json")));
  const organization = text(record(config?.oauthAccount)?.organizationUuid);
  const body = yield* getList(CLAUDE_ENVIRONMENTS_URL, {
    authorization: `Bearer ${input.token}`,
    "anthropic-version": "2023-06-01",
    "anthropic-beta": "environments-2025-11-01",
    "anthropic-client-platform": "claude_code_cli",
    ...(organization ? { "x-organization-uuid": organization } : {}),
  }).pipe(Effect.mapError((reason) => `Claude ${reason} for the environment list.`));
  const environments = parseClaudeEnvironments(body);
  if (environments === undefined)
    return yield* Effect.fail("Claude's answer held no environment list.");
  return environments;
});

/** Lists Codex cloud environments with the ChatGPT sign-in in a Codex home's auth.json. */
const codexListBody = Effect.fn("CloudEnvironments.codexListBody")(function* (codexHome: string) {
  const path = yield* Path.Path;
  const auth = yield* readJson(path.join(codexHome, "auth.json"));
  const tokens = record(auth?.tokens);
  const token = text(tokens?.access_token);
  if (!token) return yield* Effect.fail("Codex is not signed in with ChatGPT.");
  const account = text(tokens?.account_id);
  const body = yield* getList(CODEX_ENVIRONMENTS_URL, {
    Authorization: `Bearer ${token}`,
    originator: "codex_cli_rs",
    ...(account ? { "ChatGPT-Account-Id": account } : {}),
  }).pipe(Effect.mapError((reason) => `ChatGPT ${reason} for the Codex environment list.`));
  return body;
});

export const listCodex = Effect.fn("CloudEnvironments.listCodex")(function* (codexHome: string) {
  const environments = parseCodexEnvironments(yield* codexListBody(codexHome));
  if (environments === undefined)
    return yield* Effect.fail("ChatGPT's answer held no Codex environment list.");
  return environments.toSorted((left, right) => Number(right.pinned) - Number(left.pinned));
});

/** Repository inference must not choose between environments sharing the same remote. */
export const uniqueCodexRepository = (body: string, id: string) => {
  const entries = listOf(parse(body))?.map(record);
  const selected = entries?.find(
    (entry) => (text(entry?.id) ?? text(entry?.environment_id)) === id,
  );
  if (!entries || !selected || !Array.isArray(selected.repos) || selected.repos.length !== 1)
    return undefined;
  const key = text(selected.repos[0]);
  if (!key || !/^github-\d+$/.test(key)) return undefined;
  if (
    entries.some(
      (entry) => entry !== selected && (!Array.isArray(entry?.repos) || entry.repos.includes(key)),
    )
  )
    return undefined;
  const repo = record(record(selected.repo_map)?.[key]);
  const name = text(repo?.repository_full_name);
  return name && /^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(name) && !/\/\.{1,2}$/.test(name)
    ? name
    : undefined;
};

export const codexRepository = (home: string, id: string) =>
  codexListBody(home).pipe(Effect.map((body) => uniqueCodexRepository(body, id)));
