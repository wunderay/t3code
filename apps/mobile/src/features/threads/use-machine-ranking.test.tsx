import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

const h = vi.hoisted(() => {
  const project = (environmentId: string) => ({
    environmentId,
    id: environmentId,
    repositoryIdentity: { canonicalKey: "github.com/example/team" },
  });
  const projects = [project("one"), project("two")];
  const environments = projects.map(({ environmentId }) => ({
    environmentId,
    connectionState: "connected",
  }));
  const flow = {
    environments,
    selectedEnvironmentId: "one",
    selectedProject: projects[0],
    selectedProjectKey: "one:one",
    getSelectedProjectKey: () => "one:one",
    hasManualEnvironment: () => false,
    selectedModelKey: "codex:m",
    selectedModel: { instanceId: "codex", model: "m" },
    selectedModelOption: { providerDriver: "codex" },
    projectScopes: [{ projects }],
    draftKey: "draft",
    attachments: [],
    setProject: vi.fn(),
  };
  return { flow, projects, query: vi.fn(), save: vi.fn(), text: "" };
});
vi.mock("./new-task-flow-provider", () => ({ useNewTaskFlow: () => h.flow }));
vi.mock("../../state/entities", () => ({
  useServerConfigs: () =>
    new Map([
      ["one", {}],
      ["two", {}],
    ]),
}));
vi.mock("../../state/preferences", async () => {
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    mobilePreferencesAtom: Atom.make(
      AsyncResult.success({ loadBalancing: { enabled: true, weights: { one: 25, two: 100 } } }),
    ),
  };
});
vi.mock("../../state/use-remote-environment-registry", () => ({
  useRemoteConnectionStatus: () => ({ connectedEnvironments: h.flow.environments }),
}));
vi.mock("../../state/session", () => ({ readEnvironmentScope: () => true }));
vi.mock("../../state/server", () => ({ serverEnvironment: {} }));
vi.mock("../../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => h.query }));
vi.mock("../../lib/modelOptions", () => ({
  buildModelOptions: () => [{ key: "codex:m", providerDriver: "codex" }],
}));
vi.mock("../../state/use-composer-drafts", () => ({
  getComposerDraftSnapshot: () => ({
    text: h.text,
    attachments: [],
    project: { environmentId: "one", projectId: "one" },
  }),
  updateComposerDraftSettings: h.save,
}));

import { useBalanceBlankDraft } from "./use-machine-ranking";
function Probe() {
  useBalanceBlankDraft(true);
  return null;
}
it.each(["", "typed during sampling"])(
  "respects weights only while the draft stays empty (%s)",
  async (text) => {
    h.flow.setProject.mockClear();
    h.save.mockClear();
    h.text = "";
    const delayed = Promise.withResolvers<void>();
    h.query.mockImplementation(async ({ environmentId }: { environmentId: string }) => {
      await delayed.promise;
      return {
        _tag: "Success",
        value: {
          cpuUtilization: environmentId === "one" ? 0.1 : 0.5,
          cpuCount: 4,
          availableMemoryBytes: 8,
          totalMemoryBytes: 16,
        },
      };
    });
    const root = createRoot(document.createElement("div"));
    try {
      await act(async () => root.render(<Probe />));
      h.text = text;
      await act(async () => delayed.resolve());
      if (text) {
        expect(h.flow.setProject).not.toHaveBeenCalled();
        expect(h.save).not.toHaveBeenCalled();
      } else {
        expect(h.flow.setProject).toHaveBeenCalledExactlyOnceWith(h.projects[1]);
        expect(h.save).toHaveBeenCalledWith("draft", { modelSelection: h.flow.selectedModel });
      }
    } finally {
      act(() => root.unmount());
    }
  },
);
