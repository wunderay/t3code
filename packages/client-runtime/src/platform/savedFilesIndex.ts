import { AssetImageDimensions, AssetResource } from "@t3tools/contracts/assets";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { parseThreadKey } from "../state/entities.ts";
import { SAVED_FILES_MAX_BYTES, SavedFileStorage } from "./savedFileStorage.ts";
import { makeThreadCacheWriteOrder } from "./threadCacheEncoding.ts";

const SavedFile = Schema.Struct({
  resource: AssetResource,
  fileName: Schema.String,
  mimeType: Schema.NullOr(Schema.String),
  /** Holds the copy. Missing while there is none. */
  name: Schema.optionalKey(Schema.String),
  /** The copy's size, or without `name` that of a file too large to keep. */
  size: Schema.optionalKey(Schema.Number),
  revision: Schema.optionalKey(Schema.String),
  /** A newer version that did not fit. Keep the saved copy's revision and timestamp. */
  oversizedRevision: Schema.optionalKey(Schema.String),
  savedAt: Schema.optionalKey(Schema.Number),
  imageDimensions: Schema.optionalKey(AssetImageDimensions),
  /** The name of the copy still to fetch, chosen up front so that a cut-off one is replaced. */
  next: Schema.optionalKey(Schema.String),
  /** The room kept free for `next` from when its download starts. */
  nextSize: Schema.optionalKey(Schema.Number),
  /** The device had no room for the newest version. The next session tries again. */
  isDeviceFull: Schema.optionalKey(Schema.Literal(true)),
});
export type SavedFile = typeof SavedFile.Type;

const SavedFilesIndex = Schema.Struct({
  threads: Schema.Record(
    Schema.String,
    Schema.Struct({
      environmentId: EnvironmentId,
      /** When the thread last changed, on its host. */
      updatedAt: Schema.Number,
      root: Schema.NullOr(Schema.String),
      files: Schema.Array(Schema.String),
    }),
  ),
  files: Schema.Record(Schema.String, SavedFile),
  /** A page can supersede a file list even when it has no files of its own. */
  pages: Schema.Record(
    Schema.String,
    Schema.Struct({
      sequence: Schema.Number,
      eventLogId: Schema.optionalKey(Schema.String),
      token: Schema.optionalKey(Schema.String),
    }),
  ),
  /** Files to delete, kept here until they are gone. */
  removed: Schema.Array(Schema.String),
});
export type SavedFilesIndex = typeof SavedFilesIndex.Type;

const EMPTY_INDEX: SavedFilesIndex = { threads: {}, files: {}, pages: {}, removed: [] };
const writes = new WeakMap<
  SavedFileStorage["Service"],
  ReturnType<typeof makeThreadCacheWriteOrder>
>();
export function fileListWrites(storage: SavedFileStorage["Service"]) {
  let order = writes.get(storage);
  if (!order) {
    order = makeThreadCacheWriteOrder();
    writes.set(storage, order);
  }
  return order;
}
const SavedFilesIndexJson = Schema.fromJsonString(SavedFilesIndex);
const decodeIndex = Schema.decodeUnknownOption(SavedFilesIndexJson);
const encodeIndex = Schema.encodeSync(SavedFilesIndexJson);

let latest: { readonly raw: string; readonly index: SavedFilesIndex } | null = null;

function parseIndex(raw: string | null): SavedFilesIndex {
  if (raw === null) return EMPTY_INDEX;
  if (latest?.raw !== raw) {
    latest = { raw, index: Option.getOrElse(decodeIndex(raw), () => EMPTY_INDEX) };
  }
  return latest.index;
}

export const threadsNewestFirst = (index: SavedFilesIndex) =>
  Object.entries(index.threads).sort(([, left], [, right]) => right.updatedAt - left.updatedAt);

const bytesOf = (file: SavedFile) =>
  (file.name === undefined ? 0 : (file.size ?? 0)) + (file.nextSize ?? 0);

/** What of a file fits in `room`: its copy and the one being fetched, else the newer, else the older. */
function fitting(file: SavedFile, room: number): SavedFile | null {
  if (bytesOf(file) <= room) return file;
  const { next, nextSize, ...copy } = file;
  if (next !== undefined && nextSize !== undefined && nextSize <= room) {
    const { resource, fileName, mimeType } = file;
    return { resource, fileName, mimeType, next, nextSize };
  }
  return copy.name !== undefined && bytesOf(copy) <= room ? copy : null;
}

