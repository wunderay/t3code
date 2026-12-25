import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { nextTextGeneratorId, textGeneratorModelsKey } from "./textGenerators.ts";

describe("nextTextGeneratorId", () => {
  it("skips ids that would make a selection name another target", () => {
    const settings = {
      providerInstances: {
        [ProviderInstanceId.make("openai")]: { driver: ProviderDriverKind.make("codex") },
      },
      textGenerators: {
        [ProviderInstanceId.make("openai-2")]: {
          kind: "openaiCompatible" as const,
          baseUrl: "https://api.openai.com/v1",
          apiKey: "",
          enabled: true,
        },
      },
    };
    const providers = [{ instanceId: ProviderInstanceId.make("openai-3") }];

    expect(nextTextGeneratorId("openai", settings, providers)).toBe("openai-4");
    // A driver's default instance id is taken even before it has a snapshot or config.
    expect(nextTextGeneratorId("cursor", settings, [])).toBe("cursor-2");
    expect(nextTextGeneratorId("openrouter", settings, providers)).toBe("openrouter");
  });
});

it("keeps API keys out of model catalog cache keys and atom labels", () => {
  const key = (apiKey: string) =>
    textGeneratorModelsKey(EnvironmentId.make("local"), ProviderInstanceId.make("generator"), {
      kind: "openaiCompatible",
      baseUrl: "https://generator.example/v1",
      apiKey,
      enabled: true,
    });
  expect(key("one-private-key")).not.toContain("one-private-key");
  expect(key("one-private-key")).toBe(key("changed"));
  expect(key("")).not.toBe(key("changed"));
});
