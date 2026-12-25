// oxlint-disable effecttsgo/node-builtin-import -- Build config has no Effect runtime.
import "vite-plus/test/config";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { DesktopBridge } from "@t3tools/contracts/ipc";
import { defaultInclude, defineConfig } from "vite-plus";
import { type PackUserConfig, Rolldown } from "vite-plus/pack";

import { isDesktopRuntimeExternalDependency } from "../../scripts/lib/desktop-external-packages.ts";
import { loadRepoEnv } from "../../scripts/lib/public-config.ts";
import { testWorkerLimit } from "../../packages/shared/src/testing/workerLimit.ts";
import { declarations, SERVICE, serviceTypes } from "./src/live/serviceTypes.ts";

const repoEnv = loadRepoEnv();
const domTests = ["src/preview/PickPreload.test.ts"];

// Install only bundle externals; the server bundle already carries its dependency tree.
const isMainProcessExternal = (id: string) =>
  id === "electron" ||
  id.startsWith("electron/") ||
  // Electron built-in: fs without asar redirection, needed to write server.asar patches.
  id === "original-fs" ||
  isDesktopRuntimeExternalDependency(id);
const shouldLaunchElectronAfterPack = process.env.T3CODE_DESKTOP_DEV === "1";
/** Builds what a live build brings the running app, beside the server it belongs to. */
const isLiveBuild = process.env.T3CODE_LIVE_BUILD === "1";
// tsdown runs onSuccess through a shell. dash forks instead of exec'ing the last command, which
// would leave an `sh` between `vp pack` and the supervisor and hide `vp pack` dying from it.
const devElectronCommand =
  // oxlint-disable-next-line t3code/no-global-process-runtime -- Build config has no Effect runtime.
  NodeOS.platform() === "win32"
    ? "node scripts/dev-electron.mjs"
    : "exec node scripts/dev-electron.mjs";
const clerkPublishableKey = repoEnv.T3CODE_CLERK_PUBLISHABLE_KEY?.trim();
const clerkJwtTemplate = repoEnv.T3CODE_CLERK_JWT_TEMPLATE?.trim();
const relayUrl = repoEnv.T3CODE_RELAY_URL?.trim();
const connectConfig: DesktopBridge["connectConfig"] =
  clerkPublishableKey && clerkJwtTemplate && relayUrl
    ? { clerkPublishableKey, clerkJwtTemplate, relayUrl }
    : null;
const publicConfigDefine = {
  // Set on GitHub Actions; packages/shared/src/cliRelease.ts falls back to the official repository.
  __T3CODE_BUILD_RELEASE_REPOSITORY__: JSON.stringify(process.env.GITHUB_REPOSITORY?.trim() ?? ""),
  __T3CODE_BUILD_CLERK_PUBLISHABLE_KEY__: JSON.stringify(clerkPublishableKey ?? ""),
  __T3CODE_BUILD_CONNECT_CONFIG__: JSON.stringify(connectConfig),
};

// vp pack uses Rolldown directly, without Vite's ?raw loader.
const rawAssets: Rolldown.Plugin = {
  name: "t3code:raw-assets",
  async load(id) {
    if (!id.endsWith("?raw")) return null;
    const file = id.slice(0, -4);
    this.addWatchFile(file);
    return { code: await this.fs.readFile(file, { encoding: "utf8" }), moduleType: "text" };
  },
};

const PAGE_WORLD_MODULE = /[\\/]src[\\/]preview[\\/]PageWorld\.ts$/;

/**
 * The preview preload passes `installPageWorld` to `contextBridge.executeInMainWorld`, which runs
 * the function's source text in the page. Inline the module's imports into the function body so
 * that text is complete on its own.
 */
const pageWorldFunction = (): Rolldown.Plugin => ({
  name: "t3code:preview-page-world",
  async load(id) {
    if (!PAGE_WORLD_MODULE.test(id)) return null;
    const bundle = await Rolldown.rolldown({ input: id, platform: "browser" });
    try {
      const { output } = await bundle.generate({ format: "iife", name: "pageWorld" });
      for (const file of await bundle.watchFiles) this.addWatchFile(file);
      return `export function installPageWorld(host) {\n${output[0].code}\nreturn pageWorld.installPageWorld(host);\n}\n`;
    } finally {
      await bundle.close();
    }
  },
});

const PROJECT = NodePath.resolve(import.meta.dirname, "../..");
const shortHash = (content: string) =>
  NodeCrypto.createHash("sha256").update(content).digest("hex").slice(0, 16);

// A checkout on Windows can have other line ends than the one a release was built from.
const readSource = (file: string) => NodeFS.readFileSync(file, "utf8").replaceAll("\r\n", "\n");
let declared: ReturnType<typeof declarations> | undefined;
/** What the types of the desktop app's services can name. */
const readDeclared = () =>
  (declared ??= declarations(
    NodeFS.globSync("{apps/desktop,packages/contracts,packages/shared,packages/ssh}/src/**/*.ts", {
      cwd: PROJECT,
    }).flatMap((file) =>
      file.endsWith(".test.ts") ? [] : [readSource(NodePath.join(PROJECT, file))],
    ),
  ));

