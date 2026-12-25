import type { MaintenanceAgentConfig } from "@t3tools/contracts/ipc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";
import { render, stubGlobal } from "../../../test/render";
import { MaintenanceAgentPanel } from "../maintenance/MaintenanceAgentPanel";
import { RepairSettings } from "./RepairSettings";
import { SettingsSection } from "./settingsLayout";

// The panel records its opening time at module load and hides earlier repairs.
const clock = vi.hoisted(() => {
  const openedAt = 1_750_000_000_000;
  return { openedAt, now: vi.spyOn(Date, "now").mockReturnValue(openedAt) };
});
clock.now.mockRestore();

const agent: MaintenanceAgentConfig = {
  enabled: true,
  cli: "codex",
  model: "",
  command: "",
  mode: "full-access",
};
const status = (running: boolean, config = agent) => ({
  available: true,
  agent: config,
  running,
  lines: running ? ["$ vp test run"] : [],
  runs: 1,
  activity: "",
  recent: [
    {
      attempt: "repair-1",
      timeMs: clock.openedAt + 1000,
      state: running ? ("running" as const) : ("fixed" as const),
      label: "T3 server failed to start",
      message: running ? "The maintenance agent is working on it." : "Restored the setting.",
    },
  ],
  canRetry: !running,
  patchReady: false,
  idleRestart: false,
});
const bridge = (repairAgent: unknown, onRepairActivity?: unknown) =>
  stubGlobal("desktopBridge", {
    repairAgent,
    ...(onRepairActivity ? { onRepairActivity } : {}),
    getLocalEnvironmentBootstraps: () => [],
    getLocalEnvironmentEnabled: () => true,
    getClientSettings: async () => DEFAULT_CLIENT_SETTINGS,
  });

it("changes the agent's permission level and CLI from settings", async () => {
  let config = agent;
  const repairAgent = vi.fn(async (action: string, value?: MaintenanceAgentConfig) => {
    if (action === "configure" && value) config = value;
    return status(false, config);
  });
  using _bridge = bridge(repairAgent);
  await using screen = await render(
    <SettingsSection title="Error diagnostics">
      <RepairSettings />
    </SettingsSection>,
    { router: "/settings/maintenance" },
  );
  await screen.getByRole("combobox", { name: "Permissions" }).click();
  await page.getByRole("option", { name: "Auto-accept edits" }).click();
  await vi.waitFor(() =>
    expect(repairAgent).toHaveBeenCalledWith("configure", { ...agent, mode: "auto-accept-edits" }),
  );
  await screen.getByRole("combobox", { name: "Agent CLI" }).click();
  await page.getByRole("option", { name: "Claude Code" }).click();
  await vi.waitFor(() =>
    expect(repairAgent).toHaveBeenCalledWith("configure", {
      ...agent,
      mode: "auto-accept-edits",
      cli: "claude",
    }),
  );
});

it("pops up with the agent's progress and stops or reruns it", async () => {
  let notify: () => void = () => {};
  let running = true;
  const repairAgent = vi.fn(async () => status(running));
  using _bridge = bridge(repairAgent, (cb: () => void) => {
    notify = cb;
    return () => {};
  });
  await using screen = await render(<MaintenanceAgentPanel />, { router: "/" });
  await expect.element(screen.getByText("$ vp test run")).toBeVisible();
  await screen.getByRole("button", { name: "Stop" }).click();
  expect(repairAgent).toHaveBeenCalledWith("stop", undefined);
  running = false;
  notify();
  await expect.element(screen.getByText("Restored the setting.")).toBeVisible();
  await screen.getByRole("button", { name: "Run again" }).click();
  expect(repairAgent).toHaveBeenCalledWith("retry", undefined);
  await screen.getByRole("button", { name: "Dismiss" }).click();
  await expect.element(screen.getByText("Restored the setting.")).not.toBeInTheDocument();
});
