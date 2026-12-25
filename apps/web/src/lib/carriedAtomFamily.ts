import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { keepAcrossClientSwap } from "./clientSwap";

/** Kept-alive atoms by key, whose changed values the page that replaces this one starts with. */
export function carriedAtomFamily<T>(name: string, initial: T) {
  const keys = new Set<string>();
  const family = Atom.family((key: string) => {
    keys.add(key);
    return Atom.make<T>(initial).pipe(Atom.keepAlive);
  });
  keepAcrossClientSwap(
    name,
    () =>
      new Map(
        [...keys]
          .map((key) => [key, appAtomRegistry.get(family(key))] as const)
          .filter(([, value]) => value !== initial),
      ),
    (values) => {
      for (const [key, value] of values) appAtomRegistry.set(family(key), value);
    },
  );
  return family;
}
