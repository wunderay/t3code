import { SavedFileStorage, SavedFileStorageError } from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

type FileSystem = typeof import("expo-file-system");

const INDEX_FILE = "index.json";
const isStorageError = Schema.is(SavedFileStorageError);

async function openFolder(load: () => Promise<FileSystem>) {
  const { Directory, File, FileMode, Paths } = await load();
  const folder = new Directory(Paths.cache, "saved-files");
  // The person can clear the cache while the app runs.
  folder.create({ idempotent: true, intermediates: true });
  return { File, FileMode, Paths, folder, file: (name: string) => new File(folder, name) };
}

const attempt = <A>(
  operation: SavedFileStorageError["operation"],
  run: (signal: AbortSignal) => Promise<A>,
) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      isStorageError(cause) ? cause : new SavedFileStorageError({ operation, cause }),
  });

export function makeSavedFileStorage(
  loadFileSystem: () => Promise<FileSystem> = () => import("expo-file-system"),
) {
  const lock = Semaphore.makeUnsafe(1);
  let index: string | null | undefined;

  return SavedFileStorage.of({
    updateIndex: Effect.fn("SavedFileStorage.updateIndex")((change) =>
      attempt("update-index", async () => {
        const { folder, file } = await openFolder(loadFileSystem);
        const stored = file(INDEX_FILE);
        index ??= stored.exists ? await stored.text() : null;
        const changed = change(index);
        if (changed === null) return index;
        if (index === null) for (const entry of folder.list()) entry.delete();
        const next = file(`${INDEX_FILE}.tmp`);
        next.create({ overwrite: true });
        await next.write(changed);
        next.moveSync(stored, { overwrite: true });
        index = changed;
        return index;
        // An interrupted change goes on writing, so it must keep the lock until it ends.
      }).pipe(Effect.uninterruptible, lock.withPermit),
    ),
    download: Effect.fn("SavedFileStorage.download")(({ name, url, size }) => {
      const run = async (signal: AbortSignal) => {
        const { File, Paths, file } = await openFolder(loadFileSystem);
        const target = file(name);
        try {
          if (size !== undefined && size > Paths.availableDiskSpace) {
            throw new Error("The device has no room for the file.");
          }
          await File.downloadFileAsync(url, target, { signal, idempotent: true });
          signal.throwIfAborted();
          return target.size;
        } catch (cause) {
          // Android leaves what it wrote of a download that fails.
          if (target.exists) target.delete();
          const isDeviceFull =
            (size !== undefined && size > Paths.availableDiskSpace) ||
            String(cause).includes("ENOSPC");
          throw new SavedFileStorageError({
            operation: "download",
            ...(isDeviceFull ? { isDeviceFull } : {}),
            cause,
          });
        }
      };
      let running: Promise<unknown> = Promise.resolve();
      return attempt("download", (signal) => {
        const download = run(signal);
        running = download;
        return download;
      }).pipe(
        // The next try can use the same name, so this one must have cleaned up first.
        Effect.onInterrupt(() => Effect.promise(() => Promise.allSettled([running]))),
      );
    }),
    remove: Effect.fn("SavedFileStorage.remove")((names) =>
      attempt("remove", async () => {
        const { file } = await openFolder(loadFileSystem);
        for (const name of names) {
          const saved = file(name);
          if (saved.exists) saved.delete();
        }
      }),
    ),
    url: Effect.fn("SavedFileStorage.url")((name) =>
      attempt("url", async () => {
        const saved = (await openFolder(loadFileSystem)).file(name);
        return saved.exists ? saved.uri : null;
      }),
    ),
    read: Effect.fn("SavedFileStorage.read")((name, maxBytes) =>
      attempt("read", async () => {
        const { FileMode, file } = await openFolder(loadFileSystem);
        const saved = file(name);
        if (!saved.exists) return null;
        const handle = saved.open(FileMode.ReadOnly);
        try {
          return await handle.readBytes(Math.min(maxBytes, saved.size));
        } finally {
          handle.close();
        }
      }),
    ),
  });
}

export const layer = Layer.sync(SavedFileStorage, () => makeSavedFileStorage());