/** Drops what no thread lists, and the files of the oldest threads until the rest fits. */
function prune(index: SavedFilesIndex): SavedFilesIndex {
  const files: Record<string, SavedFile> = {};
  const threads: Record<string, SavedFilesIndex["threads"][string]> = {};
  let room = SAVED_FILES_MAX_BYTES;
  for (const [threadKey, thread] of threadsNewestFirst(index)) {
    for (const key of thread.files) {
      const file = index.files[key];
      if (file === undefined) continue;
      if (files[key] === undefined) {
        const fitted = fitting(file, room);
        if (fitted === null) continue;
        files[key] = fitted;
        room -= bytesOf(fitted);
      }
      threads[threadKey] = thread;
    }
  }
  return { ...index, threads, files };
}

function namesLeftBehind(before: SavedFilesIndex, after: SavedFilesIndex): ReadonlyArray<string> {
  return Object.entries(before.files).flatMap(([key, file]) => {
    const kept = after.files[key];
    // Without room kept for it, the download of `next` never started.
    const names = [file.name, file.nextSize === undefined ? undefined : file.next];
    return names
      .filter((name) => name !== undefined)
      .filter((name) => name !== kept?.name && name !== kept?.next);
  });
}

/** `change` returns null to leave the index alone, and may run more than once. */
export const changeSavedFilesIndex = (
  storage: SavedFileStorage["Service"],
  change: (index: SavedFilesIndex) => SavedFilesIndex | null,
) =>
  storage
    .updateIndex((stored) => {
      const before = parseIndex(stored);
      const changed = change(before);
      if (changed === null) return null;
      const kept = prune(changed);
      const index = { ...kept, removed: [...kept.removed, ...namesLeftBehind(before, kept)] };
      latest = { raw: encodeIndex(index), index };
      return latest.raw;
    })
    .pipe(Effect.map(parseIndex));

/** Deletes the files an index lists as removed. */
export const deleteRemovedFiles = Effect.fn("deleteRemovedFiles")(function* (
  storage: SavedFileStorage["Service"],
  { removed }: SavedFilesIndex,
) {
  if (removed.length === 0) return;
  yield* storage.remove(removed);
  const gone = new Set(removed);
  yield* changeSavedFilesIndex(storage, (index) => ({
    ...index,
    removed: index.removed.filter((name) => !gone.has(name)),
  }));
});

/** How many files each environment has saved, and their size. */
export const inspectSavedFiles = Effect.fn("inspectSavedFiles")(function* () {
  const index = yield* changeSavedFilesIndex(yield* SavedFileStorage, () => null);
  const summaries = new Map<EnvironmentId, { recordCount: number; payloadBytes: number }>();
  const counted = new Set<string>();
  for (const { environmentId, files } of Object.values(index.threads)) {
    const summary = summaries.get(environmentId) ?? { recordCount: 0, payloadBytes: 0 };
    for (const key of files) {
      const file = index.files[key];
      if (file?.name === undefined || counted.has(key)) continue;
      counted.add(key);
      summary.recordCount += 1;
      summary.payloadBytes += file.size ?? 0;
    }
    if (summary.recordCount > 0) summaries.set(environmentId, summary);
  }
  return summaries;
});

/** Deletes the saved files of one environment, or of all. */
export const clearSavedFiles = Effect.fn("clearSavedFiles")(function* (
  environmentId?: EnvironmentId,
) {
  const storage = yield* SavedFileStorage;
  fileListWrites(storage).clearEnvironment(environmentId);
  const isKept = ([key]: readonly [string, unknown]) =>
    environmentId !== undefined && parseThreadKey(key).environmentId !== environmentId;
  const index = yield* changeSavedFilesIndex(storage, (current) => ({
    ...current,
    threads: Object.fromEntries(Object.entries(current.threads).filter(isKept)),
    pages: Object.fromEntries(Object.entries(current.pages).filter(isKept)),
  }));
  yield* deleteRemovedFiles(storage, index);
});
