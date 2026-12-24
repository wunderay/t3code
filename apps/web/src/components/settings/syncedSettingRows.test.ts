import { SYNCED_SETTING_KEYS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { SYNCED_SETTING_ROWS } from "./syncedSettingRows";

it("marks only settings that sync, so a row's device toggle always does something", () => {
  const synced = new Set<string>(SYNCED_SETTING_KEYS);
  expect(
    Object.values(SYNCED_SETTING_ROWS)
      .flatMap((keys) => keys ?? [])
      .filter((key) => !synced.has(key)),
  ).toEqual([]);
});

it("lets every synced setting be kept on this device", () => {
  const marked = new Set(Object.values(SYNCED_SETTING_ROWS).flatMap((keys) => keys ?? []));
  expect(SYNCED_SETTING_KEYS.filter((key) => !marked.has(key))).toEqual([]);
});
