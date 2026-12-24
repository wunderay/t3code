import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadShells } from "../../state/threads";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { nextThreadCandidates, planAdvanceToNextThread } from "./nextThread";
import { watchShownPage } from "./threadForkNavigation";

/** Binds `planAdvanceToNextThread` to the mounted lists, live thread state and navigation. */
export function useAdvanceToNextThread() {
  const selectDetail = useSelectWorkspaceDetail();
  return (thread: EnvironmentThreadShell, projectTitle: string | undefined) =>
    planAdvanceToNextThread(scopedThreadKey(thread.environmentId, thread.id), {
      candidates: nextThreadCandidates,
      watchShownPage,
      readShell: (candidate) =>
        appAtomRegistry.get(
          environmentThreadShells.threadShellAtom(
            scopeThreadRef(candidate.environmentId, candidate.id),
          ),
        ),
      now: () => new Date().toISOString(),
      open: (target) =>
        selectDetail({
          name: "Thread",
          params:
            target.kind === "thread"
              ? {
                  environmentId: String(target.thread.environmentId),
                  threadId: String(target.thread.id),
                }
              : {
                  draft: {
                    requestId: uuidv4(),
                    environmentId: String(thread.environmentId),
                    projectId: String(thread.projectId),
                    ...(projectTitle === undefined ? {} : { title: projectTitle }),
                  },
                },
        }),
    });
}
