import { expect, it } from "@effect/vitest";
import { type AssetResource, AssetWorkspaceAssetNotFoundError } from "@t3tools/contracts/assets";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadDetailSnapshot } from "@t3tools/contracts/orchestrationV2";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import {
  SAVED_FILES_MAX_BYTES,
  SavedFileStorage,
  SavedFileStorageError,
} from "../platform/savedFileStorage.ts";
import { clearSavedFiles } from "../platform/savedFilesIndex.ts";
import * as Story from "../../testkit/story/Story.ts";
import {
  awaitAtom,
  awaitRef,
  type ClientStoryState,
  makeAtomRuntime,
} from "../../testkit/story/Runner.ts";
import { assetUrlStateFromResult, createAssetEnvironmentAtoms } from "./assets.ts";
import {
  v2MessageRow,
  v2Projection,
  v2ShellSnapshot,
  v2ThreadId,
} from "./orchestrationV2TestFixtures.ts";
import * as SavedFiles from "./savedFiles.ts";

const desk = Story.Host.define("desk", {
  label: "Desk",
  httpBaseUrl: "https://desk.example.test",
});
const environmentId = desk.environmentId;
const root = "/workspace/project";

const makeStorage = Effect.gen(function* () {
  const index = yield* SubscriptionRef.make<string | null>(null);
  const files = new Map<string, Uint8Array>();
  const state: {
    isFull: boolean;
    beforeDownload: Effect.Effect<void>;
    beforeIndex: Effect.Effect<void>;
  } = {
    isFull: false,
    beforeDownload: Effect.void,
    beforeIndex: Effect.void,
  };
  const layer = Layer.succeed(
    SavedFileStorage,
    SavedFileStorage.of({
      updateIndex: (change) =>
        Effect.suspend(() => {
          const before = state.beforeIndex;
          state.beforeIndex = Effect.void;
          return Effect.andThen(
            before,
            SubscriptionRef.updateAndGet(index, (current) => change(current) ?? current),
          );
        }),
      download: Effect.fnUntraced(function* ({ name, url }) {
        yield* state.beforeDownload;
        const failure = (cause: unknown) =>
          new SavedFileStorageError({ operation: "download", cause });
        if (state.isFull) {
          return yield* new SavedFileStorageError({
            operation: "download",
            isDeviceFull: true,
            cause: "full",
          });
        }
        const file = hostFiles.get(decodeURIComponent(new URL(url).pathname.split("/").at(-1)!));
        if (file === undefined || file.status !== undefined) return yield* failure("no file");
        const body = new TextEncoder().encode(file.body ?? "");
        files.set(name, body);
        return file.size ?? body.byteLength;
      }),
      remove: (names) => Effect.sync(() => names.forEach((name) => files.delete(name))),
      url: (name, mimeType) =>
        Effect.sync(() => (files.has(name) ? `file:///saved/${name}#${mimeType}` : null)),
      read: (name, maxBytes) => Effect.sync(() => files.get(name)?.slice(0, maxBytes) ?? null),
    }),
  );
  const hostFiles = new Map<string, HostFile>();
  /** Waits until nothing is left to download or delete. */
  const settled = awaitRef(
    index,
    (raw) => raw !== null && !raw.includes('"next"') && raw.includes('"removed":[]'),
  );
  return { index, files, hostFiles, state, layer, settled };
});
type TestStorage = Effect.Success<typeof makeStorage>;

interface HostFile {
  body?: string;
  unknownSize?: boolean;
  size?: number;
  revision?: string;
  status?: number;
}

const encodeRefusal = Schema.encodeSync(EnvironmentAuthorizationError);
const encodeNotFound = Schema.encodeSync(AssetWorkspaceAssetNotFoundError);

const nameOf = (resource: AssetResource) =>
  resource._tag === "attachment"
    ? resource.attachmentId
    : resource._tag === "media-file"
      ? resource.path
      : resource._tag;

