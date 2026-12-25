import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { useQuietThreadShellSelector } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { threadFamilies } from "../../state/threads";

const selectShellTitle = (shell: EnvironmentThreadShell | null) =>
  shell === null ? null : shell.title.trim();

export function useScheduledTaskThreadTitle(
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
): string | null {
  const ref = threadId === null ? null : scopeThreadRef(environmentId, threadId);
  const shellTitle = useQuietThreadShellSelector(ref, selectShellTitle);
  // The shell can omit older settled threads; their family read still carries the row.
  const family = useEnvironmentQuery(
    ref !== null && shellTitle === null
      ? threadFamilies.familyAtom(environmentId, ref.threadId)
      : null,
  );
  return (
    shellTitle ?? family.data?.threads.find((row) => row.id === threadId)?.title.trim() ?? null
  );
}