/**
 * Writes the source files, services and packages a bundle uses to `<name>.parts.json`, where a live build and
 * the installed app are compared (src/live/liveShell.ts). `only`: the bundle itself is left out.
 */
const recordParts = (name: string, only = false): Rolldown.Plugin => ({
  name: "t3code:record-parts",
  generateBundle(_options, bundle) {
    const parts = new Map<string, string>();
    const record = (id: string) => {
      const [file] = id.split("?") as [string];
      if (!NodePath.isAbsolute(file)) return;
      const path = file.replaceAll(NodePath.sep, "/");
      // T3 Code's own, for its version, which only a release sets.
      if (path.endsWith("/package.json") && !path.includes("/node_modules/")) return;
      const [, folder, dependency] = /^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(path) ?? [];
      if (folder !== undefined && dependency !== undefined) {
        if (parts.has(dependency)) return;
        const manifest = NodeFS.readFileSync(`${folder}/package.json`, "utf8");
        parts.set(dependency, JSON.parse(manifest).version);
      } else {
        const source = readSource(file);
        parts.set(
          NodePath.relative(PROJECT, file).replaceAll(NodePath.sep, "/"),
          shortHash(source),
        );
        for (const [key, type] of serviceTypes(source, readDeclared())) {
          parts.set(SERVICE + key, shortHash(type));
        }
      }
    };
    for (const [fileName, output] of Object.entries(bundle)) {
      if (output.type === "chunk") {
        for (const [id, { renderedLength }] of Object.entries(output.modules)) {
          if (renderedLength > 0) record(id);
        }
      }
      if (only) delete bundle[fileName];
    }
    if (name === "host") {
      const manifest = NodeFS.readFileSync(`${import.meta.dirname}/package.json`, "utf8");
      parts.set("electron", JSON.parse(manifest).dependencies.electron);
    }
    this.emitFile({
      type: "asset",
      fileName: `${name}.parts.json`,
      source: JSON.stringify(Object.fromEntries([...parts].toSorted()), null, 1),
    });
  },
});

/** Leaves out what a live build can change, so that only the host's own files are recorded. */
const withoutParts: Rolldown.Plugin = {
  name: "t3code:without-parts",
  resolveId: (source) =>
    source.endsWith("/live/parts.ts") ? { id: "./live-parts.cjs", external: true } : null,
};

const base = {
  format: "cjs",
  outDir: isLiveBuild ? "../server/dist/desktop" : "dist-electron",
  dts: false,
  sourcemap: true,
  outExtensions: () => ({ js: ".cjs" }),
} satisfies PackUserConfig;

const mainBundle = {
  ...base,
  define: publicConfigDefine,
  // Main only uses a small set of schemas; avoid pulling unused client/RPC re-exports at boot.
  inputOptions: {
    treeshake: {
      moduleSideEffects: [
        { test: /[\\/]packages[\\/]contracts[\\/]src[\\/][^\\/]+\.ts$/, sideEffects: false },
        {
          test: /[\\/]packages[\\/]client-runtime[\\/]src[\\/][^\\/]+[\\/]index\.ts$/,
          sideEffects: false,
        },
      ],
    },
  },
  outputOptions: { codeSplitting: false },
  entry: ["src/main.ts"],
  plugins: [rawAssets],
  deps: {
    alwaysBundle: (id) => !id.startsWith("node:") && !isMainProcessExternal(id),
    neverBundle: isMainProcessExternal,
    onlyBundle: false,
  },
} satisfies PackUserConfig;

/** The main process without what a live build changes, and that part: see src/live/parts.ts. */
const recordedBundles: Array<PackUserConfig> = [
  { ...mainBundle, clean: false, plugins: [withoutParts, rawAssets, recordParts("host", true)] },
  {
    ...mainBundle,
    clean: false,
    entry: { shell: "src/live/shell.ts" },
    plugins: [rawAssets, recordParts("shell", !isLiveBuild)],
  },
];

const workerBundle: PackUserConfig = {
  ...base,
  define: publicConfigDefine,
  entry: [
    "src/app/DesktopKeepAliveWorker.ts",
    "src/app/DesktopWaylandOutputWorker.ts",
    "src/backend/DesktopBackendRecoveryWorker.ts",
    "src/electron/WindowsForegroundFocusWorker.ts",
    "src/snapShot/GlobalShiftShortcutWorker.ts",
    "src/snapShot/RegionSnapShotWorker.ts",
    "src/snapShot/SnapShotAccessibilityWorker.ts",
  ],
  plugins: [recordParts("workers", isLiveBuild)],
  clean: false,
  deps: {
    alwaysBundle: (id) => !id.startsWith("node:") && !isMainProcessExternal(id),
    neverBundle: isMainProcessExternal,
    onlyBundle: false,
  },
};

