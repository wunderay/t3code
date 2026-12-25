import { ProjectId } from "@t3tools/contracts/baseSchemas";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { MAX_CUSTOM_MODEL_LENGTH } from "@t3tools/shared/model";
import { describe, expect, it } from "vite-plus/test";

import {
  acpProviderHeaders,
  addCustomModel,
  enabledChangePatch,
  instanceCustomModels,
  modelMenuActions,
  modelMenuLabel,
  modelMenuSelection,
  newAcpRegistryInstance,
  newProviderInstance,
  parseAccentColorDraft,
  projectProviderPatch,
  projectProviderState,
  providerInstanceRows,
  registryAgentId,
  removedCustomModelPatch,
  supportsTextGeneration,
  withCustomModels,
} from "./provider-instance-settings";

const opencode = ProviderDriverKind.make("opencode");
const codex = ProviderDriverKind.make("codex");
const id = ProviderInstanceId.make;

it("distinguishes omitted ACP headers from an explicit clear and rejects malformed secrets", () => {
  expect(acpProviderHeaders(" ")).toBeUndefined();
  expect(acpProviderHeaders("{}")).toEqual({});
  expect(acpProviderHeaders('{"X-Test":"example"}')).toEqual({ "X-Test": "example" });
  for (const invalid of ["{", "null", "[]", '{"x":42}', '{" ":"bad"}'])
    expect(acpProviderHeaders(invalid)).toBeNull();
});

describe("providerInstanceRows", () => {
  const reported = [
    { instanceId: id("codex"), driver: codex },
    { instanceId: id("opencode"), driver: opencode },
  ] as unknown as ServerProvider[];
  const instances = {
    [id("opencode")]: { driver: opencode, displayName: "Local" },
    [id("opencode_broken")]: { driver: opencode, enabled: false },
  };

  it("lists reported providers in order, then configured ones the server does not report", () => {
    const rows = providerInstanceRows(instances, reported, undefined);
    expect(rows.map((row) => [row.instanceId, row.instance, row.provider !== undefined])).toEqual([
      ["codex", { driver: codex }, true],
      ["opencode", { driver: opencode, displayName: "Local" }, true],
      ["opencode_broken", { driver: opencode, enabled: false }, false],
    ]);
  });

  it("leaves out every instance of a driver the policy denies, configured or reported", () => {
    const policy = {
      organization: "Acme",
      lockedSettings: [],
      limits: { providers: { allowedDrivers: [codex] as const } },
    };
    const rows = providerInstanceRows(instances, reported, policy);
    expect(rows.map((row) => row.instanceId)).toEqual(["codex"]);
  });
});

describe("parseAccentColorDraft", () => {
  it("accepts six hex digits with or without #, stored lowercase as web stores them", () => {
    expect(parseAccentColorDraft(" #2563EB ")).toBe("#2563eb");
    expect(parseAccentColorDraft("16a34a")).toBe("#16a34a");
  });

  it("rejects anything else, so the field returns to the saved colour", () => {
    for (const draft of ["", "#", "#fff", "#2563eb0", "blue", "#zzzzzz"]) {
      expect(parseAccentColorDraft(draft)).toBeNull();
    }
  });
});

describe("enabledChangePatch", () => {
  it("moves text generation back to its default only when its instance is turned off and settings may be written", () => {
    const settings = {
      textGenerationModelSelection: { instanceId: id("opencode"), model: "qwen" },
    };
    expect(enabledChangePatch(settings, id("opencode"), false, true)).toEqual({
      textGenerationModelSelection: DEFAULT_SERVER_SETTINGS.textGenerationModelSelection,
    });
    expect(enabledChangePatch(settings, id("opencode"), true, true)).toEqual({});
    expect(enabledChangePatch(settings, id("codex"), false, true)).toEqual({});
    expect(enabledChangePatch(settings, id("opencode"), false, false)).toEqual({});
  });
});

