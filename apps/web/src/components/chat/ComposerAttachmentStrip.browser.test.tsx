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
vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  useEnvironmentSettings: (_environment: unknown, select: (settings: UnifiedSettings) => unknown) =>
    select({
      ...DEFAULT_UNIFIED_SETTINGS,
      threadIsolation: true,
      threadIsolationOverrides: sandboxDisabled.value
        ? { [ThreadId.make("thread")]: { disabled: true } }
        : {},
    }),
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

it("places Sandbox immediately after Attach files and opens the draft's settings", async () => {
  openIsolation.mockClear();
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
  expect(attach.nextElementSibling).toBe(sandbox.element());
  expect(attach.getBoundingClientRect().right).toBeLessThanOrEqual(
    sandbox.element().getBoundingClientRect().left,
  );
  expect(sandbox.element().querySelector("svg")).toHaveClass("fill-current");
  await sandbox.click();
  expect(openIsolation).toHaveBeenCalledExactlyOnceWith(threadRef);
  sandboxDisabled.value = true;
  await screen.rerender(showActions(threadRef));
  expect(sandbox.element().querySelector("svg")).not.toHaveClass("fill-current");
  await screen.rerender(showActions(null));
  await expect.element(sandbox).not.toBeInTheDocument();
});
