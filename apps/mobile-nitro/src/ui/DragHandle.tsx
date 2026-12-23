import { useLayoutEffect, useMemo, useRef } from "react";
import {
  GestureRecognizerState,
  PanGestureRecognizer,
  View,
  type ViewRef,
} from "nitro-ui-renderer";

import { ContextMenu, type MenuEntry } from "./ContextMenu.tsx";
import { Icon } from "./Icon.tsx";
import { useTheme } from "./theme.ts";

/** A row's handle: dragged to move the row, or held for the same moves in a menu. */
export function DragHandle(props: {
  readonly disabled: boolean;
  readonly containerRef: { readonly current: ViewRef | null };
  readonly onStart: () => void;
  readonly onMove: (translationY: number) => void;
  readonly onEnd: (cancelled: boolean) => void;
  readonly menuItems: ReadonlyArray<MenuEntry>;
  readonly onMenuSelect: (id: string) => void;
}) {
  const theme = useTheme();
  const latest = useRef(props);
  useLayoutEffect(() => {
    latest.current = props;
  });

  const gestureRecognizers = useMemo(() => {
    if (props.disabled) return [];
    const pan = new PanGestureRecognizer();
    pan.minimumNumberOfTouches = 1;
    pan.maximumNumberOfTouches = 1;
    pan.onPan = (recognizer, view) => {
      const parent = latest.current.containerRef.current ?? view;
      switch (recognizer.state) {
        case GestureRecognizerState.Began:
          latest.current.onStart();
          break;
        case GestureRecognizerState.Changed:
          latest.current.onMove(recognizer.translation(parent).y);
          break;
        case GestureRecognizerState.Ended:
          latest.current.onMove(recognizer.translation(parent).y);
          latest.current.onEnd(false);
          break;
        case GestureRecognizerState.Cancelled:
        case GestureRecognizerState.Failed:
          latest.current.onEnd(true);
          break;
      }
    };
    return [pan];
  }, [props.disabled]);

  const handle = (
    <View
      gestureRecognizers={gestureRecognizers}
      layout={{
        width: 48,
        height: 48,
        alignItems: "center",
        justifyContent: "center",
      }}
      style={{ opacity: props.disabled ? 0.3 : 1 }}
    >
      <Icon name="line.3.horizontal" size={20} color={theme.muted} />
    </View>
  );

  if (props.disabled || props.menuItems.length === 0) return handle;
  return (
    <ContextMenu items={props.menuItems} onSelect={props.onMenuSelect}>
      {handle}
    </ContextMenu>
  );
}
