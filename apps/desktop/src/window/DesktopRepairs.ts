// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-date, effecttsgo/global-timers -- The maintenance host also starts from a backend failure, before any window or Effect service it could use exists.
import { isAppPage, receiveAllowed } from "./allowClient.ts";
import { idleDatabase, idleProcesses, idleServer, idleWindow } from "./idleRestart.ts";
import { desktopClient, reloadPage, type LiveClientPage } from "./liveClient.ts";
import { desktopShell } from "../live/liveShell.ts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CLIENT_READY_SCRIPT, CLIENT_STARTED_SCRIPT } from "@t3tools/shared/clientSwap";
import { checkDrives, driveRoots } from "@t3tools/shared/windowsDriveProtection";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import * as Electron from "electron";
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
import type { RepairActivity } from "@t3tools/contracts/ipc";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";
import {
  trace,
  previousFailure,
  sandboxFailure,
  sandboxSummary,
  recentRepairs,
  incidentLabel,
  outcomes,
  actionable,
  watch,
  type Incident,
} from "./repair.ts";
import { makeMaintenanceAgent } from "./maintenanceAgent.ts";

type HostEnvironment = {
  appVersion: string;
  stateDir: string;
  rootDir: string;
  homeDirectory: string;
  resourcesPath: string;
  platform: NodeJS.Platform;
  path: Path.Path;
  serverRoot?: string;
};
let host: ReturnType<typeof makeHost> | undefined;
/**
 * One maintenance host per process, created by whichever needs it first: the main window, or the
 * backend pool when the server cannot start and no window ever opens.
 */
export const repairHost = (environment: HostEnvironment) => (host ??= makeHost(environment));
export const markBackendReady = () => host?.backendReady();

