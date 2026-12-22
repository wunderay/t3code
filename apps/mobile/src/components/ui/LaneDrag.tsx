import * as Haptics from "expo-haptics";
import { useEffectEvent, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Reanimated, { useAnimatedStyle, useSharedValue } from "react-native-reanimated";

import { cn } from "../../lib/cn";

// How far past the first or last lane a drop still lands on it.
const DROP_SLOP = 48;

type ViewRef = ComponentRef<typeof View>;

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface DropTarget<Lane> {
  readonly lane: Lane;
  /** The item the dragged one goes before, or null for the end of the lane. */
  readonly beforeKey: string | null;
  readonly index: number;
}

function measure(view: ViewRef | null | undefined) {
  return new Promise<Rect | null>((resolve) => {
    if (!view) return resolve(null);
    view.measureInWindow((x, y, width, height) => resolve({ x, y, width, height }));
  });
}

/** Touch-and-hold dragging of chips within and between lanes, stacked top to bottom. */
export function useLaneDrag<Lane extends string>(props: {
  /** Each lane with the keys of the chips it shows, in order. */
  readonly lanes: ReadonlyArray<{ readonly id: Lane; readonly keys: ReadonlyArray<string> }>;
  readonly disabled: boolean;
  readonly accepts: (key: string, lane: Lane) => boolean;
  readonly onDrop: (key: string, lane: Lane, beforeKey: string | null) => void;
  readonly onActiveChange: (active: boolean) => void;
}) {
  const { lanes, accepts } = props;
  const container = useRef<ViewRef>(null);
  const laneViews = useRef(new Map<Lane, ViewRef>());
  const chipViews = useRef(new Map<string, ViewRef>());
  // Measured once when a drag starts; the lanes keep their places until it ends.
  const [rects, setRects] = useState<{
    readonly container: Rect;
    readonly lanes: ReadonlyArray<readonly [Lane, Rect]>;
    readonly chips: ReadonlyMap<string, Rect>;
  } | null>(null);
  const [drag, setDrag] = useState<{
    readonly key: string;
    readonly target: DropTarget<Lane> | null;
  } | null>(null);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);

  const othersIn = (lane: Lane, key: string) =>
    lanes.find((candidate) => candidate.id === lane)?.keys.filter((other) => other !== key) ?? [];

  const dropTarget = (key: string, dx: number, dy: number): DropTarget<Lane> | null => {
    const start = rects?.chips.get(key);
    if (!rects || !start) return null;
    const point = { x: start.x + start.width / 2 + dx, y: start.y + start.height / 2 + dy };
    let nearest: { lane: Lane; distance: number } | null = null;
    for (const [lane, rect] of rects.lanes) {
      const distance = Math.max(0, rect.y - point.y, point.y - (rect.y + rect.height));
      if (!nearest || distance < nearest.distance) nearest = { lane, distance };
    }
    if (!nearest || nearest.distance > DROP_SLOP || !accepts(key, nearest.lane)) return null;
    const others = othersIn(nearest.lane, key);
    const index = others.filter((other) => {
      const rect = rects.chips.get(other);
      if (!rect) return false;
      return (
        rect.y + rect.height <= point.y || (point.y >= rect.y && rect.x + rect.width / 2 < point.x)
      );
    }).length;
    return { lane: nearest.lane, index, beforeKey: others[index] ?? null };
  };

  const start = (key: string) => {
    if (props.disabled) return;
    translateX.set(0);
    translateY.set(0);
    setRects(null);
    setDrag({ key, target: null });
    props.onActiveChange(true);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    void Promise.all([
      measure(container.current),
      Promise.all(
        lanes.map(async ({ id }) => [id, await measure(laneViews.current.get(id))] as const),
      ),
      Promise.all(
        [...chipViews.current].map(
          async ([chipKey, view]) => [chipKey, await measure(view)] as const,
        ),
      ),
    ]).then(([containerRect, laneRects, chipRects]) => {
      if (!containerRect) return;
      setRects({
        container: containerRect,
        lanes: laneRects.flatMap(([lane, rect]) => (rect ? [[lane, rect] as const] : [])),
        chips: new Map(chipRects.flatMap(([chipKey, rect]) => (rect ? [[chipKey, rect]] : []))),
      });
    });
  };
  const move = (key: string, dx: number, dy: number) => {
    translateX.set(dx);
    translateY.set(dy);
    const target = dropTarget(key, dx, dy);
    setDrag((current) => {
      if (current === null || current.key !== key) return current;
      const previous = current.target;
      const same =
        previous === null || target === null
          ? previous === target
          : previous.lane === target.lane && previous.index === target.index;
      return same ? current : { key, target };
    });
  };
  const end = (key: string, dx: number, dy: number, cancelled: boolean) => {
    // A touch that never became a drag still finalizes.
    if (drag?.key !== key) return;
    const target = cancelled ? null : dropTarget(key, dx, dy);
    setDrag(null);
    setRects(null);
    props.onActiveChange(false);
    if (target) props.onDrop(key, target.lane, target.beforeKey);
  };

  const insertion = (() => {
    const target = drag?.target;
    if (!target || !rects) return null;
    const before = target.beforeKey === null ? undefined : rects.chips.get(target.beforeKey);
    const lastKey = othersIn(target.lane, drag.key).at(-1);
    const after = before || lastKey === undefined ? undefined : rects.chips.get(lastKey);
    const rect = before ?? after;
    // An empty lane shows its highlight alone.
    if (!rect) return null;
    return {
      left: (before ? rect.x - 5 : rect.x + rect.width + 3) - rects.container.x,
      top: rect.y - rects.container.y,
      height: rect.height,
    };
  })();
  const draggedRect = drag ? rects?.chips.get(drag.key) : undefined;

  return {
    draggedKey: drag?.key ?? null,
    targetLane: drag?.target?.lane ?? null,
    overlay: {
      insertion,
      lifted:
        draggedRect && rects
          ? { left: draggedRect.x - rects.container.x, top: draggedRect.y - rects.container.y }
          : null,
      translateX,
      translateY,
    },
    setContainer: (view: ViewRef | null) => {
      container.current = view;
    },
    setLane: (lane: Lane, view: ViewRef | null) => {
      if (view) laneViews.current.set(lane, view);
      else laneViews.current.delete(lane);
    },
    chip: (key: string) => ({
      lifted: drag?.key === key,
      onView: (view: ViewRef | null) => {
        if (view) chipViews.current.set(key, view);
        else chipViews.current.delete(key);
      },
      onDragStart: () => start(key),
      onDragMove: (dx: number, dy: number) => move(key, dx, dy),
      onDragEnd: (dx: number, dy: number, cancelled: boolean) => end(key, dx, dy, cancelled),
    }),
  };
}

