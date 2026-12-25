import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { resolveDiscoveredServerUrl } from "~/browser/browserTargetResolver";
import { useDiscoveredPortsState } from "~/portDiscoveryState";
import { mergeServers, type PreviewableServer } from "@t3tools/shared/preview";

export { mergeServers, type PreviewableServer };

interface UseDiscoveredLocalServersInput {
  environmentId: EnvironmentId;
  configuredUrls?: ReadonlyArray<string> | undefined;
}

export function useDiscoveredLocalServers(
  input: UseDiscoveredLocalServersInput,
): ReadonlyArray<PreviewableServer> {
  const scannerState = useDiscoveredPortsState(input.environmentId, input.configuredUrls);

  return mergeServers({
    scanner: scannerState.servers.map((server) => ({
      ...server,
      url: resolveDiscoveredServerUrl(input.environmentId, server.url),
      requestedUrl: server.url,
    })),
    configuredUrls: input.configuredUrls ?? [],
    configuredUrlProbing: scannerState.configuredUrlProbing,
  });
}
