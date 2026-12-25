import { describe, expect, it } from "vite-plus/test";

import {
  leftOutEnvironmentIds,
  type WorkspaceEnvironment,
  awaitsEnvironment,
} from "./workspace.ts";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";

function machine(id: string, overrides: Partial<WorkspaceEnvironment>): WorkspaceEnvironment {
  return {
    environmentId: id as EnvironmentId,
    environmentLabel: id,
    displayUrl: id,
    isRelayManaged: false,
    isEnabled: true,
    isPinned: false,
    connectionState: "connecting",
    connectionError: null,
    connectionErrorTraceId: null,
    ...overrides,
  };
}

describe("leftOutEnvironmentIds", () => {
  const laptop = machine("laptop", { isExpectedOffline: true });

  it("leaves out an expected-offline machine next to one that can connect", () => {
    expect(
      leftOutEnvironmentIds([laptop, machine("server", { connectionState: "connected" })]),
    ).toEqual(new Set([laptop.environmentId]));
  });

  it("keeps an expected-offline machine when the other one awaits approval", () => {
    const pending = machine("server", { connectionState: "reconnecting", awaitingApproval: true });
    expect(leftOutEnvironmentIds([laptop, pending])).toEqual(new Set());
  });
});

describe("awaitsEnvironment", () => {
  const environmentId = EnvironmentId.make("environment-1");
  const other = EnvironmentId.make("environment-2");

  it.each<[EnvironmentConnectionPhase, "config" | "no config", EnvironmentId | null, boolean]>([
    ["connecting", "no config", null, true],
    ["connected", "no config", null, true],
    ["connected", "config", null, false],
    ["reconnecting", "config", null, false],
    ["offline", "no config", null, false],
    ["error", "no config", null, false],
    ["connecting", "no config", environmentId, true],
    ["connecting", "no config", other, false],
  ])("%s with %s, scoped to %s: %s", (connectionState, config, scope, expected) => {
    const configs = new Map(config === "config" ? [[environmentId, {}]] : []);
    expect(awaitsEnvironment([{ environmentId, connectionState }], configs, scope)).toBe(expected);
  });
});
