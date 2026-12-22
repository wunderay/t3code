import { useEffectEvent, useState, type ComponentProps } from "react";
import { View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";

/** A view with a touch and hold of its own; what it holds keeps its taps. */
export function LongPressArea({
  onLongPress,
  ...props
}: ComponentProps<typeof View> & { readonly onLongPress: () => void }) {
  const onHold = useEffectEvent(() => onLongPress());
  const [gesture] = useState(() =>
    Gesture.LongPress()
      .minDuration(500)
      .runOnJS(true)
      .onStart(() => onHold()),
  );
  return (
    <GestureDetector gesture={gesture}>
      <View collapsable={false} {...props} />
    </GestureDetector>
  );
}
