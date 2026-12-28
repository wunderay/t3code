import { resolveProviderProbeTimeoutMs } from "@t3tools/provider-core/server/snapshotProbe";
import * as NodeURL from "node:url";

import type { ChatAttachment } from "@t3tools/contracts/chatAttachment";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { ProviderApprovalDecision } from "@t3tools/contracts/providerPolicy";
import type {
  Agent,
  Command,
  FilePartInput,
  OpencodeClient,
  ProviderListResponse,
  QuestionAnswer,
  QuestionRequest,
} from "@opencode-ai/sdk/v2";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as P from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Base64Url from "effect/encoding/Base64Url";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { signalProcessGroup } from "@t3tools/provider-core/server/processGroup";
import { isWindowsCommandNotFound } from "@t3tools/provider-core/server/snapshotProbe";
import * as OpenCodeServerLedger from "./OpenCodeServerLedger.ts";
import { localOllamaEndpoint, localServerEndpoint, loopbackUrl } from "./OllamaRuntime.ts";
import { collectStreamAsString } from "@t3tools/provider-core/server/snapshotProbe";
import * as NetService from "@t3tools/shared/Net";
import { AgentIsolation } from "@t3tools/shared/AgentIsolation";
import { trackAgentProcess, AgentScope } from "@t3tools/shared/AgentScope";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  DEFAULT_VARIANT_CHOICE_ID,
  getModelSelectionStringOptionValue,
} from "@t3tools/shared/model";
import { parseSemver } from "@t3tools/shared/semver";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
const encodeUnknownJsonStringExit = Schema.encodeUnknownExit(Schema.fromJsonString(Schema.Unknown));
const OPENCODE_EMPTY_CONFIG_CONTENT = "{}";

const OPENCODE_HEALTH_TIMEOUT_MS = 5_000;

const OpenCodeHealthSchema = Schema.Struct({
  healthy: Schema.Literal(true),
  version: Schema.String,
});
const decodeOpenCodeHealth = Schema.decodeUnknownEffect(OpenCodeHealthSchema);

function resolveOpenCodeConfigContent(
  inputEnvironment: Readonly<Record<string, string | undefined>> | undefined,
  inheritedEnvironment: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return (
    inputEnvironment?.OPENCODE_CONFIG_CONTENT ??
    inheritedEnvironment.OPENCODE_CONFIG_CONTENT ??
    OPENCODE_EMPTY_CONFIG_CONTENT
  );
}

/** Given only for a thread whose provider process would start sandboxed now. */
export interface OpenCodeIsolation {
  readonly threadId: string;
  readonly cwd: string;
  /** The thread's project and attached folders, which it may read. */
  readonly folders?: ReadonlyArray<string> | undefined;
  /** The worktree holding `cwd`, when the thread works in a package inside it. */
  readonly root?: string | undefined;
  /** OpenCode configuration the owner wrote, whose providers' endpoints the server reaches. */
  readonly configs?: ReadonlyArray<string> | undefined;
}

/** Why a thread on a server at a configured address is not sandboxed. */
export const EXTERNAL_SERVER =
  "its OpenCode server is one T3 Code is given the address of (Server URL) and did not start";

