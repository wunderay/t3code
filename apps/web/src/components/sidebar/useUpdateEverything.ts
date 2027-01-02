import { getMessages, msg, useMessages } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { connectionErrorText } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import {
  cliReleaseChannelOf,
  desktopUpdateChannelOf,
  resolveFleetTargetVersion,
} from "@t3tools/shared/cliRelease";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { isDesktopLocalConnectionTarget } from "~/connection/desktopLocal";
import { isElectron } from "~/env";
import { useRunningAppVersion } from "~/state/desktopUpdate";
import { useEnvironmentProvidersIgnoringCheckedAt, useEnvironments } from "~/state/environments";
import { environmentIdsKey } from "~/state/environmentAtomList";
import { npmReleaseAtom } from "~/state/npmRelease";
import { environmentUpdateStatesAtom, serverEnvironment } from "~/state/server";
import { environmentSessionStatesAtom } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { isProviderUpdateActive } from "@t3tools/client-runtime/provider-update";
import {
  getProviderUpdateRunOutcome,
  type ProviderUpdateRunOutcome,
} from "@t3tools/client-runtime/provider-update-all";
import { useProviderUpdates, useUncheckedProvidersNote } from "../ProviderUpdatesAction";
import { canUpdateServer, type ServerUpdateOutcome, useServerUpdate } from "../ServerUpdateAction";
import {
  type ChannelSwitchRelease,
  closeFinishedUpdateRun,
  collectChannelSwitchTargets,
  collectRestartingMachines,
  collectServerUpdateTargets,
  collectUpdateEverythingResult,
  describeUpdateEverything,
  dropUpdateRunMachines,
  finishUpdateRunProviders,
  machineProviderFailure,
  pickUpdates,
  resolveUpdatePickState,
  runUpdateEverything,
  startUpdateRun,
  updateAllWaits,
  type UpdatePick,
  updatePickedProviders,
  updateRunId,
  type UpdateRunMachine,
} from "./updateEverything.logic";
import {
  clearSavedUpdateEverythingResult,
  readUpdateEverythingRun,
  saveUpdateEverythingResult,
  setUpdateEverythingRun,
  settleUpdateRunMachine,
  showUpdateEverythingResult,
  useUpdateEverythingRun,
  waitForServerUpdateHandoff,
  waitForUpdateRestart,
} from "./updateEverythingRun";

const UPDATE_RESTART_DELAY_MS = 5_000;

/** Servers this desktop app runs; they update with it. */
export function isHostedByThisApp(
  environment: ReturnType<typeof useEnvironments>["environments"][number],
) {
  return (
    isElectron &&
    (environment.entry.target._tag === "PrimaryConnectionTarget" ||
      isDesktopLocalConnectionTarget(environment.entry.target))
  );
}

export type ReportLocalUpdateError = (title: string, description: string) => void;

interface LocalUpdateSteps {
  readonly downloadLocal?: (reportError: ReportLocalUpdateError) => Promise<string | null>;
  readonly resolveInstallVersion?: (reportError: ReportLocalUpdateError) => Promise<string | null>;
  readonly installLocal?: (
    reportError: ReportLocalUpdateError,
    version: string,
  ) => Promise<boolean>;
}

const noRegistryLookupAtom = Atom.make(AsyncResult.initial<null>());

/**
 * `channelSwitch` makes the run move the fleet to that release's track instead of updating it.
 * `lookUpNewest` asks the registry for the newest release while the confirm dialog is open, so
 * servers get the build this app's download will resolve, not the one its last check found.
 */
