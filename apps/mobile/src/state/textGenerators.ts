import { textGeneratorModelsKey } from "@t3tools/client-runtime/text-generators";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { TextGeneratorConfig } from "@t3tools/contracts/settings";

/** Match the provider page’s catalog so a saved connection also refreshes the model pickers. */
export function enabledTextGeneratorCatalog(
  environmentId: EnvironmentId,
  generators: ReadonlyArray<readonly [ProviderInstanceId, TextGeneratorConfig]>,
) {
  const enabled = generators.filter(([, config]) => config.enabled);
  return {
    enabled,
    key: JSON.stringify(
      enabled.map(([id, config]) => textGeneratorModelsKey(environmentId, id, config)),
    ),
  };
}
