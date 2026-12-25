import {
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
  type AuthClientSession,
  type AuthPairingLink,
} from "@t3tools/contracts/auth";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  clientSessionDetail,
  clientSessionLabel,
  openPairingLinks,
  pairingLinkScopes,
  pairingLinkUrl,
  revokeChoices,
  revokingOthersReachesConnectDevices,
  sortClientSessions,
  waitingConnectDevices,
} from "./environment-access";

const link = (id: string, createdAtMs: number, extra: Partial<AuthPairingLink> = {}) =>
  ({
    id,
    scopes: [],
    subject: "pairing",
    createdAt: DateTime.makeUnsafe(createdAtMs),
    expiresAt: DateTime.makeUnsafe(createdAtMs + 600_000),
    ...extra,
  }) as unknown as AuthPairingLink;

const session = (sessionId: string, extra: Partial<AuthClientSession> = {}) =>
  ({
    sessionId,
    subject: "browser",
    scopes: [],
    method: "browser-session-cookie",
    client: { deviceType: "desktop" },
    issuedAt: DateTime.makeUnsafe(0),
    expiresAt: DateTime.makeUnsafe(10_000_000),
    lastConnectedAt: null,
    connected: false,
    current: false,
    ...extra,
  }) as unknown as AuthClientSession;

describe("openPairingLinks", () => {
  it("keeps unexpired links that are not T3 Connect requests, newest first", () => {
    const links = [
      link("old", 1_000),
      link("expired", -700_000),
      link("request", 3_000, { connectDeviceRequest: { verificationCode: "ABCD-EFGH" } }),
      link("new", 2_000),
    ];
    expect(openPairingLinks(links, 5_000).map(({ id }) => id)).toEqual(["new", "old"]);
  });
});

describe("waitingConnectDevices", () => {
  it("keeps unexpired T3 Connect requests, oldest first", () => {
    const request = { connectDeviceRequest: { verificationCode: "ABCD-EFGH" } };
    const links = [
      link("new", 2_000, request),
      link("expired", -700_000, request),
      link("plain", 1_500),
      link("old", 1_000, request),
    ];
    expect(waitingConnectDevices(links, 5_000).map(({ id }) => id)).toEqual(["old", "new"]);
  });
});

describe("sortClientSessions", () => {
  it("puts this device first, then connected clients, then the most recently seen", () => {
    const sessions = [
      session("seen-early", { lastConnectedAt: DateTime.makeUnsafe(1_000) }),
      session("connected", { connected: true }),
      session("seen-late", { lastConnectedAt: DateTime.makeUnsafe(5_000) }),
      session("current", { current: true, connected: true }),
    ];
    expect(sortClientSessions(sessions).map(({ sessionId }) => sessionId)).toEqual([
      "current",
      "connected",
      "seen-late",
      "seen-early",
    ]);
  });
});

describe("client session text", () => {
  it("names a client by its label, else its OS and browser, without repeating them", () => {
    const labelled = session("a", {
      client: { deviceType: "mobile", label: "iPad", os: "iOS", ipAddress: "10.0.0.2" },
    });
    const unlabelled = session("b", {
      client: { deviceType: "desktop", os: "macOS", browser: "Safari", ipAddress: "10.0.0.3" },
    });
    expect([clientSessionLabel(labelled), clientSessionDetail(labelled)]).toEqual([
      "iPad",
      "iOS · 10.0.0.2",
    ]);
    expect([clientSessionLabel(unlabelled), clientSessionDetail(unlabelled)]).toEqual([
      "macOS · Safari",
      "10.0.0.3",
    ]);
    expect(clientSessionLabel(session("c"))).toBe("browser");
  });
});

describe("pairingLinkUrl", () => {
  it("points the pair page at the address this phone uses, with the code in the fragment", () => {
    expect(
      pairingLinkUrl({
        httpBaseUrl: "http://100.64.0.2:3773/?x=1",
        relayManaged: false,
        credential: "CODE123",
      }),
    ).toBe("http://100.64.0.2:3773/pair#token=CODE123");
  });

  it("gives no link for a T3 Connect, loopback or unknown address", () => {
    expect(
      pairingLinkUrl({
        httpBaseUrl: "https://relay.example/e/1",
        relayManaged: true,
        credential: "C",
      }),
    ).toBeNull();
    for (const httpBaseUrl of [
      "http://localhost:3773",
      "http://127.0.0.1:3773",
      "http://[::1]:3773",
    ]) {
      expect(pairingLinkUrl({ httpBaseUrl, relayManaged: false, credential: "C" })).toBeNull();
    }
    expect(pairingLinkUrl({ httpBaseUrl: null, relayManaged: false, credential: "C" })).toBeNull();
  });
});

describe("pairingLinkScopes", () => {
  it("grants only scopes this session holds, and read only grants no write or operate scope", () => {
    const held = new Set<string>([
      AuthOrchestrationReadScope,
      AuthTerminalReadScope,
      AuthTerminalOperateScope,
      AuthAccessWriteScope,
    ]);
    const holds = (scope: string) => held.has(scope);
    expect(pairingLinkScopes("standard", holds)).toEqual([
      AuthOrchestrationReadScope,
      AuthTerminalReadScope,
      AuthTerminalOperateScope,
      AuthAccessWriteScope,
    ]);
    expect(pairingLinkScopes("read-only", holds)).toEqual([
      AuthOrchestrationReadScope,
      AuthTerminalReadScope,
    ]);
  });
});

describe("revokingOthersReachesConnectDevices", () => {
  it("is true for another T3 Connect session or a trusted device key, not this device's", () => {
    const own = session("own", { current: true, subject: "cloud-connect" });
    expect(revokingOthersReachesConnectDevices({ pairingLinks: [], clientSessions: [own] })).toBe(
      false,
    );
    expect(
      revokingOthersReachesConnectDevices({
        pairingLinks: [],
        clientSessions: [own, session("other", { subject: "cloud-connect" })],
      }),
    ).toBe(true);
    expect(
      revokingOthersReachesConnectDevices({
        pairingLinks: [],
        clientSessions: [],
        connectDevices: [
          {
            proofKeyThumbprint: "t",
            verificationCode: "ABCD-EFGH",
            approvedAt: DateTime.makeUnsafe(0),
          },
        ],
      }),
    ).toBe(true);
  });
});

describe("revokeChoices", () => {
  it("offers turning on approval first only when a T3 Connect device could sign straight back in", () => {
    expect(revokeChoices(true, true)).toEqual(["revoke", "require-approval-and-revoke"]);
    expect(revokeChoices(true, false)).toEqual(["revoke"]);
    expect(revokeChoices(false, true)).toEqual(["revoke"]);
  });
});
