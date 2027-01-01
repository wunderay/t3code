import { SavedFileStorage, SavedFileStorageError } from "@t3tools/client-runtime/platform";
import type { T3Platform } from "app-t3platform";
import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";

import { SAVED_FILES_FOLDER } from "../platform/savedFileResponse.ts";

const pathOf = (name: string) => `${SAVED_FILES_FOLDER}/${name}`;
const INDEX_PATH = pathOf("index.json");

const attempt = <A>(operation: SavedFileStorageError["operation"], run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new SavedFileStorageError({
        operation,
        ...(String(cause).includes("ENOSPC") ? { isDeviceFull: true as const } : {}),
        cause,
      }),
  });

export function makeSavedFileStorage(
  disk: () => Pick<
    T3Platform,
    | "cacheFileUrl"
    | "cancelUpload"
    | "downloadCacheFile"
    | "readCacheFile"
    | "readCacheFileBytes"
    | "removeCacheFiles"
    | "writeCacheFile"
  >,
) {
  const lock = Semaphore.makeUnsafe(1);
  let index: string | null | undefined;
  const remove = Effect.fn("SavedFileStorage.remove")((names: ReadonlyArray<string>) =>
    attempt("remove", async () => {
      await Promise.all(names.map((name) => disk().removeCacheFiles(pathOf(name))));
    }),
  );
  const url = Effect.fn("SavedFileStorage.url")((name: string) =>
    attempt("url", async () => (await disk().cacheFileUrl(pathOf(name))) ?? null),
  );

  return SavedFileStorage.of({
    updateIndex: Effect.fn("SavedFileStorage.updateIndex")((change) =>
      attempt("update-index", async () => {
        index ??= (await disk().readCacheFile(INDEX_PATH)) ?? null;
        const changed = change(index);
        if (changed === null) return index;
        if (index === null) await disk().removeCacheFiles(SAVED_FILES_FOLDER);
        await disk().writeCacheFile(INDEX_PATH, changed);
        index = changed;
        return index;
        // An interrupted change goes on writing, so it must keep the lock until it ends.
      }).pipe(Effect.uninterruptible, lock.withPermit),
    ),
    download: Effect.fn("SavedFileStorage.download")(({ name, url: source }) => {
      const id = `saved-file:${name}`;
      let running: Promise<unknown> = Promise.resolve();
      return attempt("download", () => {
        const download = disk().downloadCacheFile(id, source, pathOf(name));
        running = download;
        return download;
      }).pipe(
        // The next try can use the same name, so this one must have ended and cleaned up first.
        Effect.onInterrupt(() =>
          Effect.promise(() => {
            disk().cancelUpload(id);
            return Promise.allSettled([running]);
          }).pipe(Effect.andThen(Effect.ignore(remove([name])))),
        ),
      );
    }),
    remove,
    url,
    read: Effect.fn("SavedFileStorage.read")(function* (name, maxBytes) {
      if ((yield* url(name)) === null) return null;
      return yield* attempt(
        "read",
        async () => new Uint8Array(await disk().readCacheFileBytes(pathOf(name), maxBytes)),
      );
    }),
  });
}
