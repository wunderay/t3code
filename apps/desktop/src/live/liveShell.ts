/**
 * Lays the IPC handlers and menus of the server's live build over the installed ones. They run only
 * once the whole build has a hash you allowed in this window, now or earlier (`desktop.json`). That
 * file guards against mistakes only: whoever can write it runs as you already.
 */
import * as NodeModule from "node:module";
import type * as Context from "effect/Context";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { msg } from "gt-i18n";

import { m } from "../i18n/messages.ts";
import { SERVICE } from "./serviceTypes.ts";
import type * as Shell from "./shell.ts";

/** The files, services and packages a bundle was made of; vite.config.ts writes one of these per bundle. */
const Parts = Schema.Record(Schema.String, Schema.String);
const decodeParts = Schema.decodeUnknownSync(Schema.fromJsonString(Parts));
/** The bundles whose code only an install replaces. */
const FIXED = ["host", "workers", "preload", "preview-pick-preload"];

const Builds = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    applied: Schema.Array(Schema.Struct({ hash: Schema.String })),
    starting: Schema.Boolean,
  }),
);
const decodeBuilds = Schema.decodeUnknownOption(Builds);

const Trust = Schema.Struct({
  approved: Schema.Array(Schema.String),
  /** Set while a build proves that the app outlives it. */
  starting: Schema.optional(Schema.String),
});
const encodeTrust = Schema.encodeSync(Schema.fromJsonString(Trust));
const decodeTrust = Schema.decodeUnknownOption(Schema.fromJsonString(Trust));

export interface LiveShellHost {
  /** Holds the copied builds, `builds.json` and, in `desktop.json`, what you answered. */
  readonly live: string;
  readonly version: string;
  /** The folder of the running main bundle. */
  readonly installed: string;
  readonly read: (path: string) => Promise<string | undefined>;
  readonly write: (path: string, text: string) => Promise<void>;
  /** Hashes every file of `build` and returns `file` as it was hashed. */
  readonly hash: (
    build: string,
    file: string,
  ) => Promise<{ readonly hash: string; readonly code: string } | undefined>;
  readonly load: (code: string) => Pick<typeof Shell, "install">;
  readonly context: Context.Context<Shell.Services>;
}

export interface LiveShellStatus {
  readonly problem: string | null;
  /** What the running build changes and only an install brings. */
  readonly fixed: ReadonlyArray<string>;
}