describe("custom models", () => {
  const instance: ProviderInstanceConfig = {
    driver: opencode,
    config: { serverUrl: "http://localhost:4096", customModels: ["ollama/qwen3"] },
  };

  it("adds a trimmed id and keeps the instance's other config", () => {
    const result = addCustomModel(
      instanceCustomModels(instance),
      ["ollama/llama"],
      " ollama/gemma ",
    );
    if ("error" in result) throw new Error(result.error);
    expect(withCustomModels(instance, result.models)).toEqual({
      driver: opencode,
      config: {
        serverUrl: "http://localhost:4096",
        customModels: ["ollama/qwen3", "ollama/gemma"],
      },
    });
  });

  it("refuses a blank or overlong id and one the provider or the list already has", () => {
    const models = instanceCustomModels(instance);
    expect(addCustomModel(models, [], "  ")).toEqual({ error: "empty" });
    expect(addCustomModel(models, [], "m".repeat(MAX_CUSTOM_MODEL_LENGTH + 1))).toEqual({
      error: "too-long",
    });
    expect(addCustomModel(models, [], "ollama/qwen3")).toEqual({ error: "duplicate" });
    expect(addCustomModel(models, ["ollama/llama"], "ollama/llama")).toEqual({
      error: "duplicate",
    });
  });

  it("drops a removed model from the provider's order and the favourites", () => {
    const preferences = {
      favorites: [
        { provider: id("opencode"), model: "ollama/qwen3" },
        { provider: id("codex"), model: "ollama/qwen3" },
      ],
      providerModelPreferences: {
        [id("opencode")]: { hiddenModels: [], modelOrder: ["ollama/qwen3", "ollama/llama"] },
      },
    };
    expect(removedCustomModelPatch(preferences, id("opencode"), "ollama/qwen3")).toEqual({
      setProviderModelOrder: { provider: "opencode", modelOrder: ["ollama/llama"] },
      setModelFavorites: [{ provider: "opencode", model: "ollama/qwen3", favorite: false }],
    });
    expect(removedCustomModelPatch(preferences, id("opencode"), "ollama/gemma")).toEqual({});
  });

  it("gives Antigravity none, since it lists only what its sign-in reaches", () => {
    expect(
      instanceCustomModels({
        driver: ProviderDriverKind.make("antigravity"),
        config: { customModels: ["x"] },
      }),
    ).toEqual([]);
  });
});

describe("supportsTextGeneration", () => {
  it("refuses a provider or a model that says it cannot write short text", () => {
    const providers = [
      {
        instanceId: id("codex"),
        models: [{ slug: "gpt" }, { slug: "gpt-chat", supportsTextGeneration: false }],
      },
      { instanceId: id("cursor"), supportsTextGeneration: false, models: [{ slug: "auto" }] },
    ] as unknown as ServerProvider[];
    const supports = (instanceId: string, model: string) =>
      supportsTextGeneration(providers, { instanceId: id(instanceId), model });
    expect(supports("codex", "gpt")).toBe(true);
    expect(supports("codex", "gpt-chat")).toBe(false);
    expect(supports("cursor", "auto")).toBe(false);
    expect(supports("opencode", "custom")).toBe(true);
  });
});

describe("model menus", () => {
  it("maps a picked action back to its model and marks the selected one", () => {
    const groups = [
      {
        label: "Codex",
        models: [{ label: "GPT", selection: { instanceId: id("codex"), model: "gpt" } }],
      },
      {
        label: "OpenCode",
        models: [
          { label: "Qwen", selection: { instanceId: id("opencode"), model: "qwen" } },
          { label: "Gemma", selection: { instanceId: id("opencode"), model: "gemma" } },
        ],
      },
    ];
    const actions = modelMenuActions(groups, { instanceId: id("opencode"), model: "gemma" });
    const gemma = actions[1]?.subactions?.[1];
    expect(gemma?.state).toBe("on");
    expect(actions[1]?.subactions?.[0]?.state).toBe("off");
    expect(modelMenuSelection(groups, gemma?.id ?? "")).toEqual(groups[1]!.models[1]!.selection);
    expect(modelMenuSelection(groups, actions[0]?.id ?? "")).toBeUndefined();
    expect(modelMenuLabel(groups, { instanceId: id("opencode"), model: "gemma" })).toBe(
      "OpenCode · Gemma",
    );
    expect(modelMenuLabel(groups, { instanceId: id("codex"), model: "gone" })).toBe("gone");
  });
});

