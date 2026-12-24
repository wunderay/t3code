import { useAtomValue } from "@effect/atom-react";
import { useMemo } from "react";
import { Easing, ReduceMotion } from "react-native-reanimated";

import { DEFAULT_MOBILE_PANEL_ANIMATION_DURATION_MS } from "../../lib/interfaceTuning";
import { interfaceTuningAtom } from "../../state/preferences";

/** Panes can open and close together; matching duration and easing prevents the center pane from wobbling. */
const WORKSPACE_PANE_TIMING = {
  duration: DEFAULT_MOBILE_PANEL_ANIMATION_DURATION_MS,
  easing: Easing.inOut(Easing.cubic),
  reduceMotion: ReduceMotion.System,
} as const;

/** At the duration Appearance > Animation speed sets. */
export function useWorkspacePaneTiming() {
  const duration = useAtomValue(interfaceTuningAtom).panelAnimationDurationMs;
  return useMemo(() => ({ ...WORKSPACE_PANE_TIMING, duration }), [duration]);
}