export function liveShell() {
  let host: LiveShellHost | undefined;
  /** The `builds.json` acted on last. */
  let seen = "";
  let working = false;
  let unproven = false;
  let status: LiveShellStatus = { problem: null, fixed: [] };
  let running: { readonly hash: string; readonly remove: () => Promise<void> } | undefined;
  /** Builds you allowed in the app's own page and that have not run yet. */
  const allowed = new Set<string>();

  const trustFile = () => host!.live + "/desktop.json";
  const readTrust = async () =>
    Option.getOrElse(decodeTrust(await host!.read(trustFile())), (): typeof Trust.Type => ({
      approved: [],
    }));
  const writeTrust = (trust: typeof Trust.Type) => host!.write(trustFile(), encodeTrust(trust));

  /** What `build` changes, or undefined when it has no part for this app. */
  const compare = async (build: string) => {
    const read = async (name: string) => {
      const [theirs, ours] = await Promise.all(
        [`${build}/desktop`, host!.installed].map((folder) =>
          host!.read(`${folder}/${name}.parts.json`),
        ),
      );
      if (theirs === undefined || ours === undefined) return undefined;
      const installed = decodeParts(ours);
      return Object.entries(decodeParts(theirs))
        .filter(([part, version]) => installed[part] !== version)
        .map(([part]) => part);
    };
    const [shell, ...others] = await Promise.all(["shell", ...FIXED].map(read));
    if (shell === undefined) return undefined;
    const fixed = new Set(others.flatMap((parts) => parts ?? []));
    return {
      shell,
      fixed: [...fixed].filter((part) => !part.startsWith(SERVICE)).toSorted(),
      /** What the new handlers use, and the running app has not or has in another form. */
      missing: shell.flatMap((part) =>
        part.startsWith(SERVICE) && fixed.has(part) ? [part.split("/").at(-1)!] : [],
      ),
    };
  };

  /** The code of `build`, once you allowed exactly that. Else why it does not run. */
  const approvedCode = async (
    { hash, build }: { readonly hash: string; readonly build: string },
    applied: ReadonlyArray<string>,
    approve: () => Promise<boolean>,
  ) => {
    const { approved, starting } = await readTrust();
    if (starting === hash) {
      await writeTrust({ approved: approved.filter((one) => one !== hash) });
      return {
        problem: m(
          msg("T3 Code stopped while it changed the desktop app, so the installed one runs."),
        ),
      };
    }
    const found = await host!.hash(build, "desktop/shell.cjs");
    if (found?.hash !== hash) {
      return { problem: m(msg("The build's files have changed. Apply it again.")) };
    }
    if (!approved.includes(hash) && !allowed.delete(hash) && !(await approve())) {
      return { problem: m(msg("You did not allow the changed desktop app.")) };
    }
    unproven = true;
    await writeTrust({
      approved: [...approved.filter((one) => applied.includes(one) && one !== hash), hash],
      starting: hash,
    });
    return { code: found.code };
  };

  const removeRunning = async () => {
    const { remove } = running ?? {};
    running = undefined;
    await remove?.();
  };

  /** The app outlived the last change, or closes as it should. */
  const settle = async () => {
    if (!unproven) return;
    unproven = false;
    await writeTrust({ approved: (await readTrust()).approved });
  };

  /** The builds the server runs over the installed version, the last one on top. */
  const readBuilds = async () => {
    const text = (await host!.read(host!.live + "/builds.json")) ?? "";
    const builds = Option.getOrUndefined(decodeBuilds(text));
    const applied = builds?.version === host!.version ? builds.applied : [];
    return { text, starting: builds?.starting, applied: applied.map(({ hash }) => hash) };
  };

  const follow = async (applied: ReadonlyArray<string>, approve: () => Promise<boolean>) => {
    const hash = applied.at(-1);
    if (hash === running?.hash && hash !== undefined) return;
    const build = `${host!.live}/${hash}`;
    const changes = hash === undefined ? undefined : await compare(build);
    if (hash === undefined || changes === undefined || changes.shell.length === 0) {
      await removeRunning();
      status = { problem: null, fixed: changes?.fixed ?? [] };
      return;
    }
    const { fixed, missing } = changes;
    // The new code runs inside the installed one's runtime, with its services.
    const unfit = fixed.includes("effect")
      ? m(msg("The build uses another version of Effect than the installed app."))
      : missing.length > 0
        ? m(
            msg`The build's menus and actions need parts that only an install brings: ${{ parts: missing.join(", ") }}.`,
          )
        : undefined;
    if (unfit !== undefined) {
      await removeRunning();
      status = { problem: unfit, fixed };
      return;
    }
    const { code, problem } = await approvedCode({ hash, build }, applied, approve);
    if (code === undefined) {
      await removeRunning();
      status = { problem, fixed };
      return;
    }
    // The server may have gone on while the question was open. The next poll follows it.
    if ((await readBuilds()).applied.at(-1) !== hash) return;
    const remove = await host!.load(code).install(host!.context);
    await removeRunning();
    running = { hash, remove };
    status = { problem: null, fixed };
  };

  return {
    status: () => status,
    /** While it changes the app or asks you to allow that. */
    working: () => working,
    /** You allowed the build with this hash in the app's own page. Counts for one change. */
    allow: (hash: string) => void allowed.add(hash),
    /** Once the installed handlers and menu are in place. */
    open(next: LiveShellHost) {
      host = next;
    },
    /** Follows the server to another build. True when `status` may have changed. */
    async poll(approve: () => Promise<boolean>) {
      if (working || host === undefined) return false;
      working = true;
      try {
        await settle();
        const { text, starting, applied } = await readBuilds();
        if (text === seen) return false;
        // While it starts, the server may yet leave its last build out.
        if (starting) return false;
        seen = text;
        await follow(applied, approve);
        return true;
      } catch (error) {
        await removeRunning();
        status = { ...status, problem: error instanceof Error ? error.message : String(error) };
        return true;
      } finally {
        working = false;
      }
    },
    settle,
  };
}

/** Runs the code of a bundle as if it lay in `folder`: with the packages and files the app has. */
export const loadShell = (folder: string) => (code: string) => {
  const file = `${folder}/live-shell.cjs`;
  const loaded = new NodeModule.Module(file) as NodeModule.Module & {
    readonly _compile: (code: string, file: string) => void;
  };
  loaded.filename = file;
  loaded.paths = NodeModule.createRequire(file).resolve.paths("effect") ?? [];
  loaded._compile(code, file);
  return loaded.exports as typeof Shell;
};

export const desktopShell = liveShell();
