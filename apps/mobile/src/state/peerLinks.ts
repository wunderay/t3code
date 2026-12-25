import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  linkableMachines,
  linkedEnvironmentName,
  linkedEnvironmentNames,
  offersLinkedEnvironments,
} from "@t3tools/client-runtime/link-request";
import {
  createPeerLinkEnvironmentAtoms,
  linkThroughRoutes,
} from "@t3tools/client-runtime/state/peerLinks";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { useContext, useEffect, useEffectEvent, useMemo } from "react";

import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironments } from "./environments";
import {
  connectedEnvironmentIdsAtom,
  environmentIdentitiesAtom,
  environmentPresentations,
} from "./presentation";
import { relayEnvironmentDiscovery } from "./relay";
import { useEnvironmentQuery, formatEnvironmentQueryError } from "./query";
import { useAtomCommand } from "./use-atom-command";
import { clientFleetGraph } from "@t3tools/client-runtime/fleet-graph";
import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  type AuthMcpClientAccess,
} from "@t3tools/contracts/auth";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import type { MessageResolver } from "../i18n/messages";
import { useNowMinuteMs } from "../lib/clock";
import { environmentSession, useEnvironmentsWithScope } from "./session";

export const peerLinkEnvironment = createPeerLinkEnvironmentAtoms(connectionAtomRuntime);

const throughHosts = Atom.family((key: string) => {
  const [sourceEnvironmentId, access, now, ids] = JSON.parse(key) as [
    EnvironmentId,
    AuthMcpClientAccess,
    number,
    EnvironmentId[],
  ];
  return Atom.make((get) => {
    const hosts = ids.map((environmentId) => {
      const list = get(peerLinkEnvironment.list({ environmentId, input: {} }));
      return {
        environmentId,
        links:
          list._tag === "Success"
            ? list.value.links.filter((link) =>
                get(
                  peerLinkEnvironment.pairLink.permissionAtom(environmentId, {
                    environmentId: link.environmentId,
                    access,
                  }),
                ),
              )
            : [],
      };
    });
    return linkThroughRoutes({ sourceEnvironmentId, hosts, now: DateTime.makeUnsafe(now) });
  });
});

export function useLinkThroughRoutes(sourceId: EnvironmentId, access: AuthMcpClientAccess) {
  const { environments } = useEnvironments();
  const writable = useEnvironmentsWithScope(environments, AuthAccessWriteScope);
  const ids = environments
    .filter(
      (env) =>
        env.environmentId !== sourceId &&
        env.connection.phase === "connected" &&
        writable.has(env.environmentId) &&
        offersLinkedEnvironments(env.serverConfig),
    )
    .map((env) => env.environmentId);
  const now = useNowMinuteMs();
  return useAtomValue(throughHosts(JSON.stringify([sourceId, access, now, ids])));
}

const offersLinkedEnvironmentsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    offersLinkedEnvironments(
      get(environmentPresentations.presentationAtom(environmentId))?.serverConfig,
    ),
  ).pipe(Atom.withLabel(`mobile-peer-links:offered:${environmentId}`)),
);

const OFFERS_NO_LINKS_ATOM = Atom.make(false).pipe(
  Atom.withLabel("mobile-peer-links:offered:none"),
);
type EnvironmentIdentities = ReadonlyArray<{
  readonly environmentId: EnvironmentId;
  readonly label: string;
}>;
const EMPTY_IDENTITIES_ATOM = Atom.make<EnvironmentIdentities>([]).pipe(
  Atom.withLabel("mobile-peer-links:identities:empty"),
);
const EMPTY_CONNECTED_IDS_ATOM = Atom.make<ReadonlyArray<EnvironmentId>>([]).pipe(
  Atom.withLabel("mobile-peer-links:connected:empty"),
);
const EMPTY_LINKED_ENVIRONMENTS: ReadonlyMap<EnvironmentId, string> = new Map();

/**
 * The machines `environmentId` links to, by name, while it offers links, and none otherwise.
 * Its agents can read threads there, and so can a client allowed to read threads on it.
 * A `wanted` machine this app is not connected to and the names lack makes them reread.
 * Given `wanted`, only those machines carry this app's own names; the rest keep the link's.
 */
