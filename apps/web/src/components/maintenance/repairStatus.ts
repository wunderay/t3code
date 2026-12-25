import { useSyncExternalStore } from "react";
import type { DesktopBridge } from "@t3tools/contracts/ipc";

export type RepairStatus = Awaited<ReturnType<NonNullable<DesktopBridge["repairAgent"]>>>;
export type RepairAction = Exclude<
  Parameters<NonNullable<DesktopBridge["repairAgent"]>>[0],
  "status"
>;

let current: RepairStatus | null | undefined;
const listeners = new Set<() => void>();
const notify = () => {
  for (const refresh of listeners) refresh();
};
let off: (() => void) | undefined;
let revision = 0;
const load = () => {
  const id = ++revision;
  void window.desktopBridge
    ?.repairAgent?.("status")
    .catch(() => null)
    .then((value) => {
      if (id !== revision || value === undefined) return;
      current = value;
      notify();
    });
};
// One subscription to the desktop for every view: the settings page and the pop-up panel share it.
function subscribe(refresh: () => void) {
  listeners.add(refresh);
  if (listeners.size === 1) {
    off = window.desktopBridge?.onRepairActivity?.(load);
    load();
  }
  return () => {
    listeners.delete(refresh);
    if (listeners.size === 0) {
      off?.();
      off = undefined;
    }
  };
}

/** `undefined` while loading, `null` when the desktop has no maintenance host. */
export const useRepairStatus = () => useSyncExternalStore(subscribe, () => current);

export async function runRepairAction(
  action: RepairAction,
  value?: Parameters<NonNullable<DesktopBridge["repairAgent"]>>[1],
) {
  const invoke = window.desktopBridge?.repairAgent;
  if (!invoke) return;
  current = await invoke(action, value);
  notify();
}
