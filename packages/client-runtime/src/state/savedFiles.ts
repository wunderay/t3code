import {
  AssetAccessError,
  type AssetCreateUrlResult,
  type AssetResource,
} from "@t3tools/contracts/assets";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OrchestrationV2ThreadDetailSnapshot } from "@t3tools/contracts/orchestrationV2";
import type { ProjectReadFileResult } from "@t3tools/contracts/project";
import { decodeFilePreviewText, FILE_TEXT_PREVIEW_MAX_BYTES } from "@t3tools/shared/filePreview";
import { HTML_RENDER_SELECTION_PARAM } from "@t3tools/shared/htmlRender";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import { safeErrorLogAttributes } from "../errors/safeLog.ts";
import * as Persistence from "../platform/persistence.ts";
import { SAVED_FILES_MAX_BYTES, SavedFileStorage } from "../platform/savedFileStorage.ts";
import {
  changeSavedFilesIndex,
  deleteRemovedFiles,
  fileListWrites,
  type SavedFile,
  type SavedFilesIndex,
  threadsNewestFirst,
} from "../platform/savedFilesIndex.ts";
import { isEnvironmentAuthorizationError } from "../rpc/client.ts";
import * as AssetUrlMinter from "./assetUrlMinter.ts";
import { threadKey } from "./entities.ts";
import { savedFileKey, savedFilesOfPage } from "./savedFilesOfPage.ts";

const SAVED_URL_TTL_MS = 24 * 60 * 60_000;
const DOWNLOADS_AT_ONCE = 2;
/** Larger files download one at a time on their own, so the next message's files need not wait. */
const LARGE_FILE_BYTES = 16 * 1024 * 1024;

/** None for a binary file. */
const decodeText = Option.liftThrowable(decodeFilePreviewText);
const isAssetAccessError = Schema.is(AssetAccessError);

export type SavedFileLookup =
  | {
      readonly state: "saved";
      /** `relativeUrl` is an absolute URL on this device. */
      readonly asset: AssetCreateUrlResult;
      readonly savedAt: number;
    }
  | { readonly state: "too-large"; readonly size: number }
  | { readonly state: "not-kept" };

/** The files of recent messages, kept on this device for when their environment is away. */
export class SavedFiles extends Context.Service<
  SavedFiles,
  {
    /**
     * Lists the files of a page that was just saved to the message cache and starts fetching what
     * is missing or changed. It does not wait for the downloads and never fails. `hasPage` answers
     * to `pageToken` from then on.
     */
    readonly syncThread: (
      environmentId: EnvironmentId,
      page: OrchestrationV2ThreadDetailSnapshot,
      pageToken?: string,
    ) => Effect.Effect<void>;
    readonly hasPage: (ref: ScopedThreadRef, pageToken: string) => Effect.Effect<boolean>;
    /** For a thread that leaves the message cache. */
    readonly forgetThread: (
      environmentId: EnvironmentId,
      threadId: ThreadId,
    ) => Effect.Effect<void>;
    /** Null where nothing is kept: an environment that was removed, or a client without storage. */
    readonly lookup: (
      environmentId: EnvironmentId,
      resource: AssetResource,
    ) => Effect.Effect<SavedFileLookup | null>;
    readonly readText: (
      environmentId: EnvironmentId,
      input: { readonly cwd: string; readonly relativePath: string },
    ) => Effect.Effect<Option.Option<ProjectReadFileResult>>;
  }
>()("@t3tools/client-runtime/state/savedFiles") {}

const isHostFile = ({ resource }: SavedFile) => resource._tag === "media-file";

type Outcome =
  /** `file` is undefined when what was listed still stands. */
  | { readonly _tag: "Settled"; readonly file?: SavedFile }
  | { readonly _tag: "Pending" }
  | { readonly _tag: "Refused" };
type PendingFile = SavedFile & { readonly next: string };
type Lane = "small" | "large";

/** A shown page reports its height and selections through a script that its host adds. */
const savedUrl = ({ resource }: SavedFile, { relativeUrl }: AssetCreateUrlResult) =>
  resource._tag === "attachment" && resource.disposition === "inline"
    ? `${relativeUrl}${relativeUrl.includes("?") ? "&" : "?"}${HTML_RENDER_SELECTION_PARAM}=`
    : relativeUrl;

const PENDING: Outcome = { _tag: "Pending" };

