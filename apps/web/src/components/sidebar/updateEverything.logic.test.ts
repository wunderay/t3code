import { updateProvidersOn } from "@t3tools/client-runtime/provider-update-all";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ServerSelfUpdateCapability } from "@t3tools/contracts/environment";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import {
  closeFinishedUpdateRun,
  collectChannelSwitchTargets,
  localSwitchBlockReason,
  collectServerUpdateTargets,
  describeUpdateCapsule,
  describeUpdateEverything,
  dropUpdateRunMachines,
  finishMachineProviders,
  finishUpdateRunProviders,
  machineProviderFailure,
  pickUpdates,
  resolveUpdatePickState,
  resolveUpdateRunMachineStatus,
  resolveRestoredRetry,
  runUpdateEverything,
  startUpdateRun,
  updateAllWaits,
  type UpdateEverythingMachine,
  type UpdateEverythingRun,
  type UpdatePick,
  updatePickedProviders,
  updateRunId,
  type UpdateRunMachine,
} from "./updateEverything.logic";

function machine(
  id: string,
  serverVersion: string,
  selfUpdate: ServerSelfUpdateCapability | undefined,
  overrides: Partial<UpdateEverythingMachine> = {},
): UpdateEverythingMachine {
  return {
    environmentId: EnvironmentId.make(id),
    label: id,
    serverConfig: {
      environment: {
        environmentId: EnvironmentId.make(id),
        label: id,
        platform: { os: "linux", arch: "x64" },
        serverVersion,
        capabilities: {
          repositoryIdentity: true,
          ...(selfUpdate ? { serverSelfUpdate: selfUpdate } : {}),
          ...(selfUpdate === "desktop-managed"
            ? { desktopAppUpdate: true, desktopAppChannelSwitch: true }
            : {}),
        },
      },
      settings: { continueThreadsAfterServerUpdate: false },
    },
    connected: true,
    hostedByThisApp: false,
    canMaintain: true,
    updateState: { status: "idle" },
    ...overrides,
  };
}

// A desktop-mode server the desktop app cannot control, such as a WSL backend or an older app.
function withoutDesktopControl(base: UpdateEverythingMachine): UpdateEverythingMachine {
  return {
    ...base,
    serverConfig: {
      ...base.serverConfig!,
      environment: {
        ...base.serverConfig!.environment,
        capabilities: { repositoryIdentity: true, serverSelfUpdate: "desktop-managed" },
      },
    },
  };
}

function refusing(
  base: UpdateEverythingMachine,
  ...targetVersions: string[]
): UpdateEverythingMachine {
  return {
    ...base,
    serverConfig: {
      ...base.serverConfig!,
      refusedUpdates: targetVersions.map((targetVersion) => ({
        targetVersion,
        reason: "old launcher",
      })),
    },
  };
}

describe("collectServerUpdateTargets", () => {
  it("updates remote servers that can move to the target and names every skipped one", () => {
    const { targets, skipped } = collectServerUpdateTargets(
      [
        machine("this-app", "0.0.40", "desktop-managed", { hostedByThisApp: true }),
        machine("service", "0.0.40", "boot-service"),
        machine("nightly-service", "0.0.49-nightly.20261001.3", "boot-service"),
        machine("other-desktop", "0.0.49-nightly.20261001.3", "desktop-managed"),
        machine("offline", "0.0.40", "boot-service", { connected: false }),
        machine("never-connected", "0.0.40", "boot-service", { serverConfig: null }),
        machine("no-scope", "0.0.40", "boot-service", { canMaintain: false }),
        machine("busy", "0.0.40", "boot-service", {
          updateState: {
            status: "running",
            stage: "downloading",
            fromVersion: "0.0.40",
            targetVersion: "0.0.50",
          },
        }),
        machine("current", "0.0.50", "boot-service"),
        machine("current-offline", "0.0.50", "boot-service", { connected: false }),
        machine("manual", "0.0.40", undefined),
        withoutDesktopControl(machine("wsl-backend", "0.0.40", "desktop-managed")),
        refusing(machine("refused", "0.0.40", "boot-service"), "0.0.50", "0.0.51"),
        refusing(machine("refused-other-release", "0.0.40", "boot-service"), "0.0.49"),
      ],
      "0.0.50",
    );

    expect(targets.map((target) => [target.serverLabel, target.targetVersion])).toEqual([
      ["service", "0.0.50"],
      ["other-desktop", "0.0.50"],
      ["refused-other-release", "0.0.50"],
    ]);
    expect(skipped.map((entry) => [entry.label, entry.reason])).toEqual([
      ["nightly-service", "on the nightly channel"],
      ["offline", "not connected"],
      ["never-connected", "still loading"],
      ["no-scope", "no permission"],
      ["busy", "already updating"],
      ["manual", "needs a manual update"],
      ["wsl-backend", "update T3 Code on that machine"],
      ["refused", "old launcher"],
    ]);
  });
});

