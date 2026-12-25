import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { LocalModel } from "@t3tools/contracts/providerSetup";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";

const setup = vi.hoisted(() => ({
  models: [] as Array<unknown>,
  stop: vi.fn(),
}));

vi.mock(import("../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      localModels: (() => "local-models") as never,
      stopLocalModel: Object.assign(setup.stop, {
        permissionAtom: () => Atom.make(true),
      }) as never,
    },
  };
});
vi.mock(import("../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: ((command: unknown) => command) as never,
}));
vi.mock(import("../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: { models: setup.models },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));

import { ComposerLocalModelControl } from "./LocalModelControls";

const environmentId = EnvironmentId.make("local");
const instanceId = ProviderInstanceId.make("opencode");
const qwen: LocalModel = {
  instanceId,
  model: "ollama/qwen3:8b",
  runtimeModel: "qwen3:8b",
  loaded: true,
  serverStartedByT3: true,
};

const control = (model: string) => (
  <ComposerLocalModelControl
    environmentId={environmentId}
    instanceId={instanceId}
    model={model}
    size="sm"
  />
);

describe("ComposerLocalModelControl", () => {
  it("stops the thread's live local model", async () => {
    setup.models = [qwen];
    setup.stop.mockReset().mockResolvedValue({ _tag: "Success", value: { models: [] } });
    await using screen = await render(control("ollama/qwen3:8b"));

    const button = screen.getByRole("button", { name: "Stop and unload qwen3:8b" });
    await expect.element(button).toBeVisible();
    await button.click();

    expect(setup.stop).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId, model: "ollama/qwen3:8b" },
    });
  });

  it("stops the Ollama T3 Code started only through its own control", async () => {
    setup.models = [qwen];
    setup.stop.mockReset().mockResolvedValue({ _tag: "Success", value: { models: [] } });
    await using screen = await render(control("ollama/qwen3:8b"));

    await screen.getByRole("button", { name: "Stop Ollama" }).click();

    expect(setup.stop).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId, model: "ollama/qwen3:8b", stopServer: true },
    });
  });

  it("names a server that is not Ollama by its OpenCode provider", async () => {
    setup.models = [
      { ...qwen, model: "llamacpp/Qwen4", runtimeModel: "Qwen4", runtime: "llamacpp" },
    ];
    setup.stop.mockReset().mockResolvedValue({ _tag: "Success", value: { models: [] } });
    await using screen = await render(control("llamacpp/Qwen4"));

    await screen.getByRole("button", { name: "Stop llamacpp" }).click();

    expect(setup.stop).toHaveBeenCalledWith({
      environmentId,
      input: { instanceId, model: "llamacpp/Qwen4", stopServer: true },
    });
  });

  it("offers no Stop Ollama for an Ollama T3 Code did not start", async () => {
    setup.models = [{ ...qwen, serverStartedByT3: false }];
    await using screen = await render(control("ollama/qwen3:8b"));

    await expect
      .element(screen.getByRole("button", { name: "Stop and unload qwen3:8b" }))
      .toBeVisible();
    expect(screen.container.querySelector("[data-local-model-stop-server]")).toBeNull();
  });

  it("shows nothing while the selected model is not a live local one", async () => {
    setup.models = [qwen];
    await using screen = await render(control("ollama/llama3.2"));

    expect(screen.container.querySelector("[data-local-model-stop]")).toBeNull();
  });
});