export function useLinkedEnvironments(
  environmentId: EnvironmentId | null,
  wanted: ReadonlyArray<EnvironmentId> = [],
): ReadonlyMap<EnvironmentId, string> {
  const offered = useAtomValue(
    environmentId === null ? OFFERS_NO_LINKS_ATOM : offersLinkedEnvironmentsAtom(environmentId),
  );
  const queried = offered ? environmentId : null;
  const links = useEnvironmentQuery(
    queried === null ? null : peerLinkEnvironment.names({ environmentId: queried, input: {} }),
  );
  const wantedOthers =
    queried === null ? [] : [...new Set(wanted)].filter((id) => id !== queried).sort();
  // Select only the disconnected subset of `wanted` as a primitive so unrelated host churn does not re-render callers.
  const missingKey = useAtomValue(
    wantedOthers.length > 0 ? connectedEnvironmentIdsAtom : EMPTY_CONNECTED_IDS_ATOM,
    (connectedIds) =>
      wantedOthers.length === 0
        ? ""
        : wantedOthers.filter((id) => !connectedIds.includes(id)).join("\0"),
  );
  const refreshKey = queried === null || missingKey === "" ? "" : `${queried}\0${missingKey}`;
  const registry = useContext(RegistryContext);
  const refreshLacking = useEffectEvent(() => {
    if (queried === null || wantedOthers.length === 0) return;
    const connectedIds = registry.get(connectedEnvironmentIdsAtom);
    const missing = wantedOthers.filter((id) => !connectedIds.includes(id));
    if (missing.length > 0) peerLinkEnvironment.refreshNamesLacking(registry, queried, missing);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- links made outside this app are not pushed, so meeting an unknown machine asks the server again
  useEffect(() => {
    if (refreshKey !== "") refreshLacking();
  }, [refreshKey]);
  const linkRows = offered ? links.data?.links : undefined;
  // Select only the named machines' local names, as a primitive, so other catalog changes do not re-render callers.
  const localNames = useAtomValue(
    linkRows && linkRows.length > 0 ? environmentIdentitiesAtom : EMPTY_IDENTITIES_ATOM,
    (identities) =>
      JSON.stringify(
        identities.filter(
          (identity) =>
            (wanted.length === 0 || wanted.includes(identity.environmentId)) &&
            linkRows?.some((link) => link.environmentId === identity.environmentId),
        ),
      ),
  );
  return useMemo(
    () =>
      linkRows && linkRows.length > 0
        ? linkedEnvironmentNames({
            links: linkRows,
            environments: JSON.parse(localNames) as EnvironmentIdentities,
          })
        : EMPTY_LINKED_ENVIRONMENTS,
    [linkRows, localNames],
  );
}

/**
 * Reads, when called, the name `environmentId` links `target` by, or `undefined`. Keeps the
 * names loaded without re-rendering on any machine's local name, for press handlers.
 */
export function useLinkedEnvironmentNameReader(environmentId: EnvironmentId | null) {
  const offered = useAtomValue(
    environmentId === null ? OFFERS_NO_LINKS_ATOM : offersLinkedEnvironmentsAtom(environmentId),
  );
  const links = useEnvironmentQuery(
    offered && environmentId !== null
      ? peerLinkEnvironment.names({ environmentId, input: {} })
      : null,
  );
  const registry = useContext(RegistryContext);
  const linkRows = offered ? links.data?.links : undefined;
  return (target: EnvironmentId): string | undefined =>
    linkRows === undefined
      ? undefined
      : linkedEnvironmentName({
          links: linkRows,
          environmentId: target,
          localLabel:
            registry
              .get(environmentIdentitiesAtom)
              .find((identity) => identity.environmentId === target)?.label ?? null,
        });
}

/**
 * The user's other machines, for picking one to link `environmentId` to,
 * including those only on their T3 Connect account. Reads that environment's
 * links only while `enabled`, since listing them asks every linked machine
 * whether it answers.
 */
export function useLinkableMachines(environmentId: EnvironmentId, enabled: boolean) {
  const { environments } = useEnvironments();
  const discovery = useAtomValue(relayEnvironmentDiscovery.stateValueAtom);
  const refreshDiscovery = useAtomCommand(relayEnvironmentDiscovery.refresh, {
    reportFailure: false,
  });
  // Connect hosts are listed only once something asked for them, so ask on open.
  const discoverIfUnasked = useEffectEvent(() => {
    if (discovery.environments.size === 0 && !discovery.refreshing) void refreshDiscovery();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discovery follows the picker's visibility, which a card's mount or a dialog's open sets
  useEffect(() => {
    if (enabled) discoverIfUnasked();
  }, [enabled]);
  const links = useEnvironmentQuery(
    enabled ? peerLinkEnvironment.list({ environmentId, input: {} }) : null,
  );
  return linkableMachines({
    environments,
    threadEnvironmentId: environmentId,
    links: links.data?.links ?? [],
    connect: discovery.environments,
  });
}

/** The link lists of `hosts` and the route carrying each of `environments`' connections. */
const environmentsMapSources = Atom.family((key: string) => {
  const [hosts, environments] = JSON.parse(key) as [EnvironmentId[], EnvironmentId[]];
  return Atom.make((get) => ({
    lists: new Map(
      hosts.map(
        (environmentId) =>
          [environmentId, get(peerLinkEnvironment.list({ environmentId, input: {} }))] as const,
      ),
    ),
    activeTargets: environments.map(
      (environmentId) =>
        Option.getOrNull(get(environmentSession.preparedConnectionValueAtom(environmentId)))
          ?.target ?? null,
    ),
  })).pipe(Atom.withLabel(`mobile-environments-map:${key}`));
});

/**
 * Web's environments map for this device: its saved machines, the routes reaching them, the
 * links each holds and its T3 Connect machines. `hosts` are the machines whose links it reads.
 */
export function useEnvironmentsMap(clientLabel: string, resolve: MessageResolver) {
  const { environments } = useEnvironments();
  const connected = environments.filter(
    (environment) =>
      environment.connection.phase === "connected" &&
      offersLinkedEnvironments(environment.serverConfig),
  );
  const readable = useEnvironmentsWithScope(connected, AuthAccessReadScope);
  const hosts = connected
    .filter((environment) => readable.has(environment.environmentId))
    .map((environment) => environment.environmentId);
  const sources = useAtomValue(
    environmentsMapSources(
      JSON.stringify([hosts, environments.map((environment) => environment.environmentId)]),
    ),
  );
  const writable = useEnvironmentsWithScope(environments, AuthAccessWriteScope);
  const discovery = useAtomValue(relayEnvironmentDiscovery.stateValueAtom);
  const now = useNowMinuteMs();
  const graph = clientFleetGraph({
    clientLabel,
    environments,
    activeTargets: sources.activeTargets,
    lists: sources.lists,
    writable,
    connect: discovery.environments,
    errorMessage: (cause) => formatEnvironmentQueryError(cause, resolve),
    now: DateTime.makeUnsafe(now),
    resolve,
  });
  return { graph, hosts, discovery };
}
