import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerConfig } from "@t3tools/contracts/server";
import * as Effect from "effect/Effect";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionBlockedError,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { serverUpdateStateAtom, type ServerUpdateState } from "./server.ts";
import { createServerUpdateStartedAtom } from "./shell.ts";
import {
  createServerUpdateScreenAtoms,
  nextServerUpdateRuns,
  serverUpdateScreen,
  serverUpdateScreenText,
  type ServerUpdateRun,
  type UpdatingMachine,
} from "./updateScreen.ts";

const MINUTE = 60_000;
const OLD = "0.0.30";
const NEW = "0.0.31";
const idle: ServerUpdateState = { status: "idle" };
const running = (stage: "downloading" | "installing" | "resuming"): ServerUpdateState => ({
  status: "running",
  stage,
  fromVersion: OLD,
  targetVersion: NEW,
});
const failed: ServerUpdateState = {
  status: "failed",
  stage: "resuming",
  message: "The new version could not start.",
  fromVersion: OLD,
  targetVersion: NEW,
};

const laptop = (overrides: Partial<UpdatingMachine> = {}): UpdatingMachine => ({
  environmentId: EnvironmentId.make("laptop"),
  label: "Laptop",
  connection: "connected",
  serverVersion: OLD,
  ownUpdate: idle,
  notice: null,
  ...overrides,
});
const desktop = (
  connection: UpdatingMachine["connection"],
  overrides: Partial<UpdatingMachine> = {},
) =>
  laptop({
    environmentId: EnvironmentId.make("desktop"),
    label: "Desktop",
    connection,
    ...overrides,
  });

/** Plays machine states at their times and returns the screen after the last one. */
function play(
  steps: ReadonlyArray<readonly [at: number, ...machines: ReadonlyArray<UpdatingMachine>]>,
  hide?: (run: ServerUpdateRun) => boolean,
) {
  let runs: ReadonlyArray<ServerUpdateRun> = [];
  let hiddenRunId: string | null = null;
  let now = 0;
  for (const [at, ...machines] of steps) {
    now = at;
    runs = nextServerUpdateRuns(runs, { machines, hiddenRunId, now });
    const closed = runs.find((run) => !run.hidden && hide?.(run));
    if (closed !== undefined) {
      hiddenRunId = closed.id;
      runs = nextServerUpdateRuns(runs, { machines, hiddenRunId, now });
    }
  }
  return serverUpdateScreen(runs, now);
}

const own = (overrides: Partial<UpdatingMachine> = {}) =>
  laptop({ ownUpdate: running("resuming"), ...overrides });
const told = (overrides: Partial<UpdatingMachine> = {}) => laptop({ notice: NEW, ...overrides });
const away = { connection: "restarting" } as const;

