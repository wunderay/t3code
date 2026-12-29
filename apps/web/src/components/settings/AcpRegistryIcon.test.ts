import { DEFAULT_PRIVACY_PREFERENCES, setPrivacyPreferences } from "@t3tools/shared/privacy";
import { expect, it, vi } from "vite-plus/test";

import { loadCachedAcpRegistryIcon } from "./AcpRegistryIcon";

it("privacy mode does not fetch third-party registry icons", async () => {
  const fetchIcon = vi.fn();
  setPrivacyPreferences({ ...DEFAULT_PRIVACY_PREFERENCES });
  vi.stubGlobal("fetch", fetchIcon);
  try {
    await expect(
      loadCachedAcpRegistryIcon("https://cdn.agentclientprotocol.com/registry/icons/privacy.svg"),
    ).rejects.toThrow("disabled");
    expect(fetchIcon).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
