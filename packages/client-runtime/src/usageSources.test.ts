import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { describe, expect, it } from "vite-plus/test";

import {
  usageSourceId,
  setUsageSourcesEnabled,
  removeUsageSource,
  type UsageSourceCell,
} from "./usageSources.ts";

describe("adding usage limit sources", () => {
  it.each([["http://proxy.test:8318/hub-a", "http://proxy.test:8318/hub-b"]])(
    "retains saved configurations for %s and %s",
    (firstUrl, secondUrl) => {
      let settings: ServerSettings = DEFAULT_SERVER_SETTINGS;
      const sources = [
        [firstUrl, "First hub", "first-key"],
        [secondUrl, "Second hub", "second-key"],
        [`${secondUrl}/extra`, "Third hub", "third-key"],
      ] as const;
      for (const [url, label, managementKey] of sources) {
        const id = usageSourceId(url, settings.usageLimitSources);
        settings = applyServerSettingsPatch(settings, {
          usageLimitSources: {
            [id]: { kind: "cliproxy", url, label, managementKey, enabled: true },
          },
        });
      }
      expect(Object.values(settings.usageLimitSources)).toEqual(
        sources.map(([url, label, managementKey]) => ({
          kind: "cliproxy",
          url,
          label,
          managementKey,
          enabled: true,
        })),
      );
    },
  );
});

it("toggles all duplicate source IDs once per machine without moving credentials across hosts", async () => {
  const cell = (host: string, id: string): UsageSourceCell => ({
    environment: {
      environmentId: EnvironmentId.make(host),
      label: host,
      online: true,
      machine: "server",
      canManage: true,
      canWriteSettings: true,
      config: null,
      providers: [],
    },
    id: UsageLimitSourceId.make(id),
    source: {
      kind: "cliproxy",
      url: "https://proxy.example.com",
      label: id,
      managementKey: host + id,
      enabled: true,
    },
  });
  const first = cell("home", "one");
  const second = cell("home", "two");
  const remote = cell("work", "one");
  const writes: unknown[] = [];
  const update = async (environmentId: EnvironmentId, patch: unknown) => {
    writes.push([environmentId, patch]);
    return AsyncResult.success(null);
  };
  const outcome = await setUsageSourcesEnabled([first, second, remote], false, update);
  expect(outcome.saved).toHaveLength(2);
  expect(writes).toEqual([
    [
      "home",
      {
        usageLimitSources: {
          one: { ...first.source, enabled: false },
          two: { ...second.source, enabled: false },
        },
      },
    ],
    ["work", { usageLimitSources: { one: { ...remote.source, enabled: false } } }],
  ]);
  writes.length = 0;
  await removeUsageSource([first, second], update);
  expect(writes).toEqual([["home", { usageLimitSources: { one: null, two: null } }]]);
});