/** Serves `storage.hostFiles` by path or attachment id. Returns the names it was asked the size of. */
const serveFiles = (
  state: ClientStoryState,
  { hostFiles }: TestStorage,
  refused: ReadonlySet<string> = new Set(),
) => {
  const probed: string[] = [];
  const host = state.host(desk);
  host.setRpcHandler(WS_METHODS.assetsCreateUrl, ({ socket, request }) =>
    Effect.sync(() => {
      const { resource } = request.payload as { readonly resource: AssetResource };
      const file = hostFiles.get(nameOf(resource));
      if (refused.has(nameOf(resource))) {
        const error = new EnvironmentAuthorizationError({
          message: "No file access.",
          requiredScope: "filesystem:read",
        });
        socket.sendExitFail(request.id, encodeRefusal(error));
      } else if (file === undefined) {
        const error = new AssetWorkspaceAssetNotFoundError({ resource });
        socket.sendExitFail(request.id, encodeNotFound(error));
      } else {
        socket.sendExitSuccess(request.id, {
          relativeUrl: `/api/assets/token/${encodeURIComponent(nameOf(resource))}`,
          expiresAt: 4e12,
          ...(file.revision === undefined ? {} : { fileRevision: file.revision }),
        });
      }
    }),
  );
  host.setHttpPatternHandler(
    "assets",
    (pathname) => pathname.startsWith("/api/assets/"),
    ({ url }) =>
      Effect.sync(() => {
        const name = decodeURIComponent(url.pathname.split("/").at(-1)!);
        probed.push(name);
        const file = hostFiles.get(name);
        if (file?.unknownSize)
          return new Response("x", { headers: { "content-encoding": "gzip" } });
        const size = file?.size ?? file?.body?.length ?? 0;
        return size === 0
          ? new Response(null, { status: 416, headers: { "content-range": "bytes */0" } })
          : new Response("x", {
              status: 206,
              headers: { "content-range": `bytes 0-0/${size}` },
            });
      }),
  );
  return probed;
};

const message = (
  text: string,
  ordinal: number,
  attachments: ReadonlyArray<string> = [],
): OrchestrationV2ThreadDetailSnapshot["projection"]["visibleTurnItems"][number] => {
  const row = v2MessageRow(text, ordinal);
  if (row.item.type !== "user_message") return row;
  const { createdBy: _by, creationSource: _source, inputIntent: _intent, ...item } = row.item;
  return {
    ...row,
    item: {
      ...item,
      type: "assistant_message",
      streaming: false,
      attachments: attachments.map((id) => ({
        type: "file",
        id,
        name: `${id}.pdf`,
        mimeType: "application/pdf",
        sizeBytes: 10,
      })),
    },
  };
};

const page = (
  visibleTurnItems: OrchestrationV2ThreadDetailSnapshot["projection"]["visibleTurnItems"],
  threadId = v2ThreadId,
): OrchestrationV2ThreadDetailSnapshot => ({
  snapshotSequence: 1,
  projection: {
    ...v2Projection,
    thread: { ...v2Projection.thread, id: threadId },
    visibleTurnItems,
  },
});

const savedFiles = (state: ClientStoryState) =>
  Context.get(state.runtimeContext(), SavedFiles.SavedFiles);
const attachment = (attachmentId: string) => ({ _tag: "attachment" as const, attachmentId });
const hostFile = (path: string) => ({ _tag: "media-file" as const, threadId: v2ThreadId, path });
const states = (state: ClientStoryState, resources: ReadonlyArray<AssetResource>) =>
  Effect.forEach(resources, (resource) =>
    Effect.map(savedFiles(state).lookup(environmentId, resource), (found) => found?.state),
  );

const story = (
  name: string,
  run: (state: ClientStoryState, storage: TestStorage) => Effect.Effect<void>,
) =>
  Effect.flatMap(makeStorage, (storage) =>
    Story.make({
      name,
      hosts: [desk],
      extraLayer: storage.layer,
      seedStorage: ({ shellCache }) => void shellCache.set(environmentId, v2ShellSnapshot),
    })(
      Story.Client.registerBearer(desk),
      Story.Client.awaitConnected(desk),
      Story.do(name, (state) => run(state, storage)),
    ),
  );