describe("collectChannelSwitchTargets", () => {
  const NIGHTLY = "0.1.4-nightly.20261027.3796";
  const OLD_NIGHTLY = "0.1.3-nightly.20261001.3500";
  const NEWER_NIGHTLY = "0.1.4-nightly.20261020.3700";
  // What each server reports as its database's highest migration.
  const host = (
    base: UpdateEverythingMachine,
    databaseMigration: number | undefined,
    os: "linux" | "darwin" = "linux",
  ): UpdateEverythingMachine => ({
    ...base,
    serverConfig: {
      ...base.serverConfig!,
      environment: {
        ...base.serverConfig!.environment,
        platform: { os, arch: "x64" },
        ...(databaseMigration === undefined ? {} : { databaseMigration }),
      },
    },
  });

  it("moves nightly hosts to stable only when stable knows their database", () => {
    const stable = { channel: "latest" as const, version: "0.1.3", databaseMigration: 69 };
    const { targets, skipped } = collectChannelSwitchTargets(
      [
        host(machine("this-app", NIGHTLY, "desktop-managed", { hostedByThisApp: true }), 72),
        host(machine("old-service", OLD_NIGHTLY, "boot-service"), 69),
        // Service launchers refuse older versions, even when the database allows it.
        host(machine("newer-service", NEWER_NIGHTLY, "boot-service"), 69),
        host(machine("linux-desktop", OLD_NIGHTLY, "desktop-managed"), 69),
        host(machine("new-service", NIGHTLY, "boot-service"), 72),
        host(machine("old-server", "0.1.2-nightly.20260901.3000", "boot-service"), undefined),
        host(machine("mac-desktop", OLD_NIGHTLY, "desktop-managed"), 69, "darwin"),
        host(machine("preview", "0.1.3-preview.20261026.3702", "boot-service"), 69),
        host(machine("stable", "0.1.3", "boot-service"), 69),
        host(machine("stable-desktop", "0.1.2", "desktop-managed"), 68),
        // Already current, but its saved track may still say Nightly.
        host(machine("current-desktop", "0.1.3", "desktop-managed"), 69, "darwin"),
      ],
      stable,
    );

    expect(
      targets.map((target) => [
        target.serverLabel,
        target.targetVersion,
        target.channel,
        target.trackOnly ?? false,
      ]),
    ).toEqual([
      ["old-service", "0.1.3", undefined, false],
      ["linux-desktop", "0.1.3", "latest", false],
      ["stable-desktop", "0.1.3", "latest", false],
      ["current-desktop", "0.1.3", "latest", true],
    ]);
    expect(targets.every((target) => target.targetDatabaseMigration === 69)).toBe(true);
    expect(skipped.map((entry) => [entry.label, entry.reason])).toEqual([
      ["newer-service", "run `t3 update --channel stable --allow-downgrade` there"],
      [
        "new-service",
        "its database has changes 0.1.3 does not support yet; stay on Nightly until Stable has them",
      ],
      ["old-server", "its server predates database checks; update it on Nightly first"],
      ["mac-desktop", "switch the Mac app on that Mac"],
      ["preview", "runs a preview build"],
    ]);
  });

  const managedHost = (base: UpdateEverythingMachine): UpdateEverythingMachine => ({
    ...base,
    serverConfig: {
      ...base.serverConfig!,
      managedPolicy: {
        organization: "Example Corp",
        lockedSettings: [],
        limits: { updates: { mode: "auto", allowNightly: false } },
      },
    },
  });

  it("moves stable hosts to nightly only when nightly knows their database", () => {
    const nightly = { channel: "nightly" as const, version: NIGHTLY, databaseMigration: 72 };
    const { targets, skipped } = collectChannelSwitchTargets(
      [
        host(machine("service", "0.1.2", "boot-service"), 70),
        // A Stable tag built a migration the latest Nightly does not have yet.
        host(machine("ahead", "0.1.3", "boot-service"), 73),
        withoutDesktopControl(machine("old-desktop", "0.1.2", "desktop-managed")),
        // Already on Nightly, so it needs an update rather than a channel switch.
        withoutDesktopControl(machine("behind-desktop", OLD_NIGHTLY, "desktop-managed")),
        machine("current", NIGHTLY, "boot-service"),
        // The server refuses a track its policy rules out, so the dialog skips it up front.
        managedHost(host(machine("no-nightly", "0.1.2", "boot-service"), 70)),
      ],
      nightly,
    );

    expect(targets.map((target) => [target.serverLabel, target.targetVersion])).toEqual([
      ["service", NIGHTLY],
    ]);
    expect(skipped.map((entry) => [entry.label, entry.reason])).toEqual([
      [
        "ahead",
        `its database has changes ${NIGHTLY} does not support yet; stay on Stable until Nightly has them`,
      ],
      ["old-desktop", "change the update track on that machine"],
      ["behind-desktop", "update T3 Code on that machine"],
      [
        "no-nightly",
        "Example Corp manages T3 Code updates. Only stable releases can be installed.",
      ],
    ]);
  });
});

