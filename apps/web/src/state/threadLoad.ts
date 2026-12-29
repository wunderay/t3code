import { useAtomValue } from "@effect/atom-react";
import { createThreadLoadErrorAtom } from "@t3tools/client-runtime/state/shell";
import type { ThreadSyncError } from "@t3tools/client-runtime/state/threads";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { environmentThreadDetails } from "./threads";

const threadLoadErrorAtom = createThreadLoadErrorAtom(
  environmentCatalog.stateAtom,
  environmentThreadDetails,
);
const NO_THREAD_ATOM = Atom.make<ThreadSyncError | null>(null).pipe(
  Atom.withLabel("web-thread-load-error:none"),
);

export function useThreadLoadError(ref: ScopedThreadRef | null): ThreadSyncError | null {
  return useAtomValue(ref === null ? NO_THREAD_ATOM : threadLoadErrorAtom(ref));
}
