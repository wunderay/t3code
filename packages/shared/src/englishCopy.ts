import { initializeGT } from "gt-i18n";

/**
 * Sets GT up for a process without a UI language, such as a CLI command. Shared copy throws
 * until GT is set up; it is ready when this returns.
 */
export function loadEnglishCopy(): void {
  void initializeGT({ defaultLocale: "en" });
}
