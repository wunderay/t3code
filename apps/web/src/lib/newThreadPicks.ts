import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { ThreadIsolationOverride } from "@t3tools/contracts/settings";
import { sandboxDefaults } from "@t3tools/shared/serverSettings";
import type {
  ProjectSettingSource,
  ResolvedProjectSettings,
} from "@t3tools/shared/projectSettings";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";

const NEW_THREAD_PICKS_STORAGE_KEY = "t3code:new-thread-picks:v1";

const NewThreadPicks = Schema.Struct({
  runtimeMode: Schema.optionalKey(RuntimeMode),
  envMode: Schema.optionalKey(Schema.Literals(["local", "worktree"])),
});
export type NewThreadPicks = typeof NewThreadPicks.Type;

const NEW_THREAD_ISOLATION_STORAGE_KEY = "t3code:new-thread-isolation:v1";
// Per environment: isolation choices name that machine's paths and hosts.
const NewThreadIsolation = Schema.Record(Schema.String, ThreadIsolationOverride);

/** Permissions and workspace last picked on a new thread; the next new thread starts with them. */
export function readNewThreadPicks(): NewThreadPicks {
  try {
    return getLocalStorageItem(NEW_THREAD_PICKS_STORAGE_KEY, NewThreadPicks) ?? {};
  } catch {
    return {};
  }
}

export function rememberNewThreadPick(pick: NewThreadPicks): void {
  try {
    setLocalStorageItem(
      NEW_THREAD_PICKS_STORAGE_KEY,
      { ...readNewThreadPicks(), ...pick },
      NewThreadPicks,
    );
  } catch {
    // Unavailable storage only loses the memory of the pick.
  }
}

/** A last pick beats the environment-wide default, never one set for the project or in its t3.json. */
export function lastPickApplies(source: ProjectSettingSource): boolean {
  return source === "environment";
}

/** Project settings whose workspace default is the last pick, where that pick applies. */
export function withLastWorkspacePick<Settings extends ResolvedProjectSettings>(
  resolved: Settings,
  picks: NewThreadPicks = readNewThreadPicks(),
): Settings {
  const envMode = lastPickApplies(resolved.sources.defaultThreadEnvMode)
    ? picks.envMode
    : undefined;
  return envMode
    ? { ...resolved, settings: { ...resolved.settings, defaultThreadEnvMode: envMode } }
    : resolved;
}

/** Isolation choices last saved on a recent new thread of this environment; the next one takes them. */
function readNewThreadIsolation(environmentId: string): ThreadIsolationOverride | undefined {
  try {
    return getLocalStorageItem(NEW_THREAD_ISOLATION_STORAGE_KEY, NewThreadIsolation)?.[
      environmentId
    ];
  } catch {
    return undefined;
  }
}

export function rememberNewThreadIsolation(
  environmentId: string,
  choices: ThreadIsolationOverride,
): void {
  if (choices.disabled) return;
  try {
    setLocalStorageItem(
      NEW_THREAD_ISOLATION_STORAGE_KEY,
      {
        ...getLocalStorageItem(NEW_THREAD_ISOLATION_STORAGE_KEY, NewThreadIsolation),
        [environmentId]: choices,
      },
      NewThreadIsolation,
    );
  } catch {
    // Unavailable storage only loses the memory of the choices.
  }
}

const RECENT_NEW_THREADS_STORAGE_KEY = "t3code:recent-new-threads:v1";
const RecentNewThreads = Schema.Record(Schema.String, Schema.Array(Schema.String));
const RECENT_NEW_THREADS_KEPT = 10;

/**
 * Records threads that new threads became (several for a multi-model send),
 * whose isolation choices the next new thread takes. Keeping the recent few
 * rather than only the last makes the order overlapping sends finish in
 * irrelevant.
 */
export function rememberNewThreads(environmentId: string, threadIds: readonly ThreadId[]): void {
  try {
    const stored = getLocalStorageItem(RECENT_NEW_THREADS_STORAGE_KEY, RecentNewThreads);
    const recent = [
      ...threadIds,
      ...(stored?.[environmentId] ?? []).filter((id) => !threadIds.includes(id as ThreadId)),
    ].slice(0, RECENT_NEW_THREADS_KEPT);
    setLocalStorageItem(
      RECENT_NEW_THREADS_STORAGE_KEY,
      { ...stored, [environmentId]: recent },
      RecentNewThreads,
    );
  } catch {
    // Unavailable storage only loses the memory of the choices.
  }
}

export function isRecentNewThread(environmentId: string, threadId: string): boolean {
  try {
    return (
      getLocalStorageItem(RECENT_NEW_THREADS_STORAGE_KEY, RecentNewThreads)?.[
        environmentId
      ]?.includes(threadId) ?? false
    );
  } catch {
    return false;
  }
}

/**
 * The settings write that gives a new thread the remembered isolation choices. What was
 * chosen on the thread itself before its first send, "No sandbox" in the composer among it,
 * stays and wins: the first session reads it.
 */
export function newThreadIsolationPatch(
  environmentId: string,
  threadId: ThreadId,
  current: ThreadIsolationOverride | undefined,
): { readonly threadIsolationOverrides: Record<ThreadId, ThreadIsolationOverride | null> } | null {
  const choices = sandboxDefaults(readNewThreadIsolation(environmentId));
  if (Object.keys(choices).length === 0) return null;
  return { threadIsolationOverrides: { [threadId]: { ...choices, ...current } } };
}

/** A new thread's first session reads its isolation choices, so its turn starts only once they are saved. */
export async function startAfterNewThreadIsolation<Failure, Result>(
  save: (() => Promise<Failure | null>) | null,
  start: () => Promise<Result>,
): Promise<Failure | Result> {
  const failure = save === null ? null : await save();
  return failure ?? start();
}
