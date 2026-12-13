// oxlint-disable effecttsgo/global-date -- Wall-clock deadlines in a helper with no Effect runtime.
// oxlint-disable effecttsgo/global-timers -- A plain Node helper that outlives desktop main; it has no Effect runtime.
// oxlint-disable effecttsgo/node-builtin-import -- This desktop-only helper spawns the app it watches.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import { planRelaunch } from "./DesktopKeepAlivePolicy.ts";

// Started by DesktopKeepAlive. Desktop main kills it before any exit the user chose; if main
// goes away while it still runs, main crashed or was killed, so start the app again.
const [parentPidArg, attemptArg, command, ...args] = process.argv.slice(2);
const parentPid = Number(parentPidArg);
const attempt = Number(attemptArg) || 0;
const startedAt = Date.now();

// Relaunching while the old process still holds the single-instance lock would hand off to it.
const PARENT_EXIT_WAIT_MS = 30_000;

const isRunning = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

const relaunch = () => {
  const plan = planRelaunch(attempt, Date.now() - startedAt);
  if (command === undefined || plan === null) process.exit(0);
  setTimeout(() => {
    // An uninstall or an installer that moved the app leaves nothing to start.
    if (!NodeFS.existsSync(command)) process.exit(0);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      T3CODE_KEEP_ALIVE_ATTEMPT: String(plan.nextAttempt),
    };
    delete env.ELECTRON_RUN_AS_NODE;
    try {
      NodeChildProcess.spawn(command, args, { detached: true, stdio: "ignore", env }).unref();
    } finally {
      process.exit(0);
    }
  }, plan.delayMs);
};

// The IPC channel closes when main exits by any means, a crash included.
process.once("disconnect", () => {
  const giveUpAt = Date.now() + PARENT_EXIT_WAIT_MS;
  const poll = setInterval(() => {
    if (isRunning(parentPid) && Date.now() < giveUpAt) return;
    clearInterval(poll);
    relaunch();
  }, 100);
});
