import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { askToSwap } from "../../test/clientSwap";
import { render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

const thread = threadWithHistory("thread-permissions-strip", 1);
const emptyThread = threadWithHistory("thread-worktree-pick", 0);

// Its own file: the app's shell subscription outlives a test, and it must list these threads.
it.each([false, true])(
  "a started thread keeps Permissions in a separated context row (strip kept in active threads: %s)",
  async (persistComposerContextStrip) => {
    using _environment = installFakeEnvironment([thread, emptyThread], { acceptCommands: true });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
      persistComposerContextStrip,
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });
    await expect.element(page.getByText("Answer 0 for thread-permissions-strip.")).toBeVisible();

    const stripElement = () =>
      document.querySelector<HTMLElement>("[data-slot='composer-context-strip']");
    await vi.waitFor(() => expect(stripElement()).not.toBeNull());
    await expect
      .element(page.elementLocator(stripElement()!).getByRole("button", { name: /^Permissions:/ }))
      .toBeVisible();
    expect(
      document.querySelector("[data-slot='composer-shell']")?.getAttribute("data-context-row"),
    ).toBe("true");
  },
);

it("a live build waits for the first message once New worktree is picked for an empty server thread", async () => {
  using _environment = installFakeEnvironment([thread, emptyThread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    persistComposerContextStrip: true,
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${emptyThread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const workspace = page.getByRole("combobox", { name: "Workspace" });
  await expect.element(workspace).toBeVisible();
  expect(askToSwap()).toBe(true);
  await userEvent.click(workspace);
  await userEvent.click(page.getByRole("option", { name: "New worktree" }));
  await expect.element(workspace).toHaveTextContent("New worktree");
  expect(askToSwap()).toBe(false);
  await userEvent.click(workspace);
  await userEvent.click(page.getByRole("option", { name: "Current checkout" }));
  await expect.element(workspace).toHaveTextContent("Current checkout");
  expect(askToSwap()).toBe(true);
});
