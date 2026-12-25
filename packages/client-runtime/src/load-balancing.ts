import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";

/** Wait before reading busy machines again. A server repeats its last reading for 5 seconds. */
export const BUSY_HOST_REREAD_MS = 5_000;

/** Whether a machine is refused for its load, which a later reading can clear. */
export function isHostBusy(resources: HostResourcesSnapshot): boolean {
  return (
    (resources.cpuUtilization !== null && resources.cpuUtilization >= 0.95) ||
    resources.availableMemoryBytes / resources.totalMemoryBytes <= 0.05
  );
}

/** Callers supply only connected machines hosting the project and selected provider. */
export function chooseLoadBalancedEnvironment(
  candidates: ReadonlyArray<{
    environmentId: string;
    resources: HostResourcesSnapshot | null;
    /** Client receipt time avoids comparing clocks on different machines. */
    receivedAt?: number;
    weight: number;
    /** The environment descriptor's `alwaysOn`. */
    alwaysOn?: boolean | undefined;
  }>,
  now: number,
): string | null {
  let selected: string | null = null;
  let bestScore = 0;
  // A machine that is often offline can leave in the middle of the work it is given.
  let selectedStays = false;
  for (const { environmentId, resources, receivedAt, weight, alwaysOn } of candidates) {
    const sampledAt = receivedAt ?? resources?.sampledAt ?? 0;
    if (
      !resources ||
      !Number.isFinite(weight) ||
      weight <= 0 ||
      now - sampledAt > 15_000 ||
      sampledAt > now + 5_000 ||
      resources.cpuUtilization === null ||
      resources.totalMemoryBytes <= 0 ||
      resources.cpuCount <= 0 ||
      isHostBusy(resources)
    ) {
      continue;
    }
    const memoryAvailable = resources.availableMemoryBytes / resources.totalMemoryBytes;
    const score = weight * resources.cpuCount * (1 - resources.cpuUtilization) * memoryAvailable;
    const stays = alwaysOn !== false;
    if (stays === selectedStays ? score > bestScore : stays) {
      selected = environmentId;
      bestScore = score;
      selectedStays = stays;
    }
  }
  return selected;
}
