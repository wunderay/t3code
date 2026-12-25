import type { ServerUpdateScreen } from "@t3tools/client-runtime/state/updateScreen";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, fakeTimers, render } from "../../test/render";
import { UpdateScreenContent } from "./UpdateScreen";

const desktop = (overrides: Partial<DesktopUpdateState> = {}): DesktopUpdateState => ({
  enabled: true,
  status: "downloaded",
  channel: "latest",
  currentVersion: "0.0.30",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: "0.0.31",
  downloadedVersion: "0.0.31",
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
  ...overrides,
});
const server = (overrides: Partial<ServerUpdateScreen> = {}): ServerUpdateScreen => ({
  kind: "updating",
  runId: "laptop:7",
  environmentId: EnvironmentId.make("laptop"),
  label: "Laptop",
  fromVersion: "0.0.30",
  targetVersion: "0.0.31",
  slow: false,
  failure: null,
  ...overrides,
});

async function setup() {
  const onHideServer = vi.fn();
  const app = (props: Partial<ComponentProps<typeof UpdateScreenContent>>) => (
    <>
      <textarea aria-label="Message" />
      <UpdateScreenContent
        desktop={desktop()}
        desktopContinues
        server={null}
        serverContinues
        step={null}
        onHideServer={onHideServer}
        {...props}
      />
    </>
  );
  const screen = await render(app({}));
  return {
    onHideServer,
    show: (props: Parameters<typeof app>[0]) => screen.rerender(app(props)),
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
}

const dialog = (name = "T3 Code is updating") => page.getByRole("dialog", { name });
const openDialog = () => document.querySelector("dialog");

describe("UpdateScreenContent", () => {
  it("covers the app while a server restarts and gives back the draft and its focus", async () => {
    await using screen = await setup();
    const draft = page.getByRole("textbox", { name: "Message" });
    await userEvent.type(draft, "half a thought");
    expect(openDialog()).toBeNull();

    await screen.show({ server: server() });
    await expect.element(dialog()).toBeVisible();
    await expect.element(dialog()).toHaveFocus();
    await expect.element(page.getByText("0.0.30 → 0.0.31")).toBeVisible();
    await expect
      .element(page.getByText("Laptop is restarting. T3 Code reconnects by itself."))
      .toBeVisible();
    await expect.element(page.getByText("Agents continue afterwards.")).toBeVisible();
    // A key meant for the composer neither closes the screen nor reaches the draft.
    await userEvent.keyboard("x{Enter} ");
    expect(screen.onHideServer).not.toHaveBeenCalled();

    await screen.show({ server: null });
    expect(openDialog()).toBeNull();
    await expect.element(draft).toHaveFocus();
    await expect.element(draft).toHaveValue("half a thought");
  });

  it("names the database step, a long wait, and no agents where they would stay stopped", async () => {
    await using screen = await setup();
    await screen.show({
      server: server({ slow: true }),
      step: { current: 2, total: 7 },
      serverContinues: false,
    });
    await expect.element(page.getByText("Step 2 of 7")).toBeVisible();
    await expect
      .element(page.getByText("This can take a while with a lot of chat history."))
      .toBeVisible();
    expect(openDialog()!.textContent).not.toContain("Agents continue");
  });

  it.each(["button", "Escape"])("hides a server update with %s", async (way) => {
    await using screen = await setup();
    await screen.show({ server: server() });
    if (way === "button") await userEvent.click(page.getByRole("button", { name: "Hide" }));
    else await userEvent.keyboard("{Escape}");
    await expect.poll(() => screen.onHideServer.mock.calls).toEqual([["laptop:7"]]);
  });

  it("turns into the reason when a server update did not finish", async () => {
    await using screen = await setup();
    await screen.show({ server: server() });
    await screen.show({ server: server({ kind: "failed" }) });
    const failed = dialog("The update did not finish");
    await expect.element(failed.getByText("Laptop is still on version 0.0.30.")).toBeVisible();
    await userEvent.click(failed.getByRole("button", { name: "Back to T3 Code" }));
    expect(screen.onHideServer).toHaveBeenCalledWith("laptop:7");
  });

  it("cannot be dismissed while the desktop app installs", async () => {
    await using screen = await setup();
    // The app's own install outranks what its server says about itself.
    await screen.show({ desktop: desktop({ installing: "0.0.31" }), server: server() });
    expect(document.querySelectorAll("dialog")).toHaveLength(1);
    await expect
      .element(dialog().getByText("T3 Code closes and opens again by itself."))
      .toBeVisible();
    await expect.element(dialog().getByRole("button")).not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}{Escape}{Escape}");
    await expect.element(dialog()).toBeVisible();
  });

  it("offers a way out of a desktop install that hangs", async () => {
    using _timers = fakeTimers();
    await using screen = await setup();
    const installing = { desktop: desktop({ installing: "0.0.31" }), server: server() };
    await screen.show(installing);
    await act(() => vi.advanceTimersByTime(2 * 60_000));
    expect(openDialog()!.textContent).toContain("This is taking longer than usual.");
    await act(() => openDialog()!.querySelector("button")!.click());
    expect(screen.onHideServer).toHaveBeenCalledWith("laptop:7");
    await screen.show({ ...installing, server: null });
    expect(openDialog()).toBeNull();
  });

  it("says that a desktop install did not finish, only after showing it", async () => {
    await using screen = await setup();
    const refused = desktop({ errorContext: "install", message: "The installer refused." });
    await screen.show({ desktop: refused });
    expect(openDialog()).toBeNull();
    await screen.show({ desktop: desktop({ installing: "0.0.31" }) });
    await screen.show({ desktop: refused });
    const failed = dialog("The update did not finish");
    await expect.element(failed.getByText("T3 Code is still on version 0.0.30.")).toBeVisible();
    // Written for whoever looks into it, and never translated.
    expect(openDialog()!.textContent).not.toContain("The installer refused.");
    await userEvent.click(failed.getByRole("button", { name: "Back to T3 Code" }));
    expect(openDialog()).toBeNull();
  });
});
