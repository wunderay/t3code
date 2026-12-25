import {
  type ServerSettings,
  type SyncedClientSetting,
  SyncedBackgroundImageError,
} from "@t3tools/contracts/settings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  syncedBackgroundImageHash,
  syncedBackgroundImageProblem,
} from "@t3tools/shared/syncedBackgroundImage";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "./config.ts";

// Images go by hash; the old one is removed only once settings naming the new one commit, so a
// device that drops out halfway leaves the host as it was. Uploads and commits take turns and
// read the settings inside their turn, so neither removes an image the other just named.
const HASH = /^[0-9a-f]{64}$/;
const turns = Semaphore.makeUnsafe(1);

const imagesDirectory = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  return path.join(config.stateDir, "synced-background-images");
});

const imagePath = Effect.fn("syncedBackgroundImagePath")(function* (hash: string) {
  const path = yield* Path.Path;
  return path.join(yield* imagesDirectory, hash);
});

const storageError = (cause: unknown) =>
  new SyncedBackgroundImageError({ reason: "storage", cause });

/** The image hash a synced background setting names, or null for none. */
function syncedBackgroundHash(entry: SyncedClientSetting | undefined): string | null {
  const value = entry?.value;
  return typeof value === "object" &&
    value !== null &&
    "hash" in value &&
    typeof value.hash === "string" &&
    HASH.test(value.hash)
    ? value.hash
    : null;
}

/** Removes every stored image but those named; one that cannot be removed only wastes space. */
const keepImages = Effect.fn("keepSyncedBackgroundImages")(
  function* (keep: ReadonlyArray<string | null>) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const directory = yield* imagesDirectory;
    if (!(yield* fs.exists(directory))) return;
    for (const name of yield* fs.readDirectory(directory)) {
      if (keep.includes(name)) continue;
      yield* fs
        .remove(path.join(directory, name), { force: true })
        .pipe(
          Effect.catch((error) =>
            Effect.logWarning("Could not remove an old synced background image.", error),
          ),
        );
    }
  },
  (effect) => Effect.ignore(effect),
);

/** Stores an image beside the one the current settings name. */
export const putSyncedBackgroundImage = Effect.fn("putSyncedBackgroundImage")(
  function* <E, R>(image: string, settings: Effect.Effect<ServerSettings, E, R>) {
    const problem = syncedBackgroundImageProblem(image);
    if (problem !== null) return yield* new SyncedBackgroundImageError({ reason: problem });
    const fs = yield* FileSystem.FileSystem;
    const hash = syncedBackgroundImageHash(image);
    yield* fs
      .makeDirectory(yield* imagesDirectory, { recursive: true })
      .pipe(Effect.mapError(storageError));
    yield* writeFileStringAtomically({ filePath: yield* imagePath(hash), contents: image }).pipe(
      Effect.mapError(storageError),
    );
    const current = yield* settings;
    yield* keepImages([hash, syncedBackgroundHash(current.syncedClientSettings.backgroundImage)]);
    return { hash };
  },
  (effect) => turns.withPermit(effect),
);

export const getSyncedBackgroundImage = Effect.fn("getSyncedBackgroundImage")(function* (
  hash: string,
) {
  if (!HASH.test(hash)) return null;
  const fs = yield* FileSystem.FileSystem;
  const filePath = yield* imagePath(hash);
  if (!(yield* fs.exists(filePath).pipe(Effect.mapError(storageError)))) return null;
  return { image: yield* fs.readFileString(filePath).pipe(Effect.mapError(storageError)) };
});

/**
 * Commits synced settings, refusing ones that name an image the host does not hold, so other
 * devices can always fetch it; a background change then keeps only the image now named.
 */
export const commitSyncedSettings = Effect.fn("commitSyncedSettings")(
  function* <E1, R1, E2, R2>(
    entries: Readonly<Record<string, SyncedClientSetting>>,
    update: Effect.Effect<unknown, E1, R1>,
    settings: Effect.Effect<ServerSettings, E2, R2>,
  ) {
    const hash = syncedBackgroundHash(entries.backgroundImage);
    if (hash !== null) {
      const fs = yield* FileSystem.FileSystem;
      if (!(yield* fs.exists(yield* imagePath(hash)).pipe(Effect.mapError(storageError)))) {
        return yield* new SyncedBackgroundImageError({ reason: "missing" });
      }
    }
    yield* update;
    // Settings that leave the background alone leave another device's fresh upload alone too.
    if (entries.backgroundImage === undefined) return;
    const committed = yield* settings;
    yield* keepImages([syncedBackgroundHash(committed.syncedClientSettings.backgroundImage)]);
  },
  (effect) => turns.withPermit(effect),
);
