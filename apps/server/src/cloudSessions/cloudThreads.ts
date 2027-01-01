import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

/** A T3 thread that runs in a Claude Code cloud session or a Codex cloud thread. */
export const CloudThread = Schema.Struct({
  nativeThreadId: Schema.String,
  threadId: Schema.optionalKey(ThreadId),
  providerInstanceId: Schema.optionalKey(ProviderInstanceId),
  cursor: Schema.optionalKey(Schema.String),
  /** Digest of the linked files' text it was last sent, so only a change is sent again. */
  linkedFiles: Schema.optionalKey(Schema.String),
  sessionId: Schema.String,
  url: Schema.String,
  title: Schema.String,
  startedAt: Schema.Number,
});
export type CloudThread = typeof CloudThread.Type;

const Store = Schema.fromJsonString(Schema.Struct({ threads: Schema.Array(CloudThread) }));
const decodeStore = Schema.decodeEffect(Store);
const encodeStore = Schema.encodeEffect(Store);

// Provider instances open separate adapters but share one file for each cloud.
const gate = Semaphore.makeUnsafe(1);

// Providers open separate stores, even for sessions shown in the same window.
// Announce a newly saved binding once. Cursor updates do not change the list.
const listeners = new Set<(stateDir: string) => void>();
export const registrations = Effect.fn("CloudThreads.registrations")(function* (stateDir: string) {
  const changes = yield* Queue.sliding<void>(1);
  const listener = (dir: string) => {
    if (stateDir === dir) Queue.offerUnsafe(changes, undefined);
  };
  yield* Effect.acquireRelease(
    Effect.sync(() => {
      listeners.add(listener);
    }),
    () =>
      Effect.sync(() => {
        listeners.delete(listener);
      }),
  );
  return changes;
});

/** Which cloud session each cloud thread runs in, kept in the server's state folder. */
export const make = Effect.fn("CloudThreads.make")(function* (
  stateDir: string,
  cloud: "claude" | "codex",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const file = path.join(stateDir, `${cloud}-cloud-threads.json`);

  // Only a missing file is an empty store. A partial or unreadable store must
  // never cause a new session to replace the owner's existing conversations.
  const read = fs.readFileString(file).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.succeed('{"threads":[]}'),
    ),
    Effect.flatMap(decodeStore),
    Effect.map((store) => store.threads),
  );

  return {
    all: read.pipe(Effect.orElseSucceed((): ReadonlyArray<CloudThread> => [])),
    // Provider adapters can allocate a fresh native id for a follow-up. An
    // offloaded assignment stays in its original cloud session across that reset.
    get: (nativeThreadId: string, assignment?: ThreadId) =>
      read.pipe(
        Effect.map((threads) =>
          threads.find((t) =>
            assignment === undefined
              ? t.nativeThreadId === nativeThreadId
              : t.threadId === assignment,
          ),
        ),
      ),
    put: (thread: CloudThread) =>
      gate.withPermits(1)(
        read.pipe(
          Effect.flatMap((threads) => {
            const created = !threads.some((t) => t.sessionId === thread.sessionId);
            const others = threads.filter(
              (t) => t.nativeThreadId !== thread.nativeThreadId && t.sessionId !== thread.sessionId,
            );
            return encodeStore({ threads: [thread, ...others] }).pipe(
              Effect.flatMap((contents) => writeFileStringAtomically({ filePath: file, contents })),
              Effect.tap(
                Effect.sync(() => {
                  if (created) for (const notify of listeners) notify(stateDir);
                }),
              ),
            );
          }),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.provideService(HostProcess.Platform, platform),
        ),
      ),
  };
});

export type CloudThreads = Effect.Success<ReturnType<typeof make>>;
