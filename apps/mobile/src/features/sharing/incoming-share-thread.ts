import {
  filterSearchableThreads,
  threadTitleMatchesQuery,
} from "@t3tools/client-runtime/state/thread-search";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { mSource, type M } from "gt-react-native";

import type { DraftComposerAttachment } from "../../lib/composerImages";
import type { ComposerDraft } from "../../state/use-composer-drafts";
import {
  skippedShareAttachmentsWarning,
  type IncomingShareDestination,
  type IncomingShareDraft,
  type selectIncomingShareAttachmentsForServer,
} from "./incoming-share-model";
import { persistHolderThenConsume } from "./share-holder";

export interface ShareThreadRow {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly projectTitle: string | null;
  /** Set only when threads come from more than one machine. */
  readonly environmentLabel: string | null;
  readonly connected: boolean;
}

/** Threads a share can go into: listed, not archived, newest first, matching the query. */
export function shareThreadRows(
  threads: ReadonlyArray<
    Parameters<typeof filterSearchableThreads>[0][number] & {
      readonly environmentId: EnvironmentId;
      readonly id: ThreadId;
      readonly projectId: string;
      readonly title: string;
      readonly updatedAt: string;
    }
  >,
  context: {
    readonly projects: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly id: string;
      readonly title: string;
    }>;
    readonly environments: ReadonlyArray<{
      readonly environmentId: EnvironmentId;
      readonly environmentLabel: string;
      readonly connectionState: string;
    }>;
    readonly query: string;
    readonly untitledTitle: string;
  },
): ReadonlyArray<ShareThreadRow> {
  const listed = filterSearchableThreads(threads);
  const showsMachines = new Set(listed.map((thread) => thread.environmentId)).size > 1;
  const projectTitles = new Map(
    context.projects.map((project) => [`${project.environmentId}:${project.id}`, project.title]),
  );
  const environments = new Map(
    context.environments.map((environment) => [environment.environmentId, environment]),
  );
  return listed
    .map((thread) => {
      const environment = environments.get(thread.environmentId);
      return {
        key: `${thread.environmentId}:${thread.id}`,
        environmentId: thread.environmentId,
        threadId: thread.id,
        title: thread.title.trim() || context.untitledTitle,
        projectTitle: projectTitles.get(`${thread.environmentId}:${thread.projectId}`) ?? null,
        environmentLabel: showsMachines ? (environment?.environmentLabel ?? null) : null,
        connected: environment?.connectionState === "connected",
        updatedAt: thread.updatedAt,
      };
    })
    .filter((row) =>
      threadTitleMatchesQuery(
        [row.title, row.projectTitle, row.environmentLabel].filter(Boolean).join(" "),
        context.query,
      ),
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .map(({ updatedAt: _updatedAt, ...row }) => row);
}

export interface ShareThreadImportDeps {
  readonly getShare: (shareId: string) => IncomingShareDraft | null;
  readonly release: (shareId: string, destination: IncomingShareDestination) => Promise<void>;
  readonly selectAttachments: (
    share: IncomingShareDraft,
    environmentId: string,
    m: M,
  ) => ReturnType<typeof selectIncomingShareAttachmentsForServer>;
  readonly mergeIntoDraft: (
    draftKey: string,
    content: {
      readonly text: string;
      readonly attachments: ReadonlyArray<DraftComposerAttachment>;
      readonly sourceShareId: string;
    },
  ) => Promise<{ readonly skippedAttachmentCount: number }>;
  readonly readDraft: (draftKey: string) => ComposerDraft;
  /** The saved draft carrying the share's import receipt, if any. */
  readonly findDraftHoldingShare: (shareId: string) => Promise<string | null>;
  readonly consume: (shareId: string) => Promise<void>;
  /** Sweeps files no draft retained; the sweep re-checks ownership. */
  readonly releaseUnusedAttachments: (attachments: ReadonlyArray<DraftComposerAttachment>) => void;
}

export type ShareThreadImportResult =
  | {
      readonly status: "imported";
      /** The draft holding the share: an earlier attempt's, if one already wrote it. */
      readonly draftKey: string;
      readonly warnings: ReadonlyArray<string>;
    }
  | { readonly status: "unavailable" }
  /** The share holds files and the thread's machine has not said which it accepts. */
  | { readonly status: "needsConnection" };

/**
 * Adds a share to an existing thread's composer draft, for the user to send.
 * A draft that already holds the share's receipt is where it went: a retry,
 * to any destination, only finishes the inbox cleanup.
 */
export async function importIncomingShareIntoThread(
  deps: ShareThreadImportDeps,
  target: { readonly shareId: string; readonly environmentId: string; readonly draftKey: string },
  m: M = mSource,
): Promise<ShareThreadImportResult> {
  const share = deps.getShare(target.shareId);
  if (!share) return { status: "unavailable" };
  const heldBy = await deps.findDraftHoldingShare(share.id);
  if (heldBy !== null) {
    await persistHolderThenConsume(deps, share, heldBy);
    return { status: "imported", draftKey: heldBy, warnings: share.warnings };
  }
  const selected = deps.selectAttachments(share, target.environmentId, m);
  if (selected.status === "pending") return { status: "needsConnection" };
  // A new-task draft that failed to import may still hold the share for its project.
  if (share.destination) await deps.release(share.id, share.destination);
  const { skippedAttachmentCount } = await deps.mergeIntoDraft(target.draftKey, {
    text: share.text,
    attachments: selected.attachments,
    sourceShareId: share.id,
  });
  await persistHolderThenConsume(deps, share, target.draftKey);
  const warnings = [...share.warnings, ...selected.warnings];
  if (skippedAttachmentCount > 0) {
    warnings.push(skippedShareAttachmentsWarning(skippedAttachmentCount, m));
  }
  return { status: "imported", draftKey: target.draftKey, warnings };
}
