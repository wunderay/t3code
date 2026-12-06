/* oxlint-disable t3code/no-global-process-runtime -- Packaging must compare the build host with the executable target. */
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

// afterPack runs before signing and installer creation, against the final ASAR layout.
module.exports = async ({ appOutDir, electronPlatformName, arch, packager }) => {
  if (!["darwin", "win32", "linux"].includes(electronPlatformName)) {
    console.log(`[server-compile-cache] Skipping unsupported target ${electronPlatformName}`);
    return;
  }
  // Generating the cache runs the bundle, and a PR preview's bundle must never run next to signing secrets.
  if (process.env.T3CODE_DESKTOP_UNTRUSTED_BUNDLE === "true") {
    console.log("[server-compile-cache] Skipping untrusted bundle");
    return;
  }
  const targetArch = ["ia32", "x64", "armv7l", "arm64", "universal"][arch];
  const runsWithRosetta =
    electronPlatformName === "darwin" &&
    process.platform === "darwin" &&
    process.arch === "arm64" &&
    targetArch === "x64";
  if (
    electronPlatformName !== process.platform ||
    (targetArch !== process.arch && !runsWithRosetta)
  ) {
    // Releases package Windows on Linux; a Windows runner generated this archive from the same bundle.
    const generated = process.env.T3CODE_SERVER_COMPILE_CACHE_ARCHIVE;
    if (electronPlatformName === "win32" && generated) {
      const resources = path.join(appOutDir, "resources");
      const asar = await import("@electron/asar");
      const manifest = JSON.parse(asar.extractFile(generated, "manifest.json").toString("utf8"));
      const archives = new Set(manifest.entries.map((entry) => entry.module.split("/")[0]));
      const packaged = new Set(
        [...archives].flatMap((archive) =>
          asar
            .listPackage(path.join(resources, archive))
            .map((file) => `${archive}${file.replaceAll("\\", "/")}`),
        ),
      );
      const missing = manifest.entries.filter((entry) => !packaged.has(entry.module));
      if (
        !manifest.runtime.startsWith(`${packager.info.framework.version}-`) ||
        !manifest.runtime.includes(`-win32-${targetArch}-`) ||
        missing.length > 0
      )
        throw new Error(
          `${generated} does not match this ${targetArch} package (${manifest.runtime}, missing ${missing.map((entry) => entry.module).join(", ")})`,
        );
      fs.copyFileSync(generated, path.join(resources, "server-compile-cache.asar"));
      console.log(`[server-compile-cache] Copied ${generated}`);
      return;
    }
    console.log(
      `[server-compile-cache] Skipping unexecutable target ${electronPlatformName}/${targetArch}`,
    );
    return;
  }
  const product = packager.appInfo.productFilename;
  const resources =
    electronPlatformName === "darwin"
      ? path.join(appOutDir, `${product}.app`, "Contents", "Resources")
      : path.join(appOutDir, "resources");
  const executable =
    electronPlatformName === "darwin"
      ? path.join(appOutDir, `${product}.app`, "Contents", "MacOS", product)
      : path.join(
          appOutDir,
          electronPlatformName === "win32" ? `${product}.exe` : packager.executableName,
        );
  const helper = path.join(
    resources,
    "app.asar",
    "apps/desktop/dist-electron/serverCompileCache.cjs",
  );
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  for (const name of Object.keys(env)) {
    if (name.startsWith("NODE_") || name.startsWith("T3CODE_")) delete env[name];
  }
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "t3-release-cache-"));
  env.T3CODE_HOME = state;
  let result;
  try {
    // Run a script file, not -e: -e defines a global __filename of "[eval]", which
    // @effect/platform-node passes to createRequire and fails on.
    const runner = path.join(state, "prepare-server-compile-cache-runner.cjs");
    fs.writeFileSync(
      runner,
      `require(${JSON.stringify(helper)}).generatePreparedServerCache(${JSON.stringify(resources)}).then(()=>process.exit(0),e=>{console.error(e);process.exit(1)})`,
    );
    // Ten minutes: a 3-vCPU GitHub-hosted Mac running an x64 build under Rosetta
    // passed the two minutes that 12-vCPU runners never came near.
    result = spawnSync(executable, [runner], { env, encoding: "utf8", timeout: 600000 });
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
  }
  if (result.status !== 0)
    throw new Error(`Server compile cache generation failed: ${result.error || result.stderr}`);
  if (electronPlatformName === "win32") {
    // Keep the prebuilt cache within the Windows installer's loose-file budget.
    const { createPackage } = await import("@electron/asar");
    const prepared = path.join(resources, "server-compile-cache");
    await createPackage(prepared, `${prepared}.asar`);
    fs.rmSync(prepared, { recursive: true });
  }
  console.log("[server-compile-cache] Prepared server bytecode with packaged Electron");
};
