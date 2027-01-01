import { SavedFileStorage, SavedFileStorageError } from "@t3tools/client-runtime/platform";
import * as Effect from "effect/Effect";

import { localFileUrl } from "../components/files/archiveImageUrl";

// Not a store of the connection database: builds that share an origin open that one, and an older
// build cannot open a newer version of it.
const DATABASE_NAME = "t3code:saved-files";
const DATABASE_VERSION = 1;
const FILES = "files";
const INDEX = "index";
const INDEX_KEY = "index";

let database: Promise<IDBDatabase> | undefined;

function openDatabase() {
  return (database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    const forget = () => {
      database = undefined;
    };
    request.addEventListener("upgradeneeded", () => {
      request.result.createObjectStore(FILES);
      request.result.createObjectStore(INDEX);
    });
    request.addEventListener("success", () => {
      const db = request.result;
      db.addEventListener("close", forget);
      db.addEventListener("versionchange", () => {
        forget();
        db.close();
      });
      resolve(db);
    });
    request.addEventListener("error", () => {
      forget();
      reject(request.error);
    });
  }));
}

/** Runs `use` in one transaction and resolves with what it returns once that is written. */
async function withStore<A>(
  name: typeof FILES | typeof INDEX,
  mode: IDBTransactionMode,
  use: (store: IDBObjectStore, done: (value: A) => void, transaction: IDBTransaction) => void,
  alsoStore: ReadonlyArray<typeof FILES> = [],
  retry = true,
): Promise<A | undefined> {
  const db = await openDatabase();
  let transaction: IDBTransaction;
  try {
    transaction = db.transaction([name, ...alsoStore], mode);
  } catch (error) {
    // Browsers can close a connection without a close event.
    if (error instanceof DOMException && error.name === "InvalidStateError") {
      database = undefined;
      if (retry) return withStore(name, mode, use, alsoStore, false);
    }
    throw error;
  }
  return new Promise((resolve, reject) => {
    let result: A | undefined;
    transaction.addEventListener("complete", () => resolve(result));
    transaction.addEventListener("abort", () => reject(transaction.error));
    use(
      transaction.objectStore(name),
      (value) => {
        result = value;
      },
      transaction,
    );
  });
}

const attempt = <A>(
  operation: SavedFileStorageError["operation"],
  run: (signal: AbortSignal) => Promise<A>,
) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new SavedFileStorageError({
        operation,
        ...(cause instanceof DOMException && cause.name === "QuotaExceededError"
          ? { isDeviceFull: true as const }
          : {}),
        cause,
      }),
  });

const urls = new Map<string, Promise<{ readonly url: string; readonly revoke: () => void }>>();

const readFile = (name: string) =>
  withStore<Blob | undefined>(FILES, "readonly", (store, done) => {
    const request = store.get(name);
    request.addEventListener("success", () => done(request.result));
  });

const remove = (names: ReadonlyArray<string>) =>
  attempt("remove", async () => {
    await withStore(FILES, "readwrite", (store) => {
      for (const name of names) store.delete(name);
    });
    for (const name of names) {
      const url = urls.get(name);
      urls.delete(name);
      void url?.then(({ revoke }) => revoke());
    }
  });

export const savedFileStorage = SavedFileStorage.of({
  updateIndex: Effect.fn("SavedFileStorage.updateIndex")((change) =>
    attempt("update-index", async () => {
      const update = (alsoStore: ReadonlyArray<typeof FILES>) =>
        withStore<string | null>(
          INDEX,
          "readwrite",
          (store, done, transaction) => {
            const request = store.get(INDEX_KEY);
            request.addEventListener("success", () => {
              const stored: string | null = request.result ?? null;
              const changed = change(stored);
              if (stored === null && changed !== null) {
                if (alsoStore.length === 0) return;
                transaction.objectStore(FILES).clear();
              }
              done(changed ?? stored);
              if (changed !== null) store.put(changed, INDEX_KEY);
            });
          },
          alsoStore,
        );
      const index = await update([]);
      // A new index and the clearing go in one transaction, or a file that another tab saves
      // between the two is lost. Other updates leave the files unlocked.
      return index === undefined ? ((await update([FILES])) ?? null) : index;
    }),
  ),
  download: Effect.fn("SavedFileStorage.download")(
    function* ({ name, url }) {
      // The browser keeps a large blob on disk, not in memory.
      const file = yield* attempt("download", async (signal) => {
        const response = await fetch(url, { signal });
        if (!response.ok) throw new Error(`The host answered ${response.status}.`);
        return response.blob();
      });
      yield* attempt("download", () =>
        withStore(FILES, "readwrite", (store) => void store.put(file, name)),
      );
      return file.size;
    },
    (effect, { name }) => Effect.onInterrupt(effect, () => Effect.ignore(remove([name]))),
  ),
  remove,
  url: Effect.fn("SavedFileStorage.url")((name, mimeType) =>
    attempt("url", async () => {
      const known = urls.get(name);
      if (known !== undefined) return (await known).url;
      const file = await readFile(name);
      if (file === undefined) return null;
      const url = urls.get(name) ?? localFileUrl(file.slice(0, file.size, mimeType), name);
      urls.set(name, url);
      return (await url).url;
    }).pipe(
      // Viewers append a query to reload a changed file. It breaks these URLs outside a fragment.
      Effect.map((url) => url && `${url}#/saved`),
    ),
  ),
  read: Effect.fn("SavedFileStorage.read")((name, maxBytes) =>
    attempt("read", async () => {
      const file = await readFile(name);
      return file === undefined
        ? null
        : new Uint8Array(await file.slice(0, maxBytes).arrayBuffer());
    }),
  ),
});
