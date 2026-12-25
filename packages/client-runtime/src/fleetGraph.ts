import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import type * as Cause from "effect/Cause";
import type * as DateTime from "effect/DateTime";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import type { M } from "gt-i18n";

import {
  type ConnectionTarget,
  type EnvironmentPresentation,
  connectionRouteId,
  connectionRouteKind,
  connectionRouteLabelText,
  connectionRoutes,
  routeHttpBaseUrl,
} from "./connection/index.ts";
import {
  buildFleetGraph,
  type FleetEnvironmentInput,
  type FleetGraph,
  type FleetOutgoingLinks,
} from "./environmentsMap.ts";
import { linkableMachines, offersLinkedEnvironments } from "./linkRequest.ts";
import type { RelayDiscoveredEnvironment } from "./relay/discovery.ts";

type ClientEnvironment = EnvironmentPresentation & {
  readonly environmentId: EnvironmentId;
  readonly label: string;
};

/** A list of an environment's links as the map reads it; a failed read is not "no links". */
function outgoingLinks<E>(
  list: AsyncResult.AsyncResult<{ readonly links: ReadonlyArray<PeerLinkSummary> }, E> | undefined,
  connected: boolean,
  offersLinks: boolean,
  errorMessage: (cause: Cause.Cause<E>) => string,
): FleetOutgoingLinks {
  if (list === undefined) return { state: connected && !offersLinks ? "off" : "unknown" };
  if (list._tag === "Success") return { state: "loaded", links: list.value.links };
  if (list._tag === "Failure") return { state: "error", message: errorMessage(list.cause) };
  return { state: "loading" };
}

/**
 * The map of this client's machines from what it holds: saved environments, the route each
 * connection runs over, the link lists it read (`lists`, by host) and its T3 Connect machines.
 */
export function clientFleetGraph<E>(input: {
  readonly clientLabel: string;
  readonly environments: ReadonlyArray<ClientEnvironment>;
  /** The route carrying each environment's connection, in the order of `environments`. */
  readonly activeTargets: ReadonlyArray<ConnectionTarget | null>;
  readonly lists: ReadonlyMap<
    EnvironmentId,
    AsyncResult.AsyncResult<{ readonly links: ReadonlyArray<PeerLinkSummary> }, E>
  >;
  readonly writable: ReadonlySet<EnvironmentId>;
  readonly connect: ReadonlyMap<string, RelayDiscoveredEnvironment>;
  readonly errorMessage: (cause: Cause.Cause<E>) => string;
  readonly now: DateTime.Utc;
  readonly resolve: M;
}): FleetGraph {
  const machines = linkableMachines({
    environments: input.environments,
    threadEnvironmentId: null,
    links: [],
    connect: input.connect,
  });
  const machineById = new Map(machines.map((machine) => [machine.environmentId, machine]));
  const environments = input.environments.map((environment, index): FleetEnvironmentInput => {
    const connected = environment.connection.phase === "connected";
    const offersLinks = offersLinkedEnvironments(environment.serverConfig);
    const active = connected ? (input.activeTargets[index] ?? null) : null;
    const machine = machineById.get(environment.environmentId);
    return {
      environmentId: environment.environmentId,
      label: environment.label,
      machine: machine?.machine ?? null,
      phase: environment.connection.phase,
      enabled: environment.entry.enabled,
      routes: connectionRoutes(environment.entry).map((route) => ({
        id: connectionRouteId(route.target),
        kind: connectionRouteKind(route),
        ...(connectionRouteKind(route) === "tailnet" &&
        routeHttpBaseUrl(route)?.startsWith("https:") === true
          ? { label: connectionRouteLabelText(route, input.resolve) }
          : {}),
      })),
      activeRouteId: active === null ? null : connectionRouteId(active),
      refusedRouteIds: environment.refusedRouteIds,
      offersLinks,
      canWriteAccess: input.writable.has(environment.environmentId),
      hasLinkAddress: (machine?.urls.length ?? 0) > 0,
      outgoing: outgoingLinks(
        input.lists.get(environment.environmentId),
        connected,
        offersLinks,
        input.errorMessage,
      ),
    };
  });
  return buildFleetGraph({
    clientLabel: input.clientLabel,
    environments,
    connectMachines: machines
      .filter((machine) => machine.connectOnly)
      .map((machine) => ({
        environmentId: machine.environmentId,
        label: machine.label,
        machine: machine.machine,
        availability: input.connect.get(machine.environmentId)?.availability ?? "checking",
      })),
    now: input.now,
  });
}
