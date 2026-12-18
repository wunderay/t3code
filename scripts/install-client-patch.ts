#!/usr/bin/env node
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { Argument, Command } from "effect/cli";

const command = Command.make(
  "install-client-patch",
  { version: Argument.String("version"), client: Argument.String("client") },
  Effect.fn(function* ({ version, client }: { version: string; client: string }) {
    if (!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u.test(version))
      return yield* Effect.fail("Invalid desktop version");
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = path.join(
      yield* Config.NonEmptyString("APPDATA"),
      "t3code-v2",
      "repairs",
      "clients",
      version,
    );
    yield* fs.makeDirectory(root, { recursive: true });
    let name = "bundled";
    if (client !== "bundled") {
      yield* fs.readFileString(path.join(client, "index.html"));
      const dir = yield* fs.makeTempDirectory({ directory: root, prefix: "build-" });
      name = path.basename(dir);
      yield* fs.copy(client, dir);
    }
    const staging = yield* fs.makeTempDirectoryScoped({ directory: root });
    const pending = path.join(staging, "current");
    yield* fs.writeFileString(pending, name);
    yield* fs.rename(pending, path.join(root, "current"));
  }),
);

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.scoped,
    Effect.provide(NodeServices.layer),
    NodeRuntime.runMain,
  );
}
