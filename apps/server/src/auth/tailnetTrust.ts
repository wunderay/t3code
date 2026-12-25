import type { AuthTailnetPeer } from "@t3tools/contracts/environmentHttp";
import {
  formatHostForUrl,
  isSharedAddressSpaceHost,
  isTailnetHost,
} from "@t3tools/shared/hostClassification";
import {
  isOwnTailnetAddress,
  ownedPeerAt,
  type TailnetOwnedPeer,
  type TailnetOwnership,
} from "@t3tools/tailscale";
import * as Effect from "effect/Effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import { DESKTOP_RENDERER_ORIGINS } from "../httpCors.ts";
import { isTailscalePeerRequest } from "./utils.ts";

function readSocketAddresses(request: HttpServerRequest.HttpServerRequest): {
  readonly local?: string;
  readonly remote?: string;
} {
  const socket = (request.source as { readonly socket?: Record<string, unknown> } | undefined)
    ?.socket;
  const local = socket?.localAddress;
  const remote = socket?.remoteAddress;
  return {
    ...(typeof local === "string" ? { local } : {}),
    ...(typeof remote === "string" ? { remote } : {}),
  };
}

const isTailnetSocketAddress = (address: string): boolean => {
  const plain = address.replace(/^::ffff:/i, "");
  return isSharedAddressSpaceHost(plain) || (plain.includes(":") && isTailnetHost(plain));
};

/**
 * Only the owner's untagged device, connecting straight between tailnet addresses, gets a code:
 * proxies hide the caller and Tailscale vouches for peer addresses only on its own interface.
 * Web pages are refused, since any site the owner opens could otherwise read the code.
 */
export const authorizeTailnetPairing = Effect.fn("TailnetTrust.authorizeTailnetPairing")(function* <
  E,
  R,
>(input: {
  readonly request: HttpServerRequest.HttpServerRequest;
  readonly enabled: boolean;
  readonly readOwnership: Effect.Effect<TailnetOwnership, E, R>;
}): Effect.fn.Return<{ readonly peer: TailnetOwnedPeer } | { readonly refused: string }, E, R> {
  if (!input.enabled) return { refused: "This machine does not trust its tailnet devices." };
  const origin = input.request.headers.origin;
  if (origin !== undefined && !(DESKTOP_RENDERER_ORIGINS as readonly string[]).includes(origin)) {
    return { refused: "Web pages cannot pair without a code." };
  }
  const { local, remote } = readSocketAddresses(input.request);
  // Checked before `tailscale` runs, so callers off the tailnet cannot make it spawn.
  if (
    !isTailscalePeerRequest(input.request) ||
    local === undefined ||
    remote === undefined ||
    !isTailnetSocketAddress(local) ||
    !isTailnetSocketAddress(remote)
  ) {
    return { refused: "Only a direct tailnet connection pairs without a code." };
  }
  const ownership = yield* input.readOwnership;
  const peer = isOwnTailnetAddress(ownership, local)
    ? ownedPeerAt(ownership.peers, remote)
    : undefined;
  return peer === undefined
    ? {
        refused: "Only an untagged device of this machine's Tailscale user pairs without a code.",
      }
    : { peer };
});

/**
 * Where a T3 server may listen on each online device of the owner: this server's own port first,
 * then the default. A client checks each address answers as a T3 environment before using it.
 */
export function tailnetPeerCandidates(
  ownership: TailnetOwnership,
  ports: readonly number[],
): AuthTailnetPeer[] {
  const uniquePorts = [...new Set(ports)];
  return ownership.peers
    .filter((peer) => peer.online)
    .map((peer) => ({
      name: peer.name,
      httpBaseUrls: peer.addresses.flatMap((address) =>
        uniquePorts.map((port) => `http://${formatHostForUrl(address)}:${port}`),
      ),
    }));
}
