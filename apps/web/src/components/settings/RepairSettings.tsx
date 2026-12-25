import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";
import { useState } from "react";
import { useGT } from "gt-react";
import type { MaintenanceAgentConfig } from "@t3tools/contracts/ipc";
import {
  runRepairAction,
  useRepairStatus,
  type RepairAction,
  type RepairStatus,
} from "../maintenance/repairStatus";

export function RepairSettings() {
  const gt = useGT();
  const status = useRepairStatus();
  if (status === null)
    return <p className="p-4 text-sm">{gt`Maintenance is unavailable on this device.`}</p>;
  if (!status) return null;
  return <RepairForm status={status} />;
}

function RepairForm({ status }: { status: RepairStatus }) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const agent = status.agent;
  const modes: Record<MaintenanceAgentConfig["mode"], string> = {
    "full-access": gt`Full access`,
    auto: gt`Auto`,
    "auto-accept-edits": gt`Auto-accept edits`,
    "approval-required": gt`Supervised`,
  };
  const clis: Record<MaintenanceAgentConfig["cli"], string> = {
    codex: "Codex CLI",
    claude: "Claude Code",
  };
  async function submit(action: RepairAction, value?: MaintenanceAgentConfig) {
    if (busy) return;
    setBusy(true);
    try {
      await runRepairAction(action, value);
      setFailed(false);
    } catch {
      setFailed(true);
    }
    setBusy(false);
  }
  const configure = (change: Partial<MaintenanceAgentConfig>) =>
    void submit("configure", { ...agent, ...change });

  return (
    <>
      {status.idleRestart !== undefined && (
        <SettingsRow
          devicePreference
          title={gt`Restart when idle`}
          description={gt`Install ready updates and maintenance fixes after T3 has been in the background for a minute. Active runs, repairs and open terminals delay the restart.`}
          control={
            <Button
              size="sm"
              variant="outline"
              role="switch"
              aria-label={gt`Restart when idle`}
              aria-checked={status.idleRestart}
              disabled={busy}
              onClick={() =>
                void submit(status.idleRestart ? "disableIdleRestart" : "enableIdleRestart")
              }
            >
              {status.idleRestart ? gt`On` : gt`Off`}
            </Button>
          }
        />
      )}
      {status.driveStatus && (
        <SettingsRow
          devicePreference
          title={gt`Windows sandbox`}
          description={status.driveStatus}
          control={
            <div className="flex flex-wrap items-center justify-end gap-1.5">
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void submit("checkDrives")}
              >{gt`Check drives`}</Button>
              {status.needsRepair && (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() => void submit("repairDrives")}
                >{gt`Repair permissions`}</Button>
              )}
            </div>
          }
        />
      )}
      <SettingsRow
        devicePreference
        title={gt`Maintenance agent`}
        description={
          !status.available
            ? gt`Needs the Avalon T3 Code source on this device.`
            : agent.enabled
              ? gt`When T3 fails, a coding agent reads the error data, fixes the cause in a new branch and restarts T3 with the fix. It runs outside T3's server, so it works even when the server cannot start.`
              : gt`Off. Errors are recorded but not fixed.`
        }
        status={
          failed
            ? gt`Could not complete this action.`
            : status.patchReady
              ? gt`A fix is ready and applies when T3 restarts.`
              : gt`${status.runs} of 3 runs used this launch`
        }
        control={
          <div className="flex flex-wrap items-center justify-end gap-1.5" aria-live="polite">
            {status.running ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => void submit("stop")}
              >{gt`Stop`}</Button>
            ) : status.canRetry ? (
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !agent.enabled}
                onClick={() => void submit("retry")}
              >{gt`Run on last error`}</Button>
            ) : null}
            <Button
              size="sm"
              variant="outline"
              role="switch"
              aria-label={gt`Maintenance agent`}
              aria-checked={agent.enabled}
              disabled={busy}
              onClick={() => configure({ enabled: !agent.enabled })}
            >
              {agent.enabled ? gt`On` : gt`Off`}
            </Button>
          </div>
        }
      >
        {status.lines.length > 0 && (
          <pre
            aria-label={gt`Agent output`}
            className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-2 text-xs"
          >
            {status.lines.join("\n")}
          </pre>
        )}
        {status.recent.length > 0 && (
          <ol aria-live="polite" className="min-w-0 divide-y divide-border text-sm">
            {status.recent.map((item) => (
              <li key={item.attempt} className="space-y-1 py-2 break-words">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                  <span className="font-medium">{item.label}</span>
                  <time
                    className="text-xs text-muted-foreground"
                    dateTime={new Date(item.timeMs).toISOString()}
                  >
                    {new Date(item.timeMs).toLocaleString()}
                  </time>
                </div>
                {item.evidence && <p>{item.evidence}</p>}
                <p
                  className={
                    item.state === "running"
                      ? "text-primary"
                      : item.state === "failed" || item.state === "not-fixed"
                        ? "text-destructive"
                        : "text-muted-foreground"
                  }
                >
                  {item.message}
                </p>
              </li>
            ))}
          </ol>
        )}
      </SettingsRow>
      <SettingsRow
        devicePreference
        title={gt`Agent`}
        description={gt`The coding agent CLI and model it runs, signed in as you use it elsewhere. Leave the model empty for the CLI's default.`}
        control={
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Select
              value={agent.cli}
              disabled={busy}
              onValueChange={(cli) => {
                if (cli && cli !== agent.cli)
                  configure({ cli: cli as MaintenanceAgentConfig["cli"], model: "" });
              }}
            >
              <SelectTrigger size="sm" className="w-full sm:w-36" aria-label={gt`Agent CLI`}>
                <SelectValue>{clis[agent.cli]}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end">
                {Object.entries(clis).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Input
              key={agent.cli + agent.model}
              size="sm"
              className="w-full sm:w-40"
              defaultValue={agent.model}
              disabled={busy}
              aria-label={gt`Model`}
              placeholder={gt`Default model`}
              onBlur={(e) => {
                const model = e.target.value.trim();
                if (model !== agent.model) configure({ model });
              }}
            />
          </div>
        }
      />
      <SettingsRow
        devicePreference
        title={gt`Permissions`}
        description={gt`What the agent may do without asking. Nobody is there to approve requests, so Supervised can only read and diagnose.`}
        control={
          <Select
            value={agent.mode}
            disabled={busy}
            onValueChange={(mode) => {
              if (mode && mode !== agent.mode)
                configure({ mode: mode as MaintenanceAgentConfig["mode"] });
            }}
          >
            <SelectTrigger size="sm" className="w-full sm:w-44" aria-label={gt`Permissions`}>
              <SelectValue>{modes[agent.mode]}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end">
              {Object.entries(modes).map(([value, label]) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        devicePreference
        title={gt`Agent command`}
        description={gt`Path to the CLI if it is not on PATH. Leave empty to run codex or claude.`}
        control={
          <Input
            key={agent.command}
            size="sm"
            className="w-full sm:w-64"
            defaultValue={agent.command}
            disabled={busy}
            spellCheck={false}
            aria-label={gt`Agent command`}
            placeholder={agent.cli}
            onBlur={(e) => {
              const command = e.target.value.trim();
              if (command !== agent.command) configure({ command });
            }}
          />
        }
      />
      <SettingsRow
        devicePreference
        title={gt`Reports`}
        description={gt`Each run's prompt and full agent output stay on this device.`}
        control={
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void submit("reports")}
          >{gt`Open reports`}</Button>
        }
      />
    </>
  );
}
