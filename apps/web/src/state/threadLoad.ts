import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { FAILED, LOADING, nextLoadStep } from "@t3tools/client-runtime/state/shell";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as Atom from "effect/reactivity/Atom";

import { environmentThreadDetails } from "./threads";

const threadLoadStepAtom = Atom.family((key: string) =>
  Atom.make((get) =>
    nextLoadStep(
      Option.getOrElse(get.self<number>(), () => LOADING),
      get(environmentThreadDetails.errorAtom(parseThreadKey(key))),
    ),
  ).pipe(Atom.setIdleTTL(0), Atom.withLabel(`web-thread-load-step:${key}`)),
);
const NO_THREAD_ATOM = Atom.make(LOADING).pipe(Atom.withLabel("web-thread-load-step:none"));

/** Whether a thread that has no messages yet keeps failing to load them. */
export function useThreadLoadFailed(ref: ScopedThreadRef | null): boolean {
  return (
    useAtomValue(ref === null ? NO_THREAD_ATOM : threadLoadStepAtom(threadKey(ref))) === FAILED
  );
}
