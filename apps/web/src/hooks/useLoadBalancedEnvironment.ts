import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  chooseLoadBalancedEnvironment,
  BUSY_HOST_REREAD_MS,
  isHostBusy,
} from "@t3tools/client-runtime/load-balancing";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { useContext } from "react";

import { serverEnvironment } from "../state/server";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";

// Mirrors the freshness window in chooseLoadBalancedEnvironment.
const HOST_RESOURCES_FRESH_MS = 15_000;

// Keyed by content: callers derive the list every render.
const hostResourcesAtom = Atom.family((environmentIdsKey: string) =>
  Atom.make((get) => {
    const evaluatedAt = Date.now();
    const resources = (
      environmentIdsKey === "" ? [] : (environmentIdsKey.split("\n") as EnvironmentId[])
    ).map((environmentId) => {
      const result = get(serverEnvironment.hostResources({ environmentId, input: {} }));
      return {
        environmentId,
        resources: result._tag === "Success" ? result.value : null,
        receivedAt: result._tag === "Success" ? result.timestamp : 0,
        alwaysOn: get(serverEnvironment.configValueAtom(environmentId))?.environment.alwaysOn,
        pending: result._tag === "Initial" || result.waiting,
        failed: result._tag === "Failure",
        // The last answer: a machine too busy to answer the next reading is still busy.
        busy: Option.exists(AsyncResult.value(result), isHostBusy),
      };
    });
    // Re-read when the next fresh snapshot ages out, so a frozen evaluatedAt never selects it.
    const nextExpiry = Math.min(
      ...resources
        .map((resource) => resource.receivedAt + HOST_RESOURCES_FRESH_MS)
        .filter((expiresAt) => expiresAt >= evaluatedAt),
    );
    if (Number.isFinite(nextExpiry)) {
      const timer = setTimeout(() => get.refreshSelf(), nextExpiry - evaluatedAt + 1);
      get.addFinalizer(() => clearTimeout(timer));
    }
    // Callers leave out machines with no weight, so the weights cannot change whether one is chosen.
    const busy = resources.filter((resource) => resource.busy);
    if (
      busy.length > 0 &&
      !resources.some((resource) => resource.pending) &&
      chooseLoadBalancedEnvironment(
        resources.map((resource) => ({ ...resource, weight: 1 })),
        evaluatedAt,
      ) === null
    ) {
      // The first refresh ends this read and its `get`, so all go through the registry.
      const { registry } = get;
      const timer = setTimeout(() => {
        for (const { environmentId } of busy) {
          registry.refresh(serverEnvironment.hostResources({ environmentId, input: {} }));
        }
      }, BUSY_HOST_REREAD_MS);
      get.addFinalizer(() => clearTimeout(timer));
    }
    return { evaluatedAt, resources };
  }),
);

/** Only mounted for unresolved automatic drafts, so idle clients do not poll hosts. */
export function useLoadBalancedEnvironment(
  environmentIds: readonly EnvironmentId[],
  weights: Readonly<Record<string, number>>,
) {
  const registry = useContext(RegistryContext);
  const refresh = (ids: readonly EnvironmentId[]) => {
    for (const environmentId of ids) {
      registry.refresh(serverEnvironment.hostResources({ environmentId, input: {} }));
    }
  };
  const refreshSelection = async (ids: readonly EnvironmentId[]) => {
    const candidates = await Promise.all(
      ids.map(async (environmentId) => {
        const result = await executeAtomQuery(
          registry,
          serverEnvironment.hostResources({ environmentId, input: {} }),
          { refresh: true, reportFailure: false, signal: AbortSignal.timeout(5_000) },
        );
        return {
          environmentId,
          resources: result._tag === "Success" ? result.value : null,
          receivedAt: Date.now(),
          weight: weights[environmentId] ?? 50,
          alwaysOn: registry.get(serverEnvironment.configValueAtom(environmentId))?.environment
            .alwaysOn,
        };
      }),
    );
    return chooseLoadBalancedEnvironment(candidates, Date.now()) as EnvironmentId | null;
  };
  const { evaluatedAt, resources } = useAtomValue(hostResourcesAtom(environmentIds.join("\n")));
  const reading = resources.some((resource) => resource.pending);
  // Every machine answers before one is chosen, so weights decide and not the fastest answer.
  const environmentId = reading
    ? null
    : (chooseLoadBalancedEnvironment(
        resources.map((resource) => ({
          ...resource,
          weight: weights[resource.environmentId] ?? 50,
        })),
        evaluatedAt,
      ) as EnvironmentId | null);
  // Reading a busy machine again stays silent: the label would flash at every reading.
  const pending = resources.some((resource) => resource.pending && !resource.busy);
  return {
    refresh,
    refreshSelection,
    pending,
    environmentId,
    failed: !pending && environmentId === null && resources.some((resource) => resource.failed),
  };
}