/**
 * The insertion mark and the lifted chip. Last in the container, over the lanes rather than inside
 * them: an extra child could wrap a full lane and move the lanes below away from the rectangles
 * the drop is hit-tested against.
 */
export function LaneDragOverlay(props: {
  readonly overlay: ReturnType<typeof useLaneDrag>["overlay"];
  readonly children: ReactNode;
}) {
  const { insertion, lifted, translateX, translateY } = props.overlay;
  const liftedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { rotate: "-2deg" },
      { scale: 1.05 },
    ],
  }));
  return (
    <>
      {insertion ? (
        <View
          pointerEvents="none"
          className="absolute w-0.5 rounded-full bg-primary"
          style={insertion}
        />
      ) : null}
      {lifted ? (
        <Reanimated.View
          pointerEvents="none"
          className="absolute flex-row items-center gap-2"
          style={[lifted, liftedStyle]}
        >
          {props.children}
        </Reanimated.View>
      ) : null}
    </>
  );
}

/** A chip that drags after a touch and hold; screen readers get its moves as actions. */
export function LaneChip(props: {
  readonly onView: (view: ViewRef | null) => void;
  readonly lifted: boolean;
  readonly accessibilityLabel: string;
  readonly accessibilityValue: string;
  readonly accessibilityActions: ReadonlyArray<{ readonly name: string; readonly label: string }>;
  readonly onAccessibilityAction: (action: string) => void;
  readonly onPress: (() => void) | undefined;
  readonly onDragStart: () => void;
  readonly onDragMove: (dx: number, dy: number) => void;
  readonly onDragEnd: (dx: number, dy: number, cancelled: boolean) => void;
  readonly children: ReactNode;
}) {
  const { onView } = props;
  const onTap = useEffectEvent(() => props.onPress?.());
  const onStart = useEffectEvent(() => props.onDragStart());
  const onMove = useEffectEvent((dx: number, dy: number) => props.onDragMove(dx, dy));
  const onEnd = useEffectEvent((dx: number, dy: number, cancelled: boolean) =>
    props.onDragEnd(dx, dy, cancelled),
  );
  // The worklets plugin copies the values these callbacks close over when the gesture is built,
  // so the drop reads its translation from the final event rather than a tracked variable.
  const [gesture] = useState(() =>
    Gesture.Exclusive(
      Gesture.Pan()
        .activateAfterLongPress(300)
        .shouldCancelWhenOutside(false)
        .runOnJS(true)
        .onStart(() => onStart())
        .onUpdate((event) => onMove(event.translationX, event.translationY))
        .onFinalize((event, success) => onEnd(event.translationX, event.translationY, !success)),
      Gesture.Tap()
        .runOnJS(true)
        .onEnd(() => onTap()),
    ),
  );
  return (
    <GestureDetector gesture={gesture}>
      <View
        ref={onView}
        collapsable={false}
        accessible
        accessibilityLabel={props.accessibilityLabel}
        accessibilityValue={{ text: props.accessibilityValue }}
        accessibilityActions={props.accessibilityActions}
        onAccessibilityAction={({ nativeEvent }) =>
          props.onAccessibilityAction(nativeEvent.actionName)
        }
        className={cn("rounded-full", props.lifted && "border border-dashed border-border")}
        style={{ opacity: props.lifted ? 0.45 : 1 }}
      >
        {props.children}
      </View>
    </GestureDetector>
  );
}
