import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import {
  type WorkspaceEnvironment,
  type WorkspaceState,
  projectWorkspaceState,
} from "../../state/workspaceModel";
import { deriveHomeEmptyState } from "./home-empty-state";
import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentCatalogState } from "@t3tools/client-runtime/state/connections";
import { createEnvironmentPresentationAtoms } from "@t3tools/client-runtime/state/presentation";
import {
  createEnvironmentShellSummaryAtom,
  createShellLoadStepAtom,
  EMPTY_SHELL_STATE,
  type EnvironmentShellState,
  ShellSyncError,
} from "@t3tools/client-runtime/state/shell";
import { awaitsThreads, everyMachineAnswered } from "@t3tools/client-runtime/state/workspace";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import { createWorkspaceConnectionAtoms } from "../../state/workspace-connection-atoms";
import { workspaceConnectionStatusPresentation } from "./workspace-connection-status";

function connectingEnvironment(
  connectionState: "connecting" | "reconnecting",
  connectionError: string | null,
): WorkspaceEnvironment {
  return {
    environmentId: EnvironmentId.make("environment-1"),
    environmentLabel: "corex",
    displayUrl: "",
    isRelayManaged: false,
    isEnabled: true,
    isPinned: false,
    connectionState,
    connectionError,
    connectionErrorTraceId: null,
  };
}

function workspaceState(overrides: Partial<WorkspaceState> = {}): WorkspaceState {
  return {
    isLoadingConnections: false,
    hasConnections: true,
    hasLoadedShellSnapshot: true,
    hasPendingShellSnapshot: false,
    hasSyncingConnectedEnvironment: false,
    hasReadyEnvironment: true,
    hasConnectingEnvironment: false,
    connectingEnvironments: [],
    connectionState: "connected",
    connectionError: null,
    hasFailedShell: false,
    networkStatus: "online",
    ...overrides,
  };
}

const RETAINED_FAILURE = "Environment did not respond before the connection timeout.";
const reconnecting = connectingEnvironment("reconnecting", RETAINED_FAILURE);
const connecting = connectingEnvironment("connecting", null);

describe("home empty state", () => {
  it.each([
    [
      "waits for a connected environment's first shell snapshot",
      workspaceState({
        hasLoadedShellSnapshot: false,
        hasPendingShellSnapshot: true,
        hasSyncingConnectedEnvironment: true,
      }),
      0,
      { title: "Loading threads", loading: true, showsAddEnvironment: false },
    ],
    [
      "does not wait on retries while the device is offline",
      workspaceState({
        hasPendingShellSnapshot: true,
        hasReadyEnvironment: false,
        hasConnectingEnvironment: true,
        connectingEnvironments: [reconnecting],
        connectionState: "offline",
        networkStatus: "offline",
      }),
      1,
      { title: "No threads yet", loading: false, showsAddEnvironment: true },
    ],
  ] as const)("%s", (_name, state, projectCount, expected) => {
    const { title, loading, showsAddEnvironment } = deriveHomeEmptyState(state, projectCount);
    expect({ title, loading, showsAddEnvironment }).toEqual(expected);
  });
});

describe("awaiting threads", () => {
  it.each([
    ["saved connections are loading", { isLoadingConnections: true }, "waits"],
    ["a machine is on its first try to connect", { connectingEnvironments: [connecting] }, "waits"],
    ["a connected machine is syncing", { hasSyncingConnectedEnvironment: true }, "waits"],
    ["every machine has answered", {}, "empty"],
    ["a connected machine could not list", { hasFailedShell: true }, "unknown"],
    [
      "a machine retries after a failure",
      { connectingEnvironments: [reconnecting], connectionError: RETAINED_FAILURE },
      "unknown",
    ],
    [
      "one machine failed and another is on its first try",
      {
        connectingEnvironments: [reconnecting, connecting],
        connectionError: RETAINED_FAILURE,
      },
      "waits",
    ],
    [
      "one machine failed and another is syncing",
      { hasSyncingConnectedEnvironment: true, connectionError: RETAINED_FAILURE },
      "waits",
    ],
    [
      "the device is offline",
      { connectingEnvironments: [connecting], networkStatus: "offline" as const },
      "unknown",
    ],
  ])("%s", (_name, overrides, expected) => {
    const state = workspaceState(overrides);
    expect(awaitsThreads(state) ? "waits" : everyMachineAnswered(state) ? "empty" : "unknown").toBe(
      expected,
    );
  });
});