describe("localSwitchBlockReason", () => {
  it("checks every server this app hosts, and only while connected", () => {
    const stable = { channel: "latest" as const, version: "0.1.3", databaseMigration: 69 };
    const nightly = "0.1.4-nightly.20261027.3796";

    const windows = { connected: true, databaseMigration: 69 };
    expect(localSwitchBlockReason(nightly, stable, [windows], 1, true)).toBeNull();
    // A WSL server's newer migration blocks the reinstall that would restart it.
    expect(
      localSwitchBlockReason(
        nightly,
        stable,
        [windows, { connected: true, databaseMigration: 72 }],
        2,
        true,
      ),
    ).toContain("does not support yet");
    // A WSL backend still starting has no client entry, so its database is unchecked.
    expect(localSwitchBlockReason(nightly, stable, [windows], 2, true)).toBe(
      "This app cannot switch: its server is not connected, so its database cannot be checked.",
    );
    // A cached head from a disconnected server proves nothing.
    expect(
      localSwitchBlockReason(
        nightly,
        stable,
        [{ connected: false, databaseMigration: 69 }],
        1,
        true,
      ),
    ).toBe(
      "This app cannot switch: its server is not connected, so its database cannot be checked.",
    );
    expect(localSwitchBlockReason("0.1.3", stable, [], 1, true)).toBeNull();
    // A primary backend still starting has no entry or bootstrap yet, unless Local environment is off.
    expect(localSwitchBlockReason(nightly, stable, [], 0, true)).toBe(
      "This app cannot switch: its server is not connected, so its database cannot be checked.",
    );
    expect(localSwitchBlockReason(nightly, stable, [], 0, false)).toBeNull();
  });
});

