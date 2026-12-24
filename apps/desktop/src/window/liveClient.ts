// oxlint-disable effecttsgo/node-builtin-import -- Hashes the files of a build.
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Electron from "electron";

import { kept } from "../live/kept.ts";

/** The files a built client names in its page, or none when `html` is not a built client. */
export function clientEntryFiles(html: string) {
  const files = [
    ...html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="\/?(assets\/[\w./-]+\.(?:js|css))"/gu),
  ].flatMap((entry) => entry[1] ?? []);
  return files.some((file) => file.endsWith(".js")) && files.every((file) => !file.includes(".."))
    ? files
    : [];
}

/** One hash over every file in a build, or none when it cannot all be read. `use` sees each file. */
export const hashClientBuild = Effect.fn("desktop.liveClient.hashBuild")(
  function* (directory: string, use?: (name: string, contents: Uint8Array) => void) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const hash = NodeCrypto.createHash("sha256");
    const names = yield* fs.readDirectory(directory, { recursive: true });
    // As apps/server/src/hot/load.ts does for `LiveBuild.clientHash`, on any platform.
    for (const name of names.map((file) => file.replaceAll(path.sep, "/")).toSorted()) {
      const file = path.join(directory, name);
      // Through a linked folder the app would serve files that are not listed here.
      if (Option.isSome(yield* fs.readLink(file).pipe(Effect.option))) return undefined;
      if ((yield* fs.stat(file)).type === "Directory") continue;
      const contents = yield* fs.readFile(file);
      hash.update(`${name}\0${contents.byteLength}\0`).update(contents);
      use?.(name, contents);
    }
    return hash.digest("hex");
  },
  Effect.orElseSucceed(() => undefined),
);

/** Reloads the main window's page. False when it stays, because it asked to keep unsaved work. */
export const reloadPage = (
  page: Pick<
    Electron.WebContents,
    "forcefullyCrashRenderer" | "isDestroyed" | "off" | "on" | "reloadIgnoringCache"
  >,
) =>
  Effect.callback<boolean>((resume) => {
    const forget = () => {
      page.off("did-navigate", loaded);
      page.off("will-prevent-unload", kept);
    };
    const end = (replaced: boolean) => {
      forget();
      resume(Effect.succeed(replaced));
    };
    const loaded = () => end(true);
    const kept = () => end(false);
    page.on("did-navigate", loaded);
    page.on("will-prevent-unload", kept);
    page.reloadIgnoringCache();
    return Effect.sync(forget);
  }).pipe(
    Effect.timeoutOrElse({
      duration: "10 seconds",
      orElse: () =>
        Effect.sync(() => {
          // A page stuck in a loop never leaves by itself. DesktopWindow loads a crashed one again.
          if (!page.isDestroyed()) page.forcefullyCrashRenderer();
          return true;
        }),
    }),
  );

const BUNDLED = "bundled";
// A build that has not drawn the app after this many polls is taken back.
const TRIAL_POLLS = 3;

/** Kept beside the builds, never inside one: whoever hands over a build must not answer for you. */
const Trust = Schema.Struct({
  /** Hashes of the builds you said yes to. */
  approved: Schema.Array(Schema.String),
  /** The last build that drew the app, and its hash. */
  proven: Schema.optional(Schema.Struct({ build: Schema.String, hash: Schema.String })),
});
export const encodeTrust = Schema.encodeSync(Schema.fromJsonString(Trust));
const decodeTrust = Schema.decodeUnknownOption(Schema.fromJsonString(Trust));
export const readTrust = (json: string | undefined) =>
  Option.getOrElse(decodeTrust(json), (): typeof Trust.Type => ({ approved: [] }));

export interface LiveClientFolder {
  /** Holds one folder per build, and `current`, which names the one to show. */
  readonly root: string;
  readonly read: (path: string) => Promise<string | undefined>;
  readonly write: (path: string, text: string) => Promise<void>;
  readonly hash: (directory: string) => Promise<string | undefined>;
  /** Another frontend is shown, so nothing here applies. */
  readonly overridden: () => boolean;
}

export interface LiveClientPage {
  readonly approve: () => Promise<boolean>;
  /** Whether a reload now loses nothing. The page saves its view state when it agrees. */
  readonly ready: () => Promise<boolean>;
  /** Whether the page that loaded draws the app. */
  readonly started: () => Promise<boolean>;
  /** Whether another page has loaded; see `reloadPage`. */
  readonly reload: () => Promise<boolean>;
  /** Tells the user that a build was taken back. */
  readonly refused: () => void;
}

