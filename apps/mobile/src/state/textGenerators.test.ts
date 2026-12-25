import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { TextGeneratorConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import { enabledTextGeneratorCatalog } from "./textGenerators";

describe("enabledTextGeneratorCatalog", () => {
  it("names enabled generators and endpoints, never their API keys", () => {
    const config: TextGeneratorConfig = {
      kind: "openaiCompatible",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-secret",
      enabled: true,
    };
    const { key, enabled } = enabledTextGeneratorCatalog(EnvironmentId.make("env"), [
      [ProviderInstanceId.make("openai"), config],
      [ProviderInstanceId.make("local"), { ...config, enabled: false }],
    ]);
    expect(enabled.map(([id]) => id)).toEqual(["openai"]);
    expect(key).not.toContain(config.apiKey);
    expect(key).not.toContain("local");
    expect(key).toContain(config.baseUrl);
    expect(key).toContain(config.kind);
    expect(key).toContain("openai");
    expect(JSON.parse(key)).toHaveLength(1);
    const changed = enabledTextGeneratorCatalog(EnvironmentId.make("env"), [
      [ProviderInstanceId.make("openai"), { ...config, apiKey: "sk-replaced" }],
    ]);
    expect(changed.key).toEqual(key);
  });
});
