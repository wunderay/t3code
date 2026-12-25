import { RegistryContext } from "@effect/atom-react";
import { AuthOrchestrationReadScope, AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { LiveBuildError, type LiveBuildStatus } from "@t3tools/contracts/liveBuilds";
import * as Cause from "effect/Cause";
import * as Equal from "effect/Equal";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { type ComponentProps } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render, stubGlobal } from "../../test/render";
import { createClientSwap } from "../lib/clientSwap";
import { environmentSummaries } from "../state/presentation";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { serverEnvironment } from "../state/server";
import { environmentSession } from "../state/session";
import { followed, LiveBuildCoordinator, LiveBuildToast, TabClient } from "./LiveBuildCoordinator";
import { ToastProvider, toastManager } from "./ui/toast";

const hash = "0123456789abcdef";
const build = { hash, folder: "/checkout/dist", clientHash: "c1ie" };
const idle: LiveBuildStatus = { running: null, change: null, problem: null, finishing: 0 };
const asking: LiveBuildStatus = { ...idle, change: { build, step: "approval", asked: 1 } };
const question = page.getByText("Run a new build of T3 Code on Laptop?");

async function setup(refusal?: string, sent?: Promise<void>) {
  const answers: Array<unknown> = [];
  const clients: Array<string> = [];
  const answer: ComponentProps<typeof LiveBuildToast>["answer"] = async (input) => {
    answers.push(input);
    await sent;
    return refusal === undefined
      ? AsyncResult.success(undefined)
      : AsyncResult.failure(Cause.fail(new LiveBuildError({ reason: refusal })));
  };
  const ui = (status: LiveBuildStatus) => (
    <ToastProvider>
      <LiveBuildToast
        label="Laptop"
        status={status}
        answer={answer}
        allowClient={async (client) => void clients.push(client)}
      />
    </ToastProvider>
  );
  let told = idle;
  const screen = await render(ui(told));
  return {
    answers,
    /** What the desktop app heard was allowed. */
    clients,
    /** Like the `liveBuild` atom, passes on only a status that says something else. */
    tell: (status: LiveBuildStatus) => {
      if (!Equal.equals(told, status)) told = status;
      return screen.rerender(ui(told));
    },
    [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose](),
  };
}

it("asks once for a build, with where it comes from, and sends the answer", async () => {
  await using server = await setup();
  await server.tell(asking);
  await expect.element(question).toBeVisible();
  await expect
    .element(page.getByText(/It is build 0123456789ab from \/checkout\/dist/))
    .toBeVisible();
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => server.answers).toEqual([{ hash, approve: true }]);
  expect(server.clients).toEqual([hash, "c1ie"]);
  await expect.element(question).not.toBeInTheDocument();
});

it("asks only for a machine whose terminal this app may use", async () => {
  const machines = [
    { label: "Laptop", scope: AuthTerminalOperateScope },
    { label: "Shared", scope: AuthOrchestrationReadScope },
  ].map((machine) => ({ ...machine, environmentId: EnvironmentId.make(machine.label) }));
  const registry = AtomRegistry.make({
    initialValues: [
      Atom.initialValue(environmentSummaries.identitiesAtom, machines),
      ...machines.flatMap(({ environmentId, scope }) => [
        Atom.initialValue(
          environmentSession.sessionStateAtom(environmentId),
          AsyncResult.success({ authenticated: true, scopes: [scope] } as never),
        ),
        Atom.initialValue(serverEnvironment.liveBuild(environmentId), AsyncResult.success(asking)),
      ]),
    ],
  });
  await using _app = await render(
    <RegistryContext value={registry}>
      <ToastProvider>
        <LiveBuildCoordinator />
      </ToastProvider>
    </RegistryContext>,
  );
  await expect.element(question).toBeVisible();
  expect(page.getByText("Run a new build of T3 Code on Shared?").elements()).toHaveLength(0);
  registry.dispose();
});

