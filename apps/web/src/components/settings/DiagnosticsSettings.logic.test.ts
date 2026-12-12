import { describe, expect, it } from "vite-plus/test";

import { formatShortProcessName } from "./DiagnosticsSettings.logic";

describe("formatShortProcessName", () => {
  it("keeps a character whole when a long process name is cut", () => {
    const name = formatShortProcessName(`/tmp/${"n".repeat(38)}😀tail-of-a-long-name`);
    expect(name).toBe(`${"n".repeat(38)}...`);

    const prefix = "n".repeat(37);
    expect(formatShortProcessName(`/tmp/${prefix}🇨🇦-longer`)).toBe(`${prefix}...`);
  });
});
