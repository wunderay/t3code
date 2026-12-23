import { deadlineAfter } from "@t3tools/client-runtime/clock";
import { useGT } from "gt-react";
import { useState, type ReactNode } from "react";

import { SkeletonRows } from "../LoadingGhosts";
import { useDeadlinePassed } from "../../hooks/useDeadline";
import { useShellsAnswer } from "../../state/entities";
import { FAILED, KNOWN, PARTIAL, UNDISCOVERED } from "../../state/shell";

interface SidebarEmptyProps {
  /** The person narrowed the list themselves, and needs the way back at once. */
  readonly narrowed?: boolean;
  readonly text: ReactNode;
  readonly action?: ReactNode;
  readonly onAction?: () => void;
}

/**
 * A list without threads: rows while they may still come, and `text`, which says it is empty, only
 * once every machine has told what it has. `action` waits for one machine at most. A component of
 * its own so the sidebar subscribes to nothing new once it has a thread to show.
 */
export function SidebarEmpty(props: SidebarEmptyProps) {
  const gt = useGT();
  const answer = useShellsAnswer();
  const [deadline] = useState(() => deadlineAfter(5_000));
  const neverFound = useDeadlinePassed(answer === UNDISCOVERED ? deadline : null);
  return emptyList(props, neverFound ? FAILED : answer, gt`Loading threads`, gt`No threads found`);
}

// Apart from the component, as in LoadingGhosts.
function emptyList(
  { narrowed, text, action, onAction }: SidebarEmptyProps,
  answer: number,
  loading: string,
  noneFound: string,
) {
  const waiting = answer < FAILED && !narrowed;
  if (waiting && !(action && answer === PARTIAL)) {
    return (
      <SkeletonRows
        label={loading}
        rows={6}
        detail
        className="space-y-1.25 py-0.5"
        rowClassName="px-(--sidebar-row-content-inset) py-(--sidebar-content-inset)"
      />
    );
  }
  return (
    <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
      <span>{narrowed || answer === KNOWN ? text : !waiting && noneFound}</span>
      {action && (
        <button
          type="button"
          onClick={onAction}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
        >
          {action}
        </button>
      )}
    </div>
  );
}
