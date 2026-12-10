import type { DesktopBridge } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { AnchoredToastProvider } from "../ui/toast";
import { AutoUpdateSettingsRow } from "./AutoUpdateSettingsRow";

const bridgeWith = (bridge: Partial<DesktopBridge>): Disposable => {
  window.desktopBridge = bridge as DesktopBridge;
  return { [Symbol.dispose]: () => delete window.desktopBridge };
};

it("saves the automatic updates choice through the desktop app", async () => {
  let saved = true;
  const setAutoUpdate = vi.fn(async (enabled: boolean) => (saved = enabled));
  using _bridge = bridgeWith({ getAutoUpdate: async () => saved, setAutoUpdate });
  await using screen = await render(
    <AnchoredToastProvider>
      <AutoUpdateSettingsRow managed={undefined} />
    </AnchoredToastProvider>,
  );

  const toggle = screen.getByRole("switch", { name: "Automatic updates" });
  await expect.element(toggle).toBeChecked();
  await toggle.click();

  expect(setAutoUpdate).toHaveBeenCalledWith(false);
  await expect.element(toggle).not.toBeChecked();
});

it("hides the row in a desktop app that predates the setting", async () => {
  using _bridge = bridgeWith({});
  await using screen = await render(<AutoUpdateSettingsRow managed={undefined} />);

  await expect.element(screen.getByText("Automatic updates")).not.toBeInTheDocument();
});
