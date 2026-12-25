import { assert, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type { ProviderSessionManagerV2Shape } from "../orchestration-v2/ProviderSessionManager.ts";
import * as Generation from "./Generation.ts";
import * as Sessions from "./sessions.ts";

const providerSessionId = ProviderSessionId.make("session");
const threadId = ThreadId.make("thread");

const setup = () => {
  const host = Generation.makeHost(Layer.makeMemoMapUnsafe());
  const log: Array<string> = [];
  const holding = new Set<string>();
  const generation = (name: string, giveUpThread?: Effect.Effect<void>) =>
    Sessions.make({
      isLive: () => Effect.sync(() => holding.has(name)),
      open: () => Effect.sync(() => log.push(`${name} open`)),
      close: () => Effect.sync(() => log.push(`${name} close`)),
      ...(giveUpThread === undefined ? {} : { giveUpThread: () => giveUpThread }),
    } as unknown as ProviderSessionManagerV2Shape).pipe(
      Effect.provideService(Generation.Host, host),
    );
  return { log, holding, generation };
};

type OpenInput = Parameters<ProviderSessionManagerV2Shape["open"]>[0];
const turn = { providerSessionId, threadId } as OpenInput;

it.effect("a session the older generation lets go opens in the newer one", () =>
  Effect.gen(function* () {
    const { log, holding, generation } = setup();
    holding.add("first");
    yield* generation(
      "first",
      Effect.sync(() => void holding.delete("first")),
    );
    const second = yield* generation("second");
    yield* second.open(turn);
    assert.deepStrictEqual(log, ["second open"]);
  }).pipe(Effect.scoped),
);

it.effect("a session that cannot be let go runs on where it is", () =>
  Effect.gen(function* () {
    const { log, holding, generation } = setup();
    holding.add("first");
    yield* generation("first", Effect.die("the process does not answer"));
    const second = yield* generation("second");
    yield* second.open(turn);
    assert.deepStrictEqual(log, ["first open"]);
  }).pipe(Effect.scoped),
);

it.effect("closing a session closes it in every generation, and none that has closed", () =>
  Effect.gen(function* () {
    const { log, generation } = setup();
    yield* Effect.scoped(generation("gone"));
    yield* generation("first");
    const second = yield* generation("second");
    yield* second.close(providerSessionId);
    assert.deepStrictEqual(log, ["first close", "second close"]);
  }).pipe(Effect.scoped),
);
