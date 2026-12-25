import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import type { SettingsTarget } from "./settings-environment-filter";
import {
  machineBetaLockReason,
  managedSettingReason,
  planMobileScopedSettingsClear,
  planMobileScopedSettingsPatch,
  resolveMobileSettingsTargets,
  uniformMobileSetting,
} from "./settings-scoped-server";

const firstId = "first" as EnvironmentId;
const secondId = "second" as EnvironmentId;
const firstProject = "first-project" as ProjectId;
const secondProject = "second-project" as ProjectId;

it("preserves each project's writing instructions when changing the mode", () => {
  const style = {
    ...DEFAULT_SERVER_SETTINGS.sourceControlWritingStyle,
    customInstructions: "Short titles",
    followChangeRequestTemplates: false,
  };
  const targets = resolveMobileSettingsTargets(
    [
      environment(firstId, {
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: { [firstProject]: { sourceControlWritingStyle: style } },
      }),
    ],
    [{ environmentId: firstId, id: firstProject }],
  );
  expect(
    planMobileScopedSettingsPatch(targets, true, { sourceControlWritingStyle: { mode: "custom" } }),
  ).toEqual([
    {
      environmentId: firstId,
      patch: {
        projectSettingsOverrides: {
          [firstProject]: { sourceControlWritingStyle: { ...style, mode: "custom" } },
        },
      },
    },
  ]);
});

describe("mobile usage-limit settings across environments", () => {
  it.each(["autoResumeLimitedThreads"] as const)(
    "shows %s as mixed and can enable it everywhere without changing other settings",
    (key) => {
      const targets = resolveMobileSettingsTargets(
        [
          environment(firstId, { ...DEFAULT_SERVER_SETTINGS, [key]: true }),
          environment(secondId, { ...DEFAULT_SERVER_SETTINGS, [key]: false }),
        ],
        null,
      );

      expect(uniformMobileSetting(targets, key)).toBeNull();
      const writes = planMobileScopedSettingsPatch(targets, false, { [key]: true });
      expect(writes).toEqual([
        { environmentId: firstId, patch: { [key]: true } },
        { environmentId: secondId, patch: { [key]: true } },
      ]);
      const updatedTargets = targets.map((target) => ({
        ...target,
        settings: {
          ...target.settings,
          [key]:
            writes.find((write) => write.environmentId === target.environment.environmentId)?.patch[
              key
            ] ?? target.settings[key],
        },
      }));
      expect(uniformMobileSetting(updatedTargets, key)).toBe(true);
      expect(uniformMobileSetting(targets.slice(0, 1), key)).toBe(true);
      expect(uniformMobileSetting(targets.slice(1), key)).toBe(false);
      expect(uniformMobileSetting([], key)).toBeNull();
    },
  );
});

function environment(environmentId: EnvironmentId, settings: ServerSettings): SettingsTarget {
  return {
    environmentId,
    serverConfig: {
      settings,
      environment: { capabilities: { projectSettingsOverrides: true } },
    },
  } as SettingsTarget;
}

describe("mobile project settings scope", () => {
  it("edits each checkout's own override without changing either environment default", () => {
    const firstSettings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      responseStreamingMode: "paragraph",
      projectSettingsOverrides: { [firstProject]: { defaultAutoPull: true } },
    };
    const secondSettings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      responseStreamingMode: "turn",
      projectSettingsOverrides: {},
    };
    const targets = resolveMobileSettingsTargets(
      [environment(firstId, firstSettings), environment(secondId, secondSettings)],
      [
        { environmentId: firstId, id: firstProject },
        { environmentId: secondId, id: secondProject },
      ],
    );

    const writes = planMobileScopedSettingsPatch(targets, true, {
      responseStreamingMode: "turn",
    });
    expect(writes).toEqual([
      {
        environmentId: firstId,
        patch: {
          projectSettingsOverrides: {
            [firstProject]: { defaultAutoPull: true, responseStreamingMode: "turn" },
          },
        },
      },
      {
        environmentId: secondId,
        patch: { projectSettingsOverrides: { [secondProject]: { responseStreamingMode: "turn" } } },
      },
    ]);
    expect(firstSettings.responseStreamingMode).toBe("paragraph");
    expect(secondSettings.responseStreamingMode).toBe("turn");
  });

  it("resets only the selected page's override and rejects environment-wide writes", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: {
        [firstProject]: { defaultAutoPull: true, responseStreamingMode: "turn" },
      },
    };
    const targets = resolveMobileSettingsTargets(
      [environment(firstId, settings)],
      [{ environmentId: firstId, id: firstProject }],
    );

    expect(planMobileScopedSettingsClear(targets, ["responseStreamingMode"])).toEqual([
      {
        environmentId: firstId,
        patch: { projectSettingsOverrides: { [firstProject]: { defaultAutoPull: true } } },
      },
    ]);
    expect(
      planMobileScopedSettingsPatch(targets, true, { enableProviderUpdateChecks: false }),
    ).toEqual([]);
  });
});

describe("managed settings across environments", () => {
  it("names the manager when any selected environment locks the setting", () => {
    const managed = {
      ...environment(secondId, DEFAULT_SERVER_SETTINGS),
      serverConfig: {
        ...environment(secondId, DEFAULT_SERVER_SETTINGS).serverConfig,
        managedPolicy: { organization: "Example Corp", lockedSettings: ["storageCleanup"] },
      },
    } as SettingsTarget;
    const targets = resolveMobileSettingsTargets(
      [environment(firstId, DEFAULT_SERVER_SETTINGS), managed],
      null,
    );

    expect(managedSettingReason(targets, ["storageCleanup.logsAfterDays"])).toBe(
      "Managed by Example Corp.",
    );
    expect(managedSettingReason(targets, ["defaultAutoPull", "storageCleanup"])).toBe(
      "Managed by Example Corp.",
    );
    expect(managedSettingReason(targets, ["defaultAutoPull"])).toBeUndefined();
    expect(managedSettingReason(targets.slice(0, 1), ["storageCleanup"])).toBeUndefined();
  });
});

describe("machineBetaLockReason", () => {
  const noConnect = {
    organization: "Example Corp",
    lockedSettings: [],
    limits: { connect: false },
  };
  const connectAllowed = { organization: "Example Corp", lockedSettings: [] };
  const connectDenied = "Example Corp's policy does not allow T3 Connect.";

  it("blocks turning guest links on while the policy turns T3 Connect off", () => {
    expect(machineBetaLockReason(noConnect, "guestSharingEnabled", false)).toBe(connectDenied);
    // Turning them off still works.
    expect(machineBetaLockReason(noConnect, "guestSharingEnabled", true)).toBeUndefined();
    expect(machineBetaLockReason(connectAllowed, "guestSharingEnabled", false)).toBeUndefined();
    expect(machineBetaLockReason(undefined, "guestSharingEnabled", false)).toBeUndefined();
  });

  it("leaves other switches alone when only T3 Connect is denied", () => {
    expect(machineBetaLockReason(noConnect, "workflowsEnabled", false)).toBeUndefined();
  });

  it("names the organization when the policy locks the setting itself", () => {
    const locked = { organization: "Example Corp", lockedSettings: ["guestSharingEnabled"] };
    expect(machineBetaLockReason(locked, "guestSharingEnabled", true)).toBe(
      "Managed by Example Corp.",
    );
    expect(machineBetaLockReason(locked, "workflowsEnabled", false)).toBeUndefined();
  });
});
