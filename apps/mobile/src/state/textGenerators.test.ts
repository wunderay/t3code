import { EnvironmentId, ProviderInstanceId, type TextGeneratorConfig } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { textGeneratorModelsKey } from "./textGenerators";

vi.mock("./server", () => ({ serverEnvironment: {} }));

describe("textGeneratorModelsKey", () => {
  it("names enabled generators and endpoints, never their API keys", () => {
    const config: TextGeneratorConfig = {
      kind: "openaiCompatible",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-secret",
      enabled: true,
    };
    const key = textGeneratorModelsKey(EnvironmentId.make("env"), [
      [ProviderInstanceId.make("openai"), config],
      [ProviderInstanceId.make("local"), { ...config, enabled: false }],
    ]);
    expect(JSON.parse(key)).toEqual([
      "env",
      ["openai"],
      [
        ["openaiCompatible", "https://api.openai.com/v1"],
        ["openaiCompatible", "https://api.openai.com/v1"],
      ],
    ]);
  });
});
