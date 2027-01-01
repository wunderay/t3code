import * as Context from "effect/Context";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

/** All saved files on this device together, whatever their environment. There is no other limit. */
export const SAVED_FILES_MAX_BYTES = 500 * 1024 * 1024;

export class SavedFileStorageError extends Schema.TaggedError<SavedFileStorageError>()(
  "SavedFileStorageError",
  {
    operation: Schema.Literals(["update-index", "download", "remove", "url", "read"]),
    /** The device or the browser's quota has no room for the file. */
    isDeviceFull: Schema.optionalKey(Schema.Literal(true)),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Saved files could not complete ${this.operation}.`;
  }
}

/**
 * Where a client keeps copies of its environments' files. A client that provides none keeps no
 * files. Names are UUIDs with the file's extension, so each is one safe path segment.
 * `EnvironmentCacheStore.clear` runs `clearSavedFiles`.
 */
export class SavedFileStorage extends Context.Service<
  SavedFileStorage,
  {
    /**
     * Runs `change` on the stored index, stores what it returns and returns the index as it then
     * stands. No other update, from any tab, may run in between, and `change` may run again on a
     * retry. A `change` that returns null leaves the index alone. `change` gets null when there is
     * no index, and files that outlived theirs are deleted then: nothing else counts them.
     */
    readonly updateIndex: (
      change: (index: string | null) => string | null,
    ) => Effect.Effect<string | null, SavedFileStorageError>;
    /**
     * Saves what `url` answers as the file `name`, replacing one of that name, and returns its
     * size. The file can take the whole limit, so it goes to disk (or into a `Blob`) and is never
     * held in memory. Only a whole file is ever saved: a failure, a status that is not 2xx or an
     * interruption stops the transfer and leaves nothing behind.
     */
    readonly download: (input: {
      readonly name: string;
      readonly url: string;
      /** Undefined when the host does not say. */
      readonly size: number | undefined;
    }) => Effect.Effect<number, SavedFileStorageError>;
    /** Names that hold no file are ignored. */
    readonly remove: (names: ReadonlyArray<string>) => Effect.Effect<void, SavedFileStorageError>;
    /** An absolute `blob:`, `data:` or `file:` URL, or null when the file is gone. */
    readonly url: (
      name: string,
      mimeType: string,
    ) => Effect.Effect<string | null, SavedFileStorageError>;
    /** At most the first `maxBytes` bytes, or null when the file is gone. */
    readonly read: (
      name: string,
      maxBytes: number,
    ) => Effect.Effect<Uint8Array | null, SavedFileStorageError>;
  }
>()("@t3tools/client-runtime/platform/savedFileStorage") {}
