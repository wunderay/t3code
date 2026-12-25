import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";

import {
  AVAILABLE_CONNECTION_STATE,
  BearerConnectionTarget,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import type { EnvironmentCatalogState } from "./connections.ts";
import { awaitsFirstAnswer } from "./loadStep.ts";
import {
  createEnvironmentShellSummaryAtom,
  createShellLoadStepAtom,
  EMPTY_SHELL_STATE,
  type EnvironmentShellStatus,
  ShellSyncError,
} from "./shell.ts";

it("waits for a query's first answer, not for a refetch or an unreachable machine's retry", () => {
  const failed = AsyncResult.fail("gone");
  const retrying = AsyncResult.fail("gone", { waiting: true });
  expect([
    awaitsFirstAnswer(AsyncResult.initial(true), false),
    awaitsFirstAnswer(failed),
    awaitsFirstAnswer(retrying, false),
    awaitsFirstAnswer(retrying),
    awaitsFirstAnswer(AsyncResult.success([], { waiting: true })),
  ]).toEqual([true, false, false, true, false]);
});

it("sums up a machine's shell by its connection and by whether it keeps failing", () => {
  const id = EnvironmentId.make("machine");
  const target = new BearerConnectionTarget({ environmentId: id, connectionId: id, label: id });
  const entry = { target, profile: Option.none(), enabled: true };
  const connection = (phase: SupervisorConnectionState["phase"]) =>
    AsyncResult.success({ ...AVAILABLE_CONNECTION_STATE, phase });
  const connectionAtom = Atom.make(connection("connecting"));
  const shellAtom = Atom.make(EMPTY_SHELL_STATE);
  const summaryAtom = createEnvironmentShellSummaryAtom({
    catalogValueAtom: Atom.make<EnvironmentCatalogState>({
      isReady: true,
      entries: new Map([[id, entry]]),
    }),
    shellStateValueAtom: () => shellAtom,
    shellLoadStepAtom: createShellLoadStepAtom(
      () => connectionAtom,
      () => shellAtom,
    ),
    leftOutEnvironmentIdsAtom: Atom.make(new Set<EnvironmentId>()),
  });
  const registry = AtomRegistry.make();
  registry.mount(summaryAtom);
  const steps = (
    [
      ["connecting", "synchronizing"],
      ["connected", "synchronizing"],
      ["connected", "empty"],
      ["connected", "synchronizing"],
      ["connected", "empty"],
      ["connected", "synchronizing"],
      ["connected", "live"],
      ["offline", "cached"],
    ] satisfies ReadonlyArray<readonly [SupervisorConnectionState["phase"], EnvironmentShellStatus]>
  ).map(([phase, status]) => {
    registry.set(connectionAtom, connection(phase));
    const error =
      status === "empty" ? Option.some(new ShellSyncError({ cause: "gone" })) : Option.none();
    registry.set(shellAtom, { ...EMPTY_SHELL_STATE, status, error });
    const summary = registry.get(summaryAtom);
    return [
      summary.hasSynchronizingShell,
      summary.hasSyncingConnectedShell,
      summary.hasFailedShell,
    ];
  });
  expect(steps).toEqual([
    [true, false, false],
    [true, true, false],
    [false, true, false],
    [true, true, false],
    [false, false, true],
    [false, false, true],
    [false, false, false],
    [false, false, false],
  ]);
  registry.dispose();
});
