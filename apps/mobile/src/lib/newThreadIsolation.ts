import { ThreadId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ThreadIsolationOverride } from "@t3tools/contracts/settings";
import * as Schema from "effect/Schema";
export const NewThreadIsolation = Schema.Record(
  Schema.String,
  Schema.Struct({
    recent: Schema.Array(Schema.String),
    choices: ThreadIsolationOverride,
    optOutDraftId: Schema.optional(ThreadId),
  }),
);
export type NewThreadIsolation = typeof NewThreadIsolation.Type;

/** Older mobile clients stored disabled with the defaults for the whole machine. */
export function sandboxDefaults(value: ThreadIsolationOverride | undefined) {
  const choices = { ...value };
  delete choices.disabled;
  return choices;
}
export function rememberNewThreads(
  stored: NewThreadIsolation | undefined,
  environmentId: EnvironmentId,
  ids: readonly ThreadId[],
): NewThreadIsolation {
  const previous = stored?.[environmentId];
  return {
    ...stored,
    [environmentId]: {
      choices: sandboxDefaults(previous?.choices),
      recent: [...new Set([...ids, ...(previous?.recent ?? [])])].slice(0, 10),
      ...(previous?.optOutDraftId && !ids.includes(previous.optOutDraftId)
        ? { optOutDraftId: previous.optOutDraftId }
        : {}),
    },
  };
}
export function rememberIsolation(
  stored: NewThreadIsolation | undefined,
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
  choices: ThreadIsolationOverride,
  draftId?: ThreadId,
): NewThreadIsolation {
  const previous = stored?.[environmentId];
  const recent = previous?.recent ?? [];
  if (threadId !== null && (!recent.includes(threadId) || choices.disabled)) return stored ?? {};
  // A sandbox opt-out belongs to one creation, never to the machine's defaults.
  const optOutDraftId =
    threadId === null ? (choices.disabled ? draftId : undefined) : previous?.optOutDraftId;
  return {
    ...stored,
    [environmentId]: { recent, choices: sandboxDefaults(choices), optOutDraftId },
  };
}
export function draftIsolation(
  stored: NewThreadIsolation | undefined,
  environmentId: EnvironmentId,
  draftId?: ThreadId,
) {
  const previous = stored?.[environmentId];
  const choices = sandboxDefaults(previous?.choices);
  if (draftId && previous?.optOutDraftId === draftId) choices.disabled = true;
  return Object.keys(choices).length > 0 ? choices : undefined;
}
