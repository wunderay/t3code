import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ThreadTranscript } from "@t3tools/contracts/orchestrationV2";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { toKindScopedComposerContextId } from "@t3tools/shared/composerContextReferences";
import { threadTranscriptHeader } from "@t3tools/shared/threadTranscript";
import * as DateTime from "effect/DateTime";

/** The JSONL file web attaches for a thread on an environment the agent cannot read. */
export function threadTranscriptAttachment(
  environmentId: EnvironmentId,
  transcript: OrchestrationV2ThreadTranscript,
): { readonly name: string; readonly mimeType: string; readonly text: string } {
  const updatedAt = DateTime.formatIso(transcript.updatedAt);
  const id = toKindScopedComposerContextId(
    "thread",
    `${environmentId}:${transcript.threadId}:${updatedAt}`,
  );
  const sanitized = transcript.title.replace(/[^\p{L}\p{N}._ -]/gu, "_");
  const title = sanitized.slice(0, splitsSurrogatePair(sanitized, 64) ? 63 : 64) || "Thread";
  return {
    name: `${title}-${id.slice(-16)}.jsonl`,
    mimeType: "application/x-ndjson",
    text: [
      threadTranscriptHeader(environmentId, transcript),
      ...transcript.items.map((row) => `${JSON.stringify(row)}\n`),
    ].join(""),
  };
}

/**
 * Environments whose threads the composer can import: connected ones other than its own and the
 * ones linked to it, whose threads the agent reads itself.
 */
export function threadTranscriptImportEnvironments(
  connected: ReadonlyArray<EnvironmentId>,
  input: { readonly environmentId: EnvironmentId; readonly linked: ReadonlySet<EnvironmentId> },
): EnvironmentId[] {
  return connected.filter(
    (environmentId) => environmentId !== input.environmentId && !input.linked.has(environmentId),
  );
}

/**
 * Active threads on `environments` whose title or environment label matches `query`, most
 * recently updated first.
 */
export function threadTranscriptImportCandidates<
  Thread extends {
    readonly environmentId: EnvironmentId;
    readonly title: string;
    readonly archivedAt: string | null;
    readonly updatedAt: string;
  },
>(
  threads: ReadonlyArray<Thread>,
  environments: ReadonlyMap<EnvironmentId, string>,
  query: string,
): Thread[] {
  const needle = query.trim().toLocaleLowerCase();
  return threads
    .filter(
      (thread) =>
        environments.has(thread.environmentId) &&
        thread.archivedAt === null &&
        `${thread.title} ${environments.get(thread.environmentId)}`
          .toLocaleLowerCase()
          .includes(needle),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}