function makeHost(environment: HostEnvironment) {
  const { stateDir, path: paths } = environment;
  const now = () => Date.now();
  const root = NodeFS.existsSync(paths.join(environment.rootDir, ".avalon/meta"))
    ? environment.rootDir
    : paths.join(environment.homeDirectory, "projects", "Avalon", "projects", "t3code");
  const available = NodeFS.existsSync(
    paths.join(root, "apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts"),
  );
  const home = paths.join(Electron.app.getPath("userData"), "repairs");
  const reports = paths.join(home, "reports");
  const journal = paths.join(reports, "diagnostics.ndjson");
  NodeFS.mkdirSync(reports, { recursive: true, mode: 0o700 });
  const log = (data: Record<string, unknown>) => {
    try {
      if (NodeFS.existsSync(journal) && NodeFS.statSync(journal).size > 512000)
        NodeFS.renameSync(journal, journal + ".1");
      NodeFS.appendFileSync(journal, JSON.stringify({ timeMs: now(), ...data }) + "\n", {
        mode: 0o600,
      });
    } catch {
      // Diagnostics are best effort; the agent's own report folder still records its run.
    }
  };
  let recent: RepairActivity[] = [];
  try {
    recent = recentRepairs(NodeFS.readFileSync(journal, "utf8"));
  } catch {
    // No journal yet.
  }
  const active = new Map<string, RepairActivity>();
  const listeners = new Set<(text: string) => void>();
  let activity = "";
  let published = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The agent streams many lines a minute; the settings page re-reads at most once a second.
  const publish = (text: string) => {
    activity = text;
    if (timer) return;
    const send = () => {
      timer = undefined;
      published = now();
      for (const listener of listeners) listener(activity);
    };
    const wait = 1000 - (now() - published);
    if (wait <= 0) send();
    else timer = setTimeout(send, wait);
  };
  let serial = 0;
  const next = paths.join(stateDir, "patches", environment.appVersion, "server.asar.next");
  const started = now() - process.uptime() * 1000;
  const stagedPatch = () => {
    if (environment.platform !== "win32") return;
    try {
      const file = NodeFS.statSync(next, { throwIfNoEntry: false });
      // A patch left over from a failed startup promotion must not trigger a relaunch loop.
      if (file?.isFile() && file.ctimeMs >= started) return "patch-" + file.ctimeMs;
    } catch {
      return;
    }
  };
  let backendDown = false;
  let fallingBack = false;
  let heldBack = false;
  const unheld = paths.join(home, "relaunched-for-fix");
  let last: { event: Incident; details: Record<string, unknown>; drill?: string } | undefined;
  const pending = new Map<
    string,
    { event: Incident; details: Record<string, unknown>; drill?: string }
  >();
  const agent = makeMaintenanceAgent({
    home,
    avalonRoot: paths.join(root, "..", ".."),
    stateDir,
    resourcesPath: environment.resourcesPath,
    appVersion: environment.appVersion,
    platform: environment.platform,
    now,
    onChange: publish,
    onFinish: (attempt, outcome, summary) => {
      const item = active.get(attempt);
      const run = pending.get(attempt);
      active.delete(attempt);
      pending.delete(attempt);
      if (item) {
        item.state = outcome;
        item.message = summary || outcomes[outcome];
        recent.unshift(item);
        recent.length = Math.min(recent.length, 5);
        log({ event: run?.event, ...run?.details, attempt, agent: outcome, summary });
        publish(item.label + ". " + item.message);
      }
      // With the server down nothing else will restart T3; a drill restarts to prove it can.
      if (
        outcome === "fixed" &&
        (backendDown || (run?.drill && idleServer(paths.join(stateDir, "statev2.sqlite"))))
      ) {
        if (backendDown) NodeFS.writeFileSync(unheld, "", { mode: 0o600 });
        Electron.app.relaunch();
        Electron.app.quit();
      }
    },
  });
  const incident = (event: Incident, details: Record<string, unknown>, drill?: string) => {
    if (event.reason === "user-cancelled") return;
    last = { event, details, ...(drill ? { drill } : {}) };
    const label = drill ? "Maintenance drill" : incidentLabel(event);
    const timeMs = now();
    const attempt = timeMs + "-" + ++serial;
    const evidence = sandboxSummary(event.sandbox);
    const item: RepairActivity = {
      attempt,
      timeMs,
      label,
      state: "running",
      message: outcomes.running,
      ...(evidence ? { evidence } : {}),
    };
    const occurredAt = typeof details.at === "string" ? details.at : new Date(timeMs).toISOString();
    active.set(attempt, item);
    pending.set(attempt, last);
    log({ event, ...details, attempt, agent: "started" });
    const started =
      available &&
      (drill !== undefined || actionable(event)) &&
      agent.start(
        attempt,
        label,
        { event, ...details, ...(evidence ? { sandbox: evidence } : {}) },
        occurredAt,
        paths.join(reports, attempt),
        drill,
      );
    if (started) return;
    active.delete(attempt);
    pending.delete(attempt);
    log({ event, ...details, attempt, agent: "skipped" });
  };
  return {
    log,
    incident,
    listeners,
    reports,
    home,
    available,
    busy: () => agent.status().running,
    stagedPatch,
    backendFailed(failure: { reason: string; kind: string; output: string }) {
      backendDown = true;
      if (agent.status().running || fallingBack) return;
      // A patch that cannot start is marked failed, and the installed server takes over at the
      // relaunch. A marker, not a rename: Windows refuses to rename the archive while it is open.
      const serverRoot = environment.serverRoot;
      if (serverRoot && serverRoot.startsWith(paths.join(stateDir, "patches") + paths.sep)) {
        try {
          NodeFS.writeFileSync(serverRoot + ".failed", "");
          fallingBack = true;
          log({ patch: "failed to start; using the installed server" });
          Electron.app.relaunch();
          Electron.app.quit();
          return;
        } catch {
          log({ patch: "failed to start and could not be marked" });
        }
      }
      // After a relaunch for a reported fix, failing again means the fix did not hold: wait for
      // the user instead of relaunching into the same failure. The marker clears only once the
      // server is ready, since one launch reports every failed restart.
      if (NodeFS.existsSync(unheld)) {
        if (heldBack) return;
        heldBack = true;
        last = {
          event: { target: "backend", reason: "startup" },
          details: { at: new Date(now()).toISOString(), output: failure.output.slice(-4000) },
        };
        log({ event: last.event, agent: "skipped", summary: "The last fix did not hold." });
        publish(
          "The last maintenance fix did not hold. Run the agent again from Settings → Maintenance.",
        );
        return;
      }
      incident(
        { target: "backend", reason: "startup" },
        {
          at: new Date(now()).toISOString(),
          kind: failure.kind,
          output: failure.output.slice(-4000),
        },
      );
    },
    backendReady() {
      backendDown = false;
      NodeFS.rmSync(unheld, { force: true });
    },
    /** The last failure from before this launch, so Retry has something to run. */
    remember(value: { event: Incident; details: Record<string, unknown> }) {
      last ??= value;
    },
    retry: () => last && !agent.status().running && incident(last.event, last.details, last.drill),
    configure: agent.configure,
    stop: agent.stop,
    status: () => {
      const status = agent.status();
      return {
        available,
        agent: status.config,
        running: status.running,
        lines: status.lines,
        runs: status.runs,
        activity,
        recent: [...active.values(), ...recent],
        canRetry: !!last && !status.running && status.runs < 3,
        patchReady: !!stagedPatch(),
      };
    },
  };
}

