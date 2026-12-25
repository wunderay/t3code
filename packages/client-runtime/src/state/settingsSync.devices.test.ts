import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type SyncedClientSetting,
} from "@t3tools/contracts/settings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import {
  syncedBackgroundImageBytes,
  syncedBackgroundImageHash,
  syncedBackgroundImageProblem,
} from "@t3tools/shared/syncedBackgroundImage";
import { describe, expect, it } from "@effect/vitest";

import {
  makeImageSyncConsent,
  makeSettingsSyncRunner,
  receiveSyncedImage,
  sendSyncedSettings,
  type SettingsSyncHost,
  stampSyncedSettingChanges,
  SYNCED_IMAGE_SETTING_KEY,
  syncedImageHash,
} from "./settingsSync.ts";

// Two devices and one host, run with the real host merge and the real image checks.
const keys = ["notificationMode", "theme", "customThemes", "backgroundImage"];
const defaults: Record<string, unknown> = {
  notificationMode: "notifications",
  theme: null,
  customThemes: null,
  backgroundImage: null,
};
const environmentId = EnvironmentId.make("home-server");

type Answer = { readonly accept: boolean; readonly dontAskAgain?: boolean };

function makeHost() {
  return {
    settings: DEFAULT_SERVER_SETTINGS as ServerSettings,
    image: null as { hash: string; image: string } | null,
    uploads: 0,
    downloads: 0,
    updates: 0,
  };
}

function makeDevice(host: ReturnType<typeof makeHost>, now: { value: number }) {
  const device = {
    settings: { ...defaults } as Record<string, unknown>,
    versions: {} as Record<string, number>,
    deviceOnly: [] as string[],
    images: new Map<string, string>(),
    writes: [] as Promise<boolean | "refused">[],
    confirmUpload: true,
    confirmDownload: true,
    declined: "",
    /** How the person answers each prompt; accept when none is queued. */
    answers: [] as Answer[],
    prompts: [] as { kind: "upload" | "download"; bytes: number | null }[],
  };
  // The consent the web and mobile clients use, with the person's answers queued above.
  const consent = makeImageSyncConsent({
    ask: async (kind, bytes) => {
      device.prompts.push({ kind, bytes });
      const { accept, dontAskAgain = false } = device.answers.shift() ?? { accept: true };
      return { accept, dontAskAgain };
    },
    save: (choice) => {
      if (choice.confirmUpload === false) device.confirmUpload = false;
      if (choice.confirmDownload === false) device.confirmDownload = false;
      if (choice.declinedHash !== undefined) device.declined = choice.declinedHash;
      if (choice.deviceOnly) device.deviceOnly = [...device.deviceOnly, SYNCED_IMAGE_SETTING_KEY];
    },
    rerun: () => {},
  });
  const hosts = () => [
    {
      environmentId,
      synced: host.settings.syncedClientSettings,
      generation: 1,
      mayConfigure: true,
      syncEnabled: true,
    },
  ];
  const plan = (_: unknown, current: readonly SettingsSyncHost[]) =>
    consent.plan(
      {
        keys,
        local: device.settings,
        defaults,
        versions: device.versions,
        deviceOnly: device.deviceOnly,
        hosts: current,
        isValid: () => true,
        now: now.value,
      },
      {
        confirmDownload: device.confirmDownload,
        declined: device.declined,
        hasImage: (hash) => device.images.has(hash),
      },
    );
  const sync = makeSettingsSyncRunner({
    read: () => device.settings,
    hosts,
    plan,
    adopt: async (current) => {
      const next = plan(null, current);
      const hash = syncedImageHash(next.adopt.backgroundImage);
      if (hash !== null && !device.images.has(hash)) {
        const image = await receiveSyncedImage(current, hash, async (_, wanted) => {
          host.downloads += 1;
          return host.image?.hash === wanted ? host.image.image : null;
        });
        if (image === null) return;
        device.images.set(hash, image);
      }
      device.settings = { ...device.settings, ...next.adopt };
      device.versions = next.versions ?? device.versions;
    },
    write: (_, patch) => {
      const written = sendSyncedSettings(
        {
          image: (hash) => device.images.get(hash) ?? null,
          stored: async (hash) => host.image?.hash === hash,
          confirmUpload: (image) => consent.confirmUpload(image, device.confirmUpload),
          upload: async (image) => {
            host.uploads += 1;
            if (syncedBackgroundImageProblem(image) !== null) return null;
            host.image = { hash: syncedBackgroundImageHash(image), image };
            return host.image.hash;
          },
          update: async (synced: Record<string, SyncedClientSetting>) => {
            host.updates += 1;
            host.settings = applyServerSettingsPatch(host.settings, {
              syncedClientSettings: synced,
            });
            return true;
          },
        },
        patch,
      );
      device.writes.push(written);
      return written;
    },
  });
  /** A change the person makes on this device. */
  const choose = (changes: Record<string, unknown>) => {
    const next = { ...device.settings, ...changes };
    device.versions =
      stampSyncedSettingChanges({
        keys,
        previous: device.settings,
        next,
        versions: device.versions,
        deviceOnly: device.deviceOnly,
        now: now.value,
      }) ?? device.versions;
    device.settings = next;
  };
  /** Runs passes until nothing is left to send or ask. */
  const settle = async () => {
    for (let pass = 0; pass < 4; pass += 1) {
      await sync();
      // Writes and answers resolve after the pass that sends or asks.
      await Promise.all(device.writes.splice(0));
      // An answer takes effect a few microtasks after the question.
      for (let tick = 0; tick < 3; tick += 1) await Promise.resolve();
    }
  };
  return { device, choose, settle };
}

