import { useAtomValue } from "@effect/atom-react";
import { Atom } from "effect/reactivity";
import { lazy, Suspense } from "react";

import { serverUpdateStartedAtom } from "../../state/server";
import { appRestartingAtom } from "./app-restart";

const updateStartedAtom = Atom.make((get) => {
  const server = get(serverUpdateStartedAtom);
  return get(appRestartingAtom) || server;
}).pipe(Atom.withLabel("mobile:update-started"));

const UpdateScreen = lazy(() => import("./UpdateScreen"));

export function UpdateScreenHost() {
  return useAtomValue(updateStartedAtom) ? (
    <Suspense fallback={null}>
      <UpdateScreen />
    </Suspense>
  ) : null;
}
