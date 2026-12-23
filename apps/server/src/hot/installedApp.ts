/**
 * A live build is a copy of `dist` in `<state>/live/<hash>` (LiveBuilds.ts), without the packages
 * and programs T3 Code was installed with. It uses those of the installed app, a module of which
 * is named in `<state>/live/installed`.
 */
// oxlint-disable effecttsgo/node-builtin-import -- bin.ts needs this before any runtime exists.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeURL from "node:url";

let found: string | undefined;

/** A module of the installed app: this one, unless this is a live build. */
export const installedUrl = () => {
  if (found !== undefined) return found;
  try {
    found = NodeFS.readFileSync(new URL("../installed", import.meta.url), "utf8");
  } catch {
    found = import.meta.url;
  }
  return found;
};

/** The folder of that module, for programs beside it. */
export const installedFolder = () => NodeURL.fileURLToPath(new URL(".", installedUrl()));

/** Lets the modules below the folder `live` import the packages that the module `app` can. */
export const resolvePackagesFrom = (app: string, live: string) => {
  const require = NodeModule.createRequire(app);
  NodeModule.registerHooks({
    resolve(specifier, context, next) {
      if (
        !context.parentURL?.startsWith(live) ||
        /^(?:[./#]|[a-z]+:)/i.test(specifier) ||
        NodeModule.isBuiltin(specifier)
      ) {
        return next(specifier, context);
      }
      return context.conditions.includes("import")
        ? next(specifier, { ...context, parentURL: app })
        : // Node resolves `require` from the calling file, whatever `parentURL` says.
          { url: NodeURL.pathToFileURL(require.resolve(specifier)).href, shortCircuit: true };
    },
  });
};

/** For the processes a live build starts with its own `bin.mjs`. */
export const resolvePackagesInHelper = () => {
  if (installedUrl() === import.meta.url) return;
  resolvePackagesFrom(installedUrl(), new URL(".", import.meta.url).href);
};
