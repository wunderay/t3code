import {
  HostPressureDismissals,
  hideHostPressure,
  shownHostPressureKinds,
} from "@t3tools/client-runtime/host-pressure-dismissals";
import {
  dismissMcpFailures,
  McpFailureDismissals,
} from "@t3tools/client-runtime/mcp-failure-dismissals";

import { writeLocalStorageValue } from "../../hooks/useLocalStorage";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  MCP_FAILURE_DISMISSALS_KEY,
  shownMcpFailuresByEnvironmentAtom,
} from "../../state/mcpFailureDismissals";
import { environmentHostPressureAtom, environmentPresentations } from "../../state/presentation";
import { HOST_PRESSURE_DISMISSALS_KEY } from "./SidebarHostPressureWarning";

/**
 * Hides every notice that something needs attention, on this device, until the problem comes back
 * or another one appears. Nothing an agent waits for is a notice: approvals and questions stay.
 */
export function dismissAllAttention() {
  const failures = appAtomRegistry.get(shownMcpFailuresByEnvironmentAtom);
  writeLocalStorageValue(
    MCP_FAILURE_DISMISSALS_KEY,
    (current: McpFailureDismissals) => dismissMcpFailures(current, failures),
    [],
    McpFailureDismissals,
  );
  const now = Date.now();
  const presentations = appAtomRegistry.get(environmentPresentations.presentationsAtom);
  const pressures = [...appAtomRegistry.get(environmentHostPressureAtom)].filter(
    ([environmentId]) => presentations.get(environmentId)?.connection.phase === "connected",
  );
  writeLocalStorageValue(
    HOST_PRESSURE_DISMISSALS_KEY,
    (current: HostPressureDismissals) =>
      hideHostPressure(
        current,
        pressures.map(([environmentId, pressure]) => ({
          environmentId,
          pressure,
          kinds: shownHostPressureKinds(current, { environmentId, pressure }, now),
        })),
        "untilClear",
        now,
      ),
    [],
    HostPressureDismissals,
  );
}
