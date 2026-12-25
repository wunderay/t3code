import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { expect, it } from "vite-plus/test";
import { watchBrowserProfileSessions } from "./browserProfileSessions";

it("registers profiles again after a socket swap or a lost grant, only for that environment", () => {
  const registry = AtomRegistry.make();
  const first = EnvironmentId.make("first");
  const second = EnvironmentId.make("second");
  const active = Atom.make<ReadonlyMap<EnvironmentId, number>>(
    new Map([
      [first, 1],
      [second, 1],
    ]),
  );
  const registrations: EnvironmentId[] = [];
  const unsubscribe = watchBrowserProfileSessions(registry, active, (id) => registrations.push(id));
  registry.set(
    active,
    new Map([
      [first, 1],
      [second, 1],
    ]),
  );
  registry.set(
    active,
    new Map([
      [first, 2],
      [second, 1],
    ]),
  );
  registry.set(active, new Map([[first, 2]]));
  registry.set(
    active,
    new Map([
      [first, 2],
      [second, 1],
    ]),
  );
  unsubscribe();
  registry.set(active, new Map([[first, 3]]));
  expect(registrations).toEqual([first, second, first, second]);
  registry.dispose();
});
