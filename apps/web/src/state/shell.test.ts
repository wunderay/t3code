import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import {
  EMPTY_SHELL_STATE,
  type EnvironmentShellState,
  ShellSyncError,
} from "@t3tools/client-runtime/state/shell";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import { environmentCatalog } from "../connection/catalog";
import {
  allEnvironmentShellsBootstrappedAtom,
  createAllEnvironmentProjectSnapshotsReadyAtom,
  environmentShell,
  environmentShellWaitAtom,
  FAILED,
  LOADING,
  shellsAnswerAtom,
  UNREACHABLE,
} from "./shell";

const LOCAL = EnvironmentId.make("local");
const REMOTE = EnvironmentId.make("remote");

function shellState(status: EnvironmentShellState["status"]): EnvironmentShellState {
  return {
    ...EMPTY_SHELL_STATE,
    status,
    snapshot:
      status === "empty"
        ? Option.none()
        : Option.some({
            schemaVersion: 1,
            snapshotSequence: 1,
            projects: [],
            threads: [],
            archivedThreads: [],
          }),
    error: Option.none(),
  };
}

function catalogState(environmentIds: readonly EnvironmentId[]): EnvironmentCatalogState {
  return {
    isReady: true,
    entries: new Map(
      environmentIds.map((environmentId) => [
        environmentId,
        {
          target:
            environmentId === LOCAL
              ? new PrimaryConnectionTarget({
                  environmentId,
                  label: environmentId,
                  httpBaseUrl: `https://${environmentId}.example.test`,
                  wsBaseUrl: `wss://${environmentId}.example.test`,
                })
              : new BearerConnectionTarget({
                  environmentId,
                  connectionId: environmentId,
                  label: environmentId,
                }),
          profile: Option.none(),
          enabled: true,
        },
      ]),
    ),
  };
}

function makeHarness(requiresPrimaryEnvironment = true) {
  const catalog = Atom.make<EnvironmentCatalogState>({ isReady: false, entries: new Map() });
  const shells = Atom.family((_environmentId: EnvironmentId) =>
    Atom.make<EnvironmentShellState>(shellState("empty")),
  );
  const ready = createAllEnvironmentProjectSnapshotsReadyAtom({
    catalogValueAtom: catalog,
    shellStateValueAtom: shells,
    requiresPrimaryEnvironment,
  });
  const registry = AtomRegistry.make();
  return { catalog, shells, ready, registry };
}

describe("project snapshot readiness", () => {
  it("waits for primary discovery even if a persisted remote is already live", () => {
    const { catalog, shells, ready, registry } = makeHarness();
    registry.set(catalog, catalogState([REMOTE]));
    registry.set(shells(REMOTE), shellState("live"));
    expect(registry.get(ready)).toBe(false);

    registry.set(catalog, catalogState([LOCAL, REMOTE]));
    expect(registry.get(ready)).toBe(false);
    registry.set(shells(LOCAL), shellState("live"));
    expect(registry.get(ready)).toBe(true);
    registry.dispose();
  });

  it("allows a hosted client to load projects without a primary environment", () => {
    const { catalog, shells, ready, registry } = makeHarness(false);
    registry.set(catalog, catalogState([REMOTE]));
    expect(registry.get(ready)).toBe(false);
    registry.set(shells(REMOTE), shellState("live"));
    expect(registry.get(ready)).toBe(true);
    registry.dispose();
  });

  it("waits for live snapshots through offline startup and reconnect", () => {
    const { catalog, shells, ready, registry } = makeHarness();
    registry.set(catalog, catalogState([LOCAL, REMOTE]));
    registry.set(shells(LOCAL), shellState("live"));
    expect(registry.get(ready)).toBe(false);

    registry.set(shells(REMOTE), shellState("cached"));
    expect(registry.get(ready)).toBe(false);
    registry.set(shells(REMOTE), shellState("synchronizing"));
    expect(registry.get(ready)).toBe(false);
    registry.set(shells(REMOTE), shellState("live"));
    expect(registry.get(ready)).toBe(true);

    registry.set(shells(REMOTE), shellState("cached"));
    expect(registry.get(ready)).toBe(false);
    registry.set(shells(REMOTE), shellState("live"));
    expect(registry.get(ready)).toBe(true);
    registry.dispose();
  });
});

