// oxlint-disable effecttsgo/node-builtin-import -- Runs synchronously in the process "exit" event, where nothing async completes.
import * as NodeFS from "node:fs";

import { linuxProcessIdentity } from "../backend/LinuxProcessIdentity.ts";

// Matches the backend's quit budget: SIGTERM, 5 s grace, SIGKILL, 1 s wait.
const TERMINATE_GRACE_MS = 5_000;
const KILL_WAIT_MS = 1_000;

const readProc = (path: string): string | undefined => {
  try {
    return NodeFS.readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
};

// Chromium launches helpers from its own threads, so each thread's children file is read.
const candidatePids = (pid: number): ReadonlyArray<number> => {
  let tasks: ReadonlyArray<string>;
  try {
    // Kernels built without CONFIG_PROC_CHILDREN omit every task's children file.
    if (!NodeFS.existsSync(`/proc/${pid}/task/${pid}/children`)) {
      return NodeFS.readdirSync("/proc")
        .filter((entry) => /^\d+$/.test(entry))
        .map(Number);
    }
    tasks = NodeFS.readdirSync(`/proc/${pid}/task`);
  } catch {
    return [];
  }
  return tasks.flatMap((task) =>
    (readProc(`/proc/${pid}/task/${task}/children`) ?? "")
      .split(" ")
      .filter((value) => value.trim() !== "")
      .map(Number),
  );
};

// A zygote rewrites its argv into one space-separated title.
const isZygote = (pid: number): boolean =>
  (readProc(`/proc/${pid}/cmdline`) ?? "")
    .replaceAll("\0", " ")
    .split(" ")
    .includes("--type=zygote");

type Child = { pid: number; token: string };

// A stale task entry or a PID reused during the grace period must not target a different process.
const childrenOf = (parent: number): ReadonlyArray<Child> =>
  candidatePids(parent).flatMap((pid) => {
    if (linuxProcessIdentity.parent(pid) !== parent) return [];
    const token = linuxProcessIdentity.read(pid);
    return token ? [{ pid, token }] : [];
  });

const signal = (parent: number, children: ReadonlyArray<Child>, name: "SIGTERM" | "SIGKILL") => {
  for (const { pid, token } of children) {
    try {
      if (linuxProcessIdentity.parent(pid) === parent) linuxProcessIdentity.signal(token, name);
    } catch {}
  }
};

const waitUntilStopped = (children: ReadonlyArray<Child>, maxMs: number): ReadonlyArray<Child> => {
  const isRunning = ({ pid, token }: Child) => linuxProcessIdentity.read(pid) === token;
  const tick = new Int32Array(new SharedArrayBuffer(4));
  let running = children.filter(isRunning);
  for (let waited = 0; waited < maxMs && running.length > 0; waited += 10) {
    Atomics.wait(tick, 0, 0, 10);
    running = running.filter(isRunning);
  }
  return running;
};

/**
 * Stops the main process's children while it is still alive. On an AppImage the image unmounts
 * as soon as main exits, so children left running then die with SIGBUS. Linux only (/proc).
 * Returns the pids that needed SIGKILL.
 */
export const stopChildProcessesBeforeExit = (
  pid: number,
  sparePid?: number,
): ReadonlyArray<number> => {
  const children = childrenOf(pid).filter((child) => child.pid !== sparePid);
  signal(pid, children, "SIGTERM");
  const survivors = waitUntilStopped(children, TERMINATE_GRACE_MS);
  signal(pid, survivors, "SIGKILL");
  waitUntilStopped(survivors, KILL_WAIT_MS);
  return survivors.map((child) => child.pid);
};

/**
 * Chromium's zygotes exit only after main does, so on an AppImage they outlive the mount even on
 * an orderly quit. Kills them while main still holds the image mounted. Linux only (/proc).
 */
export const stopZygotesBeforeExit = (pid: number): void => {
  const zygotes = childrenOf(pid).filter((child) => isZygote(child.pid));
  signal(pid, zygotes, "SIGKILL");
  waitUntilStopped(zygotes, KILL_WAIT_MS);
};
