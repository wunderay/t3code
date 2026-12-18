import { RegistryContext } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { useContext, useEffect } from "react";

import { connectTailnetPeers } from "../connection/onboarding";
import { useEnvironments } from "../state/environments";

const RECHECK_INTERVAL_MS = 5 * 60_000;

/**
 * Adds the T3 servers on the owner's other tailnet devices, as connected hosts list them, while
 * at least one connected host can list them. Servers that do not trust their tailnet are skipped.
 */
export function TailnetAutoConnectCoordinator() {
  const registry = useContext(RegistryContext);
  const { environments } = useEnvironments();
  const listingHosts = environments
    .filter(
      (environment) =>
        environment.connection.phase === "connected" &&
        environment.serverConfig?.environment.capabilities.tailnetPairing === true,
    )
    .map((environment) => environment.environmentId)
    .toSorted()
    .join(" ");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer that asks the hosts again while mounted
  useEffect(() => {
    if (listingHosts === "") return;
    const connect = () =>
      void runAtomCommand(registry, connectTailnetPeers, undefined, {
        label: "Connect tailnet devices",
        reportFailure: false,
        reportDefect: false,
      });
    connect();
    const timer = setInterval(connect, RECHECK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [registry, listingHosts]);

  return null;
}
