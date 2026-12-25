import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import {
  EMPTY_SHELL_STATE,
  type EnvironmentShellState,
  ShellSyncError,
} from "@t3tools/client-runtime/state/shell";
import { scopeRequiredError } from "@t3tools/client-runtime/rpc";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";
import { LoadingThread } from "../components/chat/LoadingThread";
import { IndexDraftLanding } from "../components/IndexDraftLanding";
import { SidebarEmpty } from "../components/sidebar/SidebarLoadingRows";
import { environmentCatalog } from "../connection/catalog";
import { allEnvironmentShellsBootstrappedAtom, environmentShell } from "./shell";

const HERE = EnvironmentId.make("local");
const ASLEEP = EnvironmentId.make("asleep");

const failure = (cause: unknown) => Option.some(new ShellSyncError({ cause }));
/** What a machine's list of threads can be. `failed` is one it will ask for again by itself. */
const LISTS = {
  none: {},
  syncing: { status: "synchronizing" },
  failed: { error: failure(new Error("gone")) },
  refused: { error: failure(scopeRequiredError(AuthOrchestrationReadScope)) },
  live: {
    status: "live",
    snapshot: Option.some({
      schemaVersion: 1,
      snapshotSequence: 1,
      projects: [],
      threads: [],
      archivedThreads: [],
    }),
  },
} satisfies Record<string, Partial<EnvironmentShellState>>;

// What each place shows. The sidebar's button is there whenever its rows are not.
const WAITING = ["rows", "spinner", "bars"] as const;
const UNREACHABLE = ["No threads found", "welcome", "Thread unavailable"] as const;
const FAILED = ["No threads found", "welcome", ""] as const;
// The thread page now waits for the thread itself.
const EMPTY = ["No projects yet", "welcome", "bars"] as const;

type Step = readonly [
  connection: `${SupervisorConnectionState["phase"]} ${number}`,
  list: keyof typeof LISTS,
  shown: readonly [sidebar: string, home: string, thread: string],
];

/**
 * Every connection phase with every state of the list, in the orders the app meets them. Before
 * these states, the sidebar said "No projects yet" in all of them and the thread page was blank;
 * home was blank too until the list was live or the connection offline, blocked or past its
 * second backoff, and then showed the welcome.
 */
const RUNS: Record<string, ReadonlyArray<Step>> = {
  "answers at once": [
    ["available 0", "none", WAITING],
    ["connecting 1", "none", WAITING],
    ["connecting 1", "syncing", WAITING],
    ["connected 1", "none", WAITING],
    ["connected 1", "syncing", WAITING],
    ["connected 1", "live", EMPTY],
  ],
  "connects on a quick retry": [
    ["connecting 1", "syncing", WAITING],
    ["backoff 1", "none", WAITING],
    ["backoff 1", "syncing", WAITING],
    ["connecting 2", "syncing", WAITING],
    ["backoff 2", "none", WAITING],
    ["connecting 3", "syncing", WAITING],
    ["connected 3", "syncing", WAITING],
    ["connected 3", "live", EMPTY],
  ],
  "cannot be reached, then can": [
    ["backoff 2", "none", WAITING],
    ["connecting 3", "syncing", WAITING],
    ["backoff 3", "none", UNREACHABLE],
    ["connecting 4", "syncing", UNREACHABLE],
    ["backoff 4", "syncing", UNREACHABLE],
    // Returning to the app starts the attempts over.
    ["connecting 1", "syncing", UNREACHABLE],
    ["backoff 1", "none", UNREACHABLE],
    ["connecting 2", "syncing", UNREACHABLE],
    ["connected 2", "syncing", WAITING],
    ["connected 2", "live", EMPTY],
  ],
  "is offline for a moment": [
    ["offline 1", "none", UNREACHABLE],
    ["offline 1", "syncing", UNREACHABLE],
    ["offline 1", "failed", UNREACHABLE],
    ["connecting 1", "syncing", UNREACHABLE],
    ["connected 1", "none", WAITING],
    ["connected 1", "syncing", WAITING],
    ["connected 1", "live", EMPTY],
  ],
  "refuses this device": [
    ["blocked 1", "none", UNREACHABLE],
    ["connecting 1", "syncing", UNREACHABLE],
    ["blocked 1", "none", UNREACHABLE],
  ],
  "fails to list its threads once": [
    ["connected 1", "syncing", WAITING],
    ["connected 1", "failed", WAITING],
    ["connected 1", "syncing", WAITING],
    ["connected 1", "live", EMPTY],
  ],
  "keeps failing to list its threads": [
    ["connected 1", "failed", WAITING],
    ["connected 1", "syncing", WAITING],
    ["connected 1", "failed", FAILED],
    ["connected 1", "syncing", FAILED],
    ["connected 1", "failed", FAILED],
    ["backoff 1", "failed", FAILED],
    ["connecting 2", "syncing", FAILED],
    ["connected 2", "syncing", FAILED],
    ["connected 2", "live", EMPTY],
  ],
  "drops the connection as its list fails": [
    ["connected 1", "failed", WAITING],
    // The same failure, still there.
    ["backoff 1", "failed", WAITING],
    ["connecting 2", "failed", WAITING],
    ["connecting 2", "syncing", WAITING],
    ["connected 2", "syncing", WAITING],
    ["connected 2", "live", EMPTY],
  ],
  "refuses to list its threads, which is not asked again": [
    ["connected 1", "syncing", WAITING],
    ["connected 1", "refused", FAILED],
  ],
};

