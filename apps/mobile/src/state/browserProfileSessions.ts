import type { EnvironmentId } from "@t3tools/contracts";
import type { Atom, AtomRegistry } from "effect/reactivity";

export function watchBrowserProfileSessions(
  registry: AtomRegistry.AtomRegistry,
  sessions: Atom.Atom<ReadonlyMap<EnvironmentId, number>>,
  report: (environmentId: EnvironmentId) => void,
) {
  let previous: ReadonlyMap<EnvironmentId, number> = new Map();
  return registry.subscribe(
    sessions,
    (active) => {
      const last = previous;
      previous = active;
      for (const [id, generation] of active) {
        if (last.get(id) !== generation) report(id);
      }
    },
    { immediate: true },
  );
}
