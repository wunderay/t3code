import { formatProcessName } from "@t3tools/client-runtime/diagnostics";

const processNameGraphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

export function formatShortProcessName(command: string): string {
  const name = formatProcessName(command);
  if (name.length <= 42) return name;
  const end = processNameGraphemes.segment(name).containing(39)?.index ?? 39;
  return `${name.slice(0, end)}...`;
}
