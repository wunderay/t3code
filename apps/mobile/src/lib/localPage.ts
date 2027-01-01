import { decodeUndeclaredUtf8Html } from "@t3tools/client-runtime/file-preview";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";
import { File } from "expo-file-system";
import { Platform } from "react-native";

export const localPageTextAtom = Atom.family((uri: string) =>
  Atom.make(Effect.promise(() => new File(uri).text().catch(() => ""))).pipe(
    Atom.withLabel("local-page-text"),
  ),
);

/**
 * The text of a page on this device. Null when the web view should load it by its URL: WKWebView
 * reads one that declares no encoding as Windows-1252, and Android's opens no local file at all.
 */
export const localPageAtom = Atom.family((uri: string) =>
  Atom.make(
    Effect.promise(() =>
      Platform.OS === "android"
        ? new File(uri).text().catch(() => null)
        : new File(uri).bytes().then(decodeUndeclaredUtf8Html, () => null),
    ),
  ).pipe(Atom.withLabel("local-page")),
);
