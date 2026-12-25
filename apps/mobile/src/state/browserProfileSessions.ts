import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";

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
