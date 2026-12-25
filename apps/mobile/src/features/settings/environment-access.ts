import {
  AuthDiagnosticsReadScope,
  AuthFilesystemReadScope,
  AuthOrchestrationReadScope,
  AuthStandardClientScopes,
  AuthTerminalReadScope,
  type AuthAccessSnapshot,
  type AuthClientMetadata,
  type AuthClientSession,
  type AuthConnectDeviceRequest,
  type AuthGrantScope,
  type AuthPairingLink,
} from "@t3tools/contracts/auth";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import { setPairingTokenOnUrl } from "@t3tools/shared/remote";

/** The subject the server gives sessions of devices signed in through T3 Connect. */
export const CLOUD_CONNECT_SESSION_SUBJECT = "cloud-connect";

/** Links another device can still use, newest first; T3 Connect requests have their own prompt. */
export function openPairingLinks(
  links: ReadonlyArray<AuthPairingLink>,
  nowMs: number,
): ReadonlyArray<AuthPairingLink> {
  return links
    .filter(
      (link) => link.connectDeviceRequest === undefined && link.expiresAt.epochMilliseconds > nowMs,
    )
    .sort((left, right) => right.createdAt.epochMilliseconds - left.createdAt.epochMilliseconds);
}

/** T3 Connect devices still waiting for approval, oldest first, as the approval prompts show them. */
export function waitingConnectDevices(
  links: ReadonlyArray<AuthPairingLink>,
  nowMs: number,
): ReadonlyArray<AuthPairingLink & { readonly connectDeviceRequest: AuthConnectDeviceRequest }> {
  return links
    .flatMap((link) =>
      link.connectDeviceRequest !== undefined && link.expiresAt.epochMilliseconds > nowMs
        ? [{ ...link, connectDeviceRequest: link.connectDeviceRequest }]
        : [],
    )
    .sort((left, right) => left.createdAt.epochMilliseconds - right.createdAt.epochMilliseconds);
}

/** This device first, then connected clients, then the most recently seen. */
export function sortClientSessions(
  sessions: ReadonlyArray<AuthClientSession>,
): ReadonlyArray<AuthClientSession> {
  const rank = (session: AuthClientSession) => (session.current ? 0 : session.connected ? 1 : 2);
  const seen = (session: AuthClientSession) =>
    session.lastConnectedAt?.epochMilliseconds ?? session.issuedAt.epochMilliseconds;
  return [...sessions].sort((left, right) => rank(left) - rank(right) || seen(right) - seen(left));
}

export function deviceLabel({
  client: device,
}: {
  readonly client?: AuthClientMetadata | undefined;
}): string | undefined {
  if (device === undefined) return undefined;
  return device.label ?? ([device.os, device.browser].filter(Boolean).join(" · ") || undefined);
}

export function clientSessionLabel(session: AuthClientSession): string {
  return deviceLabel(session) ?? session.subject;
}

export function clientSessionDetail({ client: device }: AuthClientSession): string | undefined {
  const { label, os, browser, ipAddress } = device;
  // Without a label of its own, the label already names the OS and browser.
  const shown = (label === undefined ? [ipAddress] : [os, browser, ipAddress]).filter(
    (value): value is string => value !== undefined,
  );
  return shown.length > 0 ? shown.join(" · ") : undefined;
}

/**
 * The link a new device opens to pair over the address this phone reaches the environment at.
 * A T3 Connect address only answers devices signed in to the account, and a loopback address
 * would have the other device dial itself, so neither gets one.
 */
export function pairingLinkUrl(input: {
  readonly httpBaseUrl: string | null;
  readonly relayManaged: boolean;
  readonly credential: string;
}): string | null {
  if (input.httpBaseUrl === null || input.relayManaged) return null;
  try {
    const url = new URL(input.httpBaseUrl);
    if (isLocalLoopbackHost(url.hostname)) return null;
    url.pathname = "/pair";
    url.search = "";
    return setPairingTokenOnUrl(url, input.credential).toString();
  } catch {
    return null;
  }
}

export type PairingLinkPreset = "standard" | "read-only";

const READ_ONLY_PAIRING_SCOPES = [
  AuthOrchestrationReadScope,
  AuthFilesystemReadScope,
  AuthDiagnosticsReadScope,
  AuthTerminalReadScope,
] as const;

/** A preset's scopes, cut to those this session holds: a link cannot grant more than that. */
export function pairingLinkScopes(
  preset: PairingLinkPreset,
  holds: (scope: AuthGrantScope) => boolean,
): ReadonlyArray<AuthGrantScope> {
  const scopes: ReadonlyArray<AuthGrantScope> =
    preset === "standard" ? AuthStandardClientScopes : READ_ONLY_PAIRING_SCOPES;
  return scopes.filter(holds);
}

/** Whether revoking every other client also signs out devices that came in through T3 Connect. */
export function revokingOthersReachesConnectDevices(snapshot: AuthAccessSnapshot): boolean {
  return (
    (snapshot.connectDevices?.length ?? 0) > 0 ||
    snapshot.clientSessions.some(
      (session) => !session.current && session.subject === CLOUD_CONNECT_SESSION_SUBJECT,
    )
  );
}

export type RevokeChoice = "revoke" | "require-approval-and-revoke";

/** A revoked T3 Connect device signs straight back in while approval is off, so offer turning it on. */
export function revokeChoices(
  reachesConnectDevices: boolean,
  approvalOff: boolean,
): ReadonlyArray<RevokeChoice> {
  return reachesConnectDevices && approvalOff
    ? ["revoke", "require-approval-and-revoke"]
    : ["revoke"];
}