describe("a connected machine whose thread list keeps failing", () => {
  const FIRST = EnvironmentId.make("first");
  const SECOND = EnvironmentId.make("second");
  const listed = {
    schemaVersion: 1,
    snapshotSequence: 1,
    projects: [],
    threads: [],
    archivedThreads: [],
  };
  const SYNC: Partial<EnvironmentShellState> = { status: "synchronizing" };
  const FAIL: Partial<EnvironmentShellState> = {
    error: Option.some(new ShellSyncError({ cause: "gone" })),
  };
  const LIVE: Partial<EnvironmentShellState> = { status: "live", snapshot: Option.some(listed) };

  /** What the sidebar, the home screen and the header say, with the workspace kept on screen. */
  function watch(...ids: ReadonlyArray<EnvironmentId>) {
    const entries = ids.map((id) => {
      const target = new BearerConnectionTarget({ environmentId: id, connectionId: id, label: id });
      return [id, { target, profile: Option.none(), enabled: true }] as const;
    });
    const catalogValueAtom = Atom.make<EnvironmentCatalogState>({
      isReady: true,
      entries: new Map(entries),
    });
    const supervisor = (phase: SupervisorConnectionState["phase"]) =>
      AsyncResult.success({ ...AVAILABLE_CONNECTION_STATE, desired: true, attempt: 1, phase });
    const stateAtom = Atom.family((_: EnvironmentId) => Atom.make(supervisor("connected")));
    const shellStateValueAtom = Atom.family((_: EnvironmentId) => Atom.make(EMPTY_SHELL_STATE));
    const connections = createWorkspaceConnectionAtoms({
      catalogValueAtom,
      networkStatusValueAtom: Atom.make("online" as const),
      presentationAtom: createEnvironmentPresentationAtoms({
        catalogValueAtom,
        stateAtom,
        serverConfigValueAtom: () => Atom.make(null),
      }).presentationAtom,
    });
    const summaryAtom = createEnvironmentShellSummaryAtom({
      catalogValueAtom,
      shellStateValueAtom,
      shellLoadStepAtom: createShellLoadStepAtom(stateAtom, shellStateValueAtom),
      leftOutEnvironmentIdsAtom: connections.leftOutEnvironmentIdsAtom,
    });
    const workspaceStateAtom = Atom.make((get) =>
      projectWorkspaceState({
        isReady: true,
        networkStatus: "online",
        environments: get(connections.environmentsAtom),
        shellSummary: get(summaryAtom),
      }),
    );
    const registry = AtomRegistry.make();
    registry.mount(workspaceStateAtom);
    const seen = () => {
      const state = registry.get(workspaceStateAtom);
      return [
        awaitsThreads(state) ? "skeleton" : everyMachineAnswered(state) ? "empty" : "unavailable",
        deriveHomeEmptyState(state, 1).title,
        workspaceConnectionStatusPresentation(state)?.label ?? null,
      ];
    };
    return {
      connect: (id: EnvironmentId, phase: SupervisorConnectionState["phase"]) => {
        registry.set(stateAtom(id), supervisor(phase));
        return seen();
      },
      shell: (id: EnvironmentId, next: Partial<EnvironmentShellState>) => {
        registry.set(shellStateValueAtom(id), { ...EMPTY_SHELL_STATE, ...next });
        return seen();
      },
      [Symbol.dispose]: () => registry.dispose(),
    };
  }
  const waits = ["skeleton", "Loading threads", "Loading threads..."];
  const ended = ["unavailable", "Environment unavailable", null];
  const empty = ["empty", "No threads yet", null];

  it("ends the wait at the second failure, until the list arrives or a new connection", () => {
    using machine = watch(FIRST);
    const steps = [SYNC, FAIL, SYNC, FAIL, SYNC, FAIL, SYNC];
    const failing = [waits, waits, waits, ended, ended, ended, ended];
    expect(steps.map((next) => machine.shell(FIRST, next))).toEqual(failing);
    expect(machine.shell(FIRST, LIVE)).toEqual(empty);

    expect(steps.map((next) => machine.shell(FIRST, next))).toEqual(failing);
    expect(machine.connect(FIRST, "connecting")[0]).toBe("skeleton");
    expect(machine.connect(FIRST, "connected")).toEqual(waits);
    expect(machine.shell(FIRST, FAIL)).toEqual(waits);
  });

  it("ends the wait at a refusal that came before the connection was ready", () => {
    using machine = watch(FIRST);
    const refusal = new EnvironmentAuthorizationError({
      requiredScope: "orchestration:read",
      message: "Refused",
    });
    const refused = { error: Option.some(new ShellSyncError({ cause: refusal })) };
    const refuse = () => {
      machine.connect(FIRST, "backoff");
      machine.connect(FIRST, "connecting");
      machine.shell(FIRST, SYNC);
      expect(machine.shell(FIRST, refused)[0]).toBe("skeleton");
    };
    // The shell clears it once connected, and does not try again. Either may show first.
    refuse();
    machine.connect(FIRST, "connected");
    expect(machine.shell(FIRST, SYNC)).toEqual(ended);
    refuse();
    machine.shell(FIRST, SYNC);
    expect(machine.connect(FIRST, "connected")).toEqual(ended);
    // Another connection may be allowed.
    machine.connect(FIRST, "backoff");
    machine.connect(FIRST, "connecting");
    expect(machine.connect(FIRST, "connected")).toEqual(waits);
  });

  it("shows one machine still loading and one failed for good, whichever comes first", () => {
    using machines = watch(FIRST, SECOND);
    machines.shell(SECOND, SYNC);
    const failing = [SYNC, FAIL, SYNC, FAIL, SYNC].map((next) => machines.shell(FIRST, next));
    expect(failing).toEqual(failing.map(() => waits));
    expect(machines.shell(SECOND, LIVE)).toEqual(["unavailable", "Environment unavailable", null]);
    expect(machines.shell(FIRST, FAIL)[0]).toBe("unavailable");
    expect(machines.shell(FIRST, SYNC)[0]).toBe("unavailable");
    expect(machines.shell(SECOND, SYNC)[0]).toBe("skeleton");
    expect(machines.shell(SECOND, LIVE)[0]).toBe("unavailable");
    expect(machines.shell(FIRST, LIVE)).toEqual(empty);
  });
});
