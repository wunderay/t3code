import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Image } from "expo-image";
import { Platform, StyleSheet, View } from "react-native";

import { backgroundRendering } from "../../lib/backgroundImage";
import { backgroundImageUri } from "../../lib/backgroundImageFile";
import { mobilePreferencesAtom } from "../../state/preferences";

// The web client veils the image by its sampled colors; a phone has none, so half the canvas.
const VEIL_OPACITY = 0.5;

/** The person's background behind the chat, under a veil of the canvas color. */
export function ChatBackground() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const background = AsyncResult.isSuccess(preferences)
    ? (preferences.value.backgroundImage ?? null)
    : null;
  if (background === null) return null;
  const rendering = backgroundRendering(background);
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill}>
      <Image
        source={{ uri: backgroundImageUri(background.hash) }}
        contentFit={rendering.contentFit}
        contentPosition={rendering.contentPosition}
        blurRadius={rendering.blurRadius}
        style={[
          StyleSheet.absoluteFill,
          { opacity: rendering.opacity, transform: rendering.transform },
        ]}
      />
      {rendering.tint === null ? null : (
        <View
          style={[
            StyleSheet.absoluteFill,
            { backgroundColor: rendering.tint.color, opacity: rendering.tint.opacity },
          ]}
        />
      )}
      <View
        className={
          Platform.OS === "android"
            ? "absolute inset-0 bg-thread-canvas"
            : "absolute inset-0 bg-screen"
        }
        style={{ opacity: VEIL_OPACITY }}
      />
    </View>
  );
}