it("asks again for a build that is applied again after the question was closed", async () => {
  await using server = await setup();
  await server.tell(asking);
  await page.getByRole("button", { name: "Dismiss notification" }).click();
  await expect.element(question).not.toBeInTheDocument();
  await server.tell({ ...idle, change: { build, step: "approval", asked: 2 } });
  await expect.element(question).toBeVisible();
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => server.answers).toEqual([{ hash, approve: true }]);
});

it("sends a refusal, and says when an answer did not arrive", async () => {
  await using server = await setup("That build no longer waits.");
  await server.tell(asking);
  await page.getByRole("button", { name: "Deny" }).click();
  await expect.poll(() => server.answers).toEqual([{ hash, approve: false }]);
  expect(server.clients).toEqual([]);
  await expect.element(page.getByText("Could not answer for the build")).toBeVisible();
  await expect.element(page.getByText("That build no longer waits.")).toBeVisible();
  // The build still waits, so the answer can be given again.
  await expect.element(question).not.toBeInTheDocument();
  await server.tell({ ...asking, finishing: 1 });
  await page.getByRole("button", { name: "Allow" }).click();
  await expect.poll(() => server.answers.at(-1)).toEqual({ hash, approve: true });
});

it("does not offer an answer that failed once the build no longer waits", async () => {
  const sent = Promise.withResolvers<void>();
  await using server = await setup("The connection was lost.", sent.promise);
  await server.tell(asking);
  await page.getByRole("button", { name: "Allow" }).click();
  await server.tell({ ...idle, running: build });
  sent.resolve();
  await expect.element(page.getByText("The connection was lost.")).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Allow" })).not.toBeInTheDocument();
});

it("takes the question back once it was answered elsewhere", async () => {
  await using server = await setup();
  await server.tell(asking);
  await expect.element(question).toBeVisible();
  await server.tell({ ...idle, change: { build, step: "trial" } });
  await expect.element(question).not.toBeInTheDocument();
});

it("says why a change it watched did not happen, and nothing about an earlier one", async () => {
  await using server = await setup();
  const problem = "The build failed its trial.";
  await server.tell({ ...idle, problem: "An earlier one failed." });
  await server.tell(asking);
  await expect.element(question).toBeVisible();
  expect(page.getByText("An earlier one failed.").elements()).toHaveLength(0);
  await server.tell({ ...idle, problem, finishing: 1 });
  await expect.element(page.getByText(problem)).toBeVisible();
  using close = vi.spyOn(toastManager, "close");
  await server.tell({ ...idle, problem });
  expect(close).not.toHaveBeenCalled();
  await server.tell({ ...idle, change: { build, step: "trial" } });
  await expect.element(page.getByText(problem)).not.toBeInTheDocument();
});

