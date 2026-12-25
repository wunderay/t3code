import { BUSY_HOST_REREAD_MS } from "@t3tools/client-runtime/load-balancing";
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
  return { flow, projects, query: vi.fn(), save: vi.fn(), text: "", branch: "" };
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
  const AsyncResult = await import("effect/reactivity/AsyncResult");
  const Atom = await import("effect/reactivity/Atom");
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
    workspaceSelection: h.branch || undefined,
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

const reading = (cpuUtilization: number) => ({
  _tag: "Success",
  value: { cpuUtilization, cpuCount: 4, availableMemoryBytes: 8, totalMemoryBytes: 16 },
});
const pass = (milliseconds: number) =>
  act(async () => void (await vi.advanceTimersByTimeAsync(milliseconds)));

/** Opens a blank draft while every machine is busy; both have answered once. */
async function openBusyDraft() {
  h.flow.setProject.mockClear();
  h.text = "";
  h.branch = "";
  h.query.mockReset().mockResolvedValue(reading(1));
  vi.useFakeTimers();
  const root = createRoot(document.createElement("div"));
  await act(async () => root.render(<Probe />));
  expect(h.query).toHaveBeenCalledTimes(2);
  const close = () => act(() => root.unmount());
  return {
    close,
    [Symbol.dispose]: () => {
      close();
      vi.useRealTimers();
    },
  };
}

it("reads busy machines again until one is chosen", async () => {
  using _draft = await openBusyDraft();
  // A machine too busy to answer is asked again as well.
  h.query.mockResolvedValue({ _tag: "Failure" });
  await pass(BUSY_HOST_REREAD_MS);
  expect(h.query).toHaveBeenCalledTimes(4);
  expect(h.flow.setProject).not.toHaveBeenCalled();
  h.query.mockResolvedValue(reading(0.2));
  await pass(BUSY_HOST_REREAD_MS);
  expect(h.flow.setProject).toHaveBeenCalledExactlyOnceWith(h.projects[1]);
  await pass(60_000);
  expect(h.query).toHaveBeenCalledTimes(6);
});

it("stops reading busy machines once the user picks a branch", async () => {
  using _draft = await openBusyDraft();
  h.branch = "feature";
  await pass(60_000);
  expect(h.query).toHaveBeenCalledTimes(2);
});

it("stops reading busy machines once the draft closes, also during a reading", async () => {
  using waiting = await openBusyDraft();
  waiting.close();
  await pass(60_000);
  expect(h.query).toHaveBeenCalledTimes(2);

  using asking = await openBusyDraft();
  const answer = Promise.withResolvers<ReturnType<typeof reading>>();
  h.query.mockReturnValue(answer.promise);
  await pass(BUSY_HOST_REREAD_MS);
  asking.close();
  answer.resolve(reading(1));
  await pass(60_000);
  expect(h.query).toHaveBeenCalledTimes(4);
});
