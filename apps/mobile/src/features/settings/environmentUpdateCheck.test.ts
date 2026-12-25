import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { it as effectIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-react-native";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  EnvironmentUpdateCheckError,
  environmentReleaseCheckAtom,
  lookUpEnvironmentRelease,
  releaseCheckError,
  releaseCheckValue,
} from "./environmentUpdateCheck";

// The real module connects through React Native. This one gives the registry release a test sets,
// to servers that say they can look it up.
const server = vi.hoisted(() => ({
  npmReleaseLookup: false,
  release: null as { readonly version: string } | null,
}));
vi.mock("../../state/server", async () => {
  const AsyncResult = await import("effect/reactivity/AsyncResult");
  const Atom = await import("effect/reactivity/Atom");
  return {
    serverEnvironment: {
      configValueAtom: () =>
        Atom.make(
          server.npmReleaseLookup
            ? { environment: { capabilities: { npmReleaseLookup: true } } }
            : null,
        ),
      npmRelease: () => Atom.make(AsyncResult.success(server.release)),
    },
  };
});

function stubHangingFetch() {
  const { promise: called, resolve } = Promise.withResolvers<AbortSignal>();
  vi.stubGlobal("fetch", (_url: string, init: { signal: AbortSignal }) => {
    resolve(init.signal);
    return new Promise((_resolve, reject) => {
      init.signal.addEventListener("abort", () => reject(init.signal.reason));
    });
  });
  return { called, [Symbol.dispose]: () => vi.unstubAllGlobals() };
}

function makeRegistry() {
  const tasks: Array<() => void> = [];
  const registry = AtomRegistry.make({
    scheduleTask: (task) => {
      tasks.push(task);
      return () => undefined;
    },
  });
  const flush = () => {
    for (let task = tasks.shift(); task !== undefined; task = tasks.shift()) task();
  };
  return { registry, flush };
}

describe("environmentReleaseCheckAtom", () => {
  it("aborts the release lookup when the screen stops reading it", async () => {
    using fetchStub = stubHangingFetch();
    const { registry, flush } = makeRegistry();
    const atom = environmentReleaseCheckAtom(EnvironmentId.make("env-unmount"));
    const unmount = registry.mount(atom);

    registry.set(atom, async () => "0.0.40");
    const signal = await fetchStub.called;
    expect(signal.aborted).toBe(false);

    unmount();
    flush();
    expect(signal.aborted).toBe(true);
  });

  it("reports a timeout in words after 20 seconds", async () => {
    using fetchStub = stubHangingFetch();
    using _timers = { [Symbol.dispose]: () => vi.useRealTimers() };
    vi.useFakeTimers();
    const { registry, flush } = makeRegistry();
    const atom = environmentReleaseCheckAtom(EnvironmentId.make("env-timeout"));
    const unmount = registry.mount(atom);

    registry.set(atom, async () => "0.0.40");
    const signal = await fetchStub.called;

    await vi.advanceTimersByTimeAsync(20_000);
    expect(signal.aborted).toBe(true);
    expect(releaseCheckError(registry.get(atom), mSource)).toBe(
      "Checking for updates timed out. Try again.",
    );
    unmount();
    flush();
  });
});

describe("environmentReleaseCheckAtom with a registry", () => {
  it("offers GitHub's release when the server's registry trails it", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ tag_name: "v0.1.1313" }));
    using _server = {
      [Symbol.dispose]: () => {
        Object.assign(server, { npmReleaseLookup: false, release: null });
        vi.unstubAllGlobals();
      },
    };
    Object.assign(server, { npmReleaseLookup: true, release: { version: "0.1.10" } });
    const { registry, flush } = makeRegistry();
    const atom = environmentReleaseCheckAtom(EnvironmentId.make("env-registry"));
    const unmount = registry.mount(atom);

    registry.set(atom, async () => "0.1.1312");
    await vi.waitFor(() =>
      expect(releaseCheckValue(registry.get(atom))).toEqual({
        fromVersion: "0.1.1312",
        targetVersion: "0.1.1313",
      }),
    );
    unmount();
    flush();
  });
});

describe("lookUpEnvironmentRelease", () => {
  const look = (
    github: Effect.Effect<string | null, EnvironmentUpdateCheckError>,
    registry: Effect.Effect<
      { readonly version: string } | null,
      EnvironmentUpdateCheckError
    > | null,
  ) => lookUpEnvironmentRelease("0.1.1312", github, registry);

  effectIt.effect("keeps GitHub's release when the registry trails it or fails", () =>
    Effect.gen(function* () {
      const github = Effect.succeed("0.1.1313");
      expect(yield* look(github, Effect.succeed({ version: "0.1.10" }))).toBe("0.1.1313");
      const down = Effect.fail(new EnvironmentUpdateCheckError({ message: "registry down" }));
      expect(yield* look(github, down)).toBe("0.1.1313");
      expect(yield* look(github, null)).toBe("0.1.1313");
    }),
  );

  effectIt.effect("raises GitHub's answer to a newer registry release on the same track", () =>
    Effect.gen(function* () {
      expect(yield* look(Effect.succeed(null), Effect.succeed({ version: "0.1.1314" }))).toBe(
        "0.1.1314",
      );
    }),
  );

  effectIt.effect("fails when GitHub fails, whatever the registry says", () =>
    Effect.gen(function* () {
      const failed = Effect.fail(new EnvironmentUpdateCheckError({ message: "rate limited" }));
      const error = yield* Effect.flip(look(failed, Effect.succeed({ version: "0.1.1314" })));
      expect(error.message).toBe("rate limited");
    }),
  );

  effectIt.effect("answers with GitHub's release when the registry hangs past 20 seconds", () =>
    Effect.gen(function* () {
      const fiber = yield* Effect.forkChild(look(Effect.succeed("0.1.1313"), Effect.never));
      yield* TestClock.adjust("20 seconds");
      expect(yield* Fiber.join(fiber)).toBe("0.1.1313");
    }),
  );
});