/** OpenCode configuration text, JSON with comments and trailing commas; undefined if it is not. */
const parseOpenCodeConfig = (text: string): Record<string, unknown> | undefined => {
  try {
    const config: unknown = JSON.parse(
      text
        // A byte-order mark, which Windows editors and PowerShell write and OpenCode reads past.
        .replace(/^\uFEFF/, "")
        .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, quoted) => quoted ?? "")
        .replace(/("(?:[^"\\]|\\.)*")|,(\s*[}\]])/g, (_, quoted, close) => quoted ?? close),
    );
    return P.isObject(config) ? (config as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

/** A provider's endpoint (`provider.<id>.options.baseURL`) in OpenCode configuration. */
export interface OpenCodeEndpoint {
  readonly provider: string;
  /** With its port written out. */
  readonly baseURL: string;
  /** `host:port`, as a sandbox's network rules name it. */
  readonly host: string;
  /** It is on this machine: a local model's server. */
  readonly local: boolean;
}

/**
 * The provider endpoints in OpenCode configuration texts, later texts first: a model served on
 * this machine or by a host of the owner's is reached from a sandbox only when named.
 */
export function openCodeEndpoints(configs: ReadonlyArray<string>): ReadonlyArray<OpenCodeEndpoint> {
  const endpoints = new Map<string, OpenCodeEndpoint>();
  for (const text of configs.toReversed()) {
    const providers = parseOpenCodeConfig(text)?.provider;
    if (!P.isObject(providers)) continue;
    for (const [provider, entry] of Object.entries(providers)) {
      const options = P.isObject(entry) && "options" in entry ? entry.options : undefined;
      const baseURL = P.isObject(options) && "baseURL" in options ? options.baseURL : undefined;
      const url = typeof baseURL === "string" ? URL.parse(baseURL) : null;
      if (url === null || (url.protocol !== "https:" && url.protocol !== "http:")) continue;
      if (endpoints.has(provider)) continue;
      const port = url.port || (url.protocol === "https:" ? "443" : "80");
      endpoints.set(provider, {
        provider,
        baseURL: `${url.protocol}//${url.hostname}:${port}${url.pathname}${url.search}`,
        host: `${url.hostname}:${port}`,
        local: loopbackUrl(url.href) !== null,
      });
    }
  }
  return [...endpoints.values()];
}

/**
 * Inline configuration that also states the owner's local endpoints, with their ports. A
 * sandbox rewrites this machine's addresses in what a launch itself says, and the files a
 * local model's endpoint is usually written in are not the launch's.
 */
export function withLocalEndpoints(
  content: string,
  endpoints: ReadonlyArray<OpenCodeEndpoint>,
): string {
  const config = parseOpenCodeConfig(content);
  const local = endpoints.filter((endpoint) => endpoint.local);
  if (config === undefined || local.length === 0) return content;
  const providers = P.isObject(config.provider) ? (config.provider as Record<string, unknown>) : {};
  for (const endpoint of local) {
    const entry = P.isObject(providers[endpoint.provider])
      ? (providers[endpoint.provider] as Record<string, unknown>)
      : {};
    providers[endpoint.provider] = {
      ...entry,
      options: { ...(P.isObject(entry.options) ? entry.options : {}), baseURL: endpoint.baseURL },
    };
  }
  return JSON.stringify({ ...config, provider: providers });
}

/** A URL of this machine as a server in a sandbox reaches it: under the sandbox's name for it. */
export function reachedFromSandbox(url: string, thisMachine: string | undefined): string {
  const parsed = thisMachine === undefined ? null : URL.parse(url);
  if (parsed === null || loopbackUrl(url) === null) return url;
  parsed.hostname = thisMachine!;
  return parsed.href;
}

/**
 * The reverse, for a URL a server in a sandbox reports: its configuration names a local
 * model's server by the sandbox's name, and T3 Code finds and starts that server here.
 */
export function reachedOnThisMachine(url: string, thisMachine: string | undefined): string {
  const parsed = thisMachine === undefined ? null : URL.parse(url);
  if (parsed === null || parsed.hostname !== thisMachine) return url;
  parsed.hostname = "127.0.0.1";
  return parsed.href;
}

/**
 * The OpenCode configuration the owner wrote for every project: the files of their config
 * folders and the one OPENCODE_CONFIG names. A project's own is left out, as its thread writes
 * it; a sandbox only reads these.
 */
export const readOpenCodeUserConfigs = Effect.fn("OpenCodeRuntime.readOpenCodeUserConfigs")(
  function* (
    environment: NodeJS.ProcessEnv | undefined,
    /** The thread's folders: a file that lies in one is the thread's to write, so not read. */
    threadFolders: ReadonlyArray<string> = [],
  ) {
    const fs = yield* FileSystem.FileSystem;
    const env = environment ?? (yield* HostProcess.Environment);
    // Joined with "/", which every system this runs on reads.
    const homeDirectory = yield* HostProcess.HomeDirectory;
    const names = ["opencode.json", "opencode.jsonc", "config.json"];
    // In the order OpenCode applies them, a later one over an earlier: it reads
    // OPENCODE_CONFIG_DIR as well as, not in place of, the config folder.
    const files = [
      ...names.map(
        (name) =>
          `${env.XDG_CONFIG_HOME || `${env.HOME || env.USERPROFILE || homeDirectory}/.config`}/opencode/${name}`,
      ),
      ...(env.OPENCODE_CONFIG ? [env.OPENCODE_CONFIG] : []),
      ...(env.OPENCODE_CONFIG_DIR ? names.map((name) => `${env.OPENCODE_CONFIG_DIR}/${name}`) : []),
    ];
    // Compared as Windows compares names, which is the stricter reading everywhere else.
    const plain = (name: string) => name.replaceAll("\\", "/").toLowerCase();
    const real = (name: string) =>
      fs.realPath(name).pipe(
        Effect.map(plain),
        Effect.orElseSucceed(() => plain(name)),
      );
    const theirs = yield* Effect.forEach(threadFolders, real);
    const texts = yield* Effect.forEach(files, (file) =>
      Effect.gen(function* () {
        const resolved = yield* real(file);
        if (theirs.some((folder) => resolved === folder || resolved.startsWith(`${folder}/`))) {
          return undefined;
        }
        return yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => undefined));
      }),
    );
    return texts.filter((text) => text !== undefined);
  },
);

export function resolveOpenCodeServerPassword(
  input: {
    readonly external: boolean;
    readonly serverPassword?: string;
    readonly environment?: Readonly<Record<string, string | undefined>>;
  },
  inheritedEnvironment: Readonly<Record<string, string | undefined>> = process.env,
): string | undefined {
  if (input.serverPassword !== undefined) {
    return input.serverPassword;
  }
  if (input.external) {
    return undefined;
  }
  return input.environment === undefined
    ? inheritedEnvironment.OPENCODE_SERVER_PASSWORD
    : input.environment.OPENCODE_SERVER_PASSWORD;
}

const DEFAULT_OPENCODE_SERVER_TIMEOUT_MS = 30_000;
// The Windows sandbox signs in before the server starts. Sign-in alone can take over 30s.
const WINDOWS_SANDBOX_SERVER_TIMEOUT_MS = 120_000;
const DEFAULT_HOSTNAME = "127.0.0.1";
const OPENCODE_SERVER_STARTUP_MAX_OUTPUT_CHARS = 64 * 1024;
const OPENCODE_SERVER_EXIT_DRAIN_TIMEOUT = "500 millis";
const OPENCODE_SERVER_TERMINATE_GRACE = "1 second";
export interface OpenCodeServerProcess {
  readonly url: string;
  /** Set while it runs in a sandbox: the name it reaches this machine by. */
  readonly thisMachine?: string | undefined;
  readonly serverPassword?: string;
  readonly version: string;
  readonly isRunning: Effect.Effect<boolean>;
  readonly exitCode: Effect.Effect<number, never>;
}

export interface OpenCodeServerConnection {
  readonly url: string;
  /** Set while it runs in a sandbox: the name it reaches this machine by. */
  readonly thisMachine?: string | undefined;
  readonly serverPassword?: string;
  readonly version: string;
  readonly exitCode: Effect.Effect<number, never> | null;
  readonly external: boolean;
}

const OPENCODE_RUNTIME_ERROR_TAG = "OpenCodeRuntimeError";
const OpenCodeStartupFailureReason = Schema.Literal("databaseLocked");
export type OpenCodeStartupFailureReason = typeof OpenCodeStartupFailureReason.Type;

export class OpenCodeRuntimeError extends Schema.TaggedError<OpenCodeRuntimeError>()(
  OPENCODE_RUNTIME_ERROR_TAG,
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect()),
    detail: Schema.String,
    reason: Schema.optional(OpenCodeStartupFailureReason),
  },
) {}