it.effect("a late background page cannot replace a newer file list or mark itself saved", () =>
  story("out-of-order pages", (state, storage) =>
    Effect.gen(function* () {
      storage.hostFiles.set("latest", { body: "new" });
      const probed = serveFiles(state, storage);
      const saved = savedFiles(state);
      const ref = { environmentId, threadId: v2ThreadId };
      const latest = page([message("File", 2, ["latest"])]);
      storage.state.beforeIndex = saved.syncThread(environmentId, page([]), "old");
      yield* saved.syncThread(environmentId, { ...latest, snapshotSequence: 2 }, "new");
      yield* storage.settled;
      yield* saved.syncThread(environmentId, page([]), "old");
      expect(yield* saved.hasPage(ref, "new")).toBe(true);
      expect(yield* saved.hasPage(ref, "old")).toBe(false);
      expect(storage.files.size).toBe(1);
      yield* saved.syncThread(environmentId, { ...page([]), snapshotSequence: 3 }, "gone");
      yield* storage.settled;
      expect(yield* saved.hasPage(ref, "gone")).toBe(true);
      expect(storage.files.size).toBe(0);
      yield* saved.syncThread(environmentId, latest, "old");
      yield* storage.settled;
      expect(probed).toEqual(["latest"]);
    }),
  ),
);

