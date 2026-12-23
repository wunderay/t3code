import { Spinner } from "./ui/spinner";

// Start-up bundles this file for the sidebar's rows, so keep it small.

/** Takes its room at once but fades in after a moment, in CSS alone, so a quick load never flashes. */
export const REVEAL_CLASS = "transition-opacity delay-400 duration-150 starting:opacity-0";
export const LOADING_BAR_CLASS = "rounded-full bg-skeleton";

interface SkeletonRowsProps {
  readonly label: string;
  readonly rows?: number;
  /** What a real row has besides its title: a leading icon, a second line. */
  readonly icon?: boolean;
  readonly detail?: boolean;
  readonly className?: string;
  /** The real row's own padding. */
  readonly rowClassName?: string;
}

/** Rows that are loading, shaped like the ones to come: one pulse for all, read out as `label`. */
export function SkeletonRows(props: SkeletonRowsProps) {
  return skeletonRows(props);
}

// Apart from the component, so the compiler caches it as one value and adds little to start-up.
function skeletonRows({
  label,
  rows = 3,
  icon,
  detail,
  className = "",
  rowClassName = "px-3 py-3 sm:px-4",
}: SkeletonRowsProps) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className={REVEAL_CLASS}>
      <div className={`motion-safe:animate-skeleton ${className}`}>
        {Array.from({ length: rows }, (_, index) => (
          <div key={index} className={`flex items-center gap-3 ${rowClassName}`}>
            {icon && <div className={`size-4 ${LOADING_BAR_CLASS}`} />}
            <div className="flex-1 space-y-2 py-1">
              <div
                className={`h-3 ${LOADING_BAR_CLASS}`}
                style={{ width: `${50 - (index % 3) * 8}%` }}
              />
              {detail && <div className={`h-2.5 w-3/5 ${LOADING_BAR_CLASS}`} />}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Fills an area whose content has no known shape yet. It turns only once it can be seen. */
export function SpinnerArea({ className = "" }: { readonly className?: string }) {
  return (
    <div
      className={`grid flex-1 place-items-center *:[animation-delay:400ms]! ${REVEAL_CLASS} ${className}`}
    >
      <Spinner size="lg" tone="muted" />
    </div>
  );
}
