import { LOADING_BAR_CLASS, REVEAL_CLASS, SkeletonRows } from "../LoadingGhosts";
import { useGT } from "gt-react";

const RUN_ROWS = Array.from({ length: 14 }, (_, index) => index);

export function WorkflowRunRowsSkeleton({ className = "" }: { className?: string }) {
  const gt = useGT();
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={gt`Loading workflow runs`}
      className={`${REVEAL_CLASS} ${className}`}
    >
      <div aria-hidden className="py-1 motion-safe:animate-skeleton">
        {RUN_ROWS.map((index) => (
          <div key={index} className="flex h-8 items-center gap-2 px-3">
            <div className={`size-3.5 ${LOADING_BAR_CLASS}`} />
            <div
              className={`h-2.5 ${LOADING_BAR_CLASS}`}
              style={{ width: `${40 + ((index * 17) % 45)}%` }}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

/** One shape for the editor's chunk and the files it then reads, so the first wait runs into the second. */
export function WorkflowFilesSkeleton() {
  const gt = useGT();
  return (
    <div className="mx-auto w-full max-w-3xl p-4 sm:p-6">
      <SkeletonRows
        label={gt`Loading the workflow files…`}
        icon
        detail
        className="divide-y rounded-lg border"
        rowClassName="px-3 py-2.5"
      />
    </div>
  );
}

/** A run's steps, under its title when the run itself is still loading. */
export function WorkflowStepsSkeleton({ titled = false }: { titled?: boolean }) {
  const gt = useGT();
  return titled ? (
    <SkeletonRows
      label={gt`Loading the run…`}
      icon
      rows={5}
      className="p-4"
      rowClassName="py-1.5"
    />
  ) : (
    <SkeletonRows label={gt`Loading steps…`} icon rows={4} className="mt-4" rowClassName="py-1.5" />
  );
}
