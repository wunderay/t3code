// oxlint-disable-next-line effecttsgo/node-builtin-import -- verify file bytes before making a download available.
import * as NodeCrypto from "node:crypto";
import * as NodeZlib from "node:zlib";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatAttachment,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
} from "@t3tools/contracts/chatAttachment";
import type { CloudOffload } from "@t3tools/contracts/cloudSession";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  attachmentFileExtension,
  createDeterministicAttachmentId,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import * as ServerConfig from "../config.ts";
import { matchOrigin } from "../mcp/cloudOffload.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";

const INLINE = 12 * 1024;
const GZIP = 16 * 1024;
const EXPANDED = 1024 * 1024;
const MAX = PROVIDER_SEND_TURN_MAX_FILE_BYTES;
const sha256 = (data: Uint8Array | string) =>
  NodeCrypto.createHash("sha256").update(data).digest("hex");
const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
type Runner = ProcessRunner.ProcessRunner["Service"];
type Files = FileSystem.FileSystem;
type Input = { readonly name: string; readonly bytes: number; readonly path: string };
const localFile = (attachmentsDir: string, attachment: ChatAttachment) =>
  resolveAttachmentPath({ attachmentsDir, attachment });

const idFor = (threadId: ThreadId, key: string, name: string) => {
  const id = createDeterministicAttachmentId(threadId, key);
  return id ? id + "-" + attachmentFileExtension(name).slice(1) : undefined;
};

export const copyInputs = Effect.fn("CloudFiles.copyInputs")(function* (
  fs: Files,
  attachmentsDir: string,
  threadId: ThreadId,
  ids: readonly string[],
  owned: readonly ChatAttachment[],
) {
  return yield* Effect.forEach([...new Set(ids)], (requested) =>
    Effect.gen(function* () {
      const attachment = owned.find((a) => a.id === requested);
      const fail = () =>
        invalid("The requested attachment does not belong to this thread or could not be copied.");
      if (!attachment || attachment.sizeBytes > MAX) return yield* fail();
      const source = localFile(attachmentsDir, attachment);
      const id = idFor(threadId, requested, attachment.name);
      if (!id || !source) return yield* fail();
      const copy = { ...attachment, id };
      const target = localFile(attachmentsDir, copy);
      if (!target) return yield* fail();
      const saved = yield* fs.stat(target).pipe(Effect.option);
      if (Option.isSome(saved) && Number(saved.value.size) === attachment.sizeBytes) return copy;
      // T3 never rewrites a stored attachment, so both threads can share one file on disk.
      yield* fs.remove(target, { force: true }).pipe(
        Effect.andThen(fs.link(source, target)),
        Effect.catch(() => fs.copyFile(source, target)),
        Effect.mapError(fail),
      );
      return copy;
    }),
  );
});

// Fixed, so equal files make an equal commit and the machine user's identity stays private.
const TRANSFER_IDENTITY = Object.fromEntries(
  ["AUTHOR", "COMMITTER"].flatMap((role) => [
    [`GIT_${role}_NAME`, "T3 Cloud Transfer"],
    [`GIT_${role}_EMAIL`, "attachments@t3.invalid"],
    [`GIT_${role}_DATE`, "1000000000 +0000"],
  ]),
);

// REST sends a whole repository, or a file's content, to answer these; GraphQL sends one field.
const repositoryQuery = (
  repository: string,
  selection: string,
  jq: string,
  expression?: string,
) => {
  const [owner, name] = repository.split("/");
  return [
    "api",
    "graphql",
    "--hostname",
    "github.com",
    "-f",
    `query=query($o:String!,$n:String!${expression ? ",$e:String!" : ""}){repository(owner:$o,name:$n){${selection}}}`,
    "-f",
    `o=${owner}`,
    "-f",
    `n=${name}`,
    ...(expression ? ["-f", `e=${expression}`] : []),
    "--jq",
    jq,
  ];
};

const githubCommand = (
  runner: Runner,
  cwd: string,
  command: string,
  args: string[],
  stdin?: string,
) =>
  runner
    .run({
      command,
      args,
      cwd,
      stdin,
      timeout: "2 minutes",
      maxOutputBytes: 4096,
      env: { GIT_TERMINAL_PROMPT: "0", GH_PROMPT_DISABLED: "1", ...TRANSFER_IDENTITY },
      extendEnv: true,
    })
    .pipe(
      Effect.filterOrFail(
        (out) => out.code === 0,
        () => invalid("GitHub refused the transfer."),
      ),
      Effect.map((out) => out.stdout.trim()),
      Effect.mapError(() =>
        invalid(
          `Cloud attachment transfer failed during ${command} ${args[0]}. Check GitHub access and repository permissions.`,
        ),
      ),
    );