describe("new instances", () => {
  it("takes the driver's default id while free and suffixes it once taken", () => {
    const first = newProviderInstance({
      driver: opencode,
      driverLabel: "OpenCode",
      name: "",
      instances: {},
    });
    expect(first).toEqual({
      instanceId: "opencode",
      instance: { driver: opencode, enabled: true },
    });
    expect(
      newProviderInstance({
        driver: opencode,
        driverLabel: "OpenCode",
        name: "",
        instances: { [first.instanceId]: first.instance },
      }).instanceId,
    ).toBe("opencode_2");
  });

  it("names a custom instance by its slug and never takes Codex's default id", () => {
    expect(
      newProviderInstance({
        driver: opencode,
        driverLabel: "OpenCode",
        name: " Work box ",
        instances: {},
      }),
    ).toEqual({
      instanceId: "opencode_work_box",
      instance: { driver: opencode, enabled: true, displayName: "Work box" },
    });
    expect(
      newProviderInstance({ driver: codex, driverLabel: "Codex", name: "", instances: {} }),
    ).toEqual({
      instanceId: "codex_2",
      instance: { driver: codex, enabled: true, config: { setupMode: "existing" } },
    });
  });

  it("adds a registry agent under its name with its registry id", () => {
    expect(newAcpRegistryInstance({ id: "gemini", name: "Gemini CLI", icon: null }, {})).toEqual({
      instanceId: "acpRegistry_gemini_cli",
      instance: {
        driver: "acpRegistry",
        enabled: true,
        displayName: "Gemini CLI",
        config: { agentId: "gemini", distribution: "auto" },
      },
    });
  });

  it("preserves local ACP arguments literally and keeps registry setup out of the config", () => {
    const commandArgs = ["a path with spaces", "", "--mode=demo"];
    const agent = { name: "Palette", commandPath: "  node  ", commandArgs };
    const first = newAcpRegistryInstance(agent, {});
    expect(first.instance).toEqual({
      driver: "acpRegistry",
      displayName: "Palette",
      enabled: true,
      config: { source: "local", commandPath: "node", commandArgs },
    });
    expect(registryAgentId(first.instance)).toBeNull();
    const next = newAcpRegistryInstance(agent, { [first.instanceId]: first.instance });
    expect(next.instanceId).not.toBe(first.instanceId);
  });

  it("names the installed registry agent, never a local ACP command's", () => {
    const acp = ProviderDriverKind.make("acpRegistry");
    expect(registryAgentId({ driver: acp, config: { agentId: "gemini" } })).toBe("gemini");
    expect(registryAgentId({ driver: acp, config: { source: "local", agentId: "x" } })).toBeNull();
    expect(registryAgentId({ driver: opencode, config: { agentId: "gemini" } })).toBeNull();
  });
});

describe("project providers", () => {
  const project = ProjectId.make("project-a");
  const worktree = ProjectId.make("project-a-worktree");
  const settings = {
    providerInstances: {
      [id("opencode")]: { driver: opencode, enabled: false },
      [id("grok")]: { driver: ProviderDriverKind.make("grok") },
    },
    projectSettingsOverrides: {
      [project]: { providerInstances: { [id("codex")]: { enabled: false } } },
    },
  };

  it("shows what the project offers, whether it sets that, and what it cannot turn on", () => {
    expect(projectProviderState(settings, project, id("codex"))).toEqual({
      enabled: false,
      overridden: true,
      fixed: false,
    });
    expect(projectProviderState(settings, project, id("opencode"))).toEqual({
      enabled: false,
      overridden: false,
      fixed: false,
    });
    expect(projectProviderState(settings, project, id("grok")).fixed).toBe(true);
  });

  it("sets a choice on every checkout and drops one that matches the environment", () => {
    expect(projectProviderPatch(settings, [project, worktree], id("opencode"), true)).toEqual({
      projectSettingsOverrides: {
        [project]: {
          providerInstances: {
            [id("codex")]: { enabled: false },
            [id("opencode")]: { enabled: true },
          },
        },
        [worktree]: { providerInstances: { [id("opencode")]: { enabled: true } } },
      },
    });
    expect(projectProviderPatch(settings, [project], id("codex"), true)).toEqual({
      projectSettingsOverrides: { [project]: null },
    });
  });
});
