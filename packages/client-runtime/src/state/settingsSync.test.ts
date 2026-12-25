import { AuthSettingsWriteScope, EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";

import {
  makeImageSyncConsent,
  makeSettingsSyncRunner,
  planSettingsSync,
  syncCallOutcome,
  type SettingsSyncHost,
  type SettingsSyncRunnerHost,
  stampSyncedSettingChanges,
  type SettingsSyncInput,
} from "./settingsSync.ts";

const laptop = EnvironmentId.make("laptop");
const server = EnvironmentId.make("server");

const base: SettingsSyncInput = {
  keys: ["chatWidth", "wordWrap"],
  local: { chatWidth: "comfortable", wordWrap: true },
  defaults: { chatWidth: "comfortable", wordWrap: true },
  versions: {},
  deviceOnly: [],
  hosts: [],
  isValid: (_key, value) => value !== "invalid",
  now: 100,
};

describe("planSettingsSync", () => {
  it("does nothing with no hosts and only defaults", () => {
    expect(planSettingsSync(base)).toEqual({ adopt: {}, versions: null, writes: [] });
  });

  it("offers a changed setting no host holds, and takes one a host holds", () => {
    const plan = planSettingsSync({
      ...base,
      local: { chatWidth: "wide", wordWrap: false },
      hosts: [{ environmentId: laptop, synced: { wordWrap: { value: true, updatedAt: 50 } } }],
    });
    expect(plan.adopt).toEqual({ wordWrap: true });
    expect(plan.versions).toEqual({ chatWidth: 100, wordWrap: 50 });
    expect(plan.writes).toEqual([
      { environmentId: laptop, patch: { chatWidth: { value: "wide", updatedAt: 100 } } },
    ]);
  });

  it("takes the newest choice and sends it to the hosts that lack it", () => {
    const plan = planSettingsSync({
      ...base,
      local: { chatWidth: "wide", wordWrap: true },
      versions: { chatWidth: 60, wordWrap: 10 },
      hosts: [
        {
          environmentId: laptop,
          synced: {
            chatWidth: { value: "comfortable", updatedAt: 40 },
            wordWrap: { value: false, updatedAt: 70 },
          },
        },
        { environmentId: server, synced: { wordWrap: { value: true, updatedAt: 10 } } },
      ],
    });
    expect(plan.adopt).toEqual({ wordWrap: false });
    expect(plan.versions).toEqual({ chatWidth: 60, wordWrap: 70 });
    expect(plan.writes).toEqual([
      { environmentId: laptop, patch: { chatWidth: { value: "wide", updatedAt: 60 } } },
      {
        environmentId: server,
        patch: {
          chatWidth: { value: "wide", updatedAt: 60 },
          wordWrap: { value: false, updatedAt: 70 },
        },
      },
    ]);
  });

  it("is settled once device and hosts agree", () => {
    const synced = { chatWidth: { value: "wide", updatedAt: 60 } };
    expect(
      planSettingsSync({
        ...base,
        local: { chatWidth: "wide", wordWrap: true },
        versions: { chatWidth: 60 },
        hosts: [{ environmentId: laptop, synced }],
      }),
    ).toEqual({ adopt: {}, versions: null, writes: [] });
  });

  it("leaves a setting kept on this device alone both ways", () => {
    expect(
      planSettingsSync({
        ...base,
        local: { chatWidth: "wide", wordWrap: true },
        versions: { chatWidth: 10 },
        deviceOnly: ["chatWidth"],
        hosts: [{ environmentId: laptop, synced: { chatWidth: { value: "max", updatedAt: 90 } } }],
      }),
    ).toEqual({ adopt: {}, versions: null, writes: [] });
  });

  it("ignores a newer value this device cannot use and does not overwrite it", () => {
    const plan = planSettingsSync({
      ...base,
      local: { chatWidth: "wide", wordWrap: true },
      versions: { chatWidth: 10 },
      hosts: [
        { environmentId: laptop, synced: { chatWidth: { value: "invalid", updatedAt: 90 } } },
      ],
    });
    expect(plan).toEqual({ adopt: {}, versions: null, writes: [] });
  });
});

describe("stampSyncedSettingChanges", () => {
  const input = {
    keys: ["chatWidth", "wordWrap"],
    previous: { chatWidth: "comfortable", wordWrap: true, other: 1 },
    versions: { wordWrap: 5 },
    deviceOnly: [],
    now: 100,
  };

  it("stamps a change past the newest choice this device knows, whatever its clock says", () => {
    const keys = ["chatWidth"];
    // The phone's clock runs ahead: its choice arrived stamped 1100.
    const host = {
      environmentId: EnvironmentId.make("laptop"),
      synced: { chatWidth: { value: "full", updatedAt: 1100 } },
    };
    const versions = stampSyncedSettingChanges({
      keys,
      previous: { chatWidth: "full" },
      next: { chatWidth: "wide" },
      versions: { chatWidth: 1100 },
      deviceOnly: [],
      now: 1030,
    });
    expect(versions).toEqual({ chatWidth: 1101 });
    expect(
      planSettingsSync({
        keys,
        local: { chatWidth: "wide" },
        defaults: { chatWidth: "comfortable" },
        versions: versions!,
        deviceOnly: [],
        hosts: [host],
        isValid: () => true,
        now: 1030,
      }),
    ).toEqual({
      adopt: {},
      versions: null,
      writes: [
        {
          environmentId: host.environmentId,
          patch: { chatWidth: { value: "wide", updatedAt: 1101 } },
        },
      ],
    });
  });

  it("stamps only synced settings that changed", () => {
    expect(
      stampSyncedSettingChanges({
        ...input,
        next: { chatWidth: "wide", wordWrap: true, other: 2 },
      }),
    ).toEqual({ chatWidth: 100, wordWrap: 5 });
  });

  it("returns null when nothing synced changed or the setting is kept on this device", () => {
    expect(stampSyncedSettingChanges({ ...input, next: { ...input.previous, other: 2 } })).toBe(
      null,
    );
    expect(
      stampSyncedSettingChanges({
        ...input,
        deviceOnly: ["chatWidth"],
        next: { ...input.previous, chatWidth: "wide" },
      }),
    ).toBe(null);
  });
});

describe("makeSettingsSyncRunner", () => {
  const keys = ["chatWidth", "wordWrap"];
  const defaults = { chatWidth: "comfortable", wordWrap: true };

  function setup(initial: (typeof defaults & { versions: Record<string, number> }) | null) {
    const world = {
      settings: initial,
      hosts: [] as SettingsSyncRunnerHost[],
      writes: [] as Array<{ environmentId: string; patch: unknown }>,
      adoptions: 0,
      failSaves: false,
      failWrites: false as boolean | "refused",
    };
    const plan = (
      settings: typeof defaults & { versions: Record<string, number> },
      hosts: readonly SettingsSyncHost[],
    ) =>
      planSettingsSync({
        keys,
        local: settings,
        defaults,
        versions: settings.versions,
        deviceOnly: [],
        hosts,
        isValid: () => true,
        now: 100,
      });
    const sync = makeSettingsSyncRunner({
      read: () => world.settings,
      hosts: () => world.hosts,
      plan,
      adopt: async (hosts) => {
        world.adoptions += 1;
        // A real save resolves later, as the device's storage does.
        await Promise.resolve();
        // Bounded, so a runner that retries in a loop fails the test instead of hanging it.
        if (world.failSaves && world.adoptions < 5) return;
        const current = world.settings!;
        const next = plan(current, hosts);
        world.settings = { ...current, ...next.adopt, versions: next.versions ?? current.versions };
      },
      write: async (environmentId, patch) => {
        world.writes.push({ environmentId, patch });
        return world.failWrites === "refused" ? "refused" : !world.failWrites;
      },
    });
    return { world, sync };
  }

  const host = (
    id: string,
    synced: SettingsSyncHost["synced"],
    options: { generation?: number; mayConfigure?: boolean; syncEnabled?: boolean } = {},
  ): SettingsSyncRunnerHost => ({
    environmentId: EnvironmentId.make(id),
    synced,
    generation: options.generation ?? 1,
    mayConfigure: options.mayConfigure ?? true,
    syncEnabled: options.syncEnabled ?? true,
  });

  it("waits for the settings to load and for a host it may configure", async () => {
    const loading = setup(null);
    loading.world.hosts = [host("laptop", { chatWidth: { value: "wide", updatedAt: 50 } })];
    await loading.sync();
    expect(loading.world).toMatchObject({ adoptions: 0, writes: [] });

    const guestOnly = setup({ ...defaults, wordWrap: false, versions: {} });
    guestOnly.world.hosts = [
      host("guest", { chatWidth: { value: "wide", updatedAt: 50 } }, { mayConfigure: false }),
    ];
    await guestOnly.sync();
    expect(guestOnly.world).toMatchObject({
      adoptions: 0,
      writes: [],
      settings: { chatWidth: "comfortable" },
    });
  });

  it("adopts the person's hosts first, then sends its own choices only to them", async () => {
    const { world, sync } = setup({ ...defaults, wordWrap: false, versions: {} });
    world.hosts = [
      host("laptop", { chatWidth: { value: "wide", updatedAt: 50 } }),
      host("guest", { chatWidth: { value: "full", updatedAt: 90 } }, { mayConfigure: false }),
    ];

    await sync();

    expect(world.settings).toEqual({
      chatWidth: "wide",
      wordWrap: false,
      versions: { chatWidth: 50, wordWrap: 100 },
    });
    expect(world.adoptions).toBe(1);
    expect(world.writes).toEqual([
      { environmentId: "laptop", patch: { wordWrap: { value: false, updatedAt: 100 } } },
    ]);
  });

  it("sends a patch once per connection, even to a host that drops it", async () => {
    const { world, sync } = setup({ ...defaults, chatWidth: "wide", versions: { chatWidth: 100 } });
    world.hosts = [host("laptop", {})];

    await sync();
    await sync();
    expect(world.writes).toHaveLength(1);

    world.hosts = [host("laptop", {}, { generation: 2 })];
    await sync();
    expect(world.writes).toHaveLength(2);
  });

  it("sends nothing more to a host that keeps this session out of its sync group", async () => {
    const { world, sync } = setup({ ...defaults, chatWidth: "wide", versions: { chatWidth: 100 } });
    world.hosts = [host("team-server", {})];
    world.failWrites = "refused";

    await sync();
    await Promise.resolve();
    world.settings = {
      ...world.settings!,
      wordWrap: false,
      versions: { chatWidth: 100, wordWrap: 101 },
    };
    await sync();
    expect(world.writes).toHaveLength(1);

    // A member may have added it meanwhile; a reconnect tries again.
    world.failWrites = false;
    world.hosts = [host("team-server", {}, { generation: 2 })];
    await sync();
    expect(world.writes).toHaveLength(2);
  });

  it("does not plan again while an adoption is being saved", async () => {
    const { world, sync } = setup({ ...defaults, versions: {} });
    world.hosts = [host("laptop", { chatWidth: { value: "wide", updatedAt: 50 } })];

    await Promise.all([sync(), sync()]);

    expect(world.adoptions).toBe(1);
    expect(world.settings?.chatWidth).toBe("wide");
  });

  it("syncs only with the hosts this device opted in", async () => {
    const { world, sync } = setup({ ...defaults, wordWrap: false, versions: {} });
    world.hosts = [
      host("laptop", { chatWidth: { value: "wide", updatedAt: 50 } }),
      host("team-server", { chatWidth: { value: "full", updatedAt: 90 } }, { syncEnabled: false }),
    ];

    await sync();

    expect(world.settings).toMatchObject({ chatWidth: "wide", wordWrap: false });
    expect(world.writes.map(({ environmentId }) => environmentId)).toEqual(["laptop"]);
  });

  it("does not retry a failed save until something changes", async () => {
    const { world, sync } = setup({ ...defaults, versions: {} });
    world.hosts = [host("laptop", { chatWidth: { value: "wide", updatedAt: 50 } })];
    world.failSaves = true;

    await sync();
    await sync();
    expect(world.adoptions).toBe(1);

    world.failSaves = false;
    world.hosts = [host("laptop", { chatWidth: { value: "full", updatedAt: 60 } })];
    await sync();
    expect(world.adoptions).toBe(2);
    expect(world.settings?.chatWidth).toBe("full");
  });

  it("sends a refused patch again, at most three times", async () => {
    const { world, sync } = setup({ ...defaults, chatWidth: "wide", versions: { chatWidth: 100 } });
    world.hosts = [host("laptop", {})];
    world.failWrites = true;

    for (const _ of [1, 2, 3, 4]) await sync();
    expect(world.writes).toHaveLength(3);

    // A new connection may take it.
    world.failWrites = false;
    world.hosts = [host("laptop", {}, { generation: 2 })];
    await sync();
    await sync();
    expect(world.writes).toHaveLength(4);
  });
});

it("reads a refusal from the sync group apart from other failures", () => {
  const refusal = new EnvironmentAuthorizationError({
    message: "not in the group",
    requiredScope: AuthSettingsWriteScope,
  });
  expect(syncCallOutcome(AsyncResult.success({}))).toBe(true);
  expect(syncCallOutcome(AsyncResult.failure(Cause.fail(refusal)))).toBe("refused");
  expect(syncCallOutcome(AsyncResult.failure(Cause.fail(new Error("socket closed"))))).toBe(false);
  expect(syncCallOutcome(AsyncResult.failure(Cause.die("boom")))).toBe(false);
});

describe("makeImageSyncConsent", () => {
  const image = "data:image/jpeg;base64,AAAA";
  const unanswered = () => {
    const asked: string[] = [];
    const consent = makeImageSyncConsent({
      ask: async (kind) => {
        asked.push(kind);
        return null;
      },
      save: () => {
        throw new Error("nothing was answered");
      },
      rerun: () => {},
    });
    return { asked, consent };
  };

  it("sends without asking once told not to ask, and asks again when nobody answered", async () => {
    const { asked, consent } = unanswered();
    expect(await consent.confirmUpload(image, false)).toBe(true);
    expect(await consent.confirmUpload(image, true)).toBe(false);
    expect(await consent.confirmUpload(image, true)).toBe(false);
    expect(asked).toEqual(["upload", "upload"]);
  });

  it("offers a host's background again when nobody answered", async () => {
    const { asked, consent } = unanswered();
    const input: SettingsSyncInput = {
      ...base,
      keys: ["backgroundImage"],
      local: { backgroundImage: null },
      defaults: { backgroundImage: null },
      hosts: [
        {
          environmentId: laptop,
          synced: { backgroundImage: { value: { hash: "abc", bytes: 3 }, updatedAt: 5 } },
        },
      ],
      isValid: () => true,
    };
    const choices = { confirmDownload: true, declined: "", hasImage: () => false };
    expect(consent.plan(input, choices).adopt).toEqual({});
    expect(consent.plan(input, choices).adopt).toEqual({});
    expect(asked).toEqual(["download"]);
    for (let tick = 0; tick < 3; tick += 1) await Promise.resolve();
    consent.plan(input, choices);
    expect(asked).toEqual(["download", "download"]);
  });
});
