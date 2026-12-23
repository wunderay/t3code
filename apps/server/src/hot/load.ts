/** Checks and loads a build that LiveBuilds.ts copied to `<state>/live/<hash>`. */
// oxlint-disable effecttsgo/node-builtin-import -- the trial's process loads builds without a runtime.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as Generation from "./Generation.ts";
import type { Build, Installed } from "./Handover.ts";
import { resolvePackagesFrom } from "./installedApp.ts";
import type { recordBuilds, unlistedUnits } from "./units.ts";

const ENTRY = "live-build.mjs";

export class BuildRefusedError extends Schema.TaggedError<BuildRefusedError>()(
  "BuildRefusedError",
  { reason: Schema.String },
) {
  override get message(): string {
    return this.reason;
  }
}

/** `run`, or why it failed: a build's own code may throw anything. */
export const attempt = <A>(run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new BuildRefusedError({ reason: cause instanceof Error ? cause.message : String(cause) }),
  });

/** The files of a build, sorted, with `/` in their names. Source maps are left out. */
const filesOf = async (folder: string) => {
  const files: Array<string> = [];
  const read = async (inside: string) => {
    const entries = await NodeFSP.readdir(NodePath.join(folder, inside), { withFileTypes: true });
    for (const entry of entries) {
      const name = inside + entry.name;
      if (entry.isDirectory()) await read(`${name}/`);
      else if (entry.isFile()) files.push(name);
      // What a link points to could change after the build was approved.
      else throw new BuildRefusedError({ reason: `${name} is not a file. Build again.` });
    }
  };
  await read("");
  return files.filter((name) => !name.endsWith(".map")).toSorted();
};

/** The hash of a build, which takes one file at a time: with a web client one is over 100 MB. */
const hashOf = async (
  folder: string,
  files: ReadonlyArray<string>,
  use?: (name: string, content: Uint8Array) => Promise<void>,
) => {
  const hash = NodeCrypto.createHash("sha256");
  for (const name of files) {
    const content = await NodeFSP.readFile(NodePath.join(folder, name));
    hash.update(`${name}\0${content.length}\0`).update(content);
    await use?.(name, content);
  }
  return hash.digest("hex");
};

/** Copies the build in `folder` to `<live>/<hash>`. `clientHash`: of its web client alone. */
export const copyBuild = async (folder: string, live: string) => {
  if (!NodeFS.existsSync(NodePath.join(folder, ENTRY))) {
    throw new BuildRefusedError({ reason: `There is no build of T3 Code in ${folder}.` });
  }
  const files = await filesOf(folder);
  const copy = await NodeFSP.mkdtemp(NodePath.join(live, "new-"));
  const client = NodeCrypto.createHash("sha256");
  const hash = await hashOf(folder, files, async (name, content) => {
    if (name.startsWith("client/")) {
      client.update(`${name.slice("client/".length)}\0${content.length}\0`).update(content);
    }
    const file = NodePath.join(copy, name);
    await NodeFSP.mkdir(NodePath.dirname(file), { recursive: true });
    await NodeFSP.writeFile(file, content, { mode: 0o600 });
  });
  const target = NodePath.join(live, hash);
  // A copy that is there may be running.
  if (!NodeFS.existsSync(target)) await NodeFSP.rename(copy, target);
  else await NodeFSP.rm(copy, { recursive: true });
  return {
    hash,
    ...(clientOf(live, hash) === undefined ? {} : { clientHash: client.digest("hex") }),
  };
};

/** What `live-build.mjs` holds; see liveBuild.ts. */
export interface LiveBuildModule {
  /** What must be as in the installed server, which reads the same database after a rollback. */
  readonly contract: { readonly protocol: number; readonly migrations: ReadonlyArray<string> };
  /** The build's server, in the services the running one started with. */
  readonly makeBuild: (context: Installed["context"], staticDir: string | undefined) => Build;
  readonly recordBuilds: typeof recordBuilds;
  readonly unlistedUnits: typeof unlistedUnits;
}

/** The code of a copied build, if it is still what was approved. */
export const loadModule = async (
  live: string,
  hash: string,
  installedUrl: string,
): Promise<LiveBuildModule> => {
  const folder = NodePath.join(live, hash);
  if ((await hashOf(folder, await filesOf(folder))) !== hash) {
    throw new BuildRefusedError({ reason: "Its files have changed. Apply the build again." });
  }
  Generation.keptByModules("live build packages", 1, () => {
    resolvePackagesFrom(installedUrl, NodeURL.pathToFileURL(NodePath.join(live, "/")).href);
    return true;
  });
  return import(/* @vite-ignore */ NodeURL.pathToFileURL(NodePath.join(folder, ENTRY)).href);
};

export const clientOf = (live: string, hash: string) => {
  const client = NodePath.join(live, hash, "client");
  return NodeFS.existsSync(NodePath.join(client, "index.html")) ? client : undefined;
};

export const loadBuild = async (live: string, hash: string, installed: Installed) => {
  const { makeBuild } = await loadModule(live, hash, installed.url);
  return makeBuild(installed.context, clientOf(live, hash));
};
