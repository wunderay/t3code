import type {
  EnvironmentId,
  ProviderInstanceId,
  TextGeneratorConfig,
  TextGeneratorModel,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";

import { serverEnvironment } from "./server";

export interface TextGeneratorModels {
  readonly id: ProviderInstanceId;
  readonly models: ReadonlyArray<TextGeneratorModel>;
}

/**
 * The models each enabled generator reaches, keyed by their endpoints so an edit asks again. A
 * generator whose API fails lists none; the picker shows the rest.
 */
export const textGeneratorModelsAtom = Atom.family((key: string) => {
  const [environmentId, ids] = JSON.parse(key) as [EnvironmentId, ProviderInstanceId[]];
  return Atom.make((get) =>
    Effect.forEach(
      ids,
      (id) =>
        serverEnvironment.listTextGeneratorModels
          .run(get.registry, { environmentId, input: { id } })
          .pipe(
            Effect.map((result): TextGeneratorModels => ({ id, models: result.models })),
            Effect.orElseSucceed((): TextGeneratorModels => ({ id, models: [] })),
          ),
      { concurrency: "unbounded" },
    ),
  ).pipe(Atom.setIdleTTL(5 * 60_000), Atom.withLabel(`mobile-text-generator-models:${key}`));
});

/** Leaves out API keys: the key names the atom in labels and logs. */
export function textGeneratorModelsKey(
  environmentId: EnvironmentId,
  generators: ReadonlyArray<readonly [ProviderInstanceId, TextGeneratorConfig]>,
): string {
  return JSON.stringify([
    environmentId,
    generators.filter(([, config]) => config.enabled).map(([id]) => id),
    generators.map(([, config]) => [config.kind, config.baseUrl]),
  ]);
}
