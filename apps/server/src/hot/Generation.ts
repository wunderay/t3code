/**
 * Several builds of the server ("generations") can live in one process. A layer that owns a socket,
 * a file handle or a lock must then exist once, whichever generation asks for it first.
 */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import packageJson from "../../package.json" with { type: "json" };
import { Duty } from "./Duty.ts";
import type { Installed } from "./Handover.ts";

export class HostLayerVersionError extends Schema.TaggedError<HostLayerVersionError>()(
  "HostLayerVersionError",
  { unit: Schema.String, running: Schema.Number, wanted: Schema.Number },
) {
  override get message(): string {
    return `The running server holds version ${this.running} of "${this.unit}", and this build needs version ${this.wanted}. Restart the server to use this build.`;
  }
}

interface ProcessHost {
  readonly memoMap: Layer.MemoMap;
  readonly layers: Map<string, { readonly version: number; readonly layer: unknown }>;
  readonly installed: Installed | undefined;
}

/** Read from the build's context, not a module variable: each generation loads its own modules. */
export class Host extends Context.Reference<ProcessHost | undefined>("t3/hot/Generation/Host", {
  defaultValue: () => undefined,
}) {}

export const makeHost = (memoMap: Layer.MemoMap, installed?: Installed): ProcessHost => ({
  memoMap,
  layers: new Map(),
  installed,
});

/**
 * What launchers, updates and other apps must measure this server by: a live build's own version
 * can be any, and an update replaces the installed app.
 */
export const installedVersion = Effect.map(
  Host,
  (host) => host?.installed?.version ?? packageJson.version,
);

/**
 * Shares one instance of `layer` among all generations. It is released with the last generation
 * using it. Raise `version` when a later generation could not work with an older instance.
 * Without a host (tests, CLI commands) this is `layer` itself.
 */
export const hostLayer =
  (name: string, version: number) =>
  <A, E, R>(layer: Layer.Layer<A, E, R>): Layer.Layer<A, E, R> =>
    Layer.unwrap(
      Effect.gen(function* () {
        const host = yield* Host;
        if (host === undefined) return layer;
        const running = host.layers.get(name);
        if (running !== undefined && running.version !== version) {
          return yield* Effect.die(
            new HostLayerVersionError({ unit: name, running: running.version, wanted: version }),
          );
        }
        // Registered only while the instance lives: after a failed build, or once the last user is
        // gone, the next generation builds its own code.
        const registered = Layer.fromBuildMemo((memoMap, scope) =>
          Effect.andThen(
            Scope.addFinalizer(
              scope,
              Effect.sync(() => host.layers.delete(name)),
            ),
            Layer.buildWithMemoMap(layer, memoMap, scope),
          ),
        );
        if (running === undefined) host.layers.set(name, { version, layer: registered });
        // The name and version stand for the type across generations.
        const shared = (running?.layer ?? registered) as Layer.Layer<A, E, R>;
        // Not the caller's memo map: a nested one, such as HttpRouter.serve's, dies with its generation.
        // Nor its duty: what the instance runs in the background outlives that generation's shift.
        return Layer.fromBuild((_, scope) =>
          Layer.buildWithMemoMap(shared, host.memoMap, scope).pipe(
            Effect.provideService(Duty, undefined),
          ),
        );
      }),
    );

/**
 * One value of `make` for all generations: a layer's in-memory state, while its code still swaps.
 * Every generation touches it with its own code, so raise `version` with any change to its shape
 * or meaning. Keep plain data and locks: a function in it goes on running the first generation's
 * code. Without a host each layer build makes its own.
 */
export const kept = <A, E, R>(
  name: string,
  version: number,
  make: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, Exclude<R, Scope.Scope> | Scope.Scope> => {
  const key = `kept/${name}`;
  const Kept = Context.Service<A>(key);
  return Effect.map(
    Layer.build(Layer.effect(Kept, make).pipe(hostLayer(key, version))),
    Context.get(Kept),
  );
};

export const moduleStates: Map<string, { readonly version: number; readonly value: unknown }> = ((
  globalThis as Record<symbol, any>
)[Symbol.for("t3/hot/Generation/moduleStates")] ??= new Map());

/** `kept` for state a module holds outside any layer: every copy of the module shares it. */
export const keptByModules = <A>(name: string, version: number, make: () => A): A => {
  const running = moduleStates.get(name) ?? { version, value: make() };
  if (running.version !== version) {
    throw new HostLayerVersionError({ unit: name, running: running.version, wanted: version });
  }
  moduleStates.set(name, running);
  return running.value as A;
};