describe("runUpdateEverything", () => {
  const machineA = EnvironmentId.make("machine-a");
  const machineB = EnvironmentId.make("machine-b");
  const machineC = EnvironmentId.make("machine-c");

  it("still updates remote machines when the local download fails", async () => {
    const calls: string[] = [];
    const result = await runUpdateEverything({
      prepareLocal: async () => null,
      providerMachineIds: [machineA],
      // Never reports the machine: finishing updateProviders must still release its server.
      updateProviders: async () => {
        calls.push("providers");
      },
      servers: [{ environmentId: machineA }],
      updateServer: async () => {
        calls.push("servers");
        return "updated";
      },
    });

    expect(calls).toEqual(["providers", "servers"]);
    expect(result.localVersion).toBeNull();
    expect(await Promise.all(result.servers)).toEqual(["updated"]);
  });

  it("starts each server once its own machine's providers and staged download finish", async () => {
    const providersA = Promise.withResolvers<void>();
    const providersB = Promise.withResolvers<void>();
    const providersBReported = Promise.withResolvers<void>();
    const stageB = Promise.withResolvers<void>();
    const serverStarted = new Map(
      [machineA, machineB, machineC].map((id) => [id, Promise.withResolvers<void>()] as const),
    );
    const started: EnvironmentId[] = [];
    let settled = false;

    const run = runUpdateEverything({
      prepareLocal: async () => "0.2.0",
      providerMachineIds: [machineA, machineB],
      updateProviders: async (onMachineFinished) => {
        await Promise.all([
          providersA.promise.then(() => onMachineFinished(machineA)),
          providersB.promise.then(() => {
            onMachineFinished(machineB);
            providersBReported.resolve();
          }),
        ]);
        return "providers";
      },
      stageServers: () => new Map([[machineB, stageB.promise]]),
      servers: [
        { environmentId: machineA },
        { environmentId: machineB },
        { environmentId: machineC },
      ],
      updateServer: async ({ environmentId }) => {
        started.push(environmentId);
        serverStarted.get(environmentId)!.resolve();
        return environmentId;
      },
    }).then((outcome) => {
      settled = true;
      return outcome;
    });

    await serverStarted.get(machineC)!.promise;
    providersB.resolve();
    await providersBReported.promise;
    expect(started).toEqual([machineC]);

    stageB.reject(new Error("stage failed"));
    await serverStarted.get(machineB)!.promise;
    expect(started).toEqual([machineC, machineB]);
    expect(settled).toBe(false);

    providersA.resolve();
    const outcome = await run;
    expect(started).toEqual([machineC, machineB, machineA]);
    expect(outcome.localVersion).toBe("0.2.0");
    expect(await Promise.all(outcome.servers)).toEqual([machineA, machineB, machineC]);
  });

  it("skips gated servers and waits for started ones when provider updates fail", async () => {
    const startedB = Promise.withResolvers<void>();
    const finishB = Promise.withResolvers<void>();
    const failProviders = Promise.withResolvers<void>();
    const started: EnvironmentId[] = [];
    let bDone = false;

    const run = runUpdateEverything({
      prepareLocal: async () => null,
      providerMachineIds: [machineA],
      updateProviders: async () => {
        await failProviders.promise;
        throw new Error("providers failed");
      },
      servers: [{ environmentId: machineA }, { environmentId: machineB }],
      updateServer: async ({ environmentId }) => {
        started.push(environmentId);
        startedB.resolve();
        await finishB.promise;
        bDone = true;
        return environmentId;
      },
    }).then(
      () => null,
      (error: unknown) => ({ error, bDone }),
    );

    await startedB.promise;
    failProviders.resolve();
    // A macrotask turn lets a fail-fast rejection settle before B finishes.
    await new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(undefined);
    });
    finishB.resolve();
    expect(await run).toMatchObject({ error: new Error("providers failed"), bDone: true });
    expect(started).toEqual([machineB]);
  });
});

describe("resolveRestoredRetry", () => {
  // A row the relaunched app rebuilt from its saved handoff: no target, only the version.
  const restored = (id: string): UpdateRunMachine => ({
    id,
    environmentId: EnvironmentId.make(id),
    label: id,
    updatesProviders: false,
    server: null,
    handedOffVersion: "0.1.12",
    startedAt: 0,
    result: "failed",
    failure: "Not back after 32 minutes",
    providerFailure: null,
  });

  it("rebuilds the target from the server as it is now, so the capsule offers Retry", () => {
    const retry = resolveRestoredRetry(restored("remote"), [
      machine("other", "0.1.10", "boot-service"),
      machine("remote", "0.1.10", "boot-service"),
    ]);
    expect(retry).toEqual({
      environmentId: "remote",
      serverLabel: "remote",
      selfUpdate: "boot-service",
      installation: undefined,
      desktopAppUpdate: false,
      targetVersion: "0.1.12",
    });
    const run = { localVersion: null, phase: "updating" as const, restartAt: null, machines: [] };
    const view = { machine: restored("remote"), status: "failed" as const, restoredRetry: retry };
    expect(describeUpdateCapsule(run, [view], null, 0).action).toBe("retry");
    expect(describeUpdateCapsule(run, [{ ...view, restoredRetry: null }], null, 0).action).toBe(
      "dismiss",
    );
  });
});

