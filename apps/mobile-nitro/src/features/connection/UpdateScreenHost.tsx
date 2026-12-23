import { useAtomValue } from "@effect/atom-react";
import { lazy, Suspense } from "react";

import { serverUpdateStartedAtom } from "../../state/server.ts";

const UpdateScreen = lazy(() => import("./UpdateScreen.tsx"));

export function UpdateScreenHost() {
  return useAtomValue(serverUpdateStartedAtom) ? (
    <Suspense fallback={null}>
      <UpdateScreen />
    </Suspense>
  ) : null;
}