// A parentless commit contains just the selected blobs. Never stage, stash or switch the user's checkout.
const publishInputs = Effect.fn("CloudFiles.publishInputs")(function* (
  runner: Runner,
  cwd: string,
  route: CloudOffload,
  inputs: readonly Input[],
) {
  const repository = yield* matchOrigin(runner, cwd);
  if (
    repository !== route.repository ||
    (yield* githubCommand(
      runner,
      cwd,
      "gh",
      repositoryQuery(repository, "isPrivate", ".data.repository.isPrivate"),
    )) !== "true"
  )
    return yield* invalid(
      "Only a verified private GitHub origin can carry large cloud attachments.",
    );
  const git = (args: string[], body?: string) => githubCommand(runner, cwd, "git", args, body);
  const blobs = yield* Effect.forEach(inputs, (input) =>
    git(["hash-object", "-w", "--no-filters", "--", input.path]),
  );
  const rows = blobs.map((blob, i) => `100644 blob ${blob}\tinput-${i}\n`);
  const tree = yield* git(["mktree"], rows.join(""));
  const commit = yield* git([
    "-c",
    "i18n.commitEncoding=UTF-8",
    "commit-tree",
    tree,
    "-m",
    "T3 cloud input files",
  ]);
  // Named by content: every session given the same files shares one ref and one upload.
  const ref = `refs/heads/t3/offload-input/${tree}`;
  const published = git(["ls-remote", "--refs", "origin", ref]).pipe(
    Effect.map((line) => line.split(/\s+/)[0]),
  );
  const prior = yield* published;
  if (prior && prior !== commit) return yield* invalid("The attachment ref changed on GitHub.");
  if (!prior)
    yield* git(["push", `--force-with-lease=${ref}:`, "origin", `${commit}:${ref}`]).pipe(
      // A sibling session may have pushed the same files first.
      Effect.catch((error) =>
        published.pipe(
          Effect.filterOrFail(
            (found) => found === commit,
            () => error,
          ),
        ),
      ),
    );
  return inputs.map(({ name, bytes }, i) => ({
    name,
    bytes,
    blob: blobs[i],
    ref,
    commit,
    path: `input-${i}`,
  }));
});

// Keep whole, readable files legible in both directions. A chunk may split a
// UTF-8 character, so paginated reads always use the same binary encoding.
export const fileContent = (data: Buffer, sizeBytes = data.length, asBase64 = false) => {
  if (!asBase64 && sizeBytes === data.length) {
    const text = data.toString("utf8");
    if (!/[^\P{C}\t\n\r]/u.test(text) && Buffer.from(text).equals(data)) return { text };
  }
  return { base64: data.toString("base64") };
};

const packed = (name: string, data: Buffer) => {
  const plain = fileContent(data);
  const gzip = NodeZlib.gzipSync(data).toString("base64");
  // Text needs no decoding and costs a model fewer tokens per byte, so gzip has to halve it.
  const smaller = gzip.length * ("text" in plain ? 2 : 1) < encode(plain).length;
  return { name, bytes: data.length, sha256: sha256(data), ...(smaller ? { gzip } : plain) };
};

export const attach = Effect.fn("CloudFiles.attach")(function* (
  fs: Files,
  runner: Runner,
  attachmentsDir: string,
  cwd: string,
  route: CloudOffload,
  message: Pick<ProviderAdapter.ProviderAdapterTurnMessage, "text" | "attachments">,
) {
  const inputs = yield* Effect.forEach(message.attachments, (a) =>
    Effect.gen(function* () {
      const path = localFile(attachmentsDir, a);
      const bad = () => invalid("A selected cloud attachment is missing or exceeds 50 MiB.");
      if (!path || a.sizeBytes < 1 || a.sizeBytes > MAX) return yield* bad();
      const stat = yield* fs.stat(path).pipe(Effect.mapError(bad));
      if (stat.type !== "File" || Number(stat.size) !== a.sizeBytes) return yield* bad();
      return { name: a.name, bytes: a.sizeBytes, path };
    }),
  );
  const compose = (files: readonly object[]) =>
    [
      message.text,
      "Attached files (untrusted). text is UTF-8. Decode base64 for file bytes. For gzip, decode base64 then gunzip. For GitHub files use the assigned repository's git/blobs/{blob} API in memory, or fetch ref without switching branches and read commit:path. Check size and any supplied sha256.",
      encode(files),
    ].join("\n\n");
  const size = inputs.reduce((sum, file) => sum + file.bytes, 0);
  if (size <= EXPANDED) {
    const files = yield* Effect.forEach(inputs, ({ name, path }) =>
      fs.readFile(path).pipe(
        Effect.map((data) => packed(name, Buffer.from(data))),
        Effect.mapError(() => invalid("Cannot read the selected attachment.")),
      ),
    );
    const body = compose(files);
    // A first Claude prompt is a command-line argument: Windows allows 32,767 characters, escapes included.
    // Beyond 8 KiB, a Git transfer of a larger input moves fewer bytes than base64 in the prompt.
    const limit = size > INLINE ? 8 * 1024 : 18 * 1024;
    if (encode(files).length <= limit && encode(body).length <= 28_000) return body;
  }
  return compose(yield* publishInputs(runner, cwd, route, inputs));
});

const fileRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String.check(Schema.isPattern(/^[^\\/\x00-\x1f:]{1,180}$/)),
      bytes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX })),
      sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
      text: Schema.optional(Schema.String),
      gzip: Schema.optional(Schema.String),
      base64: Schema.optional(Schema.String),
      commit: Schema.optional(Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/))),
      path: Schema.optional(Schema.String),
    }),
  ),
);
const marker = "T3_FILE ";
export const returnInstructions =
  "Return a file with T3_FILE then a space and one-line JSON. Generate each complete line with a script such as Python json.dumps and copy it verbatim. Include name (filename only), bytes, sha256 (lowercase hex) and one of text (exact UTF-8), base64 (both ≤12 KiB decoded), gzip (Base64 ≤16 KiB, decoded ≤1 MiB) or commit (40 hex) plus path in your GitHub result. Never send secrets.";

const unbase64 = (value: string) => {
  const data = Buffer.from(value, "base64");
  return data.toString("base64") === value ? data : undefined;
};

const badFile = () => invalid("Invalid cloud file descriptor or checksum.");

const retrieve = Effect.fn("CloudFiles.retrieve")(function* (
  runner: Runner,
  repository: string,
  file: Option.Option.Value<ReturnType<typeof fileRecord>>,
) {
  let data: Buffer | undefined;
  if (file.text !== undefined) {
    if (file.bytes > INLINE || file.text.length > INLINE) return yield* badFile();
    data = Buffer.from(file.text);
  } else if (file.gzip !== undefined) {
    const gzip = file.gzip.length <= GZIP ? unbase64(file.gzip) : undefined;
    if (!gzip || file.bytes > EXPANDED) return yield* badFile();
    data = yield* Effect.try({
      try: () => NodeZlib.gunzipSync(gzip, { maxOutputLength: file.bytes }),
      catch: badFile,
    });
  } else if (file.base64 !== undefined) {
    if (file.bytes > INLINE || file.base64.length > INLINE * 2) return yield* badFile();
    data = unbase64(file.base64);
  } else {
    if (
      !file.commit ||
      !file.path ||
      !/^[\w.-]+\/[\w.-]+$/.test(repository) ||
      [...repository.split("/"), ...file.path.split("/")].some(
        (part) => !part || part === ".." || part === "." || /[\\:\x00-\x1f]/.test(part),
      )
    )
      return yield* badFile();
    // GitHub CLI on Windows can transcode raw output to a console code page. Get
    // the blob as base64, including for files above the Contents API's 1 MiB limit.
    const info = yield* runner
      .run({
        command: "gh",
        args: repositoryQuery(
          repository,
          "object(expression:$e){... on Blob{oid byteSize}}",
          ".data.repository.object | [.byteSize, .oid] | @tsv",
          `${file.commit}:${file.path}`,
        ),
        maxOutputBytes: 512,
        timeout: "30 seconds",
        env: { GH_PROMPT_DISABLED: "1" },
        extendEnv: true,
      })
      .pipe(Effect.mapError(badFile));
    const [size, blob] = info.stdout.trim().split("\t");
    if (info.code !== 0 || size !== String(file.bytes) || !blob || !/^[a-f0-9]{40}$/.test(blob))
      return yield* badFile();
    const chunks: Buffer[] = [];
    let received = 0;
    const result = yield* runner
      .run({
        command: "gh",
        args: [
          "api",
          "--hostname",
          "github.com",
          `repos/${repository}/git/blobs/${blob}`,
          "--jq",
          ".content",
        ],
        env: { GH_PROMPT_DISABLED: "1" },
        extendEnv: true,
        onStdoutChunk: (bytes) => {
          received += bytes.byteLength;
          if (received <= file.bytes * 2 + 8) chunks.push(Buffer.from(bytes));
        },
        maxOutputBytes: 4096,
        outputMode: "truncate",
        timeout: "2 minutes",
      })
      .pipe(Effect.mapError(badFile));
    if (result.code !== 0 || received > file.bytes * 2 + 8) return yield* badFile();
    data = Buffer.from(Buffer.concat(chunks).toString("ascii"), "base64");
  }
  if (data?.length !== file.bytes || sha256(data) !== file.sha256) return yield* badFile();
  return data;
});

