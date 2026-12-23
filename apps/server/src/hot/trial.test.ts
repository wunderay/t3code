import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import * as Duty from "./Duty.ts";
import * as Generation from "./Generation.ts";
import { addModuleStates, beforeApps, contractProblem, unlistedProblem } from "./trial.ts";
import { UNITS } from "./units.ts";

const contract = { protocol: 2, migrations: ["1 a", "2 b"] };

it("accepts a build with the installed one's protocol and migrations", () => {
  assert.isUndefined(contractProblem({ protocol: 2, migrations: ["1 a", "2 b"] }, contract));
});

it("refuses a build that open apps could not follow or a rollback could not undo", () => {
  assert.match(contractProblem({ ...contract, protocol: 3 }, contract)!, /protocol/);
  for (const migrations of [["1 a", "2 b", "3 c"], ["1 a"], ["1 a", "2 c"]]) {
    assert.match(contractProblem({ ...contract, migrations }, contract)!, /migrations/);
  }
});

it("refuses only the unlisted services that the build adds", () => {
  assert.isUndefined(unlistedProblem(["t3/old"], ["t3/old", "t3/gone"]));
  assert.match(unlistedProblem(["t3/old", "t3/new"], ["t3/old"])!, /does not list: t3\/new\./);
});

it.effect("does not ask a build to list what each app's connection builds", () =>
  Effect.gen(function* () {
    const built = new Map([["t3/new", new Set<unknown>()]]);
    const trial = beforeApps(built, () =>
      Effect.sync(() => void built.set("t3/ofConnection", new Set())),
    );
    yield* trial.check(Duty.make(true));
    yield* trial.check(Duty.make(true));
    assert.deepStrictEqual([...trial.built().keys()], ["t3/new"]);
  }),
);

it("does not take shared state that this server lists for the build's own", () => {
  const listed = Object.keys(UNITS).find((key) => key.startsWith("modules/"))!;
  for (const key of [listed, "modules/new"]) {
    Generation.keptByModules(key.slice("modules/".length), 1, () => null);
  }
  const built = new Map<string, Set<unknown>>();
  addModuleStates(built);
  assert.isFalse(built.has(listed));
  assert.isTrue(built.has("modules/new"));
  Generation.moduleStates.delete("new");
});
