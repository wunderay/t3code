import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  type ImageSyncAnswer,
  makeImageSyncConsent,
} from "@t3tools/client-runtime/state/settings-sync";

import type { Preferences } from "../persistence/mobile-preferences";
import {
  ASK_BEFORE_BACKGROUNDS_MOVE,
  backgroundsMoveWithoutAsking,
  backgroundSyncChoicePatch,
  mobileImageConsent,
  planMobileSettingsSync,
  withSyncStamps,
} from "./settingsSync";

const NOW = 1_000;
const laptop = EnvironmentId.make("laptop");

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("withSyncStamps", () => {
  it("stamps a changed shared preference under its web name", () => {
    expect(
      withSyncStamps({}, { workingShelfEnabled: false, streamingHapticsEnabled: true }),
    ).toEqual({
      workingShelfEnabled: false,
      streamingHapticsEnabled: true,
      syncedSettingVersions: { sidebarWorkingShelfEnabled: NOW },
    });
  });

  it("leaves unchanged, device-only and sync-written preferences unstamped", () => {
    expect(withSyncStamps({}, { workingShelfEnabled: true })).toEqual({
      workingShelfEnabled: true,
    });
    expect(withSyncStamps({ deviceOnlySettings: ["language"] }, { language: "de" })).toEqual({
      language: "de",
    });
    const adopted = { language: "de", syncedSettingVersions: { language: 5 } };
    expect(withSyncStamps({}, adopted)).toBe(adopted);
  });
});

describe("planMobileSettingsSync", () => {
  it("adopts and sends settings under the names each side uses", () => {
    const plan = planMobileSettingsSync(
      { workingShelfEnabled: false, syncedSettingVersions: { sidebarWorkingShelfEnabled: 20 } },
      [
        {
          environmentId: laptop,
          synced: { sidebarRowLayout: { value: { top: ["title"] }, updatedAt: 30 } },
        },
      ],
    );
    expect(plan.adopt).toEqual({ threadRowLayout: { top: ["title"] } });
    expect(plan.versions).toEqual({ sidebarWorkingShelfEnabled: 20, sidebarRowLayout: 30 });
    expect(plan.writes).toEqual([
      {
        environmentId: laptop,
        patch: { sidebarWorkingShelfEnabled: { value: false, updatedAt: 20 } },
      },
    ]);
  });
});

it("does not send an agent's older row layout over one chosen on another device", () => {
  const setAt = (ms: number) => new Date(ms).toISOString();
  const agent = { threadRowLayout: { top: ["agent"] }, threadRowLayoutSetAt: setAt(400) };
  const adopted = { ...agent, ...withSyncStamps({}, agent) };
  expect(adopted.syncedSettingVersions).toEqual({
    sidebarRowLayout: 400,
    sidebarRowLayoutSetAt: 400,
  });
  const host = {
    environmentId: laptop,
    synced: {
      sidebarRowLayout: { value: { top: ["title"] }, updatedAt: 500 },
      sidebarRowLayoutSetAt: { value: setAt(500), updatedAt: 500 },
    },
  };
  const plan = planMobileSettingsSync(adopted, [host]);
  expect(plan.adopt).toEqual({
    threadRowLayout: { top: ["title"] },
    threadRowLayoutSetAt: setAt(500),
  });
  expect(plan.writes).toEqual([]);
});

