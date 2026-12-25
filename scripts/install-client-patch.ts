import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import {
  clientEntryFiles,
  encodeTrust,
  hashClientBuild,
  readTrust,
} from "../apps/desktop/src/window/liveClient.ts";

// In the desktop app's profile, which all T3 homes share; see DesktopEnvironment.ts.
const clientsFolder = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const path = yield* Path.Path;
  const inProfile = (appData: string) => path.join(appData, "t3code-v2", "repairs", "clients");
  if (platform === "win32") return inProfile(yield* Config.NonEmptyString("APPDATA"));
  const home = yield* Config.NonEmptyString("HOME");
  return inProfile(
    platform === "darwin"
      ? path.join(home, "Library", "Application Support")
      : yield* Config.NonEmptyString("XDG_CONFIG_HOME").pipe(
          Config.withDefault(path.join(home, ".config")),
        ),
  );
});

const readIfThere = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => undefined));
});

const install = Effect.fn("installClientPatch")(function* (version: string, client: string) {
  if (!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u.test(version))
    return yield* Effect.fail("Invalid desktop version");
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const clients = yield* clientsFolder;
  const root = path.join(clients, version);
  const current = path.join(root, "current");
  const source = path.join(root, "source");
  yield* fs.makeDirectory(root, { recursive: true });
  let name = "bundled";
  if (client !== "bundled") {
    const files = clientEntryFiles(yield* fs.readFileString(path.join(client, "index.html")));
    const present = yield* Effect.forEach(files, (file) => fs.exists(path.join(client, file)));
    if (files.length === 0 || present.includes(false))
      return yield* Effect.fail("Incomplete client build");
    const dir = yield* fs.makeTempDirectory({ directory: root, prefix: "build-" });
    name = path.basename(dir);
    yield* fs.copy(client, dir);
    yield* fs.writeFileString(source, yield* fs.realPath(client));
  }
  // An open window shows one of these until it can reload.
  const { proven } = readTrust(yield* readIfThere(`${root}.json`));
  const kept = [name, yield* readIfThere(current), proven?.build];
  const staging = yield* fs.makeTempDirectoryScoped({ directory: root });
  const pending = path.join(staging, "current");
  yield* fs.writeFileString(pending, name);
  yield* fs.rename(pending, current);
  const unused = (yield* fs.readDirectory(root))
    .filter((entry) => entry.startsWith("build-") && !kept.includes(entry))
    .map((entry) => path.join(root, entry));
  if (name === "bundled") {
    // The app's record of the last build that worked: a later build must not bring that one back.
    yield* fs.remove(`${root}.json`, { force: true });
    yield* fs.remove(source, { force: true });
    // Not a newer one: the app can be updated before the server of another T3 home.
    for (const entry of yield* fs.readDirectory(clients)) {
      if (entry.localeCompare(version, "en", { numeric: true }) < 0) {
        unused.push(path.join(clients, entry));
      }
    }
  }
  yield* Effect.forEach(unused, (entry) =>
    fs.remove(entry, { recursive: true }).pipe(Effect.ignore({ log: true })),
  );
  return name;
});

/**
 * While the app is closed: gives its window `client`, if the window has one from the folder `live`.
 * Another T3 home, or the user, may have changed the window since. Returns whether it had one.
 */
export const rollBackWindow = Effect.fn("rollBackWindow")(function* (
  version: string,
  live: string,
  client: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(yield* clientsFolder, version);
  const source = yield* readIfThere(path.join(root, "source"));
  if (!source?.startsWith((yield* fs.realPath(live)) + path.sep)) return false;
  // Going back to it in the app leaves `source`.
  if ((yield* readIfThere(path.join(root, "current")))?.trim() === "bundled") return false;
  const name = yield* install(version, client);
  if (name === "bundled") return true;
  // The app opens with `proven`, whatever `current` names.
  const { approved } = readTrust(yield* readIfThere(`${root}.json`));
  const hash = yield* hashClientBuild(path.join(root, name));
  const proven = hash !== undefined && approved.includes(hash) && { build: name, hash };
  yield* fs.writeFileString(`${root}.json`, encodeTrust({ approved, ...(proven && { proven }) }));
  return true;
}, Effect.scoped);

export const command = Command.make(
  "install-client-patch",
  { version: Argument.String("version"), client: Argument.String("client") },
  ({ version, client }) => install(version, client),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
