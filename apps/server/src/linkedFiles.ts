import type { LinkedFileState } from "@t3tools/contracts/server";
import { LINKED_FILES_CLOUD_MAX_BYTES, type LinkedFile } from "@t3tools/contracts/settings";
import { linkedFileLabel } from "@t3tools/provider-core/server/runtimeInstructions";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { isAbsolutePath } from "@t3tools/shared/path";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
// oxlint-disable effecttsgo/node-builtin-import -- hashed synchronously; one file handle is checked and read, by whole file ids.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import type * as ServerSettings from "./serverSettings.ts";

interface Inspected extends LinkedFile {
  /** The path as the owner wrote it; `path` is the real one, the only one a sandbox shows. */
  readonly listed: string;
  readonly state: LinkedFileState["state"];
  /** Names this very file: a sandbox keeps the one it was given when another replaces it. */
  readonly id: string;
}

const idOf = (info: NodeFS.BigIntStats) => `${info.dev}:${info.ino}`;

/** Each listed file as it is now. It never fails, and a dead network path costs two seconds. */
export const inspect = Effect.fn("LinkedFiles.inspect")(function* (
  files: ReadonlyArray<LinkedFile>,
) {
  const fs = yield* FileSystem.FileSystem;
  const found = yield* Effect.forEach(
    files,
    (file) =>
      Effect.gen(function* () {
        if (!isAbsolutePath(file.path)) return undefined;
        const real = yield* fs.realPath(file.path);
        yield* fs.access(real, { readable: true });
        const info = yield* Effect.tryPromise({
          try: () => NodeFSP.stat(real, { bigint: true }),
          catch: () => "unreadable" as const,
        });
        if (!info.isFile()) return undefined;
        return { path: real, id: idOf(info), size: Number(info.size) };
      }).pipe(
        Effect.timeout("2 seconds"),
        Effect.orElseSucceed(() => undefined),
      ),
    { concurrency: "unbounded" },
  );
  let left = LINKED_FILES_CLOUD_MAX_BYTES;
  return files.map((file, index): Inspected => {
    const at = found[index];
    if (at === undefined) return { ...file, listed: file.path, state: "unreadable", id: "" };
    const fits = !file.shareWithCloud || at.size <= left;
    if (file.shareWithCloud && fits) left -= at.size;
    return {
      ...file,
      listed: file.path,
      path: at.path,
      id: at.id,
      state: fits ? "ready" : "tooLarge",
    };
  });
});

/** The files a thread on this machine can open, for its note and its sandbox. */
export const local = (files: ReadonlyArray<LinkedFile>) =>
  Effect.map(inspect(files), (all) => all.filter((file) => file.state !== "unreadable"));

export interface CloudText {
  readonly text: string;
  /** Tells whether a cloud thread has this text already. */
  readonly digest: string;
}

/** The inspected file's bytes, one over the cap at most; undefined once its path names another. */
const readInspected = (file: Inspected) =>
  Effect.tryPromise({
    try: async () => {
      const handle = await NodeFSP.open(
        file.path,
        NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NONBLOCK ?? 0),
      );
      try {
        const info = await handle.stat({ bigint: true });
        if (!info.isFile() || idOf(info) !== file.id) return undefined;
        const bytes = Buffer.alloc(LINKED_FILES_CLOUD_MAX_BYTES + 1);
        let size = 0;
        while (size < bytes.length) {
          const { bytesRead } = await handle.read(bytes, size, bytes.length - size, null);
          if (bytesRead === 0) break;
          size += bytesRead;
        }
        return bytes.subarray(0, size);
      } finally {
        await handle.close();
      }
    },
    catch: () => "unreadable" as const,
  }).pipe(
    Effect.timeout("2 seconds"),
    Effect.orElseSucceed(() => undefined),
  );

/** `cloudText` of files already inspected. They may have changed since: what is read counts. */
export const textOfInspected = Effect.fn("LinkedFiles.textOfInspected")(function* (
  files: ReadonlyArray<Inspected>,
) {
  const found = yield* Effect.forEach(
    files.filter((file) => file.shareWithCloud && file.state !== "unreadable"),
    (file) =>
      file.state === "tooLarge"
        ? Effect.succeed({ file, bytes: undefined })
        : Effect.map(readInspected(file), (bytes) => ({ file, bytes })),
    { concurrency: "unbounded" },
  );
  let left = LINKED_FILES_CLOUD_MAX_BYTES;
  const body = found.flatMap(({ file, bytes }) => {
    const label = linkedFileLabel(file.label);
    if (file.state === "tooLarge" || (bytes !== undefined && bytes.length > left))
      return [`"${label}" is too large to include. Say so if you need it.`];
    // A NUL is no text, and no command line can carry it: the thread would not start.
    if (bytes === undefined || bytes.includes(0)) return [];
    left -= bytes.length;
    return [`<linked_file label="${label}">\n${bytes.toString("utf8").trim()}\n</linked_file>`];
  });
  if (body.length === 0) return undefined;
  const text = [
    "<linked_files>",
    "The user's own reference files, as they are now; this replaces any earlier copy. When a message uses a name or term one may define, look it up here before you act.",
    ...body,
    "</linked_files>",
  ].join("\n");
  return { text, digest: NodeCrypto.hash("sha256", text) } satisfies CloudText;
});

/** What a cloud thread is told of the files shared with it: their text, never a path. */
export const cloudText = (files: ReadonlyArray<LinkedFile>) =>
  Effect.flatMap(inspect(files.filter((file) => file.shareWithCloud)), textOfInspected);

/** `cloudText` of the current settings, for transports that send it with a message. */
export const cloudTextNow = (
  settings: Pick<ServerSettings.ServerSettingsService["Service"], "getSettings">,
  fs: FileSystem.FileSystem,
): Effect.Effect<CloudText | undefined> =>
  settings.getSettings.pipe(
    Effect.flatMap(({ linkedFiles }) => cloudText(linkedFiles)),
    Effect.orElseSucceed(() => undefined),
    Effect.provideService(FileSystem.FileSystem, fs),
  );

/** A prompt for a cloud thread with the linked text after it, unless it was sent already. */
export const withCloudText = (prompt: string, linked: CloudText | undefined, sent?: string) =>
  linked === undefined || linked.digest === sent ? prompt : `${prompt}\n\n${linked.text}`;

/** Claude starts via a terminal. A later message goes over stdin and can retry omitted text. */
export const claudeLaunchPrompt = Effect.fn("LinkedFiles.claudeLaunchPrompt")(function* (
  command: ReadonlyArray<string>,
  prompt: string,
  withoutLinks?: string,
) {
  if (
    withoutLinks === undefined ||
    withoutLinks === prompt ||
    (yield* HostProcess.Platform) !== "win32"
  )
    return prompt;
  // Quoting every argument and escaping every backslash bounds the command line, including
  // separators and the final NUL, in the UTF-16 units counted by CreateProcessW.
  const length = [...command, prompt].reduce((n, arg) => n + JSON.stringify(arg).length + 1, 0);
  if (length <= 32_767) return prompt;
  yield* Effect.logWarning("Omitting linked files to fit the Windows Claude command line.");
  return withoutLinks;
});