const backgroundFor = (image: string) => ({
  hash: syncedBackgroundImageHash(image),
  bytes: syncedBackgroundImageBytes(image),
  options: { zoom: 120, blur: 4 },
});

describe("settings sync between two devices", () => {
  it("carries themes, notification mode and the background from one device to the other", async () => {
    const now = { value: 100 };
    const host = makeHost();
    const laptop = makeDevice(host, now);
    const phone = makeDevice(host, now);
    const image = "data:image/jpeg;base64,AAAA";
    laptop.device.images.set(syncedBackgroundImageHash(image), image);
    laptop.choose({
      notificationMode: "off",
      theme: "dracula",
      customThemes: '[{"id":"mine"}]',
      backgroundImage: backgroundFor(image),
    });

    await laptop.settle();
    await phone.settle();

    expect(phone.device.settings).toEqual(laptop.device.settings);
    expect(phone.device.images.get(syncedBackgroundImageHash(image))).toBe(image);
    // Each side was asked once, with the image's size.
    expect(laptop.device.prompts).toEqual([{ kind: "upload", bytes: 3 }]);
    expect(phone.device.prompts).toEqual([{ kind: "download", bytes: 3 }]);

    // Back the other way: the phone's later choice reaches the laptop.
    now.value = 200;
    phone.choose({ theme: "nord", notificationMode: "sound" });
    await phone.settle();
    await laptop.settle();
    expect(laptop.device.settings).toMatchObject({ theme: "nord", notificationMode: "sound" });
  });

  it("sends nothing while nothing changed, and the image only when its hash does", async () => {
    const now = { value: 100 };
    const host = makeHost();
    const laptop = makeDevice(host, now);
    const phone = makeDevice(host, now);
    const image = "data:image/jpeg;base64,BBBB";
    laptop.device.images.set(syncedBackgroundImageHash(image), image);
    laptop.choose({ theme: "dracula", backgroundImage: backgroundFor(image) });
    await laptop.settle();
    await phone.settle();
    const settled = [host.updates, host.uploads, host.downloads];
    expect(settled).toEqual([1, 1, 1]);

    for (const _ of [1, 2, 3]) {
      await laptop.settle();
      await phone.settle();
    }
    expect([host.updates, host.uploads, host.downloads]).toEqual(settled);

    // New framing of the same image moves only the setting.
    now.value = 200;
    laptop.choose({ backgroundImage: { ...backgroundFor(image), options: { zoom: 200 } } });
    await laptop.settle();
    await phone.settle();
    expect(phone.device.settings.backgroundImage).toEqual(laptop.device.settings.backgroundImage);
    expect([host.updates, host.uploads, host.downloads]).toEqual([2, 1, 1]);
    expect(phone.device.prompts).toHaveLength(1);
  });

  it("keeps an image over the cap off the host and off the other device", async () => {
    const now = { value: 100 };
    const host = makeHost();
    const laptop = makeDevice(host, now);
    const phone = makeDevice(host, now);
    const image = `data:image/jpeg;base64,${"A".repeat(23_000_000)}`;
    // Hashing this many bytes is slow; it never reaches anywhere that checks the name.
    const hash = "e".repeat(64);
    laptop.device.images.set(hash, image);
    laptop.choose({
      backgroundImage: { hash, bytes: syncedBackgroundImageBytes(image), options: { zoom: 120 } },
    });

    await laptop.settle();
    await phone.settle();

    expect(host.image).toBeNull();
    expect(host.settings.syncedClientSettings.backgroundImage).toBeUndefined();
    expect(phone.device.settings.backgroundImage).toBeNull();
  });

  it("keeps a background on the device when the person declines to send it", async () => {
    const now = { value: 100 };
    const host = makeHost();
    const laptop = makeDevice(host, now);
    const phone = makeDevice(host, now);
    const image = "data:image/jpeg;base64,DDDD";
    laptop.device.images.set(syncedBackgroundImageHash(image), image);
    laptop.device.answers.push({ accept: false });
    laptop.choose({ theme: "dracula", backgroundImage: backgroundFor(image) });

    await laptop.settle();
    await phone.settle();

    expect(host.uploads).toBe(0);
    expect(laptop.device.deviceOnly).toEqual([SYNCED_IMAGE_SETTING_KEY]);
    expect(phone.device.settings).toMatchObject({ theme: "dracula", backgroundImage: null });
    expect(laptop.device.prompts).toHaveLength(1);
  });

  it("keeps the current background until the person agrees to download, and asks once", async () => {
    const now = { value: 100 };
    const host = makeHost();
    const laptop = makeDevice(host, now);
    const phone = makeDevice(host, now);
    const first = "data:image/jpeg;base64,EEEE";
    laptop.device.images.set(syncedBackgroundImageHash(first), first);
    phone.device.answers.push({ accept: false });
    laptop.choose({ theme: "dracula", backgroundImage: backgroundFor(first) });
    await laptop.settle();
    await phone.settle();
    await phone.settle();

    expect(host.downloads).toBe(0);
    expect(phone.device.settings).toMatchObject({ theme: "dracula", backgroundImage: null });
    expect(phone.device.prompts).toEqual([{ kind: "download", bytes: 3 }]);

    // A newer background is offered again; this time the phone takes it.
    now.value = 200;
    const second = "data:image/jpeg;base64,FFFFFF==";
    laptop.device.images.set(syncedBackgroundImageHash(second), second);
    laptop.choose({ backgroundImage: backgroundFor(second) });
    await laptop.settle();
    await phone.settle();
    expect(phone.device.prompts).toEqual([
      { kind: "download", bytes: 3 },
      { kind: "download", bytes: 4 },
    ]);
    expect(phone.device.settings.backgroundImage).toEqual(backgroundFor(second));
    expect(host.downloads).toBe(1);
  });

  it("stops asking on a device once told not to ask again", async () => {
    const now = { value: 100 };
    const host = makeHost();
    const laptop = makeDevice(host, now);
    const phone = makeDevice(host, now);
    laptop.device.answers.push({ accept: true, dontAskAgain: true });
    phone.device.answers.push({ accept: true, dontAskAgain: true });
    for (const [at, base64] of [
      [100, "GGGG"],
      [200, "HHHH"],
    ] as const) {
      now.value = at;
      const image = `data:image/jpeg;base64,${base64}`;
      laptop.device.images.set(syncedBackgroundImageHash(image), image);
      laptop.choose({ backgroundImage: backgroundFor(image) });
      await laptop.settle();
      await phone.settle();
      expect(phone.device.images.get(syncedBackgroundImageHash(image))).toBe(image);
    }
    expect(laptop.device.prompts).toHaveLength(1);
    expect(phone.device.prompts).toHaveLength(1);
    expect(host.uploads).toBe(2);
  });

  it("keeps other devices' backgrounds out once declined with don't ask again", async () => {
    const now = { value: 100 };
    const host = makeHost();
    const laptop = makeDevice(host, now);
    const phone = makeDevice(host, now);
    phone.device.answers.push({ accept: false, dontAskAgain: true });
    const image = "data:image/jpeg;base64,IIII";
    laptop.device.images.set(syncedBackgroundImageHash(image), image);
    laptop.choose({ backgroundImage: backgroundFor(image) });
    await laptop.settle();
    await phone.settle();

    now.value = 200;
    const next = "data:image/jpeg;base64,JJJJ";
    laptop.device.images.set(syncedBackgroundImageHash(next), next);
    laptop.choose({ backgroundImage: backgroundFor(next), theme: "nord" });
    await laptop.settle();
    await phone.settle();

    expect(phone.device.prompts).toHaveLength(1);
    expect(phone.device.deviceOnly).toEqual([SYNCED_IMAGE_SETTING_KEY]);
    expect(phone.device.settings).toMatchObject({ theme: "nord", backgroundImage: null });
    expect(host.downloads).toBe(0);
  });

  it("lets a device keep each of them to itself", async () => {
    const now = { value: 100 };
    const host = makeHost();
    const laptop = makeDevice(host, now);
    const phone = makeDevice(host, now);
    const image = "data:image/jpeg;base64,CCCC";
    laptop.device.images.set(syncedBackgroundImageHash(image), image);
    phone.device.deviceOnly = [...keys];
    laptop.choose({
      notificationMode: "off",
      theme: "dracula",
      customThemes: "[]",
      backgroundImage: backgroundFor(image),
    });

    await laptop.settle();
    await phone.settle();

    expect(phone.device.settings).toEqual(defaults);
    expect(host.downloads).toBe(0);
    expect(phone.device.prompts).toEqual([]);
  });
});