// Classify stderr database locks at exit so callers need not parse diagnostics.
function classifyStartupExit(stderr: string): OpenCodeStartupFailureReason | undefined {
  return /SQLITE_BUSY|database is locked/i.test(stderr) ? "databaseLocked" : undefined;
}

export const isOpenCodeRuntimeError = (u: unknown): u is OpenCodeRuntimeError =>
  P.isTagged(u, OPENCODE_RUNTIME_ERROR_TAG);

function encodeJsonStringForDiagnostics(input: unknown): string | undefined {
  const result = encodeUnknownJsonStringExit(input);
  return Exit.isSuccess(result) ? result.value : undefined;
}

export function openCodeRuntimeErrorDetail(cause: unknown): string {
  if (isOpenCodeRuntimeError(cause)) return cause.detail;
  // Effect TimeoutError can have a non-string message.
  if (cause instanceof Error) {
    const message = cause.message;
    if (typeof message === "string") {
      const trimmedMessage = message.trim();
      if (trimmedMessage.length > 0) return trimmedMessage;
    }
  }
  if (cause && typeof cause === "object") {
    // SDK v2 throws response/request/error envelopes.
    const anyCause = cause as Record<string, unknown>;
    const status = (anyCause.response as { status?: number } | undefined)?.status;
    const body = anyCause.error ?? anyCause.data ?? anyCause.body;
    const encodedBody = encodeJsonStringForDiagnostics(body ?? cause);
    if (encodedBody) {
      return `status=${status ?? "?"} body=${encodedBody}`;
    }
  }
  return String(cause);
}

export const runOpenCodeSdk = <A>(
  operation: string,
  fn: (signal: AbortSignal) => Promise<A>,
): Effect.Effect<A, OpenCodeRuntimeError> =>
  Effect.tryPromise({
    try: fn,
    catch: (cause) =>
      new OpenCodeRuntimeError({ operation, detail: openCodeRuntimeErrorDetail(cause), cause }),
  }).pipe(Effect.withSpan(`opencode.${operation}`));

const verifyOpenCodeServerVersion = Effect.fn("verifyOpenCodeServerVersion")(function* (
  client: OpencodeClient,
  environment?: NodeJS.ProcessEnv,
) {
  const healthOption = yield* runOpenCodeSdk("global.health", (signal) =>
    client.global.health({ signal }),
  ).pipe(
    Effect.timeoutOption(
      resolveProviderProbeTimeoutMs("opencode", OPENCODE_HEALTH_TIMEOUT_MS, environment),
    ),
  );
  if (Option.isNone(healthOption)) {
    return yield* new OpenCodeRuntimeError({
      operation: "global.health",
      detail: "Timed out while checking the OpenCode server version.",
    });
  }

  const health = yield* decodeOpenCodeHealth(healthOption.value.data).pipe(
    Effect.mapError(
      (cause) =>
        new OpenCodeRuntimeError({
          operation: "global.health",
          detail: "OpenCode server returned an invalid health response.",
          cause,
        }),
    ),
  );
  if (parseSemver(health.version) === null) {
    return yield* new OpenCodeRuntimeError({
      operation: "global.health",
      detail: "OpenCode server returned an invalid version.",
    });
  }
  return health.version;
});

export interface OpenCodeCommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly code: number;
}

export interface OpenCodeInventory {
  readonly providerList: ProviderListResponse;
  readonly agents: ReadonlyArray<Agent>;
  readonly skills: ReadonlyArray<OpenCodeSkill>;
  readonly commands?: ReadonlyArray<OpenCodeSlashCommand>;
}

export type OpenCodeSlashCommand = Pick<Command, "name" | "description" | "source" | "hints">;

export const loadOpenCodeCommands = (client: OpencodeClient, requestSignal?: AbortSignal) =>
  runOpenCodeSdk("command.list", (signal) =>
    client.command.list(undefined, {
      signal: requestSignal === undefined ? signal : AbortSignal.any([signal, requestSignal]),
    }),
  ).pipe(
    Effect.map((result): ReadonlyArray<OpenCodeSlashCommand> =>
      (result.data ?? []).map(({ name, description, source, hints }) => ({
        name,
        ...(description === undefined ? {} : { description }),
        ...(source === undefined ? {} : { source }),
        hints,
      })),
    ),
  );

const loadOpenCodeProviders = (client: OpencodeClient) =>
  runOpenCodeSdk("provider.list", (signal) => client.provider.list(undefined, { signal })).pipe(
    Effect.filterMapOrFail(
      (list) =>
        list.data
          ? Result.succeed(list.data)
          : Result.fail(
              new OpenCodeRuntimeError({
                operation: "provider.list",
                detail: "OpenCode provider list was empty.",
              }),
            ),
      (result) => result,
    ),
  );

const loadOpenCodeAgents = (client: OpencodeClient) =>
  runOpenCodeSdk("app.agents", (signal) => client.app.agents(undefined, { signal })).pipe(
    Effect.map((result): ReadonlyArray<Agent> => result.data ?? []),
  );

/** The providers and agents OpenCode resolves for the client's directory. Fails if either read does. */
export const loadOpenCodeProviderCatalog = Effect.fn("OpenCodeRuntime.loadOpenCodeProviderCatalog")(
  (client: OpencodeClient) =>
    Effect.all(
      { providerList: loadOpenCodeProviders(client), agents: loadOpenCodeAgents(client) },
      { concurrency: "unbounded" },
    ),
);

export interface ParsedOpenCodeModelSlug {
  readonly providerID: string;
  readonly modelID: string;
}

export interface OpenCodeCatalogModel {
  readonly variants: ReadonlySet<string>;
  readonly contextWindow: number | undefined;
  /** Set when the model is served by an Ollama on this host. */
  readonly localOllama?: { readonly endpoint: string; readonly runtimeModel: string };
  /** Set when the model is served by another server on this host. */
  readonly localServer?: {
    readonly endpoint: string;
    readonly runtimeModel: string;
    readonly runtime: string;
  };
  readonly limit:
    | { readonly context: number; readonly input?: number; readonly output: number }
    | undefined;
}

