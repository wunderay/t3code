import { useAtomMount, useAtomValue } from "@effect/atom-react";
import { useEffect } from "react";

import { agentsBusyAtom, runningThreadKeepAliveAtom } from "../../state/threads";

const AGENTS_REPORT_INTERVAL_MS = 60_000;

export function RunningThreadKeepAlive() {
  useAtomMount(runningThreadKeepAliveAtom);
  const busy = useAtomValue(agentsBusyAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports each minute to the desktop updater whether agents run, so an idle install never restarts under one
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (typeof bridge?.setAgentsBusy !== "function") return;
    const report = () => void bridge.setAgentsBusy(busy).catch(() => {});
    report();
    const timer = setInterval(report, AGENTS_REPORT_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [busy]);
  return null;
}
