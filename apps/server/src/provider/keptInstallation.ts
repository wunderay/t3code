import type { ProviderInstallState } from "@t3tools/contracts/providerSetup";
import * as Effect from "effect/Effect";
import type * as Fiber from "effect/Fiber";
import * as Semaphore from "effect/Semaphore";
import * as SubscriptionRef from "effect/SubscriptionRef";

import { kept } from "../hot/Generation.ts";

interface Active {
  running: { readonly operationId: string; readonly fiber: Fiber.Fiber<void> } | undefined;
}

export const isRunning = (state: ProviderInstallState) =>
  ["downloading", "extracting", "verifying"].includes(state.phase);

/**
 * What all server generations know of one managed runtime: an install that a replaced generation
 * finishes is shown and cancelled by the next, which also leaves alone what its sessions use.
 */
export const keptInstallation = Effect.fnUntraced(function* (
  name: string,
  initial: ProviderInstallState,
) {
  const shared = yield* kept(
    `${name} installation`,
    1,
    Effect.all({ state: SubscriptionRef.make(initial), gate: Semaphore.make(1) }).pipe(
      Effect.map((made) => ({
        ...made,
        leases: new Map<string, number>(),
        active: { running: undefined } as Active,
      })),
    ),
  );
  yield* SubscriptionRef.update(shared.state, (state) => (isRunning(state) ? state : initial));
  return shared;
});