const localModelAt = (
  model: ParsedOpenCodeModelSlug,
  baseUrl: string | undefined,
  runtimeModel: string,
): Pick<OpenCodeCatalogModel, "localOllama" | "localServer"> => {
  const served = { providerID: model.providerID, baseUrl };
  const endpoint = localOllamaEndpoint(served);
  const server = localServerEndpoint(served);
  return {
    ...(endpoint === null ? {} : { localOllama: { endpoint, runtimeModel } }),
    ...(server === null
      ? {}
      : { localServer: { endpoint: server, runtimeModel, runtime: model.providerID } }),
  };
};

/**
 * The server on this machine that the owner's OpenCode configuration names for a model's
 * provider. A server's own catalog is not relied on alone: one just started lists no models.
 */
export const readConfiguredLocalModel = Effect.fn("OpenCodeRuntime.readConfiguredLocalModel")(
  function* (model: ParsedOpenCodeModelSlug, environment: NodeJS.ProcessEnv | undefined) {
    const configs = yield* readOpenCodeUserConfigs(environment);
    const configured = openCodeEndpoints([
      ...configs,
      resolveOpenCodeConfigContent(environment),
    ]).find((endpoint) => endpoint.provider === model.providerID);
    return localModelAt(model, configured?.baseURL, model.modelID);
  },
);

export type OpenCodeVariantCache = Map<string, OpenCodeCatalogModel | undefined>;

/** The model's catalog entry; a failed read returns undefined and is not cached. */
export const readOpenCodeCatalogModel = Effect.fnUntraced(function* (
  client: OpencodeClient,
  model: ParsedOpenCodeModelSlug,
  abortSignal?: AbortSignal,
  cache?: OpenCodeVariantCache,
  thisMachine?: string,
) {
  const key = `${model.providerID}/${model.modelID}`;
  if (cache?.has(key)) return cache.get(key);

  const response = yield* runOpenCodeSdk("provider.list", (signal) =>
    client.provider.list(undefined, {
      signal: abortSignal ? AbortSignal.any([signal, abortSignal]) : signal,
    }),
  ).pipe(
    Effect.timeout("10 seconds"),
    Effect.orElseSucceed(() => undefined),
  );
  if (response?.data === undefined) return undefined;

  const provider = response.data.all.find((candidate) => candidate.id === model.providerID);
  const catalogModel = provider?.models[model.modelID];
  const baseURL = provider?.options?.baseURL;
  const baseUrl = typeof baseURL === "string" ? baseURL : catalogModel?.api?.url;
  const entry: OpenCodeCatalogModel | undefined = catalogModel && {
    variants: new Set(Object.keys(catalogModel.variants ?? {})),
    contextWindow: catalogModel.limit?.input ?? catalogModel.limit?.context,
    ...localModelAt(
      model,
      baseUrl && reachedOnThisMachine(baseUrl, thisMachine),
      catalogModel.api?.id || model.modelID,
    ),
    limit: catalogModel.limit,
  };
  // Keep only what this model needs; provider.list can return several megabytes.
  cache?.set(key, entry);
  return entry;
});

export const resolveOpenCodeVariant = Effect.fnUntraced(function* (
  client: OpencodeClient,
  model: ParsedOpenCodeModelSlug | undefined,
  variant: string | undefined,
  abortSignal?: AbortSignal,
  cache?: OpenCodeVariantCache,
  thisMachine?: string,
) {
  if (!variant || !model) return variant;
  // Only a confirmed catalog mismatch can invalidate a persisted selection.
  const entry = yield* readOpenCodeCatalogModel(client, model, abortSignal, cache, thisMachine);
  return entry !== undefined && !entry.variants.has(variant) ? undefined : variant;
});

export interface OpenCodeSkill {
  readonly name?: string | null;
  readonly description?: string | null;
  readonly location?: string | null;
}

export class OpenCodeRuntime extends Context.Service<
  OpenCodeRuntime,
  {
    /** Closing the caller's scope kills the child. */
    readonly startOpenCodeServerProcess: (input: {
      readonly binaryPath: string;
      readonly directory: string;
      readonly serverPassword?: string;
      readonly environment?: NodeJS.ProcessEnv;
      readonly port?: number;
      readonly hostname?: string;
      readonly timeoutMs?: number;
      readonly verify?: (url: string) => Effect.Effect<string, OpenCodeRuntimeError>;
      /** Starts it in this thread's sandbox while thread isolation is on. */
      readonly isolation?: OpenCodeIsolation;
    }) => Effect.Effect<OpenCodeServerProcess, OpenCodeRuntimeError, Scope.Scope>;
    readonly connectToOpenCodeServer: (input: {
      readonly binaryPath: string;
      readonly directory: string;
      readonly serverUrl?: string | null;
      readonly serverPassword?: string;
      readonly environment?: NodeJS.ProcessEnv;
      readonly port?: number;
      readonly hostname?: string;
      readonly timeoutMs?: number;
      /** Starts the server T3 Code runs in this thread's sandbox while thread isolation is on. */
      readonly isolation?: OpenCodeIsolation;
    }) => Effect.Effect<OpenCodeServerConnection, OpenCodeRuntimeError, Scope.Scope>;
    readonly runOpenCodeCommand: (input: {
      readonly binaryPath: string;
      readonly args: ReadonlyArray<string>;
      readonly environment?: NodeJS.ProcessEnv;
      readonly cwd?: string;
    }) => Effect.Effect<OpenCodeCommandResult, OpenCodeRuntimeError>;
    readonly createOpenCodeSdkClient: (input: {
      readonly baseUrl: string;
      readonly directory: string;
      readonly serverPassword?: string;
    }) => Effect.Effect<OpencodeClient, OpenCodeRuntimeError>;
    readonly loadOpenCodeInventory: (
      client: OpencodeClient,
    ) => Effect.Effect<OpenCodeInventory, OpenCodeRuntimeError>;
    readonly loadOpenCodeSkills: (
      client: OpencodeClient,
    ) => Effect.Effect<ReadonlyArray<OpenCodeSkill>, OpenCodeRuntimeError>;
  }
