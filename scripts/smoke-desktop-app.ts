// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, effecttsgo/global-timers -- standalone script with no Effect runtime: spawns the packaged app, prints progress, uses plain deadlines
// Launches a packaged desktop app against a seeded T3 home, opens a thread, and checks its
// messages render. Release jobs run it so a build whose backend or bundle cannot start fails
// before it is published.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeUtil from "node:util";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type { CoordinatorSnapshot } from "@t3tools/contracts/coordinator";
import { chromium, type Browser } from "playwright-core";

// A snapshot from an older build on purpose: the packaged server must migrate it forward, as it
// does for every upgrading user. It holds one project and two threads, nothing else.
const FIXTURE_DB = NodePath.join(import.meta.dirname, "fixtures/desktop-launch/statev2.sqlite");
const THREAD_TITLE = "Release launch check";
const THREAD_MESSAGE = "The release opens and shows this thread.";
const STEP_TIMEOUT_MS = 60_000;

const { values } = NodeUtil.parseArgs({
  options: {
    executable: { type: "string" },
    // An unpackaged app directory for a plain Electron executable, as PR CI runs it.
    app: { type: "string" },
    "artifacts-dir": { type: "string" },
    "capture-success": { type: "boolean", default: false },
    "coordinator-guidance": { type: "boolean", default: false },
  },
});
const executable = values.executable;
if (!executable)
  throw new Error(
    "Usage: smoke-desktop-app.ts --executable <app> [--app <dir>] [--artifacts-dir <dir>]",
  );
const artifactsDir = NodePath.resolve(values["artifacts-dir"] ?? "desktop-launch-check");

const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-launch-"));
const t3Home = NodePath.join(home, "t3");
const supervisorDatabase = NodePath.join(t3Home, "userdata/coordinator.sqlite");
NodeFS.mkdirSync(NodePath.join(t3Home, "userdata"), { recursive: true });
NodeFS.copyFileSync(FIXTURE_DB, NodePath.join(t3Home, "userdata/statev2.sqlite"));

const nativeRequest = (method: string, params: Record<string, unknown>) => {
  const companion = NodePath.join(
    NodePath.dirname(executable),
    "resources/coordinator",
    HostProcess.Platform.defaultValue() === "win32" ? "t3-coordinator.exe" : "t3-coordinator",
  );
  const response = NodeChildProcess.spawnSync(companion, ["--database", supervisorDatabase], {
    encoding: "utf8",
    windowsHide: true,
    timeout: STEP_TIMEOUT_MS,
    input: `${JSON.stringify({ id: "desktop-ui-check", protocolVersion: 1, method, params })}\n`,
  });
  if (response.error) throw response.error;
  if (response.status !== 0) throw new Error(`Coordinator ${method} exited ${response.status}.`);
  const reply: { error?: unknown; result?: unknown } = JSON.parse(response.stdout.trim());
  if (reply.error || !reply.result) throw new Error(`Coordinator ${method} failed.`);
  return reply.result;
};

// Packaged builds turn off Electron's Node inspector fuse, so Playwright's `_electron.launch`
// (which attaches through `--inspect`) never connects. Chromium's DevTools port still works.
const waitForDevToolsEndpoint = (child: NodeChildProcess.ChildProcess) =>
  new Promise<string>((resolve, reject) => {
    let output = "";
    const onData = (chunk: Buffer) => {
      process.stderr.write(chunk);
      output += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(output);
      if (match?.[1]) {
        clearTimeout(timer);
        child.off("exit", onExit);
        resolve(match[1]);
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      clearTimeout(timer);
      reject(new Error(`The app exited (code ${code}, signal ${signal}) before DevTools opened.`));
    };
    const onError = (error: Error) => {
      clearTimeout(timer);
      child.off("exit", onExit);
      reject(error);
    };
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      reject(new Error(`DevTools did not open within ${STEP_TIMEOUT_MS}ms.`));
    }, STEP_TIMEOUT_MS);
    child.stderr?.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
  });