const make = Effect.gen(function* () {
  const platformStorage = yield* Effect.serviceOption(SavedFileStorage);
  if (Option.isNone(platformStorage)) {
    // oxlint-disable effecttsgo/effect-fn-opportunity -- nothing to trace
    return SavedFiles.of({
      syncThread: () => Effect.void,
      hasPage: () => Effect.succeed(false),
      forgetThread: () => Effect.void,
      lookup: () => Effect.succeed(null),
      readText: () => Effect.succeedNone,
    });
    // oxlint-enable effecttsgo/effect-fn-opportunity
  }
  const storage = platformStorage.value;
  const listings = fileListWrites(storage);
  const registry = yield* EnvironmentRegistry.EnvironmentRegistry;
  const cache = yield* Persistence.EnvironmentCacheStore;
  const minter = yield* AssetUrlMinter.AssetUrlMinter;
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;

  const readIndex = changeSavedFilesIndex(storage, () => null);
  const update = Effect.fn("SavedFiles.update")(function* (
    change: Parameters<typeof changeSavedFilesIndex>[1],
  ) {
    const index = yield* changeSavedFilesIndex(storage, change);
    yield* deleteRemovedFiles(storage, index);
    return index;
  });
  const fileKey = (environmentId: EnvironmentId, key: string) => `${environmentId}\u0000${key}`;
  const isOf = (environmentId: EnvironmentId, key: string) =>
    key.startsWith(`${environmentId}\u0000`);

  const newName = (fileName: string) =>
    random
      .uuidV4()
      .pipe(
        Effect.map((id) => `${id}${/\.[a-z0-9]{1,10}$/i.exec(fileName)?.[0].toLowerCase() ?? ""}`),
      );
  const logged =
    (message: string, environmentId: EnvironmentId) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.asSome,
        Effect.catch((error) =>
          Effect.logWarning(message).pipe(
            Effect.annotateLogs({ environmentId, ...safeErrorLogAttributes(error) }),
            Effect.as(Option.none<A>()),
          ),
        ),
      );

  const isKept = (environmentId: EnvironmentId) =>
    Effect.map(SubscriptionRef.get(registry.entries), (entries) => entries.has(environmentId));

  /** The size of the file `url` answers, without fetching it. Undefined when the host does not say. */
  const probe = Effect.fn("SavedFiles.probe")(function* (url: string) {
    const response = yield* HttpClient.withScope(http).execute(
      HttpClientRequest.get(url, { headers: { range: "bytes=0-0" } }),
    );
    const total = /^bytes (?:\d+-\d+|\*)\/(\d+)$/.exec(
      response.headers["content-range"] ?? "",
    )?.[1];
    if (response.status !== 200 && response.status !== 206 && !(response.status === 416 && total)) {
      return null;
    }
    // A host that compresses the answer declares the compressed length.
    const declared =
      total ??
      (response.status === 200 && response.headers["content-encoding"] === undefined
        ? response.headers["content-length"]
        : undefined);
    const size = Number(declared);
    return {
      size: Number.isSafeInteger(size) && size >= 0 ? size : undefined,
      mimeType: response.headers["content-type"],
    };
  }, Effect.scoped);

  const download = Effect.fn("SavedFiles.download")(function* (
    key: string,
    file: PendingFile,
    lane: Lane,
  ): Effect.fn.Return<
    Outcome,
    | Effect.Error<ReturnType<typeof probe>>
    | Effect.Error<ReturnType<typeof update>>
    | AssetUrlMinter.AssetUrlMintError,
    EnvironmentSupervisor.EnvironmentSupervisor
  > {
    const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
    const minted = yield* minter.mint({ resource: file.resource });
    const { next, nextSize: _nextSize, isDeviceFull: _isDeviceFull, ...listed } = file;
    if (minted.fileRevision !== undefined && minted.fileRevision === listed.oversizedRevision) {
      return { _tag: "Settled", file: listed };
    }
    if (
      listed.size !== undefined &&
      minted.fileRevision !== undefined &&
      minted.fileRevision === listed.revision
    ) {
      const savedAt = yield* Clock.currentTimeMillis;
      return {
        _tag: "Settled",
        file: { ...listed, ...(listed.name === undefined ? {} : { savedAt }) },
      };
    }
    const prepared = yield* SubscriptionRef.get(supervisor.prepared);
    const url = Option.isSome(prepared)
      ? AssetUrlMinter.resolveAssetUrl(prepared.value.httpBaseUrl, savedUrl(file, minted))
      : null;
    const answer = url === null ? null : yield* probe(url);
    if (url === null || answer === null) return PENDING;
    const { size } = answer;
    const found: SavedFile = {
      resource: listed.resource,
      fileName: listed.fileName,
      mimeType: listed.mimeType ?? answer.mimeType ?? "application/octet-stream",
      ...(size === undefined ? {} : { size }),
      ...(minted.fileRevision === undefined ? {} : { revision: minted.fileRevision }),
      ...(minted.imageDimensions === undefined ? {} : { imageDimensions: minted.imageDimensions }),
    };
    const keepPrevious = () =>
      minted.fileRevision === undefined
        ? listed
        : { ...listed, oversizedRevision: minted.fileRevision };
    if (size !== undefined && size > SAVED_FILES_MAX_BYTES) {
      return { _tag: "Settled", file: listed.name === undefined ? found : keepPrevious() };
    }
    // Makes the room first, so downloads count towards the limit from their start.
    const reserved = yield* update((index) => {
      const current = index.files[key];
      if (current?.next !== next) return null;
      return {
        ...index,
        files: { ...index.files, [key]: { ...current, nextSize: size ?? 0 } },
      };
    });
    // Dropped meanwhile, or no room beside the files of newer threads.
    const held = reserved.files[key];
    if (held?.next !== next) return PENDING;
    if (lane === "small" && size !== undefined && size > LARGE_FILE_BYTES) return PENDING;
    return yield* storage.download({ name: next, url, size }).pipe(
      Effect.zipWith(Clock.currentTimeMillis, (savedSize, savedAt): Outcome => {
        if (savedSize > SAVED_FILES_MAX_BYTES) {
          return {
            _tag: "Settled",
            file: held.name === undefined ? { ...found, size: savedSize } : keepPrevious(),
          };
        }
        return { _tag: "Settled", file: { ...found, size: savedSize, name: next, savedAt } };
      }),
      Effect.catchIf(
        (error) => error.isDeviceFull === true,
        () => {
          const { next: _name, nextSize: _room, ...copy } = held;
          return Effect.succeed<Outcome>({
            _tag: "Settled",
            file: { ...copy, isDeviceFull: true },
          });
        },
      ),
      // A failed transfer leaves no bytes behind. Keep the retry, release the reservation.
      Effect.onError(() =>
        update((index) => {
          const current = index.files[key];
          if (current?.next !== next || current.nextSize === undefined) return null;
          const { nextSize: _room, ...retry } = current;
          return { ...index, files: { ...index.files, [key]: retry } };
        }).pipe(Effect.ignore({ log: true })),
      ),
    );
  });

  /** Records finished downloads. One whose file was dropped meanwhile deletes what it wrote. */
  const settle = (
    settled: ReadonlyArray<{
      readonly key: string;
      readonly next: string;
      readonly file: SavedFile | undefined;
    }>,
  ) =>
    update((index) => {
      const files = { ...index.files };
      const removed = [...index.removed];
      for (const { key, next, file } of settled) {
        const current = files[key];
        if (current?.next === next) {
          const { next: _next, nextSize: _nextSize, ...listed } = current;
          files[key] = file ?? listed;
        } else if (file?.name === next && current?.name !== next) {
          removed.push(next);
        }
      }
      return { ...index, files, removed };
    });

  const isLarge = (file: SavedFile) => (file.nextSize ?? 0) > LARGE_FILE_BYTES;
  /** What an environment still has to send, the newest thread's first. */
  const pendingFiles = (index: SavedFilesIndex, environmentId: EnvironmentId, lane: Lane) =>
    new Map(
      threadsNewestFirst(index)
        .filter(([, thread]) => thread.environmentId === environmentId)
        .flatMap(([, thread]) =>
          thread.files.flatMap((key) => {
            const file = index.files[key];
            return file?.next === undefined || isLarge(file) !== (lane === "large")
              ? []
              : [[key, { ...file, next: file.next }] as const];
          }),
        ),
    );

  const fetchPending = Effect.fn("SavedFiles.fetchPending")(function* (
    environmentId: EnvironmentId,
    lane: Lane,
  ) {
    const pending = pendingFiles(yield* readIndex, environmentId, lane);
    const unwritten: Array<Parameters<typeof settle>[0][number]> = [];
    let isRefused = false;
    yield* Effect.forEach(
      pending,
      Effect.fnUntraced(function* ([key, file]) {
        if (isRefused && isHostFile(file)) return;
        // Between the end of a download and its entry in the index, nothing may cut in.
        yield* Effect.uninterruptibleMask((restore) =>
          restore(
            download(key, file, lane).pipe(
              Effect.catch((error): Effect.Effect<Outcome> => {
                if (isEnvironmentAuthorizationError(error)) {
                  return Effect.succeed({ _tag: "Refused" });
                }
                // The host answered, so asking again changes nothing until the page or session does.
                if (isAssetAccessError(error)) return Effect.succeed({ _tag: "Settled" });
                return Effect.logDebug("Could not save a file for offline use.").pipe(
                  Effect.annotateLogs({ environmentId, ...safeErrorLogAttributes(error) }),
                  Effect.as(PENDING),
                );
              }),
            ),
          ).pipe(
            Effect.flatMap((outcome) => {
              if (outcome._tag === "Refused") isRefused ||= isHostFile(file);
              if (outcome._tag !== "Settled") return Effect.void;
              const settled = { key, next: file.next, file: outcome.file };
              if (outcome.file?.name === file.next) return settle([settled]);
              unwritten.push(settled);
              return Effect.void;
            }),
          ),
        );
      }),
      { concurrency: lane === "large" ? 1 : DOWNLOADS_AT_ONCE, discard: true },
    );
    if (unwritten.length > 0) yield* settle(unwritten);
    if (isRefused) {
      yield* update((current) => ({
        ...current,
        files: Object.fromEntries(
          Object.entries(current.files).filter(
            ([key, file]) => !isOf(environmentId, key) || !isHostFile(file),
          ),
        ),
      }));
    }
  });

  const fetches = yield* FiberMap.make<string>();
  const running = new Map<string, object>();
  const wanted = new Set<string>();
  /** Without `replace`, a fetch that is running looks again for new files before it ends. */
  const startFetching = (
    environmentId: EnvironmentId,
    lane: Lane,
    options?: { readonly replace: true },
  ): Effect.Effect<void> =>
    Effect.suspend(() => {
      const fetchKey = `${lane} ${environmentId}`;
      if (options === undefined && running.has(fetchKey)) {
        wanted.add(fetchKey);
        return Effect.void;
      }
      const run = {};
      running.set(fetchKey, run);
      const end = () => {
        if (running.get(fetchKey) === run) running.delete(fetchKey);
      };
      let isFirst = true;
      const isWanted = () => {
        if (wanted.delete(fetchKey) || isFirst) {
          isFirst = false;
          return true;
        }
        end();
        return false;
      };
      return FiberMap.run(
        fetches,
        fetchKey,
        registry
          .run(
            environmentId,
            Effect.whileLoop({
              while: isWanted,
              body: () =>
                fetchPending(environmentId, lane).pipe(
                  Effect.andThen(lane === "small" ? startLargeFiles(environmentId) : Effect.void),
                ),
              step: () => {},
            }),
          )
          .pipe(
            logged("Could not save files for offline use.", environmentId),
            Effect.ensuring(Effect.sync(end)),
          ),
      );
    }).pipe(Effect.asVoid);
  const startLargeFiles = (environmentId: EnvironmentId) =>
    readIndex.pipe(
      Effect.flatMap((index) =>
        pendingFiles(index, environmentId, "large").size === 0
          ? Effect.void
          : startFetching(environmentId, "large"),
      ),
      logged("Could not save files for offline use.", environmentId),
    );

  const syncThread = Effect.fnUntraced(function* (
    environmentId: EnvironmentId,
    page: OrchestrationV2ThreadDetailSnapshot,
    isLatest: () => boolean,
    pageToken?: string,
  ) {
    if (!isLatest() || !(yield* isKept(environmentId))) return;
    const { thread } = page.projection;
    const listKey = threadKey({ environmentId, threadId: thread.id });
    const root =
      thread.worktreePath ??
      Option.getOrUndefined(yield* cache.loadShell(environmentId))?.projects.find(
        (project) => project.id === thread.projectId,
      )?.workspaceRoot ??
      null;
    const files = yield* Effect.forEach(savedFilesOfPage(page.projection, root), (file) =>
      Effect.map(newName(file.fileName), (next) => ({ ...file, next })),
    );
    const updatedAt = page.projection.updatedAt.epochMilliseconds;
    yield* update((index) => {
      if (!isLatest() || !SubscriptionRef.getUnsafe(registry.entries).has(environmentId))
        return null;
      const previous = index.pages[listKey];
      if (
        previous === undefined &&
        pageToken === undefined &&
        files.length === 0 &&
        !index.threads[listKey]
      )
        return null;
      // A backup restore starts a new log and can reuse sequence numbers.
      const sameLog =
        previous?.eventLogId === undefined ||
        page.eventLogId === undefined ||
        previous.eventLogId === page.eventLogId;
      if (sameLog && previous !== undefined && previous.sequence > page.snapshotSequence)
        return null;
      const token = pageToken ?? (sameLog ? previous?.token : undefined);
      const listed = { ...index.files };
      for (const { resource, fileName, mimeType, next, ...pageFile } of files) {
        const key = fileKey(environmentId, pageFile.key);
        const file = listed[key];
        if (file === undefined) listed[key] = { resource, fileName, mimeType, next };
        else if (
          file.next === undefined &&
          !file.isDeviceFull &&
          // A host that sends no revision would send the whole file again, so it waits for the
          // next session.
          (file.size === undefined || (isHostFile(file) && file.revision !== undefined))
        ) {
          listed[key] = { ...file, next };
        }
      }
      return {
        ...index,
        files: listed,
        pages: {
          ...index.pages,
          [listKey]: {
            sequence: page.snapshotSequence,
            ...(page.eventLogId === undefined ? {} : { eventLogId: page.eventLogId }),
            ...(token === undefined ? {} : { token }),
          },
        },
        threads: {
          ...index.threads,
          [listKey]: {
            environmentId,
            updatedAt,
            root,
            files: files.map(({ key }) => fileKey(environmentId, key)),
          },
        },
      };
    });
    yield* startFetching(environmentId, "small");
  });

  /** A file can change without a new message, so each session checks the newest thread's again. */
  const resume = Effect.fn("SavedFiles.resume")(function* (environmentId: EnvironmentId) {
    const toCheck = (index: SavedFilesIndex) => {
      const threads = threadsNewestFirst(index).filter(
        ([, thread]) => thread.environmentId === environmentId,
      );
      const newest = new Set(threads[0]?.[1].files);
      return [...new Set(threads.flatMap(([, thread]) => thread.files))].flatMap((key) => {
        const file = index.files[key];
        return file !== undefined &&
          file.next === undefined &&
          (file.isDeviceFull || (newest.has(key) && isHostFile(file)))
          ? [[key, file] as const]
          : [];
      });
    };
    const names = new Map(
      yield* Effect.forEach(toCheck(yield* readIndex), ([key, file]) =>
        Effect.map(newName(file.fileName), (next) => [key, next] as const),
      ),
    );
    yield* update((index) => {
      const checked = toCheck(index).flatMap(([key, file]) => {
        const next = names.get(key);
        return next === undefined ? [] : [[key, { ...file, next }] as const];
      });
      return checked.length === 0
        ? null
        : { ...index, files: { ...index.files, ...Object.fromEntries(checked) } };
    });
    // Replaces downloads over a route that may be dead.
    yield* FiberMap.remove(fetches, `large ${environmentId}`);
    yield* startFetching(environmentId, "small", { replace: true });
  });

  const find = Effect.fn("SavedFiles.find")(function* (
    environmentId: EnvironmentId,
    resource: AssetResource,
  ) {
    const index = yield* readIndex;
    const key = savedFileKey(
      resource,
      (threadId) => index.threads[threadKey({ environmentId, threadId })]?.root ?? null,
    );
    return key === null ? undefined : index.files[fileKey(environmentId, key)];
  });

  const lookup = Effect.fn("SavedFiles.lookup")(function* (
    environmentId: EnvironmentId,
    resource: AssetResource,
  ): Effect.fn.Return<SavedFileLookup, Effect.Error<ReturnType<typeof find>>> {
    const file = yield* find(environmentId, resource);
    if (file?.name === undefined) {
      return file?.size !== undefined && file.size > SAVED_FILES_MAX_BYTES
        ? { state: "too-large", size: file.size }
        : { state: "not-kept" };
    }
    const url = yield* storage.url(file.name, file.mimeType ?? "");
    if (url === null) {
      // The system cleared it. Fetch it again with the next session.
      const next = yield* newName(file.fileName);
      yield* update((index) => {
        const entry = Object.entries(index.files).find(([, { name }]) => name === file.name);
        if (entry === undefined) return null;
        const [key, { resource: listed, fileName, mimeType }] = entry;
        return {
          ...index,
          files: { ...index.files, [key]: { resource: listed, fileName, mimeType, next } },
        };
      });
      return { state: "not-kept" };
    }
    return {
      state: "saved",
      asset: {
        relativeUrl: url,
        expiresAt: (yield* Clock.currentTimeMillis) + SAVED_URL_TTL_MS,
        ...(file.revision === undefined ? {} : { fileRevision: file.revision }),
        ...(file.imageDimensions === undefined ? {} : { imageDimensions: file.imageDimensions }),
      },
      savedAt: file.savedAt ?? 0,
    };
  });

  const readText = function* (
    environmentId: EnvironmentId,
    { cwd, relativePath }: { readonly cwd: string; readonly relativePath: string },
  ) {
    const file = yield* find(environmentId, {
      _tag: "draft-workspace-file",
      cwd,
      path: relativePath,
    });
    if (file?.name === undefined) return Option.none<ProjectReadFileResult>();
    const bytes = yield* storage.read(file.name, FILE_TEXT_PREVIEW_MAX_BYTES);
    if (bytes === null) return Option.none<ProjectReadFileResult>();
    const byteLength = file.size ?? bytes.byteLength;
    return Option.map(
      decodeText(bytes, byteLength > bytes.byteLength),
      ({ text, truncated }): ProjectReadFileResult => ({
        relativePath,
        contents: text,
        byteLength,
        truncated,
        readOnly: true,
      }),
    );
  };

  const followed = yield* FiberMap.make<EnvironmentId>();
  yield* SubscriptionRef.changes(registry.entries).pipe(
    Stream.runForEach((entries) =>
      Effect.forEach(
        [...entries.values()].filter(({ enabled }) => enabled),
        ({ target: { environmentId } }) =>
          FiberMap.run(
            followed,
            environmentId,
            registry
              .followStream(
                environmentId,
                Stream.unwrap(
                  Effect.map(EnvironmentSupervisor.EnvironmentSupervisor, (supervisor) =>
                    SubscriptionRef.changes(supervisor.session),
                  ),
                ),
              )
              .pipe(
                Stream.map(Option.getOrNull),
                Stream.changes,
                Stream.filter((session) => session !== null),
                Stream.runForEach(() =>
                  resume(environmentId).pipe(
                    logged("Could not check the saved files.", environmentId),
                  ),
                ),
              ),
            { onlyIfMissing: true },
          ),
        { discard: true },
      ),
    ),
    Effect.forkScoped,
  );

  return SavedFiles.of({
    syncThread: Effect.fn("SavedFiles.syncThread")(
      (environmentId: EnvironmentId, page: OrchestrationV2ThreadDetailSnapshot, token?: string) =>
        listings.save(
          environmentId,
          page.projection.thread.id,
          (isLatest) => syncThread(environmentId, page, isLatest, token),
          page,
        ),
      (effect, environmentId) =>
        effect.pipe(logged("Could not list the files to save.", environmentId), Effect.asVoid),
    ),
    hasPage: Effect.fn("SavedFiles.hasPage")(
      function* (ref, pageToken) {
        return (yield* readIndex).pages[threadKey(ref)]?.token === pageToken;
      },
      (effect, ref) =>
        effect.pipe(
          logged("Could not look for a saved page.", ref.environmentId),
          Effect.map(Option.contains(true)),
        ),
    ),
    forgetThread: Effect.fn("SavedFiles.forgetThread")(
      function* (environmentId, threadId) {
        listings.removeThread(environmentId, threadId);
        const key = threadKey({ environmentId, threadId });
        yield* update((index) => {
          if (index.threads[key] === undefined && index.pages[key] === undefined) return null;
          const { [key]: _forgotten, ...threads } = index.threads;
          const { [key]: _page, ...pages } = index.pages;
          return { ...index, threads, pages };
        });
      },
      (effect, environmentId) =>
        effect.pipe(logged("Could not drop the saved files.", environmentId), Effect.asVoid),
    ),
    lookup: Effect.fnUntraced(
      function* (environmentId, resource) {
        return (yield* isKept(environmentId)) ? yield* lookup(environmentId, resource) : null;
      },
      (effect, environmentId) =>
        effect.pipe(
          logged("Could not look for a saved file.", environmentId),
          Effect.map(Option.getOrNull),
        ),
    ),
    readText: Effect.fn("SavedFiles.readText")(readText, (effect, environmentId) =>
      effect.pipe(
        logged("Could not read a saved file.", environmentId),
        Effect.map(Option.flatten),
      ),
    ),
  });
});

export const layer = Layer.effect(SavedFiles, make);