export function useUpdateEverything(
  localUpdateVersion: string | null,
  channelSwitch?: ChannelSwitchRelease,
  lookUpNewest = false,
) {
  const { environments } = useEnvironments();
  const resolve = useMessages();
  const appVersion = useRunningAppVersion();
  const environmentIds = environmentIdsKey(environments.map(({ environmentId }) => environmentId));
  const sessionStates = useAtomValue(environmentSessionStatesAtom(environmentIds));
  const updateStates = useAtomValue(environmentUpdateStatesAtom(environmentIds));
  const machines = environments.map((environment, index) => ({
    environmentId: environment.environmentId,
    label: environment.label,
    serverConfig: environment.serverConfig,
    connected: environment.connection.phase === "connected",
    connectionError: connectionErrorText(environment.connection, resolve),
    turnedOff: !environment.entry.enabled,
    hostedByThisApp: isHostedByThisApp(environment),
    canMaintain: canUpdateServer(sessionStates[index]!),
    updateState: updateStates[index]!,
  }));
  // Servers follow the registry only when this app updates in the same run, so they never move
  // ahead of it. Preview builds have no registry track. A managed fleet can install from an update
  // mirror that trails the registry, so it keeps the version this app found.
  const registry = useAtomValue(
    lookUpNewest &&
      localUpdateVersion !== null &&
      cliReleaseChannelOf(appVersion) !== "preview" &&
      machines.every((machine) => machine.serverConfig?.managedPolicy === undefined)
      ? npmReleaseAtom(desktopUpdateChannelOf(appVersion))
      : noRegistryLookupAtom,
  );
  const targetVersion = resolveFleetTargetVersion(
    localUpdateVersion ?? appVersion,
    AsyncResult.isSuccess(registry) ? (registry.value?.version ?? null) : null,
  );
  const {
    targets: servers,
    skipped,
    hasRefusal,
  } = channelSwitch
    ? { ...collectChannelSwitchTargets(machines, channelSwitch, resolve), hasRefusal: false }
    : collectServerUpdateTargets(machines, targetVersion, resolve);
  // Track-only hosts save a setting and restart nothing, so they are neither listed nor counted.
  const moving = servers.filter((server) => server.trackOnly !== true);
  const restarts = collectRestartingMachines(machines, moving, localUpdateVersion !== null);
  const providerUpdates = useProviderUpdates();
  // A track switch moves app and servers only; provider updates stay a separate choice.
  const providers = channelSwitch ? { machines: [], updateAll: async () => [] } : providerUpdates;
  const uncheckedProvidersNote = useUncheckedProvidersNote();
  const updateServer = useServerUpdate();
  const stageServerUpdate = useAtomCommand(serverEnvironment.stageServerUpdate, {
    reportFailure: false,
  });

  const localMachines = machines.filter((machine) => machine.hostedByThisApp);
  const offered = {
    localVersion: localUpdateVersion,
    localMachines,
    servers,
    providerMachines: providers.machines,
  };
  const currentRun = useUpdateEverythingRun();
  const restartsApp = (pick: UpdatePick) => pickUpdates(offered, pick).localVersion !== null;
  const providersByEnvironment = useEnvironmentProvidersIgnoringCheckedAt();
  const installing = machines.flatMap(({ environmentId, label, connected, hostedByThisApp }) => {
    const active = connected
      ? (providersByEnvironment.get(environmentId) ?? []).filter(isProviderUpdateActive)
      : [];
    const drivers = [...new Set(active.map(({ driver }) => driver))];
    return drivers.length === 0 ? [] : [{ environmentId, label, hostedByThisApp, drivers }];
  });
  // A track switch updates no providers, and its dialog has its own reasons to wait.
  const bulkWaits = !channelSwitch && updateAllWaits(offered, installing);
  const pickState = (run: typeof currentRun, pick: UpdatePick) => {
    const restarts = restartsApp(pick);
    const inTheWay = installing.filter(
      (machine) =>
        machine.environmentId === pick.environmentId || (restarts && machine.hostedByThisApp),
    );
    return resolveUpdatePickState(
      run,
      pick,
      restarts,
      inTheWay.flatMap(({ drivers }) => drivers),
    );
  };

  const view = describeUpdateEverything(
    {
      localVersion: localUpdateVersion,
      localMachines,
      servers: moving,
      skipped,
      providerMachines: providers.machines,
      installing: channelSwitch ? [] : installing,
    },
    resolve,
  );

  return {
    hasUpdates: servers.length > 0 || providers.machines.length > 0,
    hasRefusedServer: hasRefusal,
    machines,
    ...view,
    restarts,
    uncheckedProvidersNote: channelSwitch ? null : uncheckedProvidersNote,
    restartsApp,
    updateAllWaits: bulkWaits,
    pickState: (pick: UpdatePick) => pickState(currentRun, pick),
    /** `pick` updates one title of the list, beside whatever is already updating. */
    run: async (local: LocalUpdateSteps, pick?: UpdatePick) => {
      if (pick === undefined ? bulkWaits : pickState(readUpdateEverythingRun(), pick) !== null) {
        return;
      }
      const picked = pickUpdates(offered, pick);
      const { downloadLocal, resolveInstallVersion, installLocal }: LocalUpdateSteps =
        pick !== undefined && picked.localVersion === null ? {} : local;
      const localFailures: Array<string> = [];
      const reportLocalError: ReportLocalUpdateError = (title, description) => {
        localFailures.push(`${title}: ${description}`);
      };
      const startedAt = Date.now();
      const runId = (environmentId: EnvironmentId) => updateRunId({ ...pick, environmentId });
      const machinesById = new Map<EnvironmentId, UpdateRunMachine>();
      for (const machine of picked.providerMachines) {
        const only = typeof pick?.only === "object" ? pick.only.driver : null;
        machinesById.set(machine.environmentId, {
          id: runId(machine.environmentId),
          environmentId: machine.environmentId,
          label:
            only === null
              ? machine.label
              : resolve(
                  msg`${{ provider: PROVIDER_DISPLAY_NAMES[only] ?? only }} on ${{ machine: machine.label }}`,
                ),
          updatesProviders: true,
          server: null,
          handedOffVersion: null,
          startedAt,
          result: null,
          failure: null,
          providerFailure: null,
        });
      }
      for (const server of picked.servers) {
        const existing = machinesById.get(server.environmentId);
        machinesById.set(server.environmentId, {
          id: runId(server.environmentId),
          environmentId: server.environmentId,
          label: server.serverLabel,
          updatesProviders: existing?.updatesProviders ?? false,
          server,
          handedOffVersion: null,
          startedAt,
          result: null,
          failure: null,
          providerFailure: null,
        });
      }
      const localVersion = installLocal ? localUpdateVersion : null;
      const started = Array.from(machinesById.values());
      setUpdateEverythingRun((run) =>
        startUpdateRun(
          run,
          {
            ...(channelSwitch ? { trackSwitch: true } : {}),
            localVersion,
            phase: "updating",
            restartAt: null,
            machines: started,
          },
          pick !== undefined,
        ),
      );
      const providerMachineIds = picked.providerMachines.map(({ environmentId }) => environmentId);
      const providerMachineIdSet = new Set(providerMachineIds);
      const stageableServers = picked.servers.filter(
        (server) =>
          providerMachineIdSet.has(server.environmentId) &&
          machines.find((machine) => machine.environmentId === server.environmentId)?.serverConfig
            ?.environment.capabilities.serverUpdateStaging === true,
      );
      const providerResults = new Map<
        UpdateRunMachine["environmentId"],
        { outcomes: ProviderUpdateRunOutcome[]; failure: string | null }
      >();
      const finishedServers: Array<{ label: string; outcome: ServerUpdateOutcome }> = [];
      try {
        const outcome = await runUpdateEverything({
          prepareLocal: () =>
            downloadLocal ? downloadLocal(reportLocalError) : Promise.resolve(localVersion),
          providerMachineIds,
          updateProviders: async (notifyMachineFinished) => {
            await updatePickedProviders(
              offered,
              pick,
              providers.updateAll,
              (environmentId, completed) => {
                const batch = completed.map((run) => getProviderUpdateRunOutcome(run, resolve));
                const failure = machineProviderFailure(batch, resolve);
                providerResults.set(environmentId, { outcomes: batch, failure });
                setUpdateEverythingRun(
                  (run) => run && finishUpdateRunProviders(run, runId(environmentId), failure),
                );
                notifyMachineFinished(environmentId);
              },
            );
            return picked.providerMachines.flatMap(
              ({ environmentId }) => providerResults.get(environmentId)?.outcomes ?? [],
            );
          },
          ...(stageableServers.length > 0
            ? {
                stageServers: () =>
                  new Map(
                    stageableServers.map((server) => [
                      server.environmentId,
                      stageServerUpdate({
                        environmentId: server.environmentId,
                        input: { targetVersion: server.targetVersion, stageOnly: true },
                      }),
                    ]),
                  ),
              }
            : {}),
          servers: picked.servers,
          updateServer: async (server) => {
            const serverStartedAt = Date.now();
            setUpdateEverythingRun(
              (run) =>
                run && {
                  ...run,
                  machines: run.machines.map((machine) =>
                    machine.id === runId(server.environmentId)
                      ? { ...machine, startedAt: serverStartedAt }
                      : machine,
                  ),
                },
            );
            const serverOutcome = await updateServer(server, { quiet: true });
            const providerFailure = providerResults.get(server.environmentId)?.failure ?? null;
            settleUpdateRunMachine(
              runId(server.environmentId),
              serverOutcome.status === "failed" ? serverOutcome.message : providerFailure,
              {
                serverUpdated: serverOutcome.status !== "failed",
                providerFailure,
              },
            );
            const finished = { label: server.serverLabel, outcome: serverOutcome };
            finishedServers.push(finished);
            return finished;
          },
          waitForServerHandoff: (server, finished) =>
            waitForServerUpdateHandoff(server.environmentId, finished),
        });
        const result = (finished: ReadonlyArray<{ label: string; outcome: ServerUpdateOutcome }>) =>
          collectUpdateEverythingResult(
            {
              localVersion: null,
              localFailures,
              servers: finished,
              providers: outcome.providers,
            },
            resolve,
          );
        if (
          outcome.localVersion !== null &&
          installLocal &&
          (await waitForUpdateRestart(UPDATE_RESTART_DELAY_MS))
        ) {
          setUpdateEverythingRun((run) => run && { ...run, phase: "installing", restartAt: null });
          const version = resolveInstallVersion
            ? await resolveInstallVersion(reportLocalError)
            : outcome.localVersion;
          if (version !== null) {
            saveUpdateEverythingResult({ ...result(finishedServers), localVersion: version });
            if (await installLocal(reportLocalError, version)) return;
            clearSavedUpdateEverythingResult();
          }
        }
        setUpdateEverythingRun(
          (run) =>
            run &&
            closeFinishedUpdateRun({
              ...run,
              phase: "updating",
              restartAt: null,
              localVersion: null,
            }),
        );
        showUpdateEverythingResult(result(await Promise.all(outcome.servers)), await getMessages());
      } catch (error) {
        setUpdateEverythingRun((run) => dropUpdateRunMachines(run, started));
        throw error;
      }
    },
  };
}
