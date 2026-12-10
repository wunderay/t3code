import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ThreadId,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import "~/index.css";

import { render } from "../../../test/render";
import { ComposerPromptActions } from "./ComposerAttachmentStrip";

const sandboxDisabled = vi.hoisted(() => ({ value: false }));
const updateSettings = vi.hoisted(() => vi.fn());
vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useUpdateEnvironmentSettings: () => updateSettings,
  useEnvironmentSettings: (_environment: unknown, select: (settings: UnifiedSettings) => unknown) =>
    select({
      ...DEFAULT_UNIFIED_SETTINGS,
      threadIsolation: true,
      threadIsolationOverrides: sandboxDisabled.value
        ? { [ThreadId.make("thread")]: { disabled: true } }
        : {},
    }),
}));

vi.mock("../../state/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/entities")>()),
  useServerConfigs: () =>
    new Map([[EnvironmentId.make("environment"), { threadIsolation: { supportsOptOut: true } }]]),
}));

const openIsolation = vi.hoisted(() => vi.fn());
vi.mock(import("./ThreadIsolationDialog"), () => ({
  openThreadIsolationDialog: openIsolation,
}));
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));

it("places Sandbox after Attach files, toggles isolation, and opens sandbox options", async () => {
  openIsolation.mockClear();
  updateSettings.mockClear();
  sandboxDisabled.value = false;
  const threadRef = {
    environmentId: EnvironmentId.make("environment"),
    threadId: ThreadId.make("thread"),
  };
  const showActions = (isolationThread: typeof threadRef | null) => (
    <ComposerPromptActions
      key={sandboxDisabled.value ? "sandbox-off" : "sandbox-on"}
      showAttach
      isolationThread={isolationThread}
      onOpenPicker={() => {}}
    />
  );
  await using screen = await render(showActions(threadRef));
  const attach = screen.getByRole("button", { name: "Attach files" }).element();
  const sandbox = screen.getByRole("button", { name: "Sandbox" });
  expect(attach.nextElementSibling).toContainElement(sandbox.element());
  expect(attach.getBoundingClientRect().right).toBeLessThanOrEqual(
    sandbox.element().getBoundingClientRect().left,
  );
  expect(sandbox.element().querySelector("svg")).toHaveClass("fill-current");
  await screen.getByRole("button", { name: "Sandbox options for this thread" }).click();
  expect(openIsolation).toHaveBeenCalledExactlyOnceWith(threadRef);
  await sandbox.click();
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
    threadIsolationOverrides: { [threadRef.threadId]: { disabled: true } },
  });
  sandboxDisabled.value = true;
  await screen.rerender(showActions(threadRef));
  const noSandbox = screen.getByRole("button", { name: "No sandbox" });
  expect(noSandbox.element().querySelector("svg")).not.toHaveClass("fill-current");
  await screen.rerender(showActions(null));
  await expect.element(noSandbox).not.toBeInTheDocument();
});
