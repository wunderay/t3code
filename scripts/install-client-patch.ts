import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { Argument, Command } from "effect/cli";
import { clientEntryFiles } from "../apps/desktop/src/window/liveClient.ts";

// The folder that holds the desktop app's profile; see DesktopEnvironment.ts.
const appData = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  if (platform === "win32") return yield* Config.NonEmptyString("APPDATA");
  const path = yield* Path.Path;
  const home = yield* Config.NonEmptyString("HOME");
  return platform === "darwin"
    ? path.join(home, "Library", "Application Support")
    : yield* Config.NonEmptyString("XDG_CONFIG_HOME").pipe(
        Config.withDefault(path.join(home, ".config")),
      );
});

export const command = Command.make(
  "install-client-patch",
  { version: Argument.String("version"), client: Argument.String("client") },
  Effect.fn(function* ({ version, client }: { version: string; client: string }) {
    if (!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u.test(version))
      return yield* Effect.fail("Invalid desktop version");
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.join(yield* appData, "t3code-v2", "repairs", "clients", version);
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
    }
    const staging = yield* fs.makeTempDirectoryScoped({ directory: root });
    const pending = path.join(staging, "current");
    yield* fs.writeFileString(pending, name);
    yield* fs.rename(pending, path.join(root, "current"));
    // The app's record of the last build that worked: a later build must not bring that one back.
    if (name === "bundled") yield* fs.remove(`${root}.json`, { force: true });
  }),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
