import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as Generation from "../src/hot/Generation.ts";
import type { Installed } from "../src/hot/Handover.ts";

/** Runs an effect as a live build does whose own version is not the installed app's `version`. */
export const asLiveBuildOf = (version: string) =>
  Effect.provideService(
    Generation.Host,
    Generation.makeHost(Layer.makeMemoMapUnsafe(), { version } as Installed),
  );
