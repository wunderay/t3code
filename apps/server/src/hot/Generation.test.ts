import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";

import * as WorkspaceLease from "../workspace/workspaceLease.ts";
import * as Generation from "./Generation.ts";

class Handle extends Context.Service<Handle, { readonly owner: string }>()(
  "t3/hot/Generation.test/Handle",
) {}

const makeLog = () => {
  const events: Array<string> = [];
  const handle = (owner: string, version = 1) =>
    Layer.effect(
      Handle,
      Effect.acquireRelease(
        Effect.sync(() => {
          events.push(`open ${owner}`);
          return Handle.of({ owner });
        }),
        () => Effect.sync(() => events.push(`close ${owner}`)),
      ),
    ).pipe(Generation.hostLayer("handle", version));
  return { events, handle };
};

it.effect("a host layer keeps the first generation's instance until the last one closes", () =>
  Effect.gen(function* () {
    const { events, handle } = makeLog();
    const host = Generation.makeHost(Layer.makeMemoMapUnsafe());
    const build = Effect.fnUntraced(function* (layer: Layer.Layer<Handle>) {
      const scope = yield* Scope.make();
      const context = yield* Layer.buildWithMemoMap(layer, Layer.makeMemoMapUnsafe(), scope).pipe(
        Effect.provideService(Generation.Host, host),
      );
      return { scope, owner: Context.get(context, Handle).owner };
    });

    const first = yield* build(handle("first"));
    const second = yield* build(handle("second"));
    assert.strictEqual(second.owner, "first");
    yield* Scope.close(first.scope, Exit.void);
    assert.deepStrictEqual(events, ["open first"]);
    yield* Scope.close(second.scope, Exit.void);
    assert.deepStrictEqual(events, ["open first", "close first"]);
  }),
);

it.effect("a host layer refuses a generation that needs another version", () =>
  Effect.gen(function* () {
    const { events, handle } = makeLog();
    const host = Generation.makeHost(Layer.makeMemoMapUnsafe());
    const exit = yield* Layer.build(handle("first")).pipe(
      Effect.andThen(Layer.build(handle("second", 2))),
      Effect.provideService(Generation.Host, host),
      Effect.scoped,
      Effect.exit,
    );
    assert.deepStrictEqual(
      exit,
      Exit.die(new Generation.HostLayerVersionError({ unit: "handle", running: 1, wanted: 2 })),
    );
    assert.deepStrictEqual(events, ["open first", "close first"]);
  }),
);

it.effect("a host layer that failed to build or has no user left is built from newer code", () =>
  Effect.gen(function* () {
    const { events, handle } = makeLog();
    const broken = Layer.effect(Handle, Effect.die("bug")).pipe(Generation.hostLayer("handle", 1));
    yield* Effect.gen(function* () {
      assert.deepStrictEqual(yield* Effect.exit(Layer.build(broken)), Exit.die("bug"));
      yield* Effect.scoped(Layer.build(handle("fixed")));
      yield* Effect.scoped(Layer.build(handle("newer", 2)));
    }).pipe(
      Effect.scoped,
      Effect.provideService(Generation.Host, Generation.makeHost(Layer.makeMemoMapUnsafe())),
    );
    assert.deepStrictEqual(events, ["open fixed", "close fixed", "open newer", "close newer"]);
  }),
);

it.effect("without a host each build has its own instance", () =>
  Effect.gen(function* () {
    const { events, handle } = makeLog();
    yield* Effect.scoped(
      Effect.andThen(Layer.build(handle("first")), Layer.build(handle("second"))),
    );
    assert.deepStrictEqual(events, ["open first", "open second", "close second", "close first"]);
  }),
);

it.effect("kept state is one value for the generations of a host, and new without a host", () =>
  Effect.gen(function* () {
    const list = Generation.kept(
      "list",
      1,
      Effect.sync(() => [] as Array<string>),
    );
    const host = Generation.makeHost(Layer.makeMemoMapUnsafe());
    const first = yield* Scope.make();
    const second = yield* Scope.make();
    const keep = (scope: Scope.Scope) =>
      list.pipe(Scope.provide(scope), Effect.provideService(Generation.Host, host));

    (yield* keep(first)).push("from the first");
    const inSecond = yield* keep(second);
    yield* Scope.close(first, Exit.void);
    assert.deepStrictEqual(inSecond, ["from the first"]);
    assert.strictEqual(yield* keep(second), inSecond);
    assert.notStrictEqual(yield* list, yield* list);
    yield* Scope.close(second, Exit.void);
  }).pipe(Effect.scoped),
);

it("state kept by modules is one value, and refuses another version", () => {
  const first = Generation.keptByModules("test state", 1, () => new Set(["first"]));
  assert.strictEqual(
    Generation.keptByModules("test state", 1, () => new Set<string>()),
    first,
  );
  assert.throws(
    () => Generation.keptByModules("test state", 2, () => new Set<string>()),
    /holds version 1 of "test state", and this build needs version 2/,
  );
});

it.effect("a turn of the next server generation waits for this one's checkpoint restore", () =>
  Effect.gen(function* () {
    // A second copy of the module, as a second build has.
    const copy = "../workspace/workspaceLease.ts?generation=2";
    const next: typeof WorkspaceLease = yield* Effect.promise(() => import(copy));
    assert.notStrictEqual(next.withTurnStartReservation, WorkspaceLease.withTurnStartReservation);
    const fs = FileSystem.makeNoop({ realPath: Effect.succeed });
    const path = yield* Path.Path;
    const release = yield* Deferred.make<void>();
    const order: Array<string> = [];
    const restore = yield* WorkspaceLease.withCheckpointRestoreReservation(
      fs,
      path,
      "/project",
      Effect.andThen(
        Deferred.await(release),
        Effect.sync(() => order.push("restored")),
      ),
    ).pipe(Effect.forkChild({ startImmediately: true }));
    const turn = yield* next
      .withTurnStartReservation(
        fs,
        path,
        "/project/packages",
        Effect.sync(() => order.push("turn started")),
      )
      .pipe(Effect.forkChild({ startImmediately: true }));
    yield* Deferred.succeed(release, undefined);
    yield* Fiber.join(restore);
    yield* Fiber.join(turn);
    assert.deepStrictEqual(order, ["restored", "turn started"]);
  }).pipe(Effect.provide(Path.layer)),
);
