import { Link } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";
import { Button } from "../ui/button";
import { runRepairAction, useRepairStatus } from "./repairStatus";

const openedAt = Date.now();
const cliNames = { codex: "Codex CLI", claude: "Claude Code" } as const;

/** Floats over every page while the maintenance agent works, and after it finishes until dismissed. */
export function MaintenanceAgentPanel() {
  const gt = useGT();
  const status = useRepairStatus();
  const [dismissed, setDismissed] = useState<string>();
  const [collapsed, setCollapsed] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!status) return null;
  const latest = status.recent[0];
  const finished =
    !status.running && latest && latest.timeMs >= openedAt && dismissed !== latest.attempt;
  if (!status.running && !finished) return null;
  const act = (action: "stop" | "retry") => {
    setBusy(true);
    void runRepairAction(action).finally(() => setBusy(false));
  };
  const state = status.running
    ? gt`Working on: ${latest?.label ?? gt`an error`}`
    : (latest?.message ?? "");
  if (collapsed)
    return (
      <button
        type="button"
        className="fixed right-4 bottom-4 z-50 max-w-80 truncate rounded-full border bg-popover px-3 py-1.5 text-sm text-popover-foreground shadow-lg"
        onClick={() => setCollapsed(false)}
      >
        {gt`Maintenance agent`} · {state}
      </button>
    );
  return (
    <section
      aria-label={gt`Maintenance agent`}
      aria-live="polite"
      className="fixed right-4 bottom-4 z-50 flex w-[min(28rem,calc(100vw-2rem))] flex-col gap-2 rounded-lg border bg-popover p-3 text-popover-foreground shadow-lg"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="font-medium text-sm">{gt`Maintenance agent`}</h2>
        <span className="text-muted-foreground text-xs">
          {cliNames[status.agent.cli]}
          {status.agent.model ? " · " + status.agent.model : ""}
        </span>
      </div>
      <p
        className={
          status.running
            ? "text-primary text-sm"
            : latest?.state === "fixed"
              ? "text-sm"
              : "text-destructive text-sm"
        }
      >
        {state}
      </p>
      {status.lines.length > 0 && (
        <pre className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-2 text-xs">
          {status.lines.slice(-12).join("\n")}
        </pre>
      )}
      {status.patchReady && !status.running && (
        <p className="text-sm">{gt`The fix applies when T3 restarts.`}</p>
      )}
      <div className="flex flex-wrap justify-end gap-1.5">
        {status.running ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => act("stop")}>
            {gt`Stop`}
          </Button>
        ) : status.canRetry ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => act("retry")}>
            {gt`Run again`}
          </Button>
        ) : null}
        <Button size="sm" variant="ghost" render={<Link to="/settings/maintenance" />}>
          {gt`Settings`}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          onClick={() =>
            status.running || !latest ? setCollapsed(true) : setDismissed(latest.attempt)
          }
        >
          {status.running ? gt`Minimize` : gt`Dismiss`}
        </Button>
      </div>
    </section>
  );
}
