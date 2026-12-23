import { expect, it } from "@effect/vitest";

import {
  DEFAULT_MOBILE_THEME_ID,
  getMobileThemeVariables,
  themeColorContrastRatio,
  themeFillOn,
} from "./mobileTheme.ts";

it("fills a button as visibly on light as on dark", () => {
  for (const role of ["--color-warning", "--color-grouped-card"] as const) {
    for (const appearance of ["light", "dark"] as const) {
      const surface = getMobileThemeVariables(DEFAULT_MOBILE_THEME_ID, appearance)[role];
      expect(themeColorContrastRatio(themeFillOn(surface), surface)).toBeCloseTo(1.25, 1);
    }
  }
});
