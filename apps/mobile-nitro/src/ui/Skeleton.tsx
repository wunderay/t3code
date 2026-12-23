import { deadlineAfter } from "@t3tools/client-runtime/clock";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useDeadlinePassed } from "../state/threadList.ts";
import { barColumn } from "./skeletonBars.ts";
import { useTheme } from "./theme.ts";

/** False for the first 400 ms, so a quick load never flashes. */
function useWaited() {
  const [revealAt] = useState(() => deadlineAfter(400));
  return useDeadlinePassed(revealAt);
}

/** What a skeleton stands for, for screen readers: only text is read out. */
function ReadOut(props: { readonly label: string }) {
  return (
    <Text color="transparent" numberOfLines={1} layout={{ position: "absolute" }}>
      {props.label}
    </Text>
  );
}

/** Rows that are loading, shaped like the ones to come and still, read out as `label`. */
export function SkeletonRows(props: {
  readonly label: string;
  readonly rows?: number;
  readonly height?: number;
  /** What a real row has besides its title: a leading mark, a second line. */
  readonly mark?: boolean;
  readonly detail?: boolean;
  readonly paddingHorizontal?: number;
}) {
  const { skeleton } = useTheme();
  const { rows = 3, height = 56, mark = false, detail = false, paddingHorizontal = 16 } = props;
  const start = paddingHorizontal + (mark ? 32 : 0);
  const column = (width: number | `${number}%`, left: number, top: number, bar: number) => (
    <View
      layout={{ position: "absolute", top: 0, bottom: 0, left, width }}
      style={{ background: barColumn(skeleton, rows, height, [{ top, height: bar }]) }}
    />
  );
  return (
    <View layout={{ height: rows * height, alignSelf: "stretch" }}>
      <ReadOut label={props.label} />
      {useWaited() ? (
        <>
          {column("60%", start, height / 2 - (detail ? 15 : 6), 12)}
          {detail ? column("40%", start, height / 2 + 6, 9) : null}
          {mark ? column(21, paddingHorizontal, height / 2 - 10.5, 21) : null}
        </>
      ) : null}
    </View>
  );
}

const MESSAGE_LINES = [56, 80, 104].map((top) => ({ top, height: 14 }));

/** One exchange that is loading, resting where the newest messages will. */
export function MessagesSkeleton(props: {
  readonly label: string;
  readonly left: number;
  readonly right: number;
  readonly bottom: number;
}) {
  const { skeleton } = useTheme();
  const { label, ...edges } = props;
  const waited = useWaited();
  return (
    <View
      layout={{ position: "absolute", height: 136, ...edges }}
      style={waited ? { background: barColumn(skeleton, 1, 136, MESSAGE_LINES) } : undefined}
    >
      <ReadOut label={label} />
      {waited ? (
        <View
          layout={{ position: "absolute", top: 0, right: 0, width: "60%", height: 38 }}
          style={{ background: skeleton, cornerRadius: 19 }}
        />
      ) : null}
    </View>
  );
}

/** One bar in the place of a value still loading; it fills its column without a `width`. */
export function SkeletonBar(props: {
  readonly width?: number;
  readonly height: number;
  readonly radius?: number;
}) {
  const { skeleton } = useTheme();
  return (
    <View
      layout={{
        height: props.height,
        ...(props.width === undefined ? {} : { width: props.width }),
      }}
      style={{ background: skeleton, cornerRadius: props.radius ?? Math.min(6, props.height / 2) }}
    />
  );
}