/** The three places, on machines whose connections and lists the test moves. */
async function open(environmentIds: ReadonlyArray<EnvironmentId>, action = true) {
  const connection = Atom.family((_: EnvironmentId) =>
    Atom.keepAlive(Atom.make(AsyncResult.success(AVAILABLE_CONNECTION_STATE))),
  );
  const shell = Atom.family((_: EnvironmentId) =>
    Atom.keepAlive(Atom.make<EnvironmentShellState>(EMPTY_SHELL_STATE)),
  );
  const hasSnapshot = Atom.family((id: EnvironmentId) =>
    Atom.make((get) => Option.isSome(get(shell(id)).snapshot)),
  );
  const stack = new AsyncDisposableStack();
  for (const spy of [
    vi.spyOn(environmentShell, "stateValueAtom").mockImplementation(shell),
    vi.spyOn(environmentShell, "hasSnapshotAtom").mockImplementation(hasSnapshot),
    vi.spyOn(environmentCatalog, "stateAtom").mockImplementation(connection as never),
  ]) {
    stack.defer(() => spy.mockRestore());
  }
  const target = { httpBaseUrl: "http://here.test", wsBaseUrl: "ws://here.test" };
  const entries = new Map(
    environmentIds.map((environmentId) => [
      environmentId,
      {
        target:
          environmentId === HERE
            ? new PrimaryConnectionTarget({ environmentId, label: environmentId, ...target })
            : new BearerConnectionTarget({
                environmentId,
                label: environmentId,
                connectionId: environmentId,
              }),
        profile: Option.none(),
        enabled: true,
      },
    ]),
  );
  const { catalogValueAtom } = environmentCatalog;
  Object.assign(environmentCatalog, { catalogValueAtom: Atom.make({ isReady: true, entries }) });
  stack.defer(() => void Object.assign(environmentCatalog, { catalogValueAtom }));
  const registry = stack.adopt(AtomRegistry.make(), (made) => made.dispose());
  const Settled = () => <i>{String(useAtomValue(allEnvironmentShellsBootstrappedAtom))}</i>;
  const screen = stack.use(
    await render(
      <RegistryContext value={registry}>
        <div data-testid="sidebar">
          <SidebarEmpty text="No projects yet" action={action && "Add"} />
        </div>
        <div data-testid="home">
          <IndexDraftLanding holdDraft={false} />
        </div>
        <div data-testid="thread">
          <LoadingThread environmentId={environmentIds.at(-1)!} />
        </div>
        <Settled />
      </RegistryContext>,
    ),
  );
  const within = (place: string) => screen.container.querySelector(`[data-testid=${place}]`)!;
  const waits = (place: string) => within(place).querySelector("[role=status]") !== null;
  const text = (place: string, ...known: ReadonlyArray<string>) =>
    known.find((part) => within(place).textContent.includes(part)) ?? within(place).textContent;
  return {
    move: (id: EnvironmentId, connected: Step[0], list: keyof typeof LISTS) =>
      act(() => {
        const [phase, attempt] = connected.split(" ") as [
          SupervisorConnectionState["phase"],
          string,
        ];
        registry.set(
          connection(id),
          AsyncResult.success({
            ...AVAILABLE_CONNECTION_STATE,
            desired: true,
            phase,
            attempt: Number(attempt),
          }),
        );
        registry.set(shell(id), { ...EMPTY_SHELL_STATE, ...LISTS[list] });
      }),
    button: () => within("sidebar").querySelector("button") !== null,
    settled: () => screen.container.querySelector("i")!.textContent === "true",
    shown: () => [
      waits("sidebar") ? "rows" : text("sidebar", "No projects yet", "No threads found"),
      waits("home")
        ? "spinner"
        : text("home", "What should we work on?").replace("What should we work on?", "welcome"),
      waits("thread") ? "bars" : text("thread", "Thread unavailable"),
    ],
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

it.each(Object.entries(RUNS))("a machine that %s", async (_, steps) => {
  await using app = await open([HERE]);
  const seen = [];
  for (const [connection, list] of steps) {
    await app.move(HERE, connection, list);
    seen.push([connection, list, app.shown()]);
    expect(app.button()).toBe(app.shown()[0] !== "rows");
  }
  expect(seen).toEqual(steps);
});

it("offers a project at once while a second machine is asleep, and claims no empty list", async () => {
  const claims = async (action: boolean) => {
    await using app = await open([HERE, ASLEEP], action);
    await app.move(HERE, "connected 1", "live");
    const seen = [];
    for (const step of ["connecting 1", "backoff 2", "backoff 3", "connecting 4"] as const) {
      await app.move(ASLEEP, step, "none");
      seen.push([app.shown()[0], app.button(), app.settled()]);
    }
    await app.move(ASLEEP, "connected 4", "live");
    return [...seen, [app.shown()[0], app.button(), app.settled()]];
  };
  expect(await claims(true)).toEqual([
    ["Add", true, false],
    ["Add", true, false],
    ["No threads found", true, true],
    ["No threads found", true, true],
    ["No projects yet", true, true],
  ]);
  // With projects but no threads there is nothing to offer, only threads to wait for.
  expect(await claims(false)).toEqual([
    ["rows", false, false],
    ["rows", false, false],
    ["No threads found", false, true],
    ["No threads found", false, true],
    ["No projects yet", false, true],
  ]);
});