export async function installRepairs(
  parent: Electron.BrowserWindow,
  environment: HostEnvironment,
  applicationUrl: string,
  fs: FileSystem.FileSystem,
  now: () => number,
) {
  const { stateDir, path: paths } = environment;
  const runIO = Effect.runPromise;
  const exists = (name: string) => runIO(fs.exists(name));
  const shared = repairHost(environment);
  const { home } = shared;
  if (parent.isDestroyed()) return;
  const notify = (text: string) => {
    if (!parent.isDestroyed() && trusted(parent.webContents.mainFrame))
      parent.webContents.send("t3:repair-activity", text);
  };
  shared.listeners.add(notify);
  const drillFile = paths.join(home, "drill.json");
  const checkDrill = () => {
    try {
      if (!NodeFS.existsSync(drillFile)) return;
      const { task } = JSON.parse(NodeFS.readFileSync(drillFile, "utf8"));
      NodeFS.rmSync(drillFile);
      if (typeof task === "string" && task.trim())
        shared.incident({ target: "provider", reason: "internal" }, {}, task.slice(0, 4000));
    } catch {
      shared.log({ drill: "unreadable" });
    }
  };
  // Enriches a database failure with the turn's timeline and nearby sandbox log findings.
  const record = (event: Incident, details: Record<string, unknown>) => {
    if (event.reason === "user-cancelled" || !actionable(event)) {
      shared.incident(event, details);
      return;
    }
    const sequence = typeof details.sequence === "number" ? details.sequence : undefined;
    void (async () => {
      let evidence = event;
      if (typeof details.at === "string" && db) {
        const at = Number(
          db.prepare("SELECT round(unixepoch(?, 'subsec')*1000) AS ms").get(details.at)?.ms,
        );
        const logs = await Promise.all(
          ["server.trace.ndjson", "server.trace.ndjson.1"].map((name) =>
            runIO(
              fs
                .readFileString(paths.join(stateDir, "logs", name))
                .pipe(Effect.orElseSucceed(() => "")),
            ),
          ),
        );
        const sandbox = sandboxFailure(logs.join("\n"), at);
        if (sandbox) evidence = { ...event, sandbox };
      }
      shared.incident(evidence, {
        ...details,
        ...(db && sequence !== undefined ? { timeline: trace(db, sequence, 96) } : {}),
      });
    })().catch(() => shared.incident(event, details));
  };
  let driveStatus: string | undefined;
  let needsRepair = false;
  let checking = false;
  const inspectDrives = async (repair: boolean) => {
    if (environment.platform !== "win32" || checking) return;
    checking = true;
    try {
      const settings = JSON.parse(
        await runIO(fs.readFileString(paths.join(stateDir, "settings.json"))),
      );
      const roots = driveRoots(settings.threadIsolationPolicy?.deniedPaths ?? []);
      if (!roots.length) {
        driveStatus = "No blocked drive roots configured.";
        needsRepair = false;
        return;
      }
      if (repair) {
        const choice = await Electron.dialog.showMessageBox(parent, {
          type: "question",
          title: "Repair drive protection",
          message: "Block the Windows sandbox group on " + roots.join(", ") + "?",
          detail:
            "This adds an inheritable deny rule for the dedicated sandbox group. It affects all tools using that account. Windows will ask for administrator approval.",
          buttons: ["Cancel", "Repair"],
          defaultId: 0,
          cancelId: 0,
        });
        if (choice.response !== 1) return;
      }
      await runIO(checkDrives(roots, repair).pipe(Effect.provide(NodeServices.layer)));
      driveStatus = "Sandbox restrictions verified on " + roots.join(", ");
      needsRepair = false;
    } catch (error) {
      driveStatus = error instanceof Error ? error.message : "Could not verify drive protection.";
      needsRepair =
        driveStatus.includes("Missing sandbox protection") ||
        driveStatus.includes("approval was cancelled");
    } finally {
      checking = false;
    }
  };
  const trusted = isAppPage(parent.webContents, applicationUrl);
  const preference = paths.join(home, "restart-when-idle");
  const localRequest = paths.join(environment.resourcesPath, "restart-" + process.pid + ".pending");
  const supported = environment.platform === "win32";
  let automatic = supported && (await exists(preference));
  let requested: string | undefined;
  const quiet = idleWindow();
  let inspecting = false;
  let prompting = false;
  let attempted: string | undefined;
  const reset = () => quiet(undefined, now());
  const background = () =>
    (automatic || !!requested) &&
    !prompting &&
    !checking &&
    !shared.busy() &&
    !parent.isDestroyed() &&
    !parent.isFocused() &&
    !parent.webContents.isLoading() &&
    Electron.BrowserWindow.getAllWindows().length === 1 &&
    trusted(parent.webContents.mainFrame);
  const idle = () => background() && !!db && idleDatabase(db);
  const staged = () => {
    try {
      const request = NodeFS.statSync(localRequest, { throwIfNoEntry: false });
      if (request?.isFile() && Math.abs(now() - request.mtimeMs) < 15000)
        return "local-" + request.birthtimeMs;
      return shared.stagedPatch();
    } catch {
      return;
    }
  };
  if (supported) {
    parent.on("close", (event) => {
      const candidate = staged();
      if (!candidate || attempted === candidate) return;
      event.preventDefault();
      if (prompting) return;
      prompting = true;
      void Electron.dialog
        .showMessageBox(parent, {
          type: "question",
          message: m(msg("A desktop update is waiting.")),
          detail: m(
            msg(
              "Minimize T3 Code to let tools finish. It will restart after a minute of inactivity. Quitting now stops local work.",
            ),
          ),
          buttons: [m(msg("Restart when idle")), m(msg("Quit and stop all")), m(msg("Cancel"))],
          defaultId: 0,
          cancelId: 2,
        })
        .then(({ response }) => {
          if (parent.isDestroyed()) return;
          requested = undefined;
          if (response === 0 && candidate === staged()) {
            requested = candidate;
            reset();
            parent.minimize();
          } else if (response === 1) Electron.app.quit();
        })
        .catch(() => shared.log({ restart: "dialog unavailable" }))
        .finally(() => {
          prompting = false;
        });
    });
  }
  parent.on("focus", reset);
  parent.webContents.on("did-start-loading", reset);
  parent.webContents.ipc.handle("t3:idle-update", async (event, version: unknown) => {
    if (!trusted(event.senderFrame) || (!automatic && !requested) || inspecting) return false;
    inspecting = true;
    try {
      const pending = staged();
      if (pending !== requested) requested = undefined;
      const candidate =
        pending ?? (typeof version === "string" && version ? "release-" + version : undefined);
      if (!candidate || attempted === candidate || !idle()) {
        reset();
        return false;
      }
      const ready = quiet(candidate, now());
      if (!(await idleProcesses()) || pending !== staged() || !idle()) {
        reset();
        return false;
      }
      if (!ready || !quiet(candidate, now())) return false;
      if (pending?.startsWith("local-")) {
        NodeFS.renameSync(localRequest, localRequest + ".accepted");
        attempted = candidate;
        Electron.app.quit();
        return false;
      }
      if (pending) {
        attempted = candidate;
        Electron.app.relaunch();
        Electron.app.quit();
        return false;
      }
      reset();
      return true;
    } catch {
      reset();
      return false;
    } finally {
      inspecting = false;
    }
  });
  // A page that crashed or hangs never answers, which counts as no.
  const ask = (question: string) =>
    runIO(
      Effect.promise(() =>
        parent.webContents.executeJavaScript(question).catch(() => undefined),
      ).pipe(
        Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.undefined }),
        Effect.map((answer) => answer === true),
      ),
    );
  const trust = (message: string, detail: string) =>
    Electron.dialog
      .showMessageBox(parent, {
        type: "question",
        message,
        detail,
        buttons: [m(msg("Cancel")), m(msg("Trust and Use"))],
        defaultId: 0,
        cancelId: 0,
      })
      .then(({ response }) => response === 1);
  const approveShell = () =>
    trust(
      m(msg("Use the changed desktop app?")),
      m(
        msg(
          "This live build also changes T3 Code's menus and what its window can do on this computer. Only use code you trust: it can do anything your account can. Your agents keep running.",
        ),
      ),
    );
  const clientPage: LiveClientPage = {
    approve: () =>
      trust(
        m(msg("Use the changed interface?")),
        m(
          msg(
            "Only use code you trust. T3 Code switches once uploads, recordings and open forms are finished and separate thread windows are closed. Your agents keep running, and pages in the built-in browser reload once no agent is using them. To go back, open the command palette and choose Custom frontend.",
          ),
        ),
      ),
    // apps/web/src/lib/clientSwap.ts answers.
    ready: () => ask(CLIENT_READY_SCRIPT),
    started: () => ask(CLIENT_STARTED_SCRIPT),
    reload: () => runIO(reloadPage(parent.webContents)),
    refused: () =>
      void Electron.dialog
        .showMessageBox(parent, {
          type: "warning",
          message: m(msg("The changed interface did not start.")),
          detail: m(msg("T3 Code went back to the previous one. Your agents kept running.")),
        })
        .catch(() => shared.log({ client: "dialog unavailable" })),
  };
  const followLiveBuild = async () => {
    if (await desktopShell.poll(approveShell)) {
      const { problem } = desktopShell.status();
      if (problem !== null) shared.log({ shell: problem });
      notify("");
    }
    // After the app itself, whose handlers the client of the same build may use.
    if (!desktopShell.working()) await desktopClient.poll(clientPage);
  };
  const poll = () => {
    void followLiveBuild().catch(() => {
      shared.log({ client: "swap failed" });
      notify("Client reload failed");
    });
    if (!supported) return;
    if (!background()) reset();
    else parent.webContents.send("t3:check-restart");
  };
  receiveAllowed(parent.webContents, applicationUrl, (hash) => {
    desktopClient.allow(hash);
    desktopShell.allow(hash);
  });
  parent.webContents.ipc.handle("t3:repairs", async (event, action: unknown, value: unknown) => {
    if (!trusted(event.senderFrame)) throw Error("Untrusted repair settings request");
    if (action === "configure") shared.configure(value);
    else if (action === "stop") shared.stop();
    else if (action === "retry") shared.retry();
    else if (supported && (action === "enableIdleRestart" || action === "disableIdleRestart")) {
      reset();
      attempted = undefined;
      requested = undefined;
      if (action === "enableIdleRestart") {
        await runIO(fs.writeFileString(preference, "enabled", { mode: 0o600 }));
        automatic = true;
      } else {
        automatic = false;
        if (await exists(preference)) await runIO(fs.remove(preference));
      }
    } else if (action === "checkDrives" || action === "repairDrives") {
      await inspectDrives(action === "repairDrives");
    } else if (action === "reports") {
      if (await Electron.shell.openPath(shared.reports)) throw Error("Could not open reports");
    } else if (action !== "status") throw Error("Unknown repair action");
    return {
      ...shared.status(),
      liveBuild: desktopShell.status(),
      ...(environment.platform === "win32"
        ? {
            idleRestart: automatic,
            driveStatus:
              driveStatus ?? "Check the blocked drives after changing settings or updating T3.",
            needsRepair,
          }
        : {}),
    };
  });
  parent.webContents.on("ipc-message", (event, channel, reason) => {
    if (
      channel === "t3:repair-toast" &&
      trusted(event.senderFrame) &&
      typeof reason === "string" &&
      /^(?:runtime|internal|unknown)$/u.test(reason)
    )
      shared.incident({ target: "renderer", reason }, {});
  });
  const path = paths.join(stateDir, "statev2.sqlite");
  let db: NodeSqlite.DatabaseSync | undefined;
  let drain: ReturnType<typeof watch> | undefined;

  const scan = () => {
    try {
      db ??= new NodeSqlite.DatabaseSync(path, { readOnly: true, timeout: 25 });
      drain ??= watch(db);
      drain(record, (details) => shared.log({ lateCommand: details }));
    } catch {
      shared.log({ database: "unavailable" });
    }
  };
  const lifetime = new AbortController();
  void runIO(
    Effect.sync(() => {
      checkDrill();
      poll();
    }).pipe(Effect.repeat(Schedule.spaced("10 seconds"))),
    { signal: lifetime.signal },
  ).catch(() => {
    if (!lifetime.signal.aborted) shared.log({ restart: "monitor stopped" });
  });
  void runIO(
    fs.watch(stateDir).pipe(
      Stream.filter((event) => /statev2\.sqlite(?:-wal)?$/u.test(event.path)),
      Stream.groupedWithin(128, "150 millis"),
      Stream.runForEach(() => Effect.sync(scan)),
    ),
    { signal: lifetime.signal },
  ).catch(() => {
    if (!lifetime.signal.aborted) shared.log({ database: "watch stopped" });
  });
  scan();
  if (db) {
    try {
      const previous = previousFailure(db);
      if (previous) shared.remember(previous);
    } catch {
      shared.log({ recovery: "unavailable" });
    }
  }
  parent.once("closed", () => {
    lifetime.abort();
    shared.listeners.delete(notify);
    db?.close();
  });
}
