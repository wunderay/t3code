import type { EnvironmentCloudLinkStateResult } from "@t3tools/contracts/environmentHttp";
import { describe, expect, it } from "vite-plus/test";

import { cloudLinkStatus, canRetryTunnel } from "./cloudLinkStatus";

const state = (
  extra: Partial<EnvironmentCloudLinkStateResult>,
): EnvironmentCloudLinkStateResult => ({
  linked: true,
  cloudUserId: "user",
  relayUrl: "https://relay.example",
  relayIssuer: "https://relay.example",
  publishAgentActivity: true,
  ...extra,
});

describe("cloudLinkStatus", () => {
  it("allows retry after the server stores a tunnel but fails to activate it", () => {
    const configured = state({ managedTunnelActive: true });
    const reachable = state({
      managedTunnelActive: true,
      reachability: {
        status: "reachable",
        checkedAt: "2026-10-10T00:00:00Z",
        protocol: null,
        readyConnections: 2,
      },
    });
    expect(canRetryTunnel(configured, false)).toBe(false);
    expect(canRetryTunnel(configured, true)).toBe(true);
    expect(
      canRetryTunnel(
        state({
          reachability: {
            status: "unreachable",
            checkedAt: "2026-10-10T00:00:00Z",
            cause: "connector_not_ready",
            reason: "Starting",
            hint: null,
            fix: "Wait",
          },
        }),
        false,
      ),
    ).toBe(false);
    expect(
      canRetryTunnel(
        state({
          managedTunnelActive: true,
          reachability: {
            status: "unreachable",
            checkedAt: "2026-10-10T00:00:00Z",
            cause: "connector_not_running",
            reason: "Offline",
            hint: null,
            fix: "Restart",
          },
        }),
        false,
      ),
    ).toBe(true);
    expect(canRetryTunnel(reachable, false)).toBe(false);
    expect(canRetryTunnel(reachable, true)).toBe(true);
  });

  it("tells a tunnel from a publish-only link, and a revoked or missing link from both", () => {
    expect(cloudLinkStatus(state({ managedTunnelActive: true }), undefined)).toBe("tunnel");
    expect(cloudLinkStatus(state({ managedTunnelActive: false }), undefined)).toBe("publishing");
    expect(cloudLinkStatus(state({}), undefined)).toBe("tunnel");
    expect(cloudLinkStatus(state({ managedTunnelActive: true }), "cloudflare_tunnel")).toBe(
      "tunnel",
    );
    expect(cloudLinkStatus(state({ managedTunnelActive: true }), "manual")).toBe("publishing");
    expect(cloudLinkStatus(state({ linked: false }), undefined)).toBe("unlinked");
    expect(
      cloudLinkStatus(state({ linkRevoked: true, managedTunnelActive: true }), undefined),
    ).toBe("revoked");
  });
});