let step = "launching the app";
let child: NodeChildProcess.ChildProcess | undefined;
let browser: Browser | undefined;
try {
  if (values["coordinator-guidance"]) {
    step = "seeding the disabled coordinator fixture";
    nativeRequest("configure", {
      actor: "user",
      enabled: false,
      coordinatorPaused: true,
      coordinatorProjectId: "launch-check-project",
      coordinatorThreadId: "launch-check-other",
      coordinatorProvider: "codex",
      coordinatorModel: "gpt-5.4",
    });
    nativeRequest("pause", { actor: "user" });
    nativeRequest("overrides.set", {
      actor: "user",
      override: {
        id: "ui-global-pin",
        scope: { kind: "global", id: null },
        selection: { model: "ui-global-model" },
      },
    });
  }
  step = "launching the app";
  child = NodeChildProcess.spawn(
    executable,
    [
      ...(values.app ? [NodePath.resolve(values.app)] : []),
      // Linux CI runners do not allow the Chromium sandbox's user namespaces.
      "--no-sandbox",
      "--remote-debugging-port=0",
    ],
    {
      stdio: ["ignore", "inherit", "pipe"],
      // HOME stays real: on macOS a fake HOME has no login keychain, and safeStorage blocks the
      // main process on a keychain dialog. macOS keeps its Electron profile in the runner's HOME.
      env: {
        ...process.env,
        XDG_CONFIG_HOME: NodePath.join(home, ".config"),
        XDG_DATA_HOME: NodePath.join(home, ".local/share"),
        T3CODE_HOME: t3Home,
        ...(values["coordinator-guidance"] ? { T3_COORDINATOR_DATABASE: supervisorDatabase } : {}),
        T3CODE_TELEMETRY_ENABLED: "false",
        T3CODE_DISABLE_AUTO_UPDATE: "true",
      },
    },
  );
  const endpoint = await waitForDevToolsEndpoint(child);
  browser = await chromium.connectOverCDP(endpoint, { timeout: STEP_TIMEOUT_MS });
  // A backend that never starts leaves no window, or only the "could not start" window, so the
  // thread wait below fails either way and its screenshot shows the startup error.
  step = "waiting for the first window";
  const context = browser.contexts()[0];
  if (!context) throw new Error("The app exposed no browser context over DevTools.");
  const page =
    context.pages()[0] ?? (await context.waitForEvent("page", { timeout: STEP_TIMEOUT_MS }));
  try {
    step = `finding "${THREAD_TITLE}" in the sidebar`;
    const thread = page.locator("li[data-thread-item]", { hasText: THREAD_TITLE });
    // The fixture can still be active. An empty Settled shelf has no toggle.
    const settled = page.getByTestId("sidebar-settled-shelf-toggle");
    await thread
      .or(settled)
      .filter({ visible: true })
      .first()
      .waitFor({ timeout: STEP_TIMEOUT_MS });
    if (!(await thread.isVisible()) && (await settled.getAttribute("aria-expanded")) === "false") {
      await settled.click();
    }
    await thread.waitFor({ timeout: STEP_TIMEOUT_MS });
    step = "opening the thread";
    await thread.click();
    await page.getByText(THREAD_MESSAGE).waitFor({ timeout: STEP_TIMEOUT_MS });
  } catch (error) {
    try {
      NodeFS.mkdirSync(artifactsDir, { recursive: true });
      await page.screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 });
    } catch (artifactError) {
      console.error("Could not save the smoke check screenshot.", artifactError);
    }
    throw error;
  }
  if (values["capture-success"]) {
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    await page.screenshot({ path: NodePath.join(artifactsDir, "window.png"), timeout: 10_000 });
  }
  if (values["coordinator-guidance"]) {
    step = "opening coordinator guidance settings";
    const settings = new URL(page.url());
    // Electron uses hash history even when its document is served through the custom protocol.
    const route = new URL(settings.hash.slice(1) || "/", settings);
    const environmentId = route.pathname.split("/").filter(Boolean)[0];
    if (!environmentId) throw new Error("The seeded thread route has no environment ID.");
    route.pathname = "/settings/coordinator";
    route.search = new URLSearchParams({
      machine: decodeURIComponent(environmentId),
    }).toString();
    route.hash = "coordinator";
    settings.hash = `${route.pathname}${route.search}${route.hash}`;
    await page.goto(settings.href);
    // Only the switch may start a disabled store. Keep the lead and all work paused during edits.
    const toggle = (checked: boolean) =>
      page.locator("#coordinator").getByRole("switch", { name: /^Enable /, checked });
    const switchStore = async (enabled: boolean) => {
      await toggle(!enabled).click({ timeout: STEP_TIMEOUT_MS });
      await toggle(enabled).waitFor({ timeout: STEP_TIMEOUT_MS });
      const snapshot = nativeRequest("snapshot", {}) as Pick<
        CoordinatorSnapshot,
        "configuration" | "overrides" | "pause"
      >;
      if (
        snapshot.configuration.enabled !== enabled ||
        !snapshot.configuration.coordinatorPaused ||
        !snapshot.pause.active
      )
        throw new Error("Coordinator switch or pause state changed unexpectedly.");
      return snapshot;
    };
    await switchStore(true);
    const guidance = page.locator("#coordinator details").filter({
      has: page.locator("summary", { hasText: "Custom prompt and memory" }),
    });
    const openGuidance = async () => {
      await guidance.waitFor({ timeout: STEP_TIMEOUT_MS });
      if ((await guidance.getAttribute("open")) === null)
        await guidance.locator("summary").click({ timeout: STEP_TIMEOUT_MS });
      await guidance.getByLabel("Custom prompt (Markdown)").waitFor({ timeout: STEP_TIMEOUT_MS });
    };
    await openGuidance();
    const prompt = guidance.getByLabel("Custom prompt (Markdown)");
    const memory = guidance.getByLabel("Memory (Markdown)");
    const save = guidance.getByRole("button", { name: "Save prompt and memory", exact: true });
    const saved = guidance.getByRole("status").filter({ hasText: /^Saved\.$/ });
    const promptText = "# Guidance check\nDelegate implementation and review.";
    const memoryText = "# Memory check\nKeep completed work summarized.";
    step = "saving coordinator prompt and memory";
    await prompt.fill(promptText);
    await memory.fill(memoryText);
    await save.click();
    await saved.waitFor({ timeout: STEP_TIMEOUT_MS });
    await page.reload();
    await openGuidance();
    if ((await prompt.inputValue()) !== promptText || (await memory.inputValue()) !== memoryText)
      throw new Error("Coordinator guidance did not persist after reload.");
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    await guidance.screenshot({ path: NodePath.join(artifactsDir, "guidance-saved.png") });
    step = "clearing stored coordinator guidance";
    await guidance.getByRole("button", { name: "Clear prompt draft", exact: true }).click();
    await guidance.getByRole("button", { name: "Clear memory draft", exact: true }).click();
    await save.click();
    await saved.waitFor({ timeout: STEP_TIMEOUT_MS });
    await page.reload();
    await openGuidance();
    if ((await prompt.inputValue()) !== "" || (await memory.inputValue()) !== "")
      throw new Error("Cleared coordinator guidance returned after reload.");
    await guidance.screenshot({ path: NodePath.join(artifactsDir, "guidance-cleared.png") });
    console.log(
      "Coordinator guidance check passed: save, reload, clear, and reload without a provider turn.",
    );
    const overrides = page.locator("#coordinator details").filter({
      has: page.locator("summary", { hasText: "Manual model override" }),
    });
    const targetId = "ui-same-scoped-id";
    const checkpoints: Array<{
      stage: string;
      overrides: CoordinatorSnapshot["overrides"];
      effectiveModel: string | null;
    }> = [];
    const checkOverrides = async (
      stage: string,
      expected: Record<string, string>,
      model: string,
    ) => {
      const snapshot = await switchStore(false);
      if (
        snapshot.overrides.length !== Object.keys(expected).length ||
        snapshot.overrides.some(
          (item) => expected[`${item.scope.kind}:${item.scope.id ?? ""}`] !== item.selection.model,
        )
      )
        throw new Error(`Stored scoped overrides differ from the expected pins at ${stage}.`);
      const resolved = nativeRequest("overrides.resolve", {
        projectId: targetId,
        assignmentId: targetId,
      }) as { selection: { model?: string | null } };
      if (resolved.selection.model !== model)
        throw new Error(`Scoped override inheritance differs at ${stage}.`);
      checkpoints.push({
        stage,
        overrides: snapshot.overrides,
        effectiveModel: resolved.selection.model,
      });
    };
    const selectOverrideScope = async (scope: "project" | "assignment") => {
      await overrides.waitFor({ timeout: STEP_TIMEOUT_MS });
      if ((await overrides.getAttribute("open")) === null)
        await overrides.locator("summary").click();
      await overrides.getByLabel("Override scope").selectOption(scope);
      await overrides
        .getByLabel(scope === "project" ? "Project ID" : "Assignment ID")
        .fill(targetId);
    };
    const settingsSaved = page
      .locator("#coordinator")
      .getByRole("status")
      .filter({ hasText: /^Saved\.$/ });
    const globalPin = { "global:": "ui-global-model" };
    step = "saving a project model override through the app";
    await selectOverrideScope("project");
    await overrides.getByLabel("Model").fill("ui-project-model");
    await overrides.getByRole("button", { name: "Apply override", exact: true }).click();
    await settingsSaved.waitFor({ timeout: STEP_TIMEOUT_MS });
    await page.reload();
    await checkOverrides(
      "project saved after reload",
      { ...globalPin, [`project:${targetId}`]: "ui-project-model" },
      "ui-project-model",
    );
    step = "saving an assignment override with the same target ID";
    await switchStore(true);
    await selectOverrideScope("assignment");
    await overrides.getByLabel("Model").fill("ui-assignment-model");
    await overrides.getByRole("button", { name: "Apply override", exact: true }).click();
    await settingsSaved.waitFor({ timeout: STEP_TIMEOUT_MS });
    await overrides.screenshot({ path: NodePath.join(artifactsDir, "overrides-saved.png") });
    await page.reload();
    await checkOverrides(
      "assignment saved after reload",
      {
        ...globalPin,
        [`project:${targetId}`]: "ui-project-model",
        [`assignment:${targetId}`]: "ui-assignment-model",
      },
      "ui-assignment-model",
    );
    step = "clearing only the assignment override through the app";
    await switchStore(true);
    await selectOverrideScope("assignment");
    await overrides.getByRole("button", { name: "Return to automatic", exact: true }).click();
    await settingsSaved.waitFor({ timeout: STEP_TIMEOUT_MS });
    await page.reload();
    await checkOverrides(
      "assignment cleared after reload",
      { ...globalPin, [`project:${targetId}`]: "ui-project-model" },
      "ui-project-model",
    );
    step = "clearing only the project override through the app";
    await switchStore(true);
    await selectOverrideScope("project");
    await overrides.getByRole("button", { name: "Return to automatic", exact: true }).click();
    await settingsSaved.waitFor({ timeout: STEP_TIMEOUT_MS });
    await page.reload();
    await checkOverrides("project cleared after reload", globalPin, "ui-global-model");
    await selectOverrideScope("project");
    await overrides.screenshot({ path: NodePath.join(artifactsDir, "overrides-cleared.png") });
    NodeFS.writeFileSync(
      NodePath.join(artifactsDir, "override-check.json"),
      JSON.stringify(checkpoints, null, 2),
      "utf8",
    );
    console.log(
      "Scoped override check passed: project/assignment persistence, precedence, and scoped clearing preserve the global pin.",
    );
  }
  console.log("Desktop launch check passed: the app opened and showed the seeded thread.");
} catch (error) {
  console.error(`Desktop launch check failed while ${step}.`);
  NodeFS.mkdirSync(artifactsDir, { recursive: true });
  await browser
    ?.contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: NodePath.join(artifactsDir, "failure.png"), timeout: 10_000 })
    .catch(() => {});
  console.error(error instanceof Error ? error.message : error);
  try {
    NodeFS.mkdirSync(artifactsDir, { recursive: true });
    const logs = NodePath.join(t3Home, "userdata/logs");
    if (NodeFS.existsSync(logs)) {
      NodeFS.cpSync(logs, NodePath.join(artifactsDir, "logs"), { recursive: true });
      const serverLog = NodePath.join(logs, "server-child.log");
      if (NodeFS.existsSync(serverLog)) {
        console.error("\nLast backend output (server-child.log):");
        console.error(NodeFS.readFileSync(serverLog, "utf8").split("\n").slice(-20).join("\n"));
      }
    }
  } catch (artifactError) {
    console.error("Could not save smoke check artifacts.", artifactError);
  }
  process.exitCode = 1;
} finally {
  if (child?.pid !== undefined && child.exitCode === null && child.signalCode === null) {
    // Let the app quit cleanly, but a hung app never does; kill it so the job does not wait.
    const exited = new Promise((resolve) => child?.once("exit", resolve));
    child.kill("SIGTERM");
    await Promise.race([exited, NodeTimersPromises.setTimeout(10_000, undefined, { ref: false })]);
    child.kill("SIGKILL");
  }
  // Closing while the app still runs can wait 30s for a reply that never comes.
  await browser?.close().catch(() => {});
  NodeFS.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