>()("@t3tools/provider-opencode/server/OpenCodeRuntime") {}

export function parseServerUrlFromOutput(output: string): string | null {
  // The last element is an unfinished line; a chunk can end mid-URL.
  for (const line of output.split("\n").slice(0, -1)) {
    const match = line.match(/server listening on\s+(https?:\/\/[^\s]+)/i);
    if (match?.[1]) return match[1];
  }
  return null;
}

export function parseOpenCodeModelSlug(
  slug: string | null | undefined,
): ParsedOpenCodeModelSlug | null {
  if (typeof slug !== "string") {
    return null;
  }

  const trimmed = slug.trim();
  const separator = trimmed.indexOf("/");
  if (separator <= 0 || separator === trimmed.length - 1) {
    return null;
  }

  return {
    providerID: trimmed.slice(0, separator),
    modelID: trimmed.slice(separator + 1),
  };
}

export function openCodeVariant(selection: ModelSelection): string | undefined {
  const variant = getModelSelectionStringOptionValue(selection, "variant");
  return variant === DEFAULT_VARIANT_CHOICE_ID ? undefined : variant;
}

export function openCodeQuestionId(
  index: number,
  question: QuestionRequest["questions"][number],
): string {
  const header = question.header
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-");
  return header.length > 0 ? `question-${index}-${header}` : `question-${index}`;
}

// OpenCode inlines only text/plain; other text MIME parts reach APIs that reject them.
const OPENCODE_NATIVE_IMAGE_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const OPENCODE_NATIVE_FILE_PART_MAX_BYTES = 20 * 1024 * 1024;

function isOpenCodeNativeFilePart(input: {
  readonly mimeType: string;
  readonly sizeBytes: number;
}): boolean {
  if (input.sizeBytes > OPENCODE_NATIVE_FILE_PART_MAX_BYTES) {
    return false;
  }
  const normalized = input.mimeType.trim().toLowerCase();
  return (
    OPENCODE_NATIVE_IMAGE_MIMES.has(normalized) ||
    normalized === "text/plain" ||
    normalized === "application/pdf"
  );
}

export const toOpenCodeFileParts = Effect.fn("OpenCodeRuntime.toOpenCodeFileParts")(
  function* (input: {
    readonly attachments: ReadonlyArray<ChatAttachment> | undefined;
    readonly resolveAttachmentPath: (attachment: ChatAttachment) => string | null;
    /** Where the thread's sandboxed server reads the file: its own path when absent. */
    readonly share?: ((path: string) => Effect.Effect<string>) | undefined;
    readonly fileSystem: FileSystem.FileSystem;
  }) {
    const parts: Array<FilePartInput> = [];

    for (const attachment of input.attachments ?? []) {
      if (
        attachment.type === "file" &&
        "source" in attachment &&
        attachment.source?._tag === "pasted-text"
      ) {
        continue;
      }
      if (!isOpenCodeNativeFilePart(attachment)) {
        continue;
      }
      const attachmentPath = input.resolveAttachmentPath(attachment);
      if (!attachmentPath) {
        continue;
      }

      // OpenCode inlines the file under `mime`; Anthropic rejects a type that disagrees with the bytes.
      const sniffedMimeType = OPENCODE_NATIVE_IMAGE_MIMES.has(
        attachment.mimeType.trim().toLowerCase(),
      )
        ? yield* input.fileSystem.stream(attachmentPath, { bytesToRead: 12 }).pipe(
            Stream.runCollect,
            Effect.map((chunks) => imageMimeTypeFromBytes(Buffer.concat(chunks))),
            Effect.orElseSucceed(() => null),
          )
        : null;
      parts.push({
        type: "file",
        mime: sniffedMimeType ?? attachment.mimeType,
        filename: attachment.name,
        url: NodeURL.pathToFileURL(yield* (input.share ?? Effect.succeed)(attachmentPath)).href,
      });
    }

    return parts;
  },
);

export function toOpenCodePermissionReply(
  decision: ProviderApprovalDecision,
): "once" | "always" | "reject" {
  switch (decision) {
    // OpenCode 1.x keeps an "always" reply for every session of the project, not just this one.
    case "accept":
    case "acceptForSession":
      return "once";
    case "acceptAlways":
      return "always";
    case "decline":
    case "cancel":
    default:
      return "reject";
  }
}

export function toOpenCodeQuestionAnswers(
  request: QuestionRequest,
  answers: Record<string, unknown>,
): Array<QuestionAnswer> {
  return request.questions.map((question, index) => {
    const raw =
      answers[openCodeQuestionId(index, question)] ??
      answers[question.header] ??
      answers[question.question];
    if (Array.isArray(raw)) {
      return raw.filter((value): value is string => typeof value === "string");
    }
    if (typeof raw === "string") {
      return raw.trim().length > 0 ? [raw] : [];
    }
    return [];
  });
}

function ensureRuntimeError(
  operation: OpenCodeRuntimeError["operation"],
  detail: string,
  cause: unknown,
): OpenCodeRuntimeError {
  return isOpenCodeRuntimeError(cause)
    ? cause
    : new OpenCodeRuntimeError({ operation, detail, cause });
}

