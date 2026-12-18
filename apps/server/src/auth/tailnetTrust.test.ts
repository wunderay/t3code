import { describe, expect, it } from "@effect/vitest";

import * as Effect from "effect/Effect";

import { authorizeTailnetPairing, tailnetPeerCandidates } from "./tailnetTrust.ts";

const laptop = {
  id: "nLaptop",
  name: "laptop",
  addresses: ["100.64.0.2", "fd7a:115c:a1e0::2"],
  online: true,
};
const ownership = {
  selfAddresses: ["100.64.0.1", "fd7a:115c:a1e0::1"],
  peers: [laptop, { id: "nTablet", name: "tablet", addresses: ["100.64.0.5"], online: false }],
};

const request = (
  socket: { localAddress: string; remoteAddress: string },
  headers: Record<string, string> = {},
) => ({ headers, source: { socket } }) as never;

const decide = Effect.fn("test.decide")(function* (input: {
  readonly socket: { localAddress: string; remoteAddress: string };
  readonly headers?: Record<string, string>;
  readonly enabled?: boolean;
}) {
  let statusReads = 0;
  const decision = yield* authorizeTailnetPairing({
    request: request(input.socket, input.headers),
    enabled: input.enabled ?? true,
    readOwnership: Effect.sync(() => {
      statusReads += 1;
      return ownership;
    }),
  });
  return { decision, statusReads };
});

const direct = { localAddress: "100.64.0.1", remoteAddress: "100.64.0.2" };

describe("authorizeTailnetPairing", () => {
  it.effect.each([
    { case: "over IPv4", socket: direct },
    {
      case: "over IPv4-mapped IPv6",
      socket: { localAddress: "::ffff:100.64.0.1", remoteAddress: "::ffff:100.64.0.2" },
    },
    {
      case: "over IPv6",
      socket: { localAddress: "fd7a:115c:a1e0::1", remoteAddress: "fd7a:115c:a1e0::2" },
    },
    { case: "from the desktop app", socket: direct, headers: { origin: "t3code://app" } },
  ])("trusts the owner's device calling straight $case", ({ socket, headers }) =>
    Effect.gen(function* () {
      const { decision } = yield* decide({ socket, ...(headers ? { headers } : {}) });
      expect(decision).toEqual({ peer: laptop });
    }),
  );

  it.effect.each([
    { case: "while the setting is off", socket: direct, enabled: false },
    {
      case: "a web page, which any site could be",
      socket: direct,
      headers: { origin: "https://evil.example" },
    },
    {
      case: "a LAN caller",
      socket: { localAddress: "192.168.1.4", remoteAddress: "192.168.1.9" },
    },
    {
      case: "a tailnet address arriving on the LAN interface",
      socket: { localAddress: "192.168.1.4", remoteAddress: "100.64.0.2" },
    },
    {
      case: "Tailscale Serve, which hides the caller",
      socket: { localAddress: "127.0.0.1", remoteAddress: "127.0.0.1" },
      headers: { "x-forwarded-for": "100.64.0.2" },
    },
    {
      case: "a forwarded request from an owned address",
      socket: direct,
      headers: { "x-forwarded-for": "203.0.113.7" },
    },
  ])("refuses $case without running tailscale", ({ socket, headers, enabled }) =>
    Effect.gen(function* () {
      const { decision, statusReads } = yield* decide({
        socket,
        ...(headers ? { headers } : {}),
        ...(enabled === undefined ? {} : { enabled }),
      });
      expect(decision).toHaveProperty("refused");
      expect(statusReads).toBe(0);
    }),
  );

  it.effect.each([
    {
      case: "another user's or a tagged device",
      socket: { localAddress: "100.64.0.1", remoteAddress: "100.64.0.9" },
    },
    {
      case: "a tailnet address that is not this machine's",
      socket: { localAddress: "100.64.0.7", remoteAddress: "100.64.0.2" },
    },
  ])("refuses $case", ({ socket }) =>
    Effect.gen(function* () {
      const { decision, statusReads } = yield* decide({ socket });
      expect(decision).toHaveProperty("refused");
      expect(statusReads).toBe(1);
    }),
  );
});

describe("tailnetPeerCandidates", () => {
  it("lists online owned devices at this server's port, then the default", () => {
    expect(tailnetPeerCandidates(ownership, [4000, 3773, 4000])).toEqual([
      {
        name: "laptop",
        httpBaseUrls: [
          "http://100.64.0.2:4000",
          "http://100.64.0.2:3773",
          "http://[fd7a:115c:a1e0::2]:4000",
          "http://[fd7a:115c:a1e0::2]:3773",
        ],
      },
    ]);
  });
});