describe("all environment shells bootstrapped", () => {
  const connectionState = (
    phase: SupervisorConnectionState["phase"],
  ): SupervisorConnectionState => ({
    ...AVAILABLE_CONNECTION_STATE,
    desired: true,
    phase,
  });

  function bootstrapped(
    catalog: EnvironmentCatalogState,
    connections: Partial<Record<EnvironmentId, SupervisorConnectionState>> = {},
    live: readonly EnvironmentId[] = [],
  ): boolean {
    const registry = AtomRegistry.make({
      initialValues: [
        [environmentCatalog.catalogAtom, AsyncResult.success(catalog)],
        ...[...catalog.entries.keys()].flatMap((environmentId) => [
          [
            environmentCatalog.stateAtom(environmentId),
            AsyncResult.success(connections[environmentId] ?? AVAILABLE_CONNECTION_STATE),
          ] as const,
          [
            environmentShell.stateValueAtom(environmentId),
            shellState(live.includes(environmentId) ? "live" : "empty"),
          ] as const,
        ]),
      ],
    });
    try {
      return registry.get(allEnvironmentShellsBootstrappedAtom);
    } finally {
      registry.dispose();
    }
  }

  it("waits for the catalog, primary discovery and each environment's first connection state", () => {
    expect(bootstrapped({ isReady: false, entries: new Map() })).toBe(false);
    expect(bootstrapped(catalogState([REMOTE]), {}, [REMOTE])).toBe(false);
    expect(bootstrapped(catalogState([LOCAL, REMOTE]), {}, [LOCAL])).toBe(false);
    expect(
      bootstrapped(catalogState([LOCAL, REMOTE]), { [REMOTE]: connectionState("connecting") }, [
        LOCAL,
      ]),
    ).toBe(false);
    expect(
      bootstrapped(catalogState([LOCAL, REMOTE]), { [REMOTE]: connectionState("offline") }, [
        LOCAL,
      ]),
    ).toBe(true);
  });

  /** One machine whose connection and shell move, with the atoms kept mounted as a page does. */
  function watchMachine() {
    const stack = new DisposableStack();
    const connection = Atom.make(AsyncResult.success(connectionState("connecting")));
    const shell = Atom.make<EnvironmentShellState>(shellState("empty"));
    const hasSnapshot = Atom.make((get) => Option.isSome(get(shell).snapshot));
    for (const spy of [
      vi.spyOn(environmentCatalog, "stateAtom").mockReturnValue(connection as never),
      vi.spyOn(environmentShell, "stateValueAtom").mockReturnValue(shell),
      vi.spyOn(environmentShell, "hasSnapshotAtom").mockReturnValue(hasSnapshot),
    ]) {
      stack.defer(() => spy.mockRestore());
    }
    const registry = stack.adopt(
      AtomRegistry.make({
        initialValues: [
          [environmentCatalog.catalogAtom, AsyncResult.success(catalogState([LOCAL]))],
        ],
      }),
      (made) => made.dispose(),
    );
    const wait = environmentShellWaitAtom(LOCAL);
    registry.mount(allEnvironmentShellsBootstrappedAtom);
    registry.mount(wait);
    registry.mount(shellsAnswerAtom);
    return {
      connect: (phase: SupervisorConnectionState["phase"], attempt: number) =>
        registry.set(connection, AsyncResult.success({ ...connectionState(phase), attempt })),
      setShell: (next: Partial<EnvironmentShellState>) =>
        registry.set(shell, { ...shellState("empty"), ...next }),
      answered: () => registry.get(allEnvironmentShellsBootstrappedAtom),
      wait: () => registry.get(wait),
      answer: () => registry.get(shellsAnswerAtom),
      [Symbol.dispose]: () => stack.dispose(),
    };
  }

  it("keeps a machine that failed its first tries counted while it retries", () => {
    using machine = watchMachine();
    const seen = (phase: SupervisorConnectionState["phase"], attempt: number) => {
      machine.connect(phase, attempt);
      return [machine.answered(), machine.wait()];
    };
    expect(seen("connecting", 1)).toEqual([false, LOADING]);
    expect(seen("backoff", 2)).toEqual([false, LOADING]);
    expect(seen("connecting", 3)).toEqual([false, LOADING]);
    expect(seen("backoff", 3)).toEqual([true, UNREACHABLE]);
    expect(seen("connecting", 4)).toEqual([true, UNREACHABLE]);
    // Returning to the app starts the attempts over.
    expect(seen("connecting", 1)).toEqual([true, UNREACHABLE]);
    // Connected, its list is on the way again.
    expect(seen("connected", 1)).toEqual([false, LOADING]);
    machine.setShell(shellState("live"));
    expect([machine.answered(), machine.wait()]).toEqual([true, LOADING]);
  });

  it("ends the wait for a shell that failed to load, without calling the list empty", () => {
    using machine = watchMachine();
    machine.connect("connected", 1);
    machine.setShell({ status: "synchronizing" });
    expect(machine.wait()).toBe(LOADING);
    const error = Option.some(new ShellSyncError({ cause: "gone" }));
    machine.setShell({ error });
    // One failure may be a blip, and a retry clears the error while it runs.
    expect(machine.answer()).toBe(LOADING);
    machine.setShell({ status: "synchronizing" });
    expect(machine.answer()).toBe(LOADING);
    machine.setShell({ error });
    expect(machine.answer()).toBe(FAILED);
    machine.setShell({ status: "synchronizing" });
    expect(machine.answer()).toBe(FAILED);
    // A link's project may still be on it.
    expect(machine.answered()).toBe(false);
  });

  it("settles with no environments when no primary is expected", () => {
    vi.stubGlobal("window", { desktopBridge: { getLocalEnvironmentEnabled: () => false } });
    try {
      expect(bootstrapped(catalogState([]))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
