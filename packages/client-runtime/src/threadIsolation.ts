import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ExecutionEnvironmentPlatformOs } from "@t3tools/contracts/environment";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { ThreadIsolationStatus } from "@t3tools/contracts/server";
import type {
  ThreadIsolationBackendChoice,
  ThreadIsolationGroup,
  ThreadIsolationNetwork,
  ThreadIsolationOverride,
} from "@t3tools/contracts/settings";
import { mSource, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

/** Same nearest choice and 32-parent bound as ProviderSessionManager.ancestorsOf. */
export function threadIsolationChoice(
  threadId: ThreadId | null,
  overrides: Readonly<Record<ThreadId, ThreadIsolationOverride>> | undefined,
  threads: ReadonlyMap<
    ThreadId,
    { readonly lineage: { readonly parentThreadId: ThreadId | null } }
  >,
): ThreadIsolationOverride | undefined {
  if (!overrides) return undefined;
  let id = threadId;
  for (let depth = 0; id !== null && depth <= 32; depth++) {
    const choice = overrides[id];
    if (choice !== undefined) return choice;
    id = threads.get(id)?.lineage.parentThreadId ?? null;
  }
  return undefined;
}

/** Clear only a known root. Until its shell loads, a thread could inherit a parent's opt-out. */
export function threadIsolationWrite(
  next: ThreadIsolationOverride,
  parentThreadId: ThreadId | null | undefined,
): ThreadIsolationOverride | null {
  return parentThreadId === null && Object.keys(next).length === 0 ? null : next;
}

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
  refuse: msg("If the sandbox is unavailable, the session cannot start."),
};

export const VARIABLES_DESCRIPTION = msg("NAME passes the server's variable; NAME=value sets one.");

export const GROUP_COPY = {
  title: msg("Allow groups"),
  description: msg(
    "A group adds its folders, ports, variables and hosts to what is allowed here. Hosts count only with Common hosts. Blocked paths stay blocked.",
  ),
  android: msg("Mobile app (Android)"),
  androidHint: msg("Android builds need srt on Linux or WSL for now."),
};

/** The lists of a group, in the order an editor shows them. */
export const GROUP_FIELDS = [
  { key: "readableFolders", label: msg("Readable folders"), placeholder: "/srv/shared" },
  {
    key: "writableFolders",
    label: msg("Writable folders"),
    placeholder: "/srv/shared",
    hint: msg(
      "A folder this machine does not have is skipped, unless it is writable and its parent folder exists: then it is created.",
    ),
  },
  { key: "hosts", label: msg("Allowed hosts"), placeholder: "api.example.com:443" },
  {
    key: "sharedPorts",
    label: msg("Shared ports"),
    placeholder: "8081",
    hint: msg(
      "On Windows, every sandboxed thread can reach these ports while a thread with this group runs.",
    ),
  },
  {
    key: "environment",
    label: msg("Environment variables"),
    // oxlint-disable-next-line t3code/no-untranslated-copy -- a variable's name
    placeholder: "JAVA_HOME",
    hint: VARIABLES_DESCRIPTION,
  },
] as const satisfies ReadonlyArray<{
  readonly key: Exclude<keyof ThreadIsolationGroup, "name">;
  readonly label: string;
  readonly placeholder: string;
  readonly hint?: string;
}>;

export const emptyIsolationGroup = (name: string): ThreadIsolationGroup => ({
  name,
  hosts: [],
  sharedPorts: [],
  readableFolders: [],
  writableFolders: [],
  environment: [],
});

/** The name for a group made now, numbered while another has it: two alike cannot be told apart. */
export function newIsolationGroupName(
  name: string,
  groups: Readonly<Record<string, ThreadIsolationGroup>>,
): string {
  const taken = new Set(Object.values(groups).map((group) => group.name));
  let free = name;
  for (let number = 2; taken.has(free); number += 1) free = `${name} ${number}`;
  return free;
}

/** The chosen groups with one switched, without those deleted since. */
export function toggleIsolationGroup(
  chosen: ReadonlyArray<string>,
  id: string,
  groups: Readonly<Record<string, ThreadIsolationGroup>>,
): ReadonlyArray<string> {
  const others = chosen.filter((entry) => entry !== id && groups[entry] !== undefined);
  return chosen.includes(id) ? others : [...others, id];
}

/**
 * What an Android build and an emulator need, as a group to start from. The variables carry
 * paths because a sandboxed thread's own home folder is empty: tools look there otherwise.
 */
export function androidIsolationGroup(
  name: string,
  os: ExecutionEnvironmentPlatformOs,
  home: string,
): ThreadIsolationGroup {
  const at = (...parts: ReadonlyArray<string>) =>
    [home, ...parts].join(os === "windows" ? "\\" : "/");
  const sdk =
    os === "windows"
      ? at("AppData", "Local", "Android", "Sdk")
      : os === "darwin"
        ? at("Library", "Android", "sdk")
        : at("Android", "Sdk");
  // Never the owner's ~/.gradle: their own builds run its init scripts and cached jars, and its
  // gradle.properties can hold signing keys.
  const gradle = at(".gradle-sandbox");
  return {
    name,
    // JDKs install to system folders a sandbox reads already; Android Studio's own does not.
    readableFolders: [
      sdk,
      ...(os === "darwin" ? ["/Applications/Android Studio.app/Contents/jbr"] : []),
    ],
    writableFolders: [gradle],
    environment: ["JAVA_HOME", `ANDROID_HOME=${sdk}`, `GRADLE_USER_HOME=${gradle}`],
    // adb's server, which runs outside the sandbox. Not Metro's 8081: a request to the owner's
    // Metro acts on the host, and one started in the thread could not take the port.
    sharedPorts: ["5037"],
    // Google's, Maven Central's, Gradle's and JitPack's downloads with where they redirect to,
    // and Expo's CLI.
    hosts: [
      "dl.google.com",
      "repo.maven.apache.org",
      "services.gradle.org",
      "release-assets.githubusercontent.com",
      "plugins.gradle.org",
      "plugins-artifacts.gradle.org",
      "www.jitpack.io",
      "api.expo.dev",
    ].map((host) => `${host}:443`),
  };
}

/**
 * The status line: the backend threads start under, or why none; and the providers that start
 * without isolation under it, grouped by reason.
 */
export function threadIsolationStatusText(
  status: ThreadIsolationStatus | undefined,
  resolve: M = mSource,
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
