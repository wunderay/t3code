import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { LiveBuildError, type LiveBuildStatus } from "@t3tools/contracts/liveBuilds";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { DesktopAppRows, LiveBuildSection } from "./LiveBuildSettings";

const idle: LiveBuildStatus = { running: null, change: null, problem: null, finishing: 0 };
const build = { hash: "0123456789abcdef", folder: "/checkout/dist" };
const older = { hash: "fedcba9876543210", folder: "/older/dist" };

async function show(status: LiveBuildStatus, refusal?: string) {
  let rollbacks = 0;
  const screen = await render(
    <LiveBuildSection
      environmentId={EnvironmentId.make("laptop")}
      label="Laptop"
      status={status}
      rollback={async () => {
        rollbacks += 1;
        return refusal === undefined
          ? AsyncResult.success(undefined)
          : AsyncResult.failure(Cause.fail(new LiveBuildError({ reason: refusal })));
      }}
    />,
  );
  return {
    screen,
    rollbacks: () => rollbacks,
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
}

it("shows nothing while no build was applied", async () => {
  await using shown = await show(idle);
  expect(shown.screen.container.textContent).toBe("");
});

it("says what runs, what it replaced and which threads are left on that, and rolls back", async () => {
  await using shown = await show(
    {
      ...idle,
      running: build,
      before: older,
      finishing: 1,
      oldThreads: [ThreadId.make("thread-a"), ThreadId.make("thread-b")],
    },
    "T3 Code is still busy with the last change.",
  );
  const { screen } = shown;
  await expect.element(screen.getByText("Build 0123456789ab runs")).toBeVisible();
  await expect
    .element(
      screen.getByText("From /checkout/dist. It replaced build fedcba987654 from /older/dist."),
    )
    .toBeVisible();
  await expect
    .element(screen.getByRole("link", { name: "thread-b" }))
    .toHaveAttribute("href", "/laptop/thread-b");
  await screen.getByRole("button", { name: "Roll back" }).click();
  expect(shown.rollbacks()).toBe(1);
  await expect
    .element(screen.getByText("T3 Code is still busy with the last change."))
    .toBeVisible();
});

it("offers no second change while one is under way, and says why the last did not happen", async () => {
  await using changing = await show({
    ...idle,
    running: build,
    before: null,
    change: { build: null, step: "handover" },
  });
  await expect
    .element(changing.screen.getByText("From /checkout/dist. It replaced the installed version."))
    .toBeVisible();
  await expect.element(changing.screen.getByRole("button", { name: "Roll back" })).toBeDisabled();

  await using failed = await show({ ...idle, problem: "The build failed its trial." });
  await expect.element(failed.screen.getByText("The installed version runs")).toBeVisible();
  await expect.element(failed.screen.getByText("The build failed its trial.")).toBeVisible();
  expect(failed.screen.getByRole("button").elements()).toHaveLength(0);
});

it("says what of a build the desktop app does not run", async () => {
  await using screen = await render(
    <DesktopAppRows problem="You did not allow the changed desktop app." fixed={["electron"]} />,
  );
  await expect
    .element(screen.getByText("You did not allow the changed desktop app."))
    .toBeVisible();
  await expect.element(screen.getByText("Some changes need an install")).toBeVisible();
  await expect.element(screen.getByRole("listitem")).toHaveTextContent("electron");
});
