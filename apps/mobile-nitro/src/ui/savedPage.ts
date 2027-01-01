import { useAtomValue } from "@effect/atom-react";
import { isSavedAssetUrl, savedPageUrl } from "@t3tools/client-runtime/state/assets";
import type { WebViewSource } from "app-t3uikit";
import * as Effect from "effect/Effect";
import * as Atom from "effect/reactivity/Atom";

const NO_PAGE_ATOM = Atom.make<string | null>(null);

const readPage = (url: string) =>
  fetch(url).then(
    (response) => response.text(),
    () => "",
  );

const pageTextAtom = Atom.family((url: string) => {
  const text = Atom.make(Effect.promise(() => readPage(url)));
  return Atom.make((get) => {
    const result = get(text);
    return result._tag === "Success" ? result.value : null;
  }).pipe(Atom.withLabel("nitro:saved-page"));
});

/**
 * What a web view loads for the page at `url`: a copy on this device goes in as text, because
 * Android's opens no local file. Null while that is read.
 */
export function usePageSource(url: string | null, fragment = ""): WebViewSource | null {
  const isSaved = url !== null && isSavedAssetUrl(url);
  const text = useAtomValue(isSaved ? pageTextAtom(url) : NO_PAGE_ATOM);
  if (url === null || (isSaved && text === null)) return null;
  return isSaved && text !== null
    ? { html: text, baseURL: savedPageUrl(url) + fragment }
    : { url: url + fragment };
}