const preloadBundles: Array<PackUserConfig> = [
  {
    ...base,
    define: publicConfigDefine,
    entry: ["src/preload.ts"],
    plugins: [recordParts("preload", isLiveBuild)],
    deps: {
      // Sandboxed preloads cannot resolve imports inside ASAR; bundle Clerk's bridge and ours.
      alwaysBundle: (id) =>
        id === "@clerk/electron" ||
        id.startsWith("@clerk/electron/") ||
        id === "@t3tools/shared/clientSwap",
    },
  },
  {
    ...base,
    entry: ["src/preview-pick-preload.ts"],
    plugins: [pageWorldFunction(), recordParts("preview-pick-preload", isLiveBuild)],
    deps: {
      alwaysBundle: (id) => id === "@t3tools/shared/keybindingMatching",
    },
  },
];

const appBundles: Array<PackUserConfig> = [
  {
    ...mainBundle,
    clean: true,
    ...(shouldLaunchElectronAfterPack ? { onSuccess: devElectronCommand } : {}),
  },
  // Live builds are for the built app.
  ...(shouldLaunchElectronAfterPack ? [] : recordedBundles),
  workerBundle,
  {
    // boot.cjs requires the other two at runtime, so all three stay separate files.
    ...base,
    entry: ["src/boot.ts", "src/compileCache.ts", "src/serverCompileCache.ts"],
    clean: false,
    deps: {
      neverBundle: (id) => id === "./main.cjs" || id === "./compileCache.cjs",
    },
  },
  ...preloadBundles,
  { ...base, entry: ["src/preview-pip-preload.ts"] },
  // Sandboxed preloads must be self-contained, without shared runtime chunks.
  { ...base, entry: ["src/mac-permission-preload.ts"] },
];

const liveBundles = [...recordedBundles, workerBundle, ...preloadBundles];

export default defineConfig({
  run: {
    tasks: {
      build: {
        command:
          "node scripts/build-browser-secret.mjs && node scripts/build-apple-speech.mjs && node scripts/build-preview-annotation-css.mjs && vp pack",
        dependsOn: ["t3#build"],
        cache: false,
      },
      // CI bundle jobs skip the Linux browser secret helper; packaging stages one per arch.
      "build:bundle": {
        command: "node scripts/build-preview-annotation-css.mjs && vp pack",
        dependsOn: ["t3#build"],
        cache: false,
      },
      // The server's build with this app's part beside it; see docs/user/live-builds.md.
      "build:live": {
        command:
          "node scripts/build-preview-annotation-css.mjs && cross-env T3CODE_LIVE_BUILD=1 vp pack",
        dependsOn: ["t3#build"],
        cache: false,
      },
      dev: {
        command:
          "node scripts/build-browser-secret.mjs && node scripts/build-apple-speech.mjs && node scripts/build-preview-annotation-css.mjs && cross-env T3CODE_DESKTOP_DEV=1 vp pack --watch",
        dependsOn: ["t3#build"],
        cache: false,
      },
      "dev:bundle": {
        command:
          "node scripts/build-browser-secret.mjs && node scripts/build-apple-speech.mjs && node scripts/build-preview-annotation-css.mjs && vp pack --watch",
        cache: false,
      },
      "dev:electron": {
        command: "node scripts/dev-electron.mjs",
        dependsOn: ["t3#build"],
        cache: false,
      },
      test: {
        command: "vp test run --passWithNoTests",
        cache: {
          // Vitest reads and rewrites these caches while running otherwise unchanged tests.
          input: [{ auto: true }, "!**/node_modules/.vite/**", "!**/node_modules/.vitest-cache/**"],
          output: [],
          untrackedEnv: ["GITHUB_ACTIONS", "GITHUB_STEP_SUMMARY"],
        },
      },
    },
  },
  pack: isLiveBuild ? liveBundles : appBundles,
  test: {
    ...testWorkerLimit(),
    // The Windows lane runs workspace suites concurrently; filesystem-heavy
    // desktop integration tests can exceed Vitest's 5 second default there.
    testTimeout: 15_000,
    // `require("electron")` downloads a missing binary, so concurrent workers race to
    // extract it into the same dist/. Install it once before any worker starts.
    globalSetup: ["./scripts/ensure-electron-runtime.mjs"],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: [...defaultInclude, "../../native/kde-snap-shot/src/*.test.ts"],
          exclude: ["**/node_modules/**", ...domTests],
          setupFiles: [
            "../../packages/shared/src/testing/longTempDir.ts",
            "../../packages/shared/src/testing/providerEnv.ts",
            "../../packages/shared/src/testing/gitEnv.ts",
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "dom",
          include: domTests,
          // Guest preloads run in the page; these tests drive them against a DOM.
          environment: "jsdom",
          setupFiles: [
            "../../packages/shared/src/testing/providerEnv.ts",
            "../../packages/shared/src/testing/gitEnv.ts",
          ],
        },
      },
    ],
  },
});