describe("updating one title of the list", () => {
  const laptop = EnvironmentId.make("laptop");
  const remote = EnvironmentId.make("remote");
  const claude = ProviderDriverKind.make("claudeAgent");
  const codex = ProviderDriverKind.make("codex");
  const providersOn = (environmentId: EnvironmentId) => ({
    environmentId,
    candidates: [{ driver: claude }, { driver: codex }],
  });

  it("updates only what the title names, and this app only for a machine it hosts", () => {
    const offered = {
      localVersion: "0.1.12",
      localMachines: [{ environmentId: laptop }],
      servers: [{ environmentId: remote }],
      providerMachines: [providersOn(laptop), providersOn(remote)],
    };
    const picked = (pick: UpdatePick) => {
      const { localVersion, servers, providerMachines } = pickUpdates(offered, pick);
      return [
        ...(localVersion === null ? [] : ["app"]),
        ...servers.map((server) => `${server.environmentId} server`),
        ...providerMachines.flatMap((machine) =>
          machine.candidates.map(({ driver }) => `${machine.environmentId} ${driver}`),
        ),
      ];
    };
    expect(picked({ environmentId: laptop })).toEqual([
      "app",
      "laptop claudeAgent",
      "laptop codex",
    ]);
    expect(picked({ environmentId: remote })).toEqual([
      "remote server",
      "remote claudeAgent",
      "remote codex",
    ]);
    expect(picked({ environmentId: laptop, only: "app" })).toEqual(["app"]);
    expect(picked({ environmentId: null, only: "app" })).toEqual(["app"]);
    expect(picked({ environmentId: remote, only: "app" })).toEqual(["remote server"]);
    expect(picked({ environmentId: laptop, only: { driver: claude } })).toEqual([
      "laptop claudeAgent",
    ]);
  });

  it("keeps every title in its place while it updates", () => {
    const [claude, codex] = [
      ProviderDriverKind.make("claudeAgent"),
      ProviderDriverKind.make("codex"),
    ];
    const row = (id: string) => ({ environmentId: EnvironmentId.make(id), label: id });
    const order = (
      offered: Array<[string, Array<ProviderDriverKind>]>,
      installing: Array<[string, Array<ProviderDriverKind>]>,
    ) =>
      describeUpdateEverything({
        localVersion: null,
        localMachines: [],
        servers: [],
        skipped: [],
        providerMachines: offered.map(([id, drivers]) => ({
          ...row(id),
          candidates: drivers.map((driver) => ({ driver })),
        })),
        installing: installing.map(([id, drivers]) => ({ ...row(id), drivers })),
      }).rows.map(({ label, providers }) => [label, ...providers.map(({ driver }) => driver)]);
    const before = order(
      [
        ["a", [claude, codex]],
        ["b", [codex]],
      ],
      [],
    );
    expect(before).toEqual([
      ["a", claude, codex],
      ["b", codex],
    ]);
    expect(
      order(
        [
          ["a", [codex]],
          ["b", [codex]],
        ],
        [["a", [claude]]],
      ),
    ).toEqual(before);
    expect(order([["b", [codex]]], [["a", [claude, codex]]])).toEqual(before);
  });

  it("keeps a server in its place once it updates and is reported as skipped", () => {
    const [alpha, bravo] = ["alpha", "bravo"].map((id) => ({
      environmentId: EnvironmentId.make(id),
      serverLabel: id,
      selfUpdate: "boot-service" as const,
      targetVersion: "0.1.12",
    }));
    const order = (
      servers: ReadonlyArray<NonNullable<typeof alpha>>,
      skipped: ReadonlyArray<NonNullable<typeof alpha>>,
    ) =>
      describeUpdateEverything({
        localVersion: "0.1.12",
        localMachines: [{ environmentId: laptop, label: "zulu" }],
        servers,
        skipped: skipped.map(({ environmentId, serverLabel }) => ({
          environmentId,
          label: serverLabel,
          reason: "already updating",
        })),
        providerMachines: [],
      }).rows.map(({ label }) => label);
    expect(order([alpha!, bravo!], [])).toEqual(["zulu", "alpha", "bravo"]);
    expect(order([bravo!], [alpha!])).toEqual(["zulu", "alpha", "bravo"]);
  });

  it("holds Update all only while it would restart a machine that is installing", () => {
    const installing = (environmentId: EnvironmentId) => [
      { environmentId, hostedByThisApp: environmentId === laptop },
    ];
    const servers = [{ environmentId: remote }];
    expect(updateAllWaits({ localVersion: "0.1.12", servers: [] }, installing(laptop))).toBe(true);
    expect(updateAllWaits({ localVersion: null, servers }, installing(remote))).toBe(true);
    expect(updateAllWaits({ localVersion: null, servers }, installing(laptop))).toBe(false);
    expect(updateAllWaits({ localVersion: "0.1.12", servers: [] }, installing(remote))).toBe(false);
  });

  it("hands the updater only the provider that was picked", async () => {
    const offered = {
      providerMachines: [laptop, remote].map((environmentId) => ({
        environmentId,
        label: environmentId,
        candidates: [claude, codex].map((driver) => ({
          driver,
          instanceId: ProviderInstanceId.make(driver),
        })),
      })),
    };
    const updated = async (pick: UpdatePick | undefined) => {
      const calls: string[] = [];
      const finished: string[] = [];
      await updatePickedProviders(
        offered,
        pick,
        ({ targets, onMachineFinished }) =>
          updateProvidersOn(
            targets,
            async ({ environmentId, input }) => {
              calls.push(`${environmentId} ${input.instanceId}`);
              return AsyncResult.success({ providers: [] });
            },
            onMachineFinished,
          ),
        (environmentId: EnvironmentId) => void finished.push(environmentId),
      );
      return { calls: calls.toSorted(), finished: finished.toSorted() };
    };
    expect(await updated({ environmentId: remote, only: { driver: codex } })).toEqual({
      calls: ["remote codex"],
      finished: ["remote"],
    });
    expect((await updated({ environmentId: remote })).calls).toEqual([
      "remote claudeAgent",
      "remote codex",
    ]);
    expect((await updated({ environmentId: remote, only: "app" })).calls).toEqual([]);
    expect((await updated(undefined)).calls).toHaveLength(4);
  });

  it("never restarts a server or this app under a provider update that is still running", () => {
    const running = (pick: UpdatePick) => ({
      localVersion: null,
      phase: "updating" as const,
      restartAt: null,
      machines: [
        {
          id: updateRunId(pick),
          environmentId: pick.environmentId!,
          label: "",
          updatesProviders: true,
          server: null,
          handedOffVersion: null,
          startedAt: 0,
          result: null,
          failure: null,
          providerFailure: null,
        },
      ],
    });
    const claudeOnRemote = running({ environmentId: remote, only: { driver: claude } });
    const codexOnRemote: UpdatePick = { environmentId: remote, only: { driver: codex } };
    const state = (pick: UpdatePick, restartsApp = false) =>
      resolveUpdatePickState(claudeOnRemote, pick, restartsApp);
    expect(state({ environmentId: remote })).toBe("waiting");
    expect(state({ environmentId: remote, only: "app" })).toBe("waiting");
    expect(state({ environmentId: laptop, only: "app" }, true)).toBe("waiting");
    expect(state({ environmentId: null, only: "app" }, true)).toBe("waiting");
    expect(state({ environmentId: remote, only: { driver: claude } })).toBe("running");
    expect(state(codexOnRemote)).toBe(null);
    expect(state({ environmentId: laptop })).toBe(null);
    const remoteRestarts = running({ environmentId: remote, only: "app" });
    expect(resolveUpdatePickState(remoteRestarts, codexOnRemote, false)).toBe("waiting");
    // Before this app's restart or a track switch, nothing else starts, on any machine.
    for (const exclusive of [{ localVersion: "0.1.12" }, { trackSwitch: true }]) {
      const run = { ...claudeOnRemote, ...exclusive };
      const claudeOnLaptop: UpdatePick = { environmentId: laptop, only: { driver: claude } };
      expect(resolveUpdatePickState(run, claudeOnLaptop, false)).toBe("waiting");
    }
    // Claude updating from Settings, or by the server itself, is in no run.
    expect(resolveUpdatePickState(null, { environmentId: remote }, false, [claude])).toBe(
      "waiting",
    );
    expect(resolveUpdatePickState(null, codexOnRemote, false, [claude])).toBe(null);
    const restart: UpdatePick = { environmentId: null, only: "app" };
    expect(resolveUpdatePickState(null, restart, true, [claude])).toBe("waiting");
    expect(resolveUpdatePickState(null, restart, true)).toBe(null);
  });
});