const makeOpenCodeRuntime = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const netService = yield* NetService.NetService;
  const hostPlatform = yield* HostProcess.Platform;
  const serverLedger = yield* OpenCodeServerLedger.OpenCodeServerLedger;
  const agentScope = yield* AgentScope;
  const agentIsolation = yield* AgentIsolation;
  const hostEnvironment = yield* HostProcess.Environment;
  const random = yield* SecureRandom.SecureRandom;
  // npm's Windows shim lets the child escape libuv kill-on-close; run its executable directly.
  const resolveCommand = (command: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
    resolveSpawnCommand(command, args, { ...(env ? { env } : {}), bypassNpmShim: true });

  const runOpenCodeCommand: OpenCodeRuntime["Service"]["runOpenCodeCommand"] = Effect.fn(
    "OpenCodeRuntime.runOpenCodeCommand",
  )(
    function* (input) {
      const spawnCommand = yield* resolveCommand(input.binaryPath, input.args, input.environment);
      const child = yield* spawner.spawn(
        ChildProcess.make(spawnCommand.command, spawnCommand.args, {
          detached: hostPlatform !== "win32",
          shell: spawnCommand.shell,
          ...(input.cwd ? { cwd: input.cwd } : {}),
          ...(input.environment ? { env: input.environment } : { extendEnv: true }),
        }),
      );
      const terminateCommandGroup =
        hostPlatform === "win32"
          ? child.kill({ killSignal: "SIGKILL" }).pipe(Effect.asVoid)
          : Effect.sync(() => {
              try {
                signalProcessGroup(Number(child.pid), "SIGKILL");
              } catch {}
            });
      yield* Effect.addFinalizer(() => terminateCommandGroup.pipe(Effect.ignore));
      const [stdout, stderr, code] = yield* Effect.all(
        [collectStreamAsString(child.stdout), collectStreamAsString(child.stderr), child.exitCode],
        { concurrency: "unbounded" },
      );
      const exitCode = Number(code);
      if (yield* isWindowsCommandNotFound(exitCode, stderr)) {
        return yield* new OpenCodeRuntimeError({
          operation: "runOpenCodeCommand",
          detail: `spawn ${input.binaryPath} ENOENT`,
        });
      }
      return {
        stdout,
        stderr,
        code: exitCode,
      } satisfies OpenCodeCommandResult;
    },
    (effect, input) =>
      effect.pipe(
        Effect.scoped,
        Effect.mapError((cause) =>
          ensureRuntimeError(
            "runOpenCodeCommand",
            `Failed to execute '${input.binaryPath} ${input.args.join(" ")}': ${openCodeRuntimeErrorDetail(cause)}`,
            cause,
          ),
        ),
      ),
  );

  const createOpenCodeSdkClient: OpenCodeRuntime["Service"]["createOpenCodeSdkClient"] = Effect.fn(
    "OpenCodeRuntime.createOpenCodeSdkClient",
  )(function* (input) {
    const { createOpencodeClient } = yield* Effect.tryPromise({
      try: () => import("@opencode-ai/sdk/v2"),
      catch: (cause) =>
        new OpenCodeRuntimeError({
          operation: "createOpenCodeSdkClient",
          detail: "Failed to load the OpenCode SDK.",
          cause,
        }),
    });
    return createOpencodeClient({
      baseUrl: input.baseUrl,
      directory: input.directory,
      ...(input.serverPassword
        ? {
            headers: {
              Authorization: `Basic ${Buffer.from(`opencode:${input.serverPassword}`, "utf8").toString("base64")}`,
            },
          }
        : {}),
      throwOnError: true,
    });
  });

  const startServerAttempt: OpenCodeRuntime["Service"]["startOpenCodeServerProcess"] = Effect.fn(
    "OpenCodeRuntime.startServerAttempt",
  )(function* (input) {
    const runtimeScope = yield* Scope.Scope;

    const hostname = input.hostname ?? DEFAULT_HOSTNAME;
    const port =
      input.port ??
      (yield* netService.findAvailablePort(0).pipe(
        Effect.mapError(
          (cause) =>
            new OpenCodeRuntimeError({
              operation: "startOpenCodeServerProcess",
              detail: `Failed to find available port: ${openCodeRuntimeErrorDetail(cause)}`,
              cause,
            }),
        ),
      ));
    const args = ["serve", `--hostname=${hostname}`, `--port=${port}`];
    // A server T3 starts always has a password; without a configured one it is generated and
    // kept in memory.
    const serverPassword =
      resolveOpenCodeServerPassword({
        external: false,
        ...(input.serverPassword !== undefined ? { serverPassword: input.serverPassword } : {}),
        ...(input.environment !== undefined ? { environment: input.environment } : {}),
      }) || Base64Url.encode(yield* random.randomBytes(32));
    const configContent = resolveOpenCodeConfigContent(input.environment);
    const endpoints =
      input.isolation === undefined
        ? []
        : openCodeEndpoints([...(input.isolation.configs ?? []), configContent]);
    const serverEnv = {
      ...input.environment,
      OPENCODE_SERVER_PASSWORD: serverPassword,
      // The value is set explicitly (rather than relying on inheritance) because
      // `extendEnv` is false whenever `input.environment` is provided.
      OPENCODE_CONFIG_CONTENT: configContent,
    };
    // A thread's server starts in the thread's sandbox, released with the server; T3 Code still
    // reaches it on this machine's loopback, which no sandbox closes to a connection coming in.
    const isolated =
      input.isolation === undefined
        ? undefined
        : yield* agentIsolation
            .wrap({
              provider: "opencode",
              threadId: input.isolation.threadId,
              command: input.binaryPath,
              args,
              cwd: input.isolation.cwd,
              env: {
                ...(input.environment === undefined ? hostEnvironment : {}),
                ...serverEnv,
                OPENCODE_CONFIG_CONTENT: withLocalEndpoints(configContent, endpoints),
              },
              folders: input.isolation.folders,
              root: input.isolation.root,
              hosts: endpoints.map((endpoint) => endpoint.host),
            })
            .pipe(
              Effect.provideService(Scope.Scope, runtimeScope),
              Effect.mapError(
                (cause) =>
                  new OpenCodeRuntimeError({
                    operation: "startOpenCodeServerProcess",
                    detail: cause.detail,
                    cause,
                  }),
              ),
            );
    const scoped =
      isolated === undefined
        ? yield* agentScope.wrap({
            command: input.binaryPath,
            args,
            name: "opencode",
            env: input.environment,
            shared: true,
          })
        : undefined;
    const unit = scoped?.unit;
    const spawnCommand =
      scoped !== undefined
        ? yield* resolveCommand(scoped.command, scoped.args, input.environment)
        : { command: isolated!.command, args: isolated!.args, shell: false };

    // Scopes close in reverse order. Forking this before the group kill is
    // registered forgets the ledger entry only once the group is stopped.
    // Finalizers run in reverse order: reap detached work after terminating the server.
    if (unit !== undefined) {
      yield* Scope.addFinalizer(runtimeScope, agentScope.stop(unit));
    }
    const ledgerScope = yield* Scope.fork(runtimeScope);
    const child = yield* spawner
      .spawn(
        ChildProcess.make(spawnCommand.command, spawnCommand.args, {
          detached: hostPlatform !== "win32",
          shell: spawnCommand.shell,
          // A sandbox starts in its thread's folder, and says all it starts with.
          ...(isolated === undefined || input.isolation === undefined
            ? {}
            : { cwd: input.isolation.cwd }),
          env: isolated?.env ?? serverEnv,
          extendEnv: isolated === undefined && input.environment === undefined,
        }),
      )
      .pipe(
        Effect.provideService(Scope.Scope, runtimeScope),
        Effect.mapError(
          (cause) =>
            new OpenCodeRuntimeError({
              operation: "startOpenCodeServerProcess",
              detail: `Failed to spawn OpenCode server process: ${openCodeRuntimeErrorDetail(cause)}`,
              cause,
            }),
        ),
      );

    // Signals the server's own group and force-kills only what outlives the grace,
    // so a group that exits promptly does not hold up the scope that closes it.
    const terminateChild = child
      .kill({ killSignal: "SIGTERM", forceKillAfter: OPENCODE_SERVER_TERMINATE_GRACE })
      .pipe(Effect.ignore);
    // Registered before recording, so an interrupt while the ledger writes
    // still stops the group.
    yield* Scope.addFinalizer(runtimeScope, terminateChild);
    yield* trackAgentProcess(agentScope, runtimeScope, Number(child.pid), "opencode");
    if (unit !== undefined) yield* agentScope.hold(unit, Number(child.pid));
    const forgetServer = yield* serverLedger.track({ pid: Number(child.pid), port, args });
    yield* Scope.addFinalizer(ledgerScope, forgetServer);

    const stdoutRef = yield* Ref.make<string | null>("");
    const stderrRef = yield* Ref.make<string | null>("");
    const readyDeferred = yield* Deferred.make<string, OpenCodeRuntimeError>();

    const setReadyFromStdoutChunk = (chunk: string) =>
      Ref.modify(stdoutRef, (stdout) => {
        if (stdout === null) {
          return [null, null] as const;
        }
        const nextStdout = `${stdout}${chunk}`;
        return [
          parseServerUrlFromOutput(nextStdout),
          nextStdout.slice(-OPENCODE_SERVER_STARTUP_MAX_OUTPUT_CHARS),
        ] as const;
      }).pipe(
        Effect.flatMap((parsed) =>
          parsed ? Deferred.succeed(readyDeferred, parsed).pipe(Effect.ignore) : Effect.void,
        ),
      );

    const stdoutFiber = yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.runForEach(setReadyFromStdoutChunk),
      Effect.ignore,
      Effect.forkIn(runtimeScope),
    );
    const stderrFiber = yield* child.stderr.pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) =>
        Ref.update(stderrRef, (stderr) =>
          stderr === null
            ? null
            : `${stderr}${chunk}`.slice(-OPENCODE_SERVER_STARTUP_MAX_OUTPUT_CHARS),
        ),
      ),
      Effect.ignore,
      Effect.forkIn(runtimeScope),
    );

    const exitFiber = yield* child.exitCode.pipe(
      Effect.flatMap((code) =>
        Effect.gen(function* () {
          // Allow trailing diagnostics to drain, but descendants can keep pipes open.
          const drained = yield* Fiber.joinAll([stdoutFiber, stderrFiber]).pipe(
            Effect.timeoutOption(OPENCODE_SERVER_EXIT_DRAIN_TIMEOUT),
          );
          if (Option.isNone(drained)) {
            yield* Fiber.interruptAll([stdoutFiber, stderrFiber]);
          }
          const stdout = (yield* Ref.get(stdoutRef)) ?? "";
          const stderr = (yield* Ref.get(stderrRef)) ?? "";
          const exitCode = Number(code);
          const reason = classifyStartupExit(stderr);
          yield* Deferred.fail(
            readyDeferred,
            new OpenCodeRuntimeError({
              operation: "startOpenCodeServerProcess",
              ...(reason ? { reason } : {}),
              detail: [
                `OpenCode server exited before startup completed (code: ${String(exitCode)}).`,
                stdout.trim() ? `stdout:\n${stdout.trim()}` : null,
                stderr.trim() ? `stderr:\n${stderr.trim()}` : null,
              ]
                .filter(Boolean)
                .join("\n\n"),
              cause: { exitCode, stdout, stderr },
            }),
          ).pipe(Effect.ignore);
        }),
      ),
      Effect.ignore,
      Effect.forkIn(runtimeScope),
    );

    const timeoutMs =
      input.timeoutMs ??
      resolveProviderProbeTimeoutMs(
        "opencode",
        isolated !== undefined && hostPlatform === "win32"
          ? WINDOWS_SANDBOX_SERVER_TIMEOUT_MS
          : DEFAULT_OPENCODE_SERVER_TIMEOUT_MS,
        input.environment,
      );
    const readyExit = yield* Effect.exit(
      Deferred.await(readyDeferred).pipe(Effect.timeoutOption(timeoutMs)),
    );

    if (Exit.isFailure(readyExit) || Option.isNone(readyExit.value)) {
      yield* Fiber.interruptAll([stdoutFiber, stderrFiber, exitFiber]).pipe(Effect.ignore);
    }

    if (Exit.isFailure(readyExit)) {
      const squashed = Cause.squash(readyExit.cause);
      return yield* ensureRuntimeError(
        "startOpenCodeServerProcess",
        `Failed while waiting for OpenCode server startup: ${openCodeRuntimeErrorDetail(squashed)}`,
        squashed,
      );
    }

    const readyOption = readyExit.value;
    if (Option.isNone(readyOption)) {
      return yield* new OpenCodeRuntimeError({
        operation: "startOpenCodeServerProcess",
        detail: `Timed out waiting for OpenCode server start after ${timeoutMs}ms.`,
      });
    }

    // Keep draining both pipes until the process scope closes. Stopping the
    // readers can block OpenCode when its output buffers fill. Startup output
    // is no longer needed, so discard later output instead of retaining it.
    yield* Ref.set(stdoutRef, null);
    yield* Ref.set(stderrRef, null);

    const url = readyOption.value;
    const version = yield* (
      input.verify?.(url) ??
      createOpenCodeSdkClient({
        baseUrl: url,
        directory: input.directory,
        serverPassword,
      }).pipe(Effect.flatMap((client) => verifyOpenCodeServerVersion(client, input.environment)))
    );

    return {
      url,
      ...(isolated?.thisMachine === undefined ? {} : { thisMachine: isolated.thisMachine }),
      serverPassword,
      version,
      isRunning: child.isRunning.pipe(Effect.orElseSucceed(() => false)),
      exitCode: child.exitCode.pipe(
        Effect.map(Number),
        Effect.orElseSucceed(() => 0),
      ),
    } satisfies OpenCodeServerProcess;
  });

  const startOpenCodeServerProcess: OpenCodeRuntime["Service"]["startOpenCodeServerProcess"] =
    Effect.fn("OpenCodeRuntime.startOpenCodeServerProcess")(function* (input) {
      const ownerScope = yield* Scope.Scope;
      const attempt = Effect.gen(function* () {
        const attemptScope = yield* Scope.fork(ownerScope);
        return yield* startServerAttempt(input).pipe(
          Effect.provideService(Scope.Scope, attemptScope),
          Effect.onError((cause) => Scope.close(attemptScope, Exit.failCause(cause))),
        );
      });
      // Shared opencode.db locks are transient; retry those, not configuration/executable errors.
      return yield* attempt.pipe(
        Effect.retry({
          times: 3,
          schedule: Schedule.spaced("250 millis"),
          while: (error) => error.reason === "databaseLocked",
        }),
      );
    });

  const connectToOpenCodeServer: OpenCodeRuntime["Service"]["connectToOpenCodeServer"] = (
    input,
  ) => {
    const serverUrl = input.serverUrl?.trim();
    if (serverUrl) {
      const serverPassword = resolveOpenCodeServerPassword({
        external: true,
        ...(input.serverPassword !== undefined ? { serverPassword: input.serverPassword } : {}),
      });
      const reported =
        input.isolation === undefined || agentIsolation.unsandboxed === undefined
          ? Effect.void
          : agentIsolation
              .unsandboxed({
                provider: "opencode",
                threadId: input.isolation.threadId,
                reason: EXTERNAL_SERVER,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new OpenCodeRuntimeError({
                      operation: "connectToOpenCodeServer",
                      detail: cause.detail,
                      cause,
                    }),
                ),
              );
      return Effect.andThen(
        reported,
        createOpenCodeSdkClient({
          baseUrl: serverUrl,
          directory: input.directory,
          ...(serverPassword !== undefined ? { serverPassword } : {}),
        }).pipe(
          Effect.flatMap((client) => verifyOpenCodeServerVersion(client, input.environment)),
          Effect.map((version) => ({
            url: serverUrl,
            ...(serverPassword !== undefined ? { serverPassword } : {}),
            version,
            exitCode: null,
            external: true,
          })),
        ),
      );
    }

    return startOpenCodeServerProcess({
      binaryPath: input.binaryPath,
      directory: input.directory,
      ...(input.serverPassword !== undefined ? { serverPassword: input.serverPassword } : {}),
      ...(input.environment !== undefined ? { environment: input.environment } : {}),
      ...(input.port !== undefined ? { port: input.port } : {}),
      ...(input.hostname !== undefined ? { hostname: input.hostname } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
      ...(input.isolation !== undefined ? { isolation: input.isolation } : {}),
    }).pipe(
      Effect.map((server) => ({
        url: server.url,
        ...(server.thisMachine === undefined ? {} : { thisMachine: server.thisMachine }),
        ...(server.serverPassword !== undefined ? { serverPassword: server.serverPassword } : {}),
        version: server.version,
        exitCode: server.exitCode,
        external: false,
      })),
    );
  };

  const loadOpenCodeSkills: OpenCodeRuntime["Service"]["loadOpenCodeSkills"] = (client) =>
    runOpenCodeSdk("app.skills", (signal) => client.app.skills(undefined, { signal })).pipe(
      Effect.map((result) =>
        (result.data ?? []).map((skill) => ({
          name: skill.name,
          ...(skill.description === undefined ? {} : { description: skill.description }),
          location: skill.location,
        })),
      ),
    );
  const loadSkills = (client: OpencodeClient) =>
    loadOpenCodeSkills(client).pipe(Effect.orElseSucceed((): ReadonlyArray<OpenCodeSkill> => []));

  const loadOpenCodeInventory: OpenCodeRuntime["Service"]["loadOpenCodeInventory"] = (client) =>
    Effect.all(
      [
        loadOpenCodeProviders(client),
        loadOpenCodeAgents(client).pipe(Effect.orElseSucceed((): ReadonlyArray<Agent> => [])),
        loadSkills(client),
        loadOpenCodeCommands(client).pipe(Effect.orElseSucceed(() => [])),
      ],
      {
        concurrency: "unbounded",
      },
    ).pipe(
      Effect.map(([providerList, agents, skills, commands]) => ({
        providerList,
        agents,
        skills,
        commands,
      })),
    );

  return {
    startOpenCodeServerProcess,
    connectToOpenCodeServer,
    runOpenCodeCommand,
    createOpenCodeSdkClient,
    loadOpenCodeInventory,
    loadOpenCodeSkills,
  } satisfies OpenCodeRuntime["Service"];
});

export const layer = Layer.effect(OpenCodeRuntime, makeOpenCodeRuntime).pipe(
  Layer.provide(NetService.layer),
);