describe("a browser tab", () => {
  /** A page of the client `own`, on a server that gives out `served`. */
  async function openTab(own: string) {
    const swap = createClientSwap();
    const work = { unsaved: false };
    swap.holdClientSwapWhile(() => work.unsaved);
    const stop = swap.startClientSwap();
    const link = document.createElement("link");
    link.setAttribute("href", `/assets/${own}.js`);
    document.head.append(link);
    const server = { served: own };
    const fetched = vi
      .spyOn(window, "fetch")
      .mockImplementation(
        async () =>
          new Response(`<script type="module" src="/assets/${server.served}.js"></script>`),
      );
    const reload = vi.fn();
    const ui = (build: string | null) => (
      <ToastProvider>
        <TabClient build={build} reload={reload} />
      </ToastProvider>
    );
    const screen = await render(ui(null));
    return {
      work,
      server,
      fetched,
      /** How often it asked for the page. The app around it sends other requests. */
      compared: () => fetched.mock.calls.filter(([url]) => url === "/").length,
      reload,
      /** The server says which build it runs. */
      runs: (build: string | null) => screen.rerender(ui(build)),
      async [Symbol.asyncDispose]() {
        await screen[Symbol.asyncDispose]();
        stop();
        link.remove();
        fetched.mockRestore();
        followed.build = null;
        sessionStorage.clear();
      },
    };
  }
  const notice = page.getByText("T3 Code was changed");

  it("asks its server nothing while no build was applied", async () => {
    await using tab = await openTab("installed");
    await tab.runs(null);
    expect(tab.fetched).not.toHaveBeenCalled();
  });

  it("reloads once for a build with another client, and not for one with its own", async () => {
    await using tab = await openTab("installed");
    await tab.runs("server-only");
    await expect.poll(() => tab.fetched.mock.settledResults.length).toBe(1);
    expect(tab.reload).not.toHaveBeenCalled();

    tab.server.served = "changed";
    await tab.runs("both");
    await expect.poll(() => tab.reload.mock.calls.length).toBe(1);
    // This page stands for one a proxy kept old: it does not reload for the same client again.
    await tab.runs("server-only");
    await expect.poll(() => followed.build).toBe("server-only");
    await expect.element(notice).not.toBeInTheDocument();
    expect(tab.reload).toHaveBeenCalledTimes(1);
  });

  it("waits while a reload would lose something, and says so", async () => {
    await using tab = await openTab("installed");
    tab.work.unsaved = true;
    tab.server.served = "changed";
    await tab.runs("both");
    await expect.element(notice).toBeVisible();
    expect(tab.reload).not.toHaveBeenCalled();
    tab.work.unsaved = false;
    await expect.poll(() => tab.reload.mock.calls.length, { timeout: 10_000 }).toBe(1);
    expect(tab.fetched).toHaveBeenCalledTimes(1);
  });

  it("stays when the build is rolled back before it reloaded", async () => {
    await using tab = await openTab("installed");
    tab.work.unsaved = true;
    tab.server.served = "changed";
    await tab.runs("both");
    await expect.element(notice).toBeVisible();
    tab.server.served = "installed";
    await tab.runs(null);
    await expect.element(notice).not.toBeInTheDocument();
    expect(tab.fetched.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    tab.work.unsaved = false;
    await tab.runs("server-only");
    await expect.poll(() => tab.fetched.mock.settledResults.length).toBe(2);
    expect(tab.reload).not.toHaveBeenCalled();
  });

  /** The app, connected to one server that says `status`. */
  function appOn(status: Partial<LiveBuildStatus>) {
    const laptop = EnvironmentId.make("Laptop");
    const registry = AtomRegistry.make({
      initialValues: [
        Atom.initialValue(environmentSummaries.identitiesAtom, []),
        Atom.initialValue(primaryEnvironmentIdAtom, laptop),
        Atom.initialValue(
          serverEnvironment.liveBuild(laptop),
          AsyncResult.success({ ...idle, ...status }),
        ),
      ],
    });
    return (
      <RegistryContext value={registry}>
        <LiveBuildCoordinator />
      </RegistryContext>
    );
  }

  it("compares its client again after a build it was loaded during is taken back", async () => {
    using _bridge = stubGlobal("desktopBridge", undefined);
    await using tab = await openTab("installed");
    await using app = await render(appOn({ change: { build, step: "handover" } }));
    expect(tab.compared()).toBe(0);
    await app.rerender(appOn({ problem: "The build stopped answering." }));
    expect(tab.compared()).toBe(1);
  });

  it.each([
    { name: "follows its server", status: { running: build }, asked: 1 },
    {
      name: "leaves the desktop's window to the desktop app",
      isDesktop: true,
      status: { running: build },
      asked: 0,
    },
    { name: "follows its server back to the installed client", status: {}, asked: 1 },
    {
      name: "stays while a restarted server hands over to its build again",
      status: { change: { build, step: "handover" } },
      asked: 0,
    },
  ] satisfies ReadonlyArray<{
    name: string;
    isDesktop?: boolean;
    status: Partial<LiveBuildStatus>;
    asked: number;
  }>)("$name", async ({ isDesktop, status, asked }) => {
    using _bridge = stubGlobal("desktopBridge", isDesktop ? {} : undefined);
    await using tab = await openTab("installed");
    followed.build = "before";
    await using _app = await render(appOn(status));
    expect(tab.compared()).toBe(asked);
  });
});
