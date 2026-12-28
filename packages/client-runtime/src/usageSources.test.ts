import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { describe, expect, it } from "vite-plus/test";

import type { ProvidersEnvironment } from "./providersMatrix.ts";
import {
  buildUsageSourceRows,
  saveUsageSource,
  usageSourceForm,
  usageSourceId,
  usageSourceView,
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

describe("editing a usage limit source", () => {
  const url = "https://hub.test";
  const environment = (id: string, managementKey: string, enabled: boolean) =>
    ({
      environmentId: EnvironmentId.make(id),
      label: id,
      machine: "laptop",
      online: true,
      canManage: true,
      canWriteSettings: true,
      providers: [],
      config: {
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          usageLimitSources: { [`${id}-hub`]: { kind: "http", url, managementKey, enabled } },
        },
      },
    }) as unknown as ProvidersEnvironment;
  const environments = [environment("a", "marker-a", false), environment("b", "marker-b", true)];
  const [row] = buildUsageSourceRows(environments);

  it.each([
    { patch: { label: "Work" }, keys: ["marker-a", "marker-b"], asksAgain: false },
    { patch: { url: "https://other.test" }, keys: ["", ""], asksAgain: true },
  ])("keeps each environment's own key and switch: $patch", async ({ patch, keys, asksAgain }) => {
    const form = { ...usageSourceForm(environments, row!), ...patch };
    const view = usageSourceView(form, environments);
    expect(view.keyNote !== null).toBe(asksAgain);
    const written: unknown[] = [];
    await saveUsageSource(
      view.targets.chosen,
      form,
      view.source!,
      (id) =>
        environments.find(({ environmentId }) => environmentId === id)?.config?.settings
          .usageLimitSources,
      async (_, { usageLimitSources }) => {
        written.push(usageLimitSources);
        return AsyncResult.success(null);
      },
    );
    const saved = { kind: "http", url, ...patch };
    expect(written).toEqual([
      { "a-hub": { ...saved, managementKey: keys[0], enabled: false } },
      { "b-hub": { ...saved, managementKey: keys[1], enabled: true } },
    ]);
  });
});

it("lists a loopback quota source once per environment", () => {
  const environment = (id: string, url: string) =>
    ({
      environmentId: EnvironmentId.make(id),
      label: id,
      online: true,
      config: {
        settings: {
          ...DEFAULT_SERVER_SETTINGS,
          usageLimitSources: { quota: { kind: "http", url, managementKey: "", enabled: true } },
        },
      },
    }) as unknown as ProvidersEnvironment;
  const targets = (url: string) =>
    buildUsageSourceRows([environment("a", url), environment("b", url)]).map(({ cells }) =>
      cells.map((cell) => cell.environment.environmentId),
    );
  expect(targets("https://quota.test/quota")).toEqual([["a", "b"]]);
  expect(targets("http://127.0.0.1:9000/quota")).toEqual([["a"], ["b"]]);
});
