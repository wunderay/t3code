import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { __setClientSettingsForTests, useClientSettings } from "../../hooks/useSettings";
import { SettingsRow } from "./settingsLayout";
import { SettingsSyncSection } from "./SettingsSyncSection";

it("keeps a setting on this device from its row and brings it back from the list", async () => {
  __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS);
  await using screen = await render(
    <>
      <SettingsRow id="chat-width" title="Chat width" />
      <SettingsSyncSection />
    </>,
  );
  const toggle = screen.getByRole("button", { name: "Keep on this device only" });
  await expect.element(screen.getByText("Every setting follows your other devices.")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Sync all" })).not.toBeInTheDocument();

  await toggle.click();
  await expect.element(toggle).toHaveAttribute("aria-pressed", "true");
  const kept = screen.getByRole("list", { name: "Kept on this device only" });
  await expect.element(kept.getByText("Chat width")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Sync all" })).toBeVisible();

  await kept.getByRole("button", { name: "Use synced value" }).click();
  await expect.element(toggle).toHaveAttribute("aria-pressed", "false");
  await expect.element(screen.getByText("Every setting follows your other devices.")).toBeVisible();
});

it("asks again before backgrounds move once the person said not to", async () => {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    backgroundSyncConfirmDownload: false,
    backgroundSyncDeclinedHash: "abc",
  });
  function Declined() {
    return <output>{useClientSettings((settings) => settings.backgroundSyncDeclinedHash)}</output>;
  }
  await using screen = await render(
    <>
      <SettingsSyncSection />
      <Declined />
    </>,
  );
  await expect.element(screen.getByText("Backgrounds move without asking.")).toBeVisible();
  await expect.element(screen.getByRole("status")).toHaveTextContent("abc");

  await screen.getByRole("button", { name: "Ask again" }).click();
  await expect
    .element(screen.getByText("Backgrounds move without asking."))
    .not.toBeInTheDocument();
  await expect.element(screen.getByRole("status")).toHaveTextContent("");
});
