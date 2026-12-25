import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  EMPTY_SHELL_STATE,
  type EnvironmentShellState,
  ShellSyncError,
} from "@t3tools/client-runtime/state/shell";

const fixture = vi.hoisted(() => ({
  appState: "active",
  appStateListeners: new Set<() => void>(),
  widgetInstalled: true,
  widgetListeners: new Set<() => void>(),
  refreshed: [] as string[],
}));

vi.mock("./subscriptionUsageWidgetPresence", () => ({
  subscriptionUsageWidgetPresence: {
    getSnapshot: () => fixture.widgetInstalled,
    subscribe: (listener: () => void) => {
      fixture.widgetListeners.add(listener);
      return () => fixture.widgetListeners.delete(listener);
    },
    refresh: () => Promise.resolve(fixture.widgetInstalled),
  },
}));

vi.mock("react-native", () => ({
  AppState: {
    get currentState() {
      return fixture.appState;
    },
    addEventListener: (_event: string, listener: () => void) => {
      fixture.appStateListeners.add(listener);
      return { remove: () => fixture.appStateListeners.delete(listener) };
    },
  },
  AccessibilityInfo: { addEventListener: vi.fn(), isReduceMotionEnabled: vi.fn() },
}));

vi.mock("../state/atom-registry", async () => {
  const AtomRegistry = await import("effect/reactivity/AtomRegistry");
  return { appAtomRegistry: AtomRegistry.make() };
});

vi.mock("../connection/catalog", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return { environmentCatalog: { catalogValueAtom: Atom.make({ isReady: false }) } };
});

vi.mock("../state/presentation", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    environmentPresentations: { presentationsAtom: Atom.make(new Map<string, unknown>()) },
  };
});

vi.mock("../state/shell", async () => {
  const AsyncResult = await import("effect/reactivity/AsyncResult");
  const Atom = await import("effect/reactivity/Atom");
  const { AVAILABLE_CONNECTION_STATE } = await import("@t3tools/client-runtime/connection");
  const { createShellLoadStepAtom, EMPTY_SHELL_STATE } =
    await import("@t3tools/client-runtime/state/shell");
  const connection = Atom.make(
    AsyncResult.success({ ...AVAILABLE_CONNECTION_STATE, phase: "connected" as const }),
  );
  const stateValueAtom = Atom.family((_id: EnvironmentId) => Atom.make(EMPTY_SHELL_STATE));
  return {
    environmentShell: {
      stateValueAtom,
      loadStepAtom: createShellLoadStepAtom(() => connection, stateValueAtom),
    },
  };
});

vi.mock("../state/server", () => ({
  serverEnvironment: { refreshProviders: { label: "Refresh providers" } },
}));

vi.mock("@t3tools/client-runtime/state/runtime", () => ({
  runAtomCommand: (
    _registry: unknown,
    _command: unknown,
    input: { readonly environmentId: string; readonly input?: { readonly limitsOnly?: boolean } },
  ) => {
    expect(input.input).toEqual({ limitsOnly: true });
    fixture.refreshed.push(input.environmentId);
    return Promise.resolve();
  },
}));

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../state/atom-registry";
import { environmentPresentations } from "../state/presentation";
import { environmentShell } from "../state/shell";
import { installSubscriptionUsageRefresh } from "./useSubscriptionUsage";

const registry = appAtomRegistry as AtomRegistry.AtomRegistry;
const catalogAtom = environmentCatalog.catalogValueAtom as unknown as Atom.Writable<{
  isReady: boolean;
}>;
const presentationsAtom = environmentPresentations.presentationsAtom as unknown as Atom.Writable<
  Map<string, { connection: { phase: string } }>
>;

const shellAtom = (environmentId: EnvironmentId) =>
  environmentShell.stateValueAtom(environmentId) as Atom.Writable<EnvironmentShellState>;
const setShell = (environmentId: EnvironmentId, status: EnvironmentShellState["status"]) =>
  registry.set(shellAtom(environmentId), {
    ...EMPTY_SHELL_STATE,
    status,
    error: status === "empty" ? Option.some(new ShellSyncError({ cause: "gone" })) : Option.none(),
  });

const connected = EnvironmentId.make("env-connected");
const connecting = EnvironmentId.make("env-connecting");
const syncing = EnvironmentId.make("env-syncing");
const failed = EnvironmentId.make("env-failed");

describe("installSubscriptionUsageRefresh", () => {
  it("refreshes connected environments once the catalog is ready and the app is active", async () => {
    fixture.appState = "background";
    fixture.widgetInstalled = true;
    fixture.refreshed = [];
    registry.set(catalogAtom, { isReady: false });
    registry.set(
      presentationsAtom,
      new Map([
        [connected, { connection: { phase: "connected" } }],
        [connecting, { connection: { phase: "connecting" } }],
        [syncing, { connection: { phase: "connected" } }],
        [failed, { connection: { phase: "connected" } }],
      ]),
    );
    setShell(connected, "live");

    const dispose = installSubscriptionUsageRefresh();
    registry.set(catalogAtom, { isReady: true });
    // Backgrounded: nothing refreshes yet.
    expect(fixture.refreshed).toEqual([]);

    fixture.appState = "active";
    for (const listener of fixture.appStateListeners) listener();
    await Promise.resolve();
    expect(fixture.refreshed).toEqual([connected]);

    // A shell that keeps failing never goes live; its quotas still refresh, whatever it retries.
    setShell(failed, "synchronizing");
    setShell(failed, "empty");
    setShell(failed, "synchronizing");
    expect(fixture.refreshed).toEqual([connected]);
    setShell(failed, "empty");
    expect(fixture.refreshed).toEqual([connected, failed]);
    setShell(failed, "synchronizing");
    fixture.refreshed = [];
    const disposeRetrying = installSubscriptionUsageRefresh();
    await Promise.resolve();
    expect(fixture.refreshed).toEqual([connected, failed]);
    disposeRetrying();

    // The refresh waits for the thread list, so it never competes with it on a cold start.
    setShell(syncing, "live");
    expect(fixture.refreshed).toEqual([connected, failed, syncing]);

    dispose();
    expect(fixture.appStateListeners.size).toBe(0);
    expect(fixture.widgetListeners.size).toBe(0);
  });

  it("skips quota refreshes when no SubscriptionUsage widget is installed", async () => {
    fixture.appState = "active";
    fixture.widgetInstalled = false;
    fixture.refreshed = [];
    registry.set(catalogAtom, { isReady: true });
    registry.set(presentationsAtom, new Map([[connected, { connection: { phase: "connected" } }]]));
    setShell(connected, "live");

    const dispose = installSubscriptionUsageRefresh();
    await Promise.resolve();
    expect(fixture.refreshed).toEqual([]);

    fixture.appState = "background";
    for (const listener of fixture.appStateListeners) listener();
    fixture.appState = "active";
    for (const listener of fixture.appStateListeners) listener();
    await Promise.resolve();
    expect(fixture.refreshed).toEqual([]);

    dispose();
    expect(fixture.appStateListeners.size).toBe(0);
    expect(fixture.widgetListeners.size).toBe(0);
  });
});
