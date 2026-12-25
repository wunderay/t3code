import type { EnvironmentCloudLinkStateResult } from "@t3tools/contracts/environmentHttp";
import type { RelayManagedEndpointProviderKind } from "@t3tools/contracts/relay";

// The server persists tunnel configuration before starting the connector. A failed start
// can leave the previous check in the link state.
export function canRetryTunnel(state: EnvironmentCloudLinkStateResult, activationFailed: boolean) {
  return (
    activationFailed ||
    (state.reachability?.status === "unreachable" &&
      state.reachability.cause === "connector_not_running")
  );
}

export type CloudLinkStatus = "unlinked" | "revoked" | "tunnel" | "publishing";

/**
 * As web's `isManagedTunnelActive`: servers that predate `managedTunnelActive` only link with a
 * tunnel, and a tunnel counts only while T3 Connect also lists it as one.
 */
export function cloudLinkStatus(
  state: EnvironmentCloudLinkStateResult,
  relayProviderKind: RelayManagedEndpointProviderKind | undefined,
): CloudLinkStatus {
  if (state.linkRevoked === true) return "revoked";
  if (!state.linked) return "unlinked";
  const tunnel =
    (state.managedTunnelActive ?? state.linked) &&
    (relayProviderKind === undefined || relayProviderKind === "cloudflare_tunnel");
  return tunnel ? "tunnel" : "publishing";
}
