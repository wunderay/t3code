import {
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ThreadIsolationBackendChoice,
  type ThreadIsolationNetwork,
  type ThreadIsolationStatus,
} from "@t3tools/contracts";
import { mFallback, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

export const NETWORK_CHOICES: ReadonlyArray<{
  readonly value: ThreadIsolationNetwork;
  readonly label: string;
}> = [
  { value: "provider", label: msg("Provider only") },
  { value: "listed", label: msg("Common hosts") },
  { value: "any", label: msg("Any host") },
];

export const NETWORK_DESCRIPTIONS = {
  provider: msg("Only the provider and T3 Code tools can be reached."),
  listed: msg("Allow the provider, GitHub, PyPI, npm and the hosts listed below."),
  any: msg(
    "Allow all hosts and ports except this machine, including the local network and cloud metadata.",
  ),
} satisfies Record<ThreadIsolationNetwork, string>;

export const BACKEND_CHOICES: ReadonlyArray<{
  readonly value: ThreadIsolationBackendChoice;
  readonly label: string;
}> = [
  { value: "automatic", label: msg("Auto") },
  { value: "srt", label: "srt" },
  // oxlint-disable-next-line t3code/no-untranslated-copy -- product name
  { value: "docker", label: "Docker" },
];

export const FALLBACK_DESCRIPTION = {
  start: msg("If the sandbox is unavailable, the session starts without isolation."),
  refuse: msg("If the sandbox is unavailable, the session cannot start."),
};
export const unisolatedChoice = (refuse: boolean) => (refuse ? "refuse" : "start");

/**
 * The status line: the backend threads start under, or why none; and the providers that start
 * without isolation under it, grouped by reason.
 */
export function threadIsolationStatusText(
  status: ThreadIsolationStatus | undefined,
  resolve: M = mFallback,
): string | undefined {
  if (status === undefined) return undefined;
  const head =
    status.backend === "srt"
      ? status.bridge
        ? resolve(msg("In use: the Windows bridge prepared before srt."))
        : resolve(msg("In use: srt."))
      : status.backend === "docker"
        ? status.detail
          ? resolve(msg`In use: Docker, because ${{ detail: status.detail }}.`)
          : resolve(msg("In use: Docker."))
        : resolve(msg`Sandbox unavailable: ${{ detail: status.detail }}.`);
  const groups = new Map<string, Array<string>>();
  for (const [driver, reason] of Object.entries(
    status.backend === null ? {} : status[status.backend].notIsolated,
  )) {
    const name = PROVIDER_DISPLAY_NAMES[driver as ProviderDriverKind] ?? driver;
    groups.set(reason, [...(groups.get(reason) ?? []), name]);
  }
  const without = [...groups].map(([reason, names]) => `${names.join(", ")}: ${reason}`);
  // Threads that did start without isolation, counted by reason.
  const started = new Map<string, number>();
  for (const reason of Object.values(status.threads ?? {})) {
    started.set(reason, (started.get(reason) ?? 0) + 1);
  }
  const threads = [...started].map(([reason, count]) =>
    resolve(
      msg`${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}: ${{ reason }}`,
    ),
  );
  return [
    head,
    ...(without.length === 0
      ? []
      : [resolve(msg`Without isolation: ${{ list: without.join("; ") }}.`)]),
    ...(threads.length === 0
      ? []
      : [resolve(msg`Started without isolation: ${{ list: threads.join("; ") }}.`)]),
  ].join(" ");
}
