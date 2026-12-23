import { deadlineAfter } from "@t3tools/client-runtime/clock";
import { useState } from "react";
import { I18nManager, unstable_NativeView as NativeView } from "react-native";
import { useResolveClassNames } from "uniwind";

import { useDeadlinePassed } from "../../lib/clock";
import { cn } from "../../lib/cn";
import { AppText as Text } from "./AppText";
import { rowBars, skeletonBars } from "./loadingBars";

/** False for the first 400 ms, so a quick load never flashes. */
function useWaited() {
  const [revealAt] = useState(() => deadlineAfter(400));
  return useDeadlinePassed(revealAt);
}

/** Rows that are loading, shaped like the ones to come and still, read out as `label`. */
export function SkeletonRows(props: {
  readonly label: string;
  readonly rows?: number;
  /** What a real row has besides its title: a leading mark, a second line. */
  readonly mark?: boolean;
  readonly detail?: boolean;
  /** The real row's `min-h-*` and `px-*`; nothing else is read. */
  readonly className?: string;
}) {
  const row = useResolveClassNames(cn("min-h-14 px-4 bg-skeleton", props.className));
  const height = Number(row.minHeight);
  const waited = useWaited();
  return (
    <NativeView
      accessible
      accessibilityLabel={props.label}
      accessibilityState={{ busy: true }}
      style={[
        { height: (props.rows ?? 3) * height, marginHorizontal: row.paddingHorizontal },
        waited &&
          skeletonBars(
            row.backgroundColor,
            height,
            rowBars(height, props.mark, props.detail),
            I18nManager.isRTL,
          ),
      ]}
    />
  );
}

const MESSAGE_LINES = [
  { width: "100%", top: 56, height: 14 },
  { width: "100%", top: 80, height: 14 },
  { width: "75%", top: 104, height: 14 },
] as const;

/** One exchange that is loading, resting where the newest messages will. */
export function MessagesSkeleton(props: {
  readonly label: string;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
}) {
  const { backgroundColor } = useResolveClassNames("bg-skeleton");
  const { label, ...edges } = props;
  const waited = useWaited();
  return (
    <NativeView
      accessible
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
      pointerEvents="none"
      style={[
        { position: "absolute", height: 136, ...edges },
        waited && skeletonBars(backgroundColor, 136, MESSAGE_LINES, I18nManager.isRTL),
      ]}
    >
      {waited ? (
        <NativeView
          style={{
            alignSelf: "flex-end",
            width: "60%",
            height: 38,
            borderRadius: 19,
            backgroundColor,
          }}
        />
      ) : null}
    </NativeView>
  );
}

/** One still line for a wait whose result has no known shape. */
export function LoadingLine(props: { readonly label: string; readonly className?: string }) {
  return (
    // Android reads the busy state in place of the text unless the text is the label too.
    <Text
      accessibilityLabel={props.label}
      accessibilityState={{ busy: true }}
      className={cn("text-sm text-foreground-muted", props.className)}
    >
      {props.label}
    </Text>
  );
}