describe("background sync on the phone", () => {
  const hash = "a".repeat(64);
  const other = "b".repeat(64);
  const background = { hash, bytes: 3, ratio: 1.5, options: { blur: 4 } };
  const image = "data:image/jpeg;base64,AAAA";
  const hostWith = (value: unknown, updatedAt = 30) => ({
    environmentId: laptop,
    synced: { backgroundImage: { value, updatedAt } },
  });

  /** A phone whose prompts are answered from a queue and whose answers land in its preferences. */
  function makePhone(preferences: Preferences) {
    const phone = {
      preferences,
      answers: [] as ImageSyncAnswer[],
      asked: [] as Array<{ kind: string; bytes: number | null }>,
      reruns: 0,
    };
    const consent = makeImageSyncConsent({
      ask: async (kind, bytes) => {
        phone.asked.push({ kind, bytes });
        return phone.answers.shift() ?? null;
      },
      save: (choice) => {
        phone.preferences = {
          ...phone.preferences,
          ...backgroundSyncChoicePatch(phone.preferences, choice),
        };
      },
      rerun: () => {
        phone.reruns += 1;
      },
    });
    const plan = (hosts: Parameters<typeof planMobileSettingsSync>[1]) =>
      planMobileSettingsSync(phone.preferences, hosts, (input) =>
        consent.plan(input, mobileImageConsent(phone.preferences)),
      );
    const answered = async () => {
      for (let tick = 0; tick < 3; tick += 1) await Promise.resolve();
    };
    return { phone, consent, plan, answered };
  }

  it("sends a background picked here under the web client's name", () => {
    const stamped = withSyncStamps({}, { backgroundImage: background });
    expect(stamped.syncedSettingVersions).toEqual({ backgroundImage: NOW });
    const plan = planMobileSettingsSync({ ...stamped }, [{ environmentId: laptop, synced: {} }]);
    expect(plan.writes).toEqual([
      { environmentId: laptop, patch: { backgroundImage: { value: background, updatedAt: NOW } } },
    ]);
  });

  it("ignores a host's background it cannot read", () => {
    const plan = planMobileSettingsSync({}, [hostWith({ hash: "not-a-hash", bytes: 3 })]);
    expect(plan.adopt).toEqual({});
  });

  it("asks before downloading, keeps its own background until then, and takes it once agreed", async () => {
    const { phone, plan, answered } = makePhone({});
    phone.answers.push({ accept: true, dontAskAgain: false });
    expect(plan([hostWith(background)]).adopt).toEqual({});
    expect(phone.asked).toEqual([{ kind: "download", bytes: 3 }]);
    await answered();
    expect(phone.reruns).toBe(1);
    expect(plan([hostWith(background)]).adopt).toEqual({ backgroundImage: background });
    expect(phone.preferences.backgroundSyncConfirmDownload).toBeUndefined();
  });

  it("does not offer a declined background again, and stops asking after always", async () => {
    const { phone, plan, answered } = makePhone({});
    phone.answers.push({ accept: false, dontAskAgain: false });
    plan([hostWith(background)]);
    await answered();
    expect(phone.preferences.backgroundSyncDeclinedHash).toBe(hash);
    expect(plan([hostWith(background)]).adopt).toEqual({});
    expect(phone.asked).toHaveLength(1);

    phone.answers.push({ accept: true, dontAskAgain: true });
    const newer = { ...background, hash: other };
    plan([hostWith(newer, 40)]);
    await answered();
    expect(phone.preferences.backgroundSyncConfirmDownload).toBe(false);
    const third = { ...background, hash: "c".repeat(64) };
    expect(plan([hostWith(third, 50)]).adopt).toEqual({ backgroundImage: third });
    expect(phone.asked).toHaveLength(2);
  });

  it("asks before uploading, once per image, and keeps a declined one on this phone", async () => {
    const { phone, consent } = makePhone({ syncedSettingVersions: { backgroundImage: 5 } });
    phone.answers.push({ accept: false, dontAskAgain: false });
    const first = consent.confirmUpload(image, true);
    const again = consent.confirmUpload(image, true);
    expect(await first).toBe(false);
    expect(await again).toBe(false);
    expect(phone.asked).toEqual([{ kind: "upload", bytes: 3 }]);
    expect(phone.preferences.deviceOnlySettings).toEqual(["backgroundImage"]);
    expect(phone.preferences.backgroundSyncConfirmUpload).toBeUndefined();
  });

  it("uploads without asking after always", async () => {
    const { phone, consent } = makePhone({});
    phone.answers.push({ accept: true, dontAskAgain: true });
    expect(await consent.confirmUpload(image, true)).toBe(true);
    expect(phone.preferences.backgroundSyncConfirmUpload).toBe(false);
    expect(phone.preferences.deviceOnlySettings).toBeUndefined();
    expect(await consent.confirmUpload("data:image/jpeg;base64,BBBB", false)).toBe(true);
    expect(phone.asked).toHaveLength(1);
  });

  it("reads its answers from the preferences, asking by default", () => {
    const fresh = mobileImageConsent({});
    expect(fresh.confirmDownload).toBe(true);
    expect(fresh.declined).toBe("");
    expect(fresh.hasImage(hash)).toBe(false);
    const answered = mobileImageConsent({
      backgroundImage: background,
      backgroundSyncConfirmDownload: false,
      backgroundSyncDeclinedHash: other,
    });
    expect(answered).toMatchObject({ confirmDownload: false, declined: other });
    expect(answered.hasImage(hash)).toBe(true);
  });
});

describe("asking again before backgrounds move", () => {
  it("is offered once either question was turned off, and turns both back on", () => {
    expect(backgroundsMoveWithoutAsking({})).toBe(false);
    expect(backgroundsMoveWithoutAsking({ backgroundSyncDeclinedHash: "abc" })).toBe(false);
    expect(backgroundsMoveWithoutAsking({ backgroundSyncConfirmUpload: false })).toBe(true);
    const asked: Preferences = {
      backgroundSyncConfirmDownload: false,
      backgroundSyncDeclinedHash: "abc",
    };
    const reset: Preferences = { ...asked, ...ASK_BEFORE_BACKGROUNDS_MOVE };
    expect(backgroundsMoveWithoutAsking(reset)).toBe(false);
    expect(mobileImageConsent(reset)).toMatchObject({ confirmDownload: true, declined: "" });
  });
});
