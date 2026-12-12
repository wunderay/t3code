import type { EnvironmentCloudLinkStateResult } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { cloudLinkStatus } from "./cloudLinkStatus";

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
