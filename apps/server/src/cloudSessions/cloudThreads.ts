import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

/** A T3 thread that runs in a Claude Code cloud session or a Codex cloud thread. */
export const CloudThread = Schema.Struct({
  nativeThreadId: Schema.String,
  sessionId: Schema.String,
  url: Schema.String,
  title: Schema.String,
  startedAt: Schema.Number,
});
export type CloudThread = typeof CloudThread.Type;

const Store = Schema.fromJsonString(Schema.Struct({ threads: Schema.Array(CloudThread) }));
const decodeStore = Schema.decodeEffect(Store);
const encodeStore = Schema.encodeEffect(Store);

/** Which cloud session each cloud thread runs in, kept in the server's state folder. */
export const make = Effect.fn("CloudThreads.make")(function* (
  stateDir: string,
  cloud: "claude" | "codex",
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const file = path.join(stateDir, `${cloud}-cloud-threads.json`);
  const gate = yield* Semaphore.make(1);

  const all = fs.readFileString(file).pipe(
    Effect.flatMap(decodeStore),
    Effect.map((store) => store.threads),
    Effect.orElseSucceed((): ReadonlyArray<CloudThread> => []),
  );

  return {
    all,
    get: (nativeThreadId: string) =>
      all.pipe(Effect.map((threads) => threads.find((t) => t.nativeThreadId === nativeThreadId))),
    put: (thread: CloudThread) =>
      gate.withPermits(1)(
        all.pipe(
          Effect.map((threads) => [
            thread,
            ...threads.filter((t) => t.nativeThreadId !== thread.nativeThreadId),
          ]),
          Effect.flatMap((threads) => encodeStore({ threads })),
          Effect.flatMap((contents) => writeFileStringAtomically({ filePath: file, contents })),
          Effect.provideService(FileSystem.FileSystem, fs),
          Effect.provideService(Path.Path, path),
          Effect.provideService(HostProcess.Platform, platform),
        ),
      ),
  };
});

export type CloudThreads = Effect.Success<ReturnType<typeof make>>;
