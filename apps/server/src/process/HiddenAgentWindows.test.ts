// oxlint-disable effecttsgo/node-builtin-import -- The preload runs in a real Node child, as agents load it.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it, vi } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as ServerConfig from "../config.ts";
import * as Settings from "../serverSettings.ts";
import { HIDE_WINDOWS_PRELOAD, agentRuntimeOptions, shortPath } from "./HiddenAgentWindows.ts";

describe("agentRuntimeOptions", () => {
  const base = { NODE_OPTIONS: "--max-old-space-size=4096", BUN_OPTIONS: undefined };

  it("adds the preload for Node and Bun with forward slashes", () => {
    expect(agentRuntimeOptions(base, "C:\\Users\\ada\\.t3\\hide.cjs", true)).toEqual({
      NODE_OPTIONS: '--max-old-space-size=4096 --require "C:/Users/ada/.t3/hide.cjs"',
      BUN_OPTIONS: "--preload C:/Users/ada/.t3/hide.cjs",
    });
  });

  it("leaves Bun alone when the path has a space, which Bun cannot quote", () => {
    expect(agentRuntimeOptions(base, "C:\\Users\\Ada Lovelace\\hide.cjs", true)).toEqual({
      NODE_OPTIONS: '--max-old-space-size=4096 --require "C:/Users/Ada Lovelace/hide.cjs"',
      BUN_OPTIONS: undefined,
    });
  });

  it("restores the server's own options when off", () => {
    expect(agentRuntimeOptions(base, "C:\\hide.cjs", false)).toBe(base);
  });
});

it.effect("a live build's terminals get the server's own runtime options too", () =>
  Effect.gen(function* () {
    const env: NodeJS.ProcessEnv = { NODE_OPTIONS: "--max-old-space-size=64" };
    const load = Effect.promise(() => {
      vi.resetModules();
      return import("./HiddenAgentWindows.ts");
    });
    yield* Layer.build((yield* load).layer).pipe(
      Effect.provideService(HostProcess.Platform, "win32"),
      Effect.provideService(HostProcess.Environment, env),
    );
    expect(env.NODE_OPTIONS).toContain("hide-agent-windows.cjs");
    (yield* load).withoutAgentPreload(env);
    expect(env).toEqual({ NODE_OPTIONS: "--max-old-space-size=64" });
  }).pipe(
    Effect.provide(
      Layer.merge(
        ServerConfig.layerTest(process.cwd(), { prefix: "t3-hidden-windows-" }),
        Settings.ServerSettingsService.layerTest(),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  ),
);

describe("HIDE_WINDOWS_PRELOAD", () => {
  // Records the options each launcher receives once the preload has wrapped it.
  const SPY = `
Object.defineProperty(process, "platform", { value: "win32" });
const cp = require("node:child_process");
globalThis.seen = [];
const spawn = cp.ChildProcess.prototype.spawn;
cp.ChildProcess.prototype.spawn = function (options) {
  globalThis.seen.push(["spawn", options.windowsHide]);
  return Reflect.apply(spawn, this, arguments);
};
for (const name of ["spawnSync", "execSync", "execFileSync"]) {
  cp[name] = (...args) => { globalThis.seen.push([name, args.length, args.at(-1).windowsHide]); return ""; };
}
`;
  const PROBE = `
import * as cp from "node:child_process";
import { execFileSync } from "node:child_process";
await new Promise((resolve) => cp.spawn(process.execPath, ["-e", ""]).on("exit", resolve));
await new Promise((resolve) => cp.execFile(process.execPath, ["-e", ""], resolve));
await new Promise((resolve) =>
  cp.spawn(process.execPath, ["-e", ""], { windowsHide: false }).on("exit", resolve),
);
cp.spawnSync("a", { windowsHide: false });
cp.spawnSync("a", ["b"], { cwd: "." });
cp.execSync("a");
execFileSync("a", ["b"]);
cp.execFileSync("a", undefined, { env: {} });
console.log(JSON.stringify(globalThis.seen));
`;

  it("hides the window of every launcher unless the caller asks for one", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-hide-windows-"));
    try {
      NodeFS.writeFileSync(NodePath.join(dir, "spy.cjs"), SPY);
      NodeFS.writeFileSync(NodePath.join(dir, "hide.cjs"), HIDE_WINDOWS_PRELOAD);
      const output = NodeChildProcess.execFileSync(
        process.execPath,
        ["--input-type=module", "-e", PROBE],
        {
          env: {
            ...process.env,
            NODE_OPTIONS: `--require "${dir}/spy.cjs" --require "${dir}/hide.cjs"`,
          },
          encoding: "utf8",
        },
      );
      expect(JSON.parse(output)).toEqual([
        ["spawn", true],
        ["spawn", true],
        ["spawn", false],
        ["spawnSync", 2, false],
        ["spawnSync", 3, true],
        ["execSync", 2, true],
        ["execFileSync", 3, true],
        ["execFileSync", 3, true],
      ]);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("shortPath", () => {
  const original = "C:\\Users\\Ada Lovelace\\.t3\\hide-agent-windows.cjs";
  // Stands in for PowerShell's lookup: prints `output` and exits with `code`.
  const lookup = (output: string, code: number) =>
    Effect.gen(function* () {
      const real = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawner = ChildProcessSpawner.make(() =>
        real.spawn(ChildProcess.make("sh", ["-c", `printf '%s' "$0"; exit ${code}`, output])),
      );
      return yield* shortPath(original).pipe(
        Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      );
    }).pipe(Effect.provide(NodeServices.layer));

  it.effect("uses the 8.3 name the lookup prints", () =>
    Effect.gen(function* () {
      expect(yield* lookup("C:\\Users\\ADALOV~1\\.t3\\HIDE-A~1.CJS\r\n", 0)).toBe(
        "C:\\Users\\ADALOV~1\\.t3\\HIDE-A~1.CJS",
      );
    }),
  );

  it.effect("keeps the original path when the lookup prints nothing", () =>
    Effect.gen(function* () {
      expect(yield* lookup("", 0)).toBe(original);
    }),
  );

  it.effect("keeps the original path when the lookup fails", () =>
    Effect.gen(function* () {
      expect(yield* lookup("C:\\X~1.CJS", 1)).toBe(original);
    }),
  );
});