describe("server update screen", () => {
  it.each([
    ["this client started", own],
    ["another client started", told],
  ])("shows an update that %s while its server is away", (_name, machine) => {
    expect(play([[1, machine()]])).toBeNull();
    expect(
      play([
        [1, machine()],
        [100, machine(away)],
        [700, machine(away)],
      ]),
    ).toMatchObject({
      kind: "updating",
      label: "Laptop",
      fromVersion: OLD,
      targetVersion: NEW,
      slow: false,
    });
  });

  it("says after two minutes that a long wait is normal", () => {
    const start = [
      [1, told()],
      [100, told(away)],
      [700, told(away)],
    ] as const;
    expect(play([...start, [100 + 2 * MINUTE, told(away)]])).toMatchObject({
      kind: "updating",
      slow: true,
    });
  });

  it("does not flash for a server that is back within half a second", () => {
    expect(
      play([
        [1, told()],
        [100, told(away)],
        [599, told(away)],
      ]),
    ).toBeNull();
    expect(
      play([
        [1, told()],
        [100, told(away)],
        [400, laptop({ serverVersion: NEW })],
      ]),
    ).toBeNull();
  });

  it("stays away from a crash and from a download in the background", () => {
    expect(
      play([
        [1, laptop()],
        [100, laptop(away)],
        [MINUTE, laptop(away)],
      ]),
    ).toBeNull();
    for (const stage of ["downloading", "installing"] as const) {
      const machine = { ownUpdate: running(stage) };
      expect(
        play([
          [1, laptop(machine)],
          [100, laptop({ ...machine, ...away })],
          [MINUTE, laptop({ ...machine, ...away })],
        ]),
      ).toBeNull();
    }
  });

  it("does not blame the update for this device's own lost network", () => {
    const offline = { connection: "offline" } as const;
    expect(
      play([
        [1, told()],
        [100, told(offline)],
        [MINUTE, told(offline)],
      ]),
    ).toBeNull();
    expect(
      play([
        [1, told()],
        [100, told(away)],
        [700, told(away)],
        [800, told(offline)],
      ]),
    ).toBeNull();
  });

  it("leaves the app usable while another machine is connected", () => {
    const steps = (connection: UpdatingMachine["connection"]) =>
      [
        [1, told(), desktop(connection)],
        [100, told(away), desktop(connection)],
        [700, told(away), desktop(connection)],
      ] as const;
    expect(play(steps("connected"))).toBeNull();
    expect(play(steps("restarting"))).toMatchObject({ kind: "updating", label: "Laptop" });
    // The other machine leaves, then comes back.
    expect(play([...steps("connected"), [900, told(away), desktop("restarting")]])).toMatchObject({
      kind: "updating",
    });
    expect(play([...steps("restarting"), [900, told(away), desktop("connected")]])).toBeNull();
  });

  it("goes away when the server is back on another version", () => {
    for (const machine of [own, told]) {
      expect(
        play([
          [1, machine()],
          [100, machine(away)],
          [700, machine(away)],
          [900, laptop({ serverVersion: NEW })],
        ]),
      ).toBeNull();
    }
  });

  it("gives the reason of this client's own failed update until it is read", () => {
    const steps = [
      [1, own()],
      [100, own(away)],
      [700, own(away)],
      [900, laptop({ ownUpdate: failed })],
      [MINUTE, laptop({ ownUpdate: failed })],
    ] as const;
    const failure = play(steps);
    expect(failure).toMatchObject({ kind: "failed" });
    const { lines } = serverUpdateScreenText(failure!, { step: null, continues: false }, mSource);
    // Without the server's own words, which nobody can translate.
    expect(lines).toEqual(["Laptop is still on version 0.0.30."]);
    expect(play(steps, (run) => run.failure !== null)).toBeNull();
  });

  it("does not report a failure whose update was never on screen", () => {
    expect(
      play([
        [1, own()],
        [900, laptop({ ownUpdate: failed })],
      ]),
    ).toBeNull();
    expect(
      play([
        [1, told()],
        [900, laptop()],
        [1500, laptop()],
      ]),
    ).toBeNull();
  });

  it("reports a rollback once the old version is back without its notice", () => {
    const steps = [
      [1, told()],
      [100, told(away)],
      [700, told(away)],
      [900, laptop()],
    ] as const;
    // The old server repeats a notice it still holds; until then the screen neither ends nor fails.
    expect(play(steps)).toMatchObject({ kind: "updating" });
    expect(play([...steps, [950, told()], [2000, told()]])).toBeNull();
    expect(play([...steps, [1400, laptop()]])).toMatchObject({
      kind: "failed",
      fromVersion: OLD,
      failure: {},
    });
  });

  it("gives up on a server that stays away longer than any update takes", () => {
    const steps = [
      [1, told()],
      [100, told(away)],
      [700, told(away)],
    ] as const;
    expect(play([...steps, [31 * MINUTE, told(away)]])).toMatchObject({ kind: "updating" });
    const failure = play([...steps, [33 * MINUTE, told(away)]]);
    expect(failure).toMatchObject({ kind: "failed" });
    expect(failure?.failure?.i18nMessage).toBeTruthy();
  });

  it.each([
    ["this client started", { ownUpdate: running("resuming"), notice: NEW }, { ownUpdate: failed }],
    ["another client started", { notice: NEW }, {}],
  ])("does not start over with an update that %s and nobody waits for", (_name, update, end) => {
    const machine = laptop({ ...update, ...away });
    const steps = (...others: ReadonlyArray<UpdatingMachine>) =>
      [
        [1, laptop(update), ...others],
        [100, machine, ...others],
        [700, machine, ...others],
        [33 * MINUTE, laptop({ ...machine, ...end }), ...others],
        [34 * MINUTE, laptop({ ...machine, ...end })],
        [35 * MINUTE, laptop({ ...machine, ...end, connection: "refused" })],
        [35.5 * MINUTE, laptop({ ...machine, ...end })],
        [36 * MINUTE, laptop({ ...machine, ...end })],
      ] as const;
    expect(play(steps(), (run) => run.shown)).toBeNull();
    // Another machine kept the app usable until long after.
    expect(play(steps(desktop("connected")))).toBeNull();
  });

  it("is over once the server refuses this client, whatever comes of the update", () => {
    const steps = [
      [1, told()],
      [100, told(away)],
      [700, told(away)],
      [800, told({ connection: "refused" })],
      [900, laptop()],
    ] as const;
    expect(play(steps)).toBeNull();
    expect(play([...steps, [1500, laptop()]])).toBeNull();
  });

  it("stays hidden for that update only", () => {
    const steps = [
      [1, told()],
      [100, told(away)],
      [700, told(away)],
    ] as const;
    const hideFirst = (run: ServerUpdateRun) => run.id === "laptop:1" && run.shown;
    expect(play([...steps, [5 * MINUTE, told(away)]], hideFirst)).toBeNull();
    // Neither does a server that refuses this client in between.
    expect(
      play(
        [...steps, [800, told({ connection: "refused" })], [900, told(away)], [1500, told(away)]],
        hideFirst,
      ),
    ).toBeNull();
    // Nor does its failure call the person back.
    expect(play([...steps, [800, laptop()], [1400, laptop()]], hideFirst)).toBeNull();
    expect(
      play(
        [
          ...steps,
          [800, laptop()],
          [1400, laptop()],
          [5000, told()],
          [5100, told(away)],
          [5700, told(away)],
        ],
        hideFirst,
      ),
    ).toMatchObject({ kind: "updating", runId: "laptop:5000" });
  });

  describe("with another machine that is away for its own update", () => {
    const gone = told(away);
    const updating = (connection: UpdatingMachine["connection"]) =>
      desktop(connection, { ownUpdate: running("resuming") });
    /** Laptop leaves and does not come back, `minutes` before this client updates Desktop. */
    const steps = (minutes: number, ...others: ReadonlyArray<UpdatingMachine>) => {
      const at = minutes * MINUTE;
      return [
        [1, told(), ...others],
        [100, gone, ...others],
        [at, gone, ...others],
        [at + 1000, gone, updating("connected")],
        [at + 2000, gone, updating("restarting")],
        [at + 3000, gone, updating("restarting")],
      ] as const;
    };
    const hide = (label: string) => (run: ServerUpdateRun) => run.shown && run.label === label;
    const desktopScreen = { kind: "updating", label: "Desktop" };

    it.each([
      ["given up", 33],
      ["still waited for", 5],
    ])("shows the update that made the app unusable, the other %s", (_name, minutes) => {
      expect(play(steps(minutes, desktop("connected")))).toMatchObject(desktopScreen);
      // Or hidden, where no other machine kept the app usable.
      expect(play(steps(minutes), hide("Laptop"))).toMatchObject(desktopScreen);
    });

    it("shows none of the others once its screen is hidden", () => {
      expect(play(steps(5, desktop("connected")), hide("Desktop"))).toBeNull();
    });

    it("keeps both hidden, or one hidden and one up when this device's network drops", () => {
      const later = [7 * MINUTE, gone, updating("restarting")] as const;
      const hidden = new Set<string>();
      const hideOnce = ({ id, shown }: ServerUpdateRun) =>
        shown && !hidden.has(id) && hidden.add(id).size > 0;
      expect(play([...steps(5), later], hideOnce)).toBeNull();
      const offline = { connection: "offline" } as const;
      expect(
        play(
          [
            ...steps(5),
            [6 * MINUTE, updating("offline"), told(offline)],
            [7 * MINUTE, updating("restarting"), gone],
            [8 * MINUTE, updating("restarting"), gone],
          ],
          hide("Laptop"),
        ),
      ).toMatchObject(desktopScreen);
    });

    it.each(["first", "last"])("says what failed before what still runs, listed %s", (place) => {
      const machines = (machine: UpdatingMachine) => {
        const all = [machine, desktop("restarting", { notice: NEW })];
        return place === "first" ? all : all.toReversed();
      };
      const failing = laptop({ ...away, ownUpdate: failed });
      const both = [
        [1, ...machines(own())],
        [100, ...machines(own(away))],
        [700, ...machines(own(away))],
        [900, ...machines(failing)],
        [1500, ...machines(failing)],
      ] as const;
      expect(play(both)).toMatchObject({ kind: "failed", label: "Laptop" });
      // Reading one failure does not take the other away.
      const late = [33 * MINUTE, ...machines(failing)] as const;
      expect(
        play([...both, late], (run) => run.failure !== null && run.label === "Desktop"),
      ).toMatchObject({ kind: "failed", label: "Laptop" });
    });

    it("does not report the other's failure, which nobody waited for", () => {
      const late = [34 * MINUTE, gone, updating("restarting")] as const;
      expect(play([...steps(5, desktop("connected")), late])).toMatchObject(desktopScreen);
      // Nor does it hold back the screen of the update that is left when the last machine goes.
      const tablet = { environmentId: EnvironmentId.make("tablet"), label: "Tablet" };
      const failing = laptop({ ...away, ownUpdate: failed });
      const desktopAway = desktop("restarting", { notice: NEW });
      expect(
        play([
          [1, own(), desktop("connected", { notice: NEW }), laptop(tablet)],
          [100, own(), desktopAway, laptop(tablet)],
          [200, own(away), desktopAway, laptop(tablet)],
          [900, failing, desktopAway, laptop(tablet)],
          [1000, failing, desktopAway, laptop({ ...tablet, ...away })],
        ]),
      ).toMatchObject(desktopScreen);
    });
  });
});