export function liveClient() {
  let folder: LiveClientFolder | undefined;
  let trust: typeof Trust.Type = { approved: [] };
  let active = BUNDLED;
  let trial: { readonly hash: string; readonly previous: string; pollsLeft: number } | undefined;
  let waiting: string | undefined;
  const refused = new Set<string>();
  /** Hashes of clients you allowed with the live build they belong to. In memory only: no file counts. */
  const allowed = new Set<string>();
  const holds: (() => boolean)[] = [];
  let working = 0;

  const held = () => holds.some((isBusy) => isBusy());
  const directoryOf = (build: string) => folder!.root + "/" + build;
  const readCurrent = async () => {
    const marker = (await folder!.read(folder!.root + "/current"))?.trim();
    return marker && /^[A-Za-z0-9-]{1,80}$/u.test(marker) ? marker : undefined;
  };
  const writeCurrent = (build: string) => folder!.write(folder!.root + "/current", build);
  const setTrust = (next: typeof Trust.Type) => {
    trust = next;
    return folder!.write(folder!.root + ".json", encodeTrust(next));
  };
  /** The hash of a build with all its entry files, or none. */
  const hashOf = async (build: string) => {
    const files = clientEntryFiles((await folder!.read(directoryOf(build) + "/index.html")) ?? "");
    for (const file of files) {
      if (!(await folder!.read(directoryOf(build) + "/" + file))) return undefined;
    }
    return files.length > 0 ? await folder!.hash(directoryOf(build)) : undefined;
  };
  const refuse = async (build: string) => {
    refused.add(build);
    if ((await readCurrent()) === build) await writeCurrent(active);
  };
  /** Serves `build` and loads it. A page that stays keeps the files it was loaded from. */
  const show = async (build: string, reload: LiveClientPage["reload"]) => {
    const previous = active;
    active = build;
    let loaded = false;
    try {
      loaded = await reload();
    } finally {
      if (!loaded && active === build) active = previous;
    }
    // Going back to the bundled client can overtake a swap that still loads.
    return loaded && active === build;
  };

  return {
    directory: () => (active === BUNDLED ? undefined : directoryOf(active)),
    /** Puts a swap off while `isBusy` returns true, for work the page cannot see. */
    holdWhile(isBusy: () => boolean) {
      holds.push(isBusy);
    },
    /** The user allowed the client with this hash in the app's own page. Counts for one swap. */
    allow: (hash: string) => void allowed.add(hash),
    /** Before the first window: shows the build that ran last, so it does not swap in after launch. */
    async open(next: LiveClientFolder) {
      folder = next;
      trust = readTrust(await next.read(next.root + ".json"));
      const { approved, proven } = trust;
      if (!proven) return;
      if (((await readCurrent()) ?? BUNDLED) === BUNDLED) {
        // Kept, the build you left would open again once a newer one waits for its answer.
        await setTrust({ approved }).catch(() => undefined);
        return;
      }
      if ((await hashOf(proven.build)) === proven.hash) active = proven.build;
    },
    /** Applies a changed `current` to the running window. */
    async poll(page: LiveClientPage) {
      if (working > 0 || !folder || folder.overridden()) return;
      working++;
      try {
        const running = trial;
        if (running) {
          const started = await page.started();
          if (trial !== running) return;
          if (started) {
            trial = undefined;
            await setTrust({ ...trust, proven: { build: active, hash: running.hash } });
          } else if (--running.pollsLeft <= 0) {
            const failed = active;
            // A page that stays is asked again at the next poll.
            if (!(await show(running.previous, page.reload)) || trial !== running) return;
            trial = undefined;
            page.refused();
            await refuse(failed);
            await setTrust({
              ...trust,
              approved: trust.approved.filter((hash) => hash !== running.hash),
            });
          }
          return;
        }
        const build = await readCurrent();
        if (!build || build === active || refused.has(build)) return;
        const ready = async () => !held() && (await page.ready());
        // Asked first while it waits, so a long wait does not hash the build at every poll.
        if (build === waiting && !(await ready())) return;
        const hash = build === BUNDLED ? BUNDLED : await hashOf(build);
        if (!hash) return;
        if (build !== BUNDLED && !trust.approved.includes(hash)) {
          if (!allowed.delete(hash)) {
            if (!(await page.approve())) return await refuse(build);
            // The files can change while the question is open; the answer is for those it was asked for.
            if ((await hashOf(build)) !== hash) return;
          }
          await setTrust({ ...trust, approved: [...trust.approved, hash] });
        }
        waiting = build;
        if ((await readCurrent()) !== build || !(await ready())) return;
        const previous = active;
        if (!(await show(build, page.reload))) return;
        waiting = undefined;
        if (build === BUNDLED) await setTrust({ approved: trust.approved });
        else trial = { hash, previous, pollsLeft: TRIAL_POLLS };
      } finally {
        working--;
      }
    },
    /**
     * Goes back to the bundled client and forgets every yes, a waiting build's too. A page with
     * unsaved work stays until `poll` finds it ready.
     */
    async restore(reload: LiveClientPage["reload"]) {
      if (!folder) return;
      allowed.clear();
      const undone = trial;
      trial = undefined;
      working++;
      try {
        const build = active;
        const pending = await readCurrent();
        if (build !== BUNDLED && !(await show(BUNDLED, reload))) trial = undone;
        else for (const name of [build, pending]) if (name && name !== BUNDLED) refused.add(name);
        await Promise.all([
          pending && pending !== BUNDLED ? writeCurrent(BUNDLED) : undefined,
          // Before the first build is handed over there is no folder to write in.
          trust.proven || trust.approved.length > 0 ? setTrust({ approved: [] }) : undefined,
        ]);
      } finally {
        working--;
      }
    },
  };
}

export const desktopClient = kept("live client", 1, liveClient);
