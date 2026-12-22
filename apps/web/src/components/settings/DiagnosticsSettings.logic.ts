import { formatProcessName as formatCommandName } from "@t3tools/client-runtime/diagnostics";
import { graphemePrefix } from "@t3tools/shared/graphemes";
import { formatFixed } from "../../lib/formatBytes";

// Web formats with the app's locale; mobile keeps the shared client-runtime formatter.
export function formatDiagnosticsDuration(value: number): string {
  const milliseconds = Math.round(value);
  if (milliseconds < 1_000) return `${formatFixed(milliseconds, 0)} ms`;
  const digits = value >= 10_000 ? 1 : 2;
  const seconds = Number((value / 1_000).toFixed(digits));
  return `${formatFixed(seconds, Number.isInteger(seconds) ? 0 : digits)} s`;
}

export function formatProcessName({
  command,
  name,
}: {
  readonly command: string;
  readonly name?: string;
}): string {
  return name || formatCommandName(command);
}

export function formatShortProcessName(process: {
  readonly command: string;
  readonly name?: string;
}): string {
  const name = formatProcessName(process);
  return name.length <= 42 ? name : `${graphemePrefix(name, 39)}...`;
}