it("asks for the screen's code from an update's start, and never without one", () => {
  const registry = AtomRegistry.make();
  const updateState = Atom.family(() => Atom.make<ServerUpdateState>(idle));
  const [laptopId, disabledId] = [EnvironmentId.make("laptop"), EnvironmentId.make("disabled")];
  const startedAtom = createServerUpdateStartedAtom({
    catalogValueAtom: Atom.make({
      entries: new Map([
        [laptopId, { enabled: true }],
        [disabledId, { enabled: false }],
      ]),
    } as unknown as EnvironmentCatalogState),
    updateStateAtom: updateState,
  });
  registry.mount(startedAtom);
  registry.set(updateState(disabledId), running("downloading"));
  expect(registry.get(startedAtom)).toBe(false);
  registry.set(updateState(laptopId), running("downloading"));
  expect(registry.get(startedAtom)).toBe(true);
  registry.set(updateState(laptopId), idle);
  expect(registry.get(startedAtom)).toBe(true);
  registry.dispose();
});

describe("server update screen atoms", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const environmentId = EnvironmentId.make("laptop");
  const make = () => {
    const registry = AtomRegistry.make();
    type Connection = AsyncResult.AsyncResult<SupervisorConnectionState>;
    const connection = (
      phase: SupervisorConnectionState["phase"],
      reason?: ConnectionBlockedError["reason"],
    ): Connection =>
      AsyncResult.success({
        ...AVAILABLE_CONNECTION_STATE,
        phase,
        ...(reason === undefined
          ? {}
          : { lastFailure: new ConnectionBlockedError({ reason, detail: "Refused." }) }),
      });
    const connectionAtom: Atom.Writable<Connection> = Atom.make<Connection>(
      connection("connected"),
    );
    const configAtom = Atom.make<ServerConfig | null>(null);
    const retryNow = vi.fn(() => Effect.void);
    const atoms = createServerUpdateScreenAtoms({
      catalogValueAtom: Atom.make({
        entries: new Map([
          [
            environmentId,
            {
              enabled: true,
              target: {
                _tag: "PrimaryConnectionTarget",
                label: "Laptop",
                httpBaseUrl: "http://laptop.test:3773",
              },
            },
          ],
        ]),
      } as unknown as EnvironmentCatalogState),
      stateAtom: () => connectionAtom,
      configValueAtom: () => configAtom,
      settingsValueAtom: () => Atom.make(null),
      retryNow,
    });
    const setConfig = (serverVersion: string, serverUpdateNotice?: string) =>
      registry.set(configAtom, {
        environment: { serverVersion },
        ...(serverUpdateNotice === undefined ? {} : { serverUpdateNotice }),
      } as ServerConfig);
    const setPhase = (...state: Parameters<typeof connection>) =>
      registry.set(connectionAtom, connection(...state));
    registry.mount(atoms.screenAtom);
    return { registry, ...atoms, retryNow, setConfig, setPhase };
  };

  it("runs no timer and no retry until a server is away for an update", async () => {
    const harness = make();
    harness.setConfig(OLD);
    harness.setPhase("backoff");
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(vi.getTimerCount()).toBe(0);
    expect(harness.retryNow).not.toHaveBeenCalled();
    harness.registry.dispose();
  });

  it("appears by itself, keeps reconnecting, and stops once the new version is there", async () => {
    const harness = make();
    harness.setConfig(OLD, NEW);
    harness.setPhase("backoff");
    expect(harness.registry.get(harness.screenAtom)).toBeNull();
    await vi.advanceTimersByTimeAsync(500);
    expect(harness.registry.get(harness.screenAtom)).toMatchObject({ kind: "updating" });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(harness.retryNow).toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2 * MINUTE);
    expect(harness.registry.get(harness.screenAtom)).toMatchObject({ slow: true });

    harness.setPhase("connected");
    harness.setConfig(NEW);
    expect(harness.registry.get(harness.screenAtom)).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    const retries = harness.retryNow.mock.calls.length;
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(harness.retryNow).toHaveBeenCalledTimes(retries);
    expect(vi.getTimerCount()).toBe(0);
    harness.registry.dispose();
  });

  it.each([
    { phase: "backoff", kind: "updating" },
    { phase: "offline", kind: undefined },
    { phase: "blocked", reason: "authentication", kind: "updating" },
    { phase: "blocked", reason: "permission", kind: undefined },
  ] as const)("reads $phase $reason as a restart only where it is one", async (row) => {
    const harness = make();
    harness.setConfig(OLD, NEW);
    harness.setPhase(row.phase, "reason" in row ? row.reason : undefined);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(harness.registry.get(harness.screenAtom)?.kind).toBe(row.kind);
    harness.registry.dispose();
  });

  it("asks for the step without headers that a browser needs permission for", async () => {
    const migration = { current: 2, total: 4 };
    const fetch = vi.fn<typeof globalThis.fetch>(async () =>
      Response.json({ status: "starting", migration }, { status: 503 }),
    );
    vi.stubGlobal("fetch", fetch);
    const harness = make();
    harness.setConfig(OLD, NEW);
    harness.setPhase("backoff");
    await vi.advanceTimersByTimeAsync(1000);
    harness.registry.mount(harness.detailAtom);
    await vi.advanceTimersByTimeAsync(1000);
    expect(harness.registry.get(harness.detailAtom).step).toEqual(migration);
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe("http://laptop.test:3773/.well-known/t3/environment");
    expect([...new Headers(init?.headers).keys()]).toEqual(["accept"]);
    harness.registry.dispose();
  });

  it("stays hidden when the phone slept past the limit of the client's own wait", async () => {
    const harness = make();
    harness.setConfig(OLD, NEW);
    const stateAtom = serverUpdateStateAtom(environmentId);
    harness.registry.mount(stateAtom);
    harness.registry.set(stateAtom, running("resuming"));
    harness.setPhase("backoff");
    await vi.advanceTimersByTimeAsync(MINUTE);
    harness.registry.set(harness.hiddenRunIdAtom, harness.registry.get(harness.screenAtom)!.runId);
    vi.setSystemTime(vi.getMockedSystemTime()!.getTime() + 60 * MINUTE);
    harness.setPhase("connecting");
    harness.registry.set(stateAtom, failed);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(harness.registry.get(harness.screenAtom)).toBeNull();
    harness.registry.dispose();
  });

  it("does not count the time a phone slept towards giving up", async () => {
    for (const isOwn of [false, true]) {
      const harness = make();
      harness.setConfig(OLD, isOwn ? undefined : NEW);
      const stateAtom = serverUpdateStateAtom(environmentId);
      harness.registry.mount(stateAtom);
      if (isOwn) harness.registry.set(stateAtom, running("resuming"));
      harness.setPhase("backoff");
      await vi.advanceTimersByTimeAsync(MINUTE);
      vi.setSystemTime(vi.getMockedSystemTime()!.getTime() + 60 * MINUTE);
      harness.setPhase("connecting");
      expect(harness.registry.get(harness.screenAtom)).toMatchObject({
        kind: "updating",
        slow: false,
      });
      // This client's own wait has a limit of its own, which ran out meanwhile.
      if (isOwn) harness.registry.set(stateAtom, failed);
      expect(harness.registry.get(harness.screenAtom)?.kind).toBe(isOwn ? undefined : "updating");
      harness.registry.dispose();
    }
  });

  it("does not call an update failed that ended well while the phone slept", async () => {
    const harness = make();
    harness.setConfig(OLD, NEW);
    const stateAtom = serverUpdateStateAtom(environmentId);
    harness.registry.mount(stateAtom);
    harness.registry.set(stateAtom, running("resuming"));
    harness.setPhase("backoff");
    await vi.advanceTimersByTimeAsync(MINUTE);
    const kinds = new Set<string | undefined>();
    harness.registry.subscribe(harness.screenAtom, (screen) => kinds.add(screen?.kind));
    vi.setSystemTime(vi.getMockedSystemTime()!.getTime() + 60 * MINUTE);
    harness.setPhase("connecting");
    harness.registry.set(stateAtom, failed);
    await vi.advanceTimersByTimeAsync(1000);
    harness.setPhase("connected");
    await vi.advanceTimersByTimeAsync(300);
    harness.setConfig(NEW);
    await vi.advanceTimersByTimeAsync(1000);
    expect(harness.registry.get(harness.screenAtom)).toBeNull();
    expect(kinds).not.toContain("failed");
    harness.registry.dispose();
  });

  it("closes when hidden and leaves the client's own update to its own retries", async () => {
    const harness = make();
    harness.setConfig(OLD);
    harness.registry.set(serverUpdateStateAtom(environmentId), running("resuming"));
    harness.setPhase("backoff");
    await vi.advanceTimersByTimeAsync(10_000);
    const screen = harness.registry.get(harness.screenAtom);
    expect(screen).toMatchObject({ kind: "updating" });
    expect(harness.retryNow).not.toHaveBeenCalled();
    harness.registry.set(harness.hiddenRunIdAtom, screen!.runId);
    expect(harness.registry.get(harness.screenAtom)).toBeNull();
    harness.registry.dispose();
  });
});
