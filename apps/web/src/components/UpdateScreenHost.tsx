import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { lazy, Suspense } from "react";

import { loadOptionalChunk } from "../lib/chunkReloadGuard";
import { desktopUpdateStateAtom } from "../state/desktopUpdate";
import { serverUpdateStartedAtom } from "../state/server";

// Stays true for the page's life, so a screen that reports a failure outlives the update.
export const updateStartedAtom = Atom.make((get): boolean => {
  if (Option.getOrElse(get.self<boolean>(), () => false)) return true;
  const desktop = AsyncResult.getOrElse(get(desktopUpdateStateAtom), () => null);
  // Installing can block the main process that serves the chunk, so fetch it once one can start.
  return (desktop !== null && desktop.downloadedVersion !== null) || get(serverUpdateStartedAtom);
}).pipe(Atom.withLabel("web-update-started"));

// The server that has this chunk is about to stop, so a failed load must not reload the page.
const UpdateScreen = lazy(() =>
  loadOptionalChunk(() => import("./UpdateScreen")).catch(() => ({ default: () => null })),
);

export function UpdateScreenHost({ startedAtom = updateStartedAtom }) {
  return useAtomValue(startedAtom) ? (
    <Suspense fallback={null}>
      <UpdateScreen />
    </Suspense>
  ) : null;
}