it.each([
  ["first", ["claudeAgent", "codex"]],
  ["last", ["codex", "claudeAgent"]],
] as const)("keeps both picks of one machine when the failure comes %s", (_, order) => {
  const environmentId = EnvironmentId.make("build");
  const start = (run: UpdateEverythingRun | null, driver: string, picked = true) => {
    const pick = { environmentId, only: { driver: ProviderDriverKind.make(driver) } };
    const machine: UpdateRunMachine = {
      id: updateRunId(pick),
      environmentId,
      label: driver,
      updatesProviders: true,
      server: null,
      handedOffVersion: null,
      startedAt: 0,
      result: null,
      failure: null,
      providerFailure: null,
    };
    const next = { localVersion: null, phase: "updating" as const, restartAt: null };
    return startUpdateRun(run, { ...next, machines: [machine] }, picked);
  };
  const results = (run: UpdateEverythingRun | null) =>
    run && Object.fromEntries(run.machines.map(({ label, result }) => [label, result]));

  let run: UpdateEverythingRun | null = start(start(null, "claudeAgent"), "codex");
  const both = run.machines;
  const expected: Record<string, string | null> = { claudeAgent: null, codex: null };
  expect(results(run)).toEqual(expected);
  for (const driver of order) {
    const failed = driver === "claudeAgent";
    const id = both.find(({ label }) => label === driver)!.id;
    run = closeFinishedUpdateRun(finishUpdateRunProviders(run!, id, failed ? "No space" : null));
    expected[driver] = failed ? "failed" : "done";
    expect(results(run)).toEqual(expected);
  }
  // Trying the failed one again replaces its row; updating everything replaces them all.
  expect(results(start(run, "claudeAgent"))).toEqual({ claudeAgent: null, codex: "done" });
  expect(results(start(run, "claudeAgent", false))).toEqual({ claudeAgent: null });
  expect(results(dropUpdateRunMachines(run, both.slice(0, 1)))).toEqual({ codex: "done" });
  expect(dropUpdateRunMachines(run, both)).toBe(null);
});