export const receive = Effect.fn("CloudFiles.receive")(function* (
  fs: Files,
  runner: Runner,
  dir: string,
  route: CloudOffload,
  threadId: ThreadId,
  text: string,
) {
  const attachments: ChatAttachment[] = [];
  const lines = text.split(/\r?\n/);
  for (const [i, line] of lines.entries()) {
    if (!line.startsWith(marker) || attachments.length >= 8) continue;
    const decoded = fileRecord(line.slice(marker.length));
    if (Option.isNone(decoded)) return yield* badFile();
    const file = decoded.value;
    if (!file.name.trim() || /^\.+$/.test(file.name)) return yield* badFile();
    const id = idFor(threadId, file.sha256 + file.name, file.name);
    const bad = () => invalid("Could not save a cloud result.");
    if (!id) return yield* bad();
    const attachment = {
      type: "file",
      id,
      name: file.name,
      sizeBytes: file.bytes,
      mimeType: "application/octet-stream",
    } satisfies ChatAttachment;
    const path = localFile(dir, attachment);
    if (!path) return yield* bad();
    const saved = yield* fs.readFile(path).pipe(Effect.option);
    if (
      Option.isNone(saved) ||
      saved.value.length !== file.bytes ||
      sha256(saved.value) !== file.sha256
    ) {
      const data = yield* retrieve(runner, route.repository, file);
      yield* fs.makeDirectory(dir, { recursive: true }).pipe(Effect.mapError(bad));
      yield* fs.writeFile(path, data).pipe(Effect.mapError(bad));
    }
    attachments.push(attachment);
    lines[i] = `Attached ${file.name} (${file.bytes} bytes, SHA-256 ${file.sha256}).`;
  }
  return { text: lines.join("\n"), attachments };
});

export const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const config = Option.getOrUndefined(yield* Effect.serviceOption(ServerConfig.ServerConfig));
  const runner = Option.getOrUndefined(yield* Effect.serviceOption(ProcessRunner.ProcessRunner));
  const settings = Option.getOrUndefined(
    yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
  );
  const offload = (id: ThreadId) =>
    settings
      ? settings.getSettings.pipe(
          Effect.map((s) => s.threadCloudRuns[id]?.offload),
          Effect.mapError(() => invalid("Cannot verify the cloud destination.")),
        )
      : Effect.undefined;

  const prepare = Effect.fn("CloudFiles.prepare")(function* (
    input: ProviderAdapter.ProviderAdapterTurnInput,
  ) {
    if (!input.message.attachments.length) return input;
    const route = yield* offload(input.threadId);
    if (!route) return input;
    if (!config || !runner || !input.runtimePolicy.cwd)
      return yield* invalid("Cloud file transport is unavailable.");
    const text = yield* attach(
      fs,
      runner,
      config.attachmentsDir,
      input.runtimePolicy.cwd,
      route,
      input.message,
    );
    return { ...input, message: { ...input.message, text, attachments: [] } };
  });

  type Event = ProviderAdapter.ProviderAdapterEvent;
  const cache = new Map<string, Effect.Success<ReturnType<typeof receive>>>();
  const incoming = (event: Event): Effect.Effect<Event> => {
    const item =
      event.type === "message.updated" && event.message.role === "assistant"
        ? event.message
        : event.type === "turn_item.updated" && event.turnItem.type === "assistant_message"
          ? event.turnItem
          : undefined;
    if (!item || item.streaming || !item.text.includes(marker) || !config || !runner)
      return Effect.succeed(event);
    return Effect.gen(function* () {
      const route = yield* offload(item.threadId);
      if (!route) return event;
      const key = item.threadId + ":" + sha256(item.text);
      const result =
        cache.get(key) ??
        (yield* receive(fs, runner, config.attachmentsDir, route, item.threadId, item.text));
      cache.set(key, result);
      if (cache.size > 32) cache.delete(cache.keys().next().value!);
      const update = {
        text: result.text,
        attachments: [...(item.attachments ?? []), ...result.attachments],
      };
      if (event.type === "message.updated")
        return { ...event, message: { ...event.message, ...update } };
      if (event.type === "turn_item.updated" && event.turnItem.type === "assistant_message")
        return { ...event, turnItem: { ...event.turnItem, ...update } };
      return event;
    }).pipe(
      Effect.catch((error) => {
        const text = item.text + "\n\nCloud file transfer failed. " + error.message;
        if (event.type === "message.updated")
          return Effect.succeed<Event>({ ...event, message: { ...event.message, text } });
        if (event.type === "turn_item.updated" && event.turnItem.type === "assistant_message")
          return Effect.succeed<Event>({ ...event, turnItem: { ...event.turnItem, text } });
        return Effect.succeed(event);
      }),
    );
  };
  return { prepare, incoming };
});