it.effect("opens the newest synced copy of a message's files while the host is away", () =>
  story("read files offline", (state, storage) =>
    Effect.gen(function* () {
      const notesPath = `${root}/docs/notes.md`;
      storage.hostFiles
        .set("attachment-1", { body: "pdf" })
        .set(notesPath, { body: "first", revision: "1" })
        .set(`${root}/src/app.ts`, { body: "code", revision: "1" });
      const probed = serveFiles(state, storage);
      const saved = page([
        message("See [the notes](docs/./notes.md) and `src/app.ts`.", 1, ["attachment-1"]),
      ]);
      const read = Effect.map(
        savedFiles(state).readText(environmentId, { cwd: root, relativePath: "docs/notes.md" }),
        Option.map(({ contents, readOnly }) => ({ contents, readOnly })),
      );

      yield* savedFiles(state).syncThread(environmentId, saved);
      yield* storage.settled;
      expect(probed.toSorted()).toEqual([notesPath, `${root}/src/app.ts`, "attachment-1"]);

      // Only the file that changed is sent again, and its old copy goes.
      storage.hostFiles.set(notesPath, { body: "second", revision: "2" });
      yield* savedFiles(state).syncThread(environmentId, saved);
      yield* storage.settled;
      expect(probed.slice(3)).toEqual([notesPath]);
      expect(storage.files.size).toBe(3);

      // A host that no longer has the file leaves the copy that was synced.
      storage.hostFiles.delete(notesPath);
      yield* savedFiles(state).syncThread(environmentId, saved);
      yield* storage.settled;
      expect(yield* read).toEqual(Option.some({ contents: "second", readOnly: true }));

      const atoms = createAssetEnvironmentAtoms(yield* makeAtomRuntime(state));
      const target = {
        environmentId,
        input: {
          resource: { _tag: "workspace-file", threadId: v2ThreadId, path: "docs/notes.md" },
        },
      } as const;
      yield* state.registry().setEnabled(environmentId, false);
      const url = yield* awaitAtom(
        state.atomRegistry,
        atoms.createUrl(target),
        (result) => !AsyncResult.isInitial(result) && !result.waiting,
      );
      expect(assetUrlStateFromResult(url, null)).toMatchObject({
        _tag: "Success",
        saved: true,
        fileRevision: "2",
        url: expect.stringMatching(/^file:\/\/\/saved\/.+\.md#/),
      });
      expect(
        yield* awaitAtom(state.atomRegistry, atoms.savedFile(target), (file) => file !== null),
      ).toMatchObject({ state: "saved" });
    }).pipe(Effect.orDie),
  ),
);

it.effect("keeps a file of any size up to the device's limit, and says which are larger", () =>
  story("size limit", (state, storage) =>
    Effect.gen(function* () {
      storage.hostFiles
        .set("huge", { body: "x", size: SAVED_FILES_MAX_BYTES + 1 })
        .set("large", { body: "x", size: SAVED_FILES_MAX_BYTES - 5 })
        .set("empty", {})
        .set("small", { body: "small" });
      serveFiles(state, storage);
      const names = ["small", "empty", "large", "huge"];
      yield* savedFiles(state).syncThread(environmentId, page([message("Files", 1, names)]));
      yield* storage.settled;
      expect(yield* states(state, names.map(attachment))).toEqual([
        "saved",
        "saved",
        "saved",
        "too-large",
      ]);
    }).pipe(Effect.orDie),
  ),
);

it.effect(
  "keeps the older copy when the device is full, and tries again with the next session",
  () =>
    story("device full", (state, storage) =>
      Effect.gen(function* () {
        const notesPath = `${root}/notes.md`;
        serveFiles(state, storage);
        const saved = page([message("See `./notes.md`.", 1)]);
        const read = Effect.map(
          savedFiles(state).readText(environmentId, { cwd: root, relativePath: "notes.md" }),
          Option.map(({ contents }) => contents),
        );
        storage.hostFiles.set(notesPath, { body: "first", revision: "1" });
        yield* savedFiles(state).syncThread(environmentId, saved);
        yield* storage.settled;

        storage.state.isFull = true;
        storage.hostFiles.set(notesPath, { body: "second", revision: "2" });
        yield* savedFiles(state).syncThread(environmentId, saved);
        yield* storage.settled;
        expect(yield* read).toEqual(Option.some("first"));

        storage.state.isFull = false;
        yield* state.registry().setEnabled(environmentId, false);
        yield* state.registry().setEnabled(environmentId, true);
        yield* awaitRef(storage.index, (raw) => raw?.includes('"revision":"2"') === true);
        expect(yield* read).toEqual(Option.some("second"));

        // Nor does a version too large for the device replace the last one that fitted.
        storage.hostFiles.set(notesPath, { size: SAVED_FILES_MAX_BYTES + 1, revision: "3" });
        yield* savedFiles(state).syncThread(environmentId, saved);
        yield* storage.settled;
        expect(yield* read).toEqual(Option.some("second"));

        // When only the download reveals the real size, don't repeat it on every sync.
        let downloads = 0;
        storage.state.beforeDownload = Effect.sync(() => {
          downloads++;
        });
        storage.hostFiles.set(notesPath, {
          unknownSize: true,
          size: SAVED_FILES_MAX_BYTES + 1,
          revision: "4",
        });
        const refresh = savedFiles(state)
          .syncThread(environmentId, saved)
          .pipe(Effect.andThen(storage.settled));
        yield* refresh;
        yield* refresh;
        expect(downloads).toBe(1);
        expect(yield* read).toEqual(Option.some("second"));
        storage.hostFiles.set(notesPath, { body: "next", revision: "5" });
        yield* refresh;
        expect(yield* read).toEqual(Option.some("next"));
      }).pipe(Effect.orDie),
    ),
);

it.effect("drops host files once file access is refused, and keeps attachments", () =>
  story("refused files", (state, storage) =>
    Effect.gen(function* () {
      const secret = `${root}/secret.txt`;
      const refused = new Set<string>();
      storage.hostFiles
        .set("attachment-1", { body: "pdf" })
        .set(secret, { body: "secret", revision: "1" });
      serveFiles(state, storage, refused);
      const saved = page([message("In `./secret.txt`", 1, ["attachment-1"])]);
      yield* savedFiles(state).syncThread(environmentId, saved);
      yield* storage.settled;
      expect(storage.files.size).toBe(2);

      refused.add(secret);
      yield* savedFiles(state).syncThread(environmentId, saved);
      yield* storage.settled;
      expect(yield* states(state, [attachment("attachment-1"), hostFile(secret)])).toEqual([
        "saved",
        "not-kept",
      ]);
      expect(storage.files.size).toBe(1);
    }).pipe(Effect.orDie),
  ),
);

it.effect("a clear while listing a page leaves no token or downloads behind", () =>
  story("clear before indexing", (state, storage) =>
    Effect.gen(function* () {
      storage.hostFiles.set("one", { body: "abc" });
      const probed = serveFiles(state, storage);
      storage.state.beforeIndex = clearSavedFiles(environmentId).pipe(
        Effect.provide(storage.layer),
        Effect.orDie,
      );
      const saved = savedFiles(state);
      yield* saved.syncThread(environmentId, page([message("File", 1, ["one"])]), "page");
      expect(yield* saved.hasPage({ environmentId, threadId: v2ThreadId }, "page")).toBe(false);
      expect(probed).toEqual([]);
      expect(storage.files.size).toBe(0);
    }),
  ),
);

it.effect("keeps the size without retaining or re-fetching an oversized chunked attachment", () =>
  story("unknown length", (state, storage) =>
    Effect.gen(function* () {
      storage.hostFiles.set("large", { unknownSize: true, size: SAVED_FILES_MAX_BYTES + 1 });
      const probed = serveFiles(state, storage);
      const saved = page([message("File", 1, ["large"])]);
      yield* savedFiles(state).syncThread(environmentId, saved);
      yield* storage.settled;
      expect(yield* states(state, [attachment("large")])).toEqual(["too-large"]);
      expect(storage.files.size).toBe(0);
      yield* savedFiles(state).syncThread(environmentId, saved);
      yield* storage.settled;
      expect(probed).toEqual(["large"]);
    }).pipe(Effect.orDie),
  ),
);

it.effect("a failed transfer leaves its retry queued without occupying the file budget", () =>
  story("failed transfer", (state, storage) =>
    Effect.gen(function* () {
      storage.hostFiles.set("one", { body: "abc", status: 503 });
      serveFiles(state, storage);
      const started = yield* Deferred.make<void>();
      storage.state.beforeDownload = Deferred.succeed(started, undefined).pipe(Effect.asVoid);
      const saved = page([message("File", 1, ["one"])]);
      yield* savedFiles(state).syncThread(environmentId, saved);
      yield* Deferred.await(started);
      yield* awaitRef(
        storage.index,
        (raw) => raw !== null && raw.includes('"next"') && !raw.includes('"nextSize"'),
      );
      storage.hostFiles.set("one", { body: "abc" });
      yield* savedFiles(state).syncThread(environmentId, saved);
      yield* storage.settled;
      expect(storage.files.size).toBe(1);
    }).pipe(Effect.orDie),
  ),
);

it.effect("a clear during a download leaves no file behind", () =>
  story("clear while downloading", (state, storage) =>
    Effect.gen(function* () {
      storage.hostFiles.set("attachment-1", { body: "pdf" });
      serveFiles(state, storage);
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      storage.state.beforeDownload = Deferred.succeed(started, undefined).pipe(
        Effect.andThen(Deferred.await(release)),
      );
      yield* savedFiles(state).syncThread(
        environmentId,
        page([message("File", 1, ["attachment-1"])]),
      );
      yield* Deferred.await(started);
      yield* clearSavedFiles(environmentId).pipe(Effect.provide(storage.layer));
      yield* Deferred.succeed(release, undefined);
      yield* storage.settled;
      expect(storage.files.size).toBe(0);
    }).pipe(Effect.orDie),
  ),
);

it.effect("makes room across environments by dropping the files of the oldest threads", () =>
  story("eviction", (state, storage) =>
    Effect.gen(function* () {
      const quarter = SAVED_FILES_MAX_BYTES / 4;
      storage.hostFiles.set("new", { body: "new", size: 2 * quarter });
      serveFiles(state, storage);
      const other = EnvironmentId.make("laptop");
      const key = (environment: EnvironmentId, name: string) =>
        `${environment}\u0000attachment:${name}`;
      const kept = [
        key(environmentId, "shared"),
        key(environmentId, "old"),
        key(environmentId, "recent"),
        key(other, "old"),
      ];
      for (const name of kept) storage.files.set(name, new Uint8Array(1));
      const thread = (
        environment: EnvironmentId,
        updatedAt: number,
        names: ReadonlyArray<string>,
      ) => ({
        environmentId: environment,
        updatedAt,
        root: null,
        files: names.map((name) => key(environment, name)),
      });
      yield* SubscriptionRef.set(
        storage.index,
        JSON.stringify({
          threads: {
            oldest: thread(other, -3, ["old"]),
            older: thread(environmentId, -2, ["shared", "old"]),
            newer: thread(environmentId, -1, ["shared", "recent"]),
          },
          files: Object.fromEntries(
            kept.map((name) => [
              name,
              {
                resource: attachment(name),
                fileName: "a.pdf",
                mimeType: "application/pdf",
                name,
                size: quarter,
                savedAt: 0,
              },
            ]),
          ),
          pages: {},
          removed: [],
        }),
      );
      yield* savedFiles(state).syncThread(
        environmentId,
        page([message("File", 1, ["new"])], ThreadId.make("newest")),
      );
      yield* storage.settled;
      expect(yield* states(state, ["shared", "old", "recent", "new"].map(attachment))).toEqual([
        "saved",
        "not-kept",
        "saved",
        "saved",
      ]);
      expect(storage.files.has(key(other, "old"))).toBe(false);
    }).pipe(Effect.orDie),
  ),
);