it("settles provider-only rows independently and keeps pending server work visible", () => {
  const row: UpdateRunMachine = {
    id: "fast",
    environmentId: EnvironmentId.make("fast"),
    label: "Fast",
    updatesProviders: true,
    server: null,
    handedOffVersion: null,
    startedAt: 0,
    result: null,
    failure: null,
    providerFailure: null,
  };
  expect(resolveUpdateRunMachineStatus(row, { status: "idle" })).toBe("providers");
  expect(finishMachineProviders(row, null)).toMatchObject({
    result: "done",
    updatesProviders: false,
  });
  const failure = machineProviderFailure([
    { status: "failed", line: "offline" },
    { status: "updated", driver: ProviderDriverKind.make("codex"), message: null },
    { status: "interrupted" },
  ]);
  expect(machineProviderFailure([{ status: "interrupted" }])).toBe("Provider update interrupted");
  expect(finishMachineProviders(row, failure)).toMatchObject({
    result: "failed",
    failure: "offline",
  });
  const server = {
    environmentId: row.environmentId,
    serverLabel: row.label,
    selfUpdate: "boot-service" as const,
    desktopAppUpdate: false,
    targetVersion: "0.1.12",
  };
  const pending = finishMachineProviders({ ...row, server }, failure);
  expect(resolveUpdateRunMachineStatus(pending, { status: "idle" })).toBe("waiting");
  expect(pending).toMatchObject({
    result: null,
    updatesProviders: false,
    providerFailure: "offline",
    server,
  });
});
