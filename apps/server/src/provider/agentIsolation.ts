import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { AgentIsolation, AgentIsolationError } from "@t3tools/shared/AgentIsolation";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ThreadIsolation } from "./threadIsolation.ts";
import * as Generation from "../hot/Generation.ts";

/** Thread isolation for providers whose packages start their own agent process. */
export const layer = Layer.effect(
  AgentIsolation,
  Effect.gen(function* () {
    const isolation = yield* ThreadIsolation;
    // Each launch its own key, so its private folder and release are its own.
    let launches = 0;
    // The live launches of each provider's thread, oldest first; a file goes to the newest.
    const live = new Map<string, Array<string>>();
    const threadOf = (target: { provider: string; threadId: string }) =>
      `${target.provider}:${target.threadId}`;
    return {
      enabled: isolation.enabled,
      isolates: Effect.fn("AgentIsolation.isolates")(function* (provider, threadId) {
        return yield* (
          isolation.isolates?.({ driver: provider, thread: threadId }) ?? Effect.succeed(false)
        );
      }),
      unsandboxed: Effect.fn("AgentIsolation.unsandboxed")(function* (input) {
        launches += 1;
        const key = `agent:${input.provider}:${input.threadId}:${launches}`;
        yield* Effect.addFinalizer(() => isolation.release(key));
        yield* isolation
          .check({
            driver: ProviderDriverKind.make(input.provider),
            thread: input.threadId,
            key,
            session: key,
            reason: input.reason,
          })
          .pipe(Effect.mapError((error) => new AgentIsolationError({ detail: error.detail })));
      }),
      wrap: Effect.fn("AgentIsolation.wrap")(function* (input) {
        launches += 1;
        const key = `agent:${input.provider}:${input.threadId}:${launches}`;
        const thread = threadOf(input);
        yield* Effect.addFinalizer(() =>
          Effect.suspend(() => {
            const keys = live.get(thread)?.filter((each) => each !== key) ?? [];
            if (keys.length === 0) live.delete(thread);
            else live.set(thread, keys);
            return isolation.release(key);
          }),
        );
        const launch = yield* isolation
          .wrap({
            provider: input.provider,
            command: input.command,
            args: input.args,
            cwd: input.cwd,
            env: input.env,
            key,
            thread: input.threadId,
            readable: input.readable,
            folders: input.folders,
            root: input.root,
            hosts: input.hosts,
          })
          .pipe(Effect.mapError((error) => new AgentIsolationError({ detail: error.detail })));
        if (launch === undefined) return undefined;
        live.set(thread, [...(live.get(thread) ?? []), key]);
        return {
          command: launch.command,
          args: launch.args,
          env: launch.env,
          thisMachine: launch.thisMachine,
        };
      }),
      share: Effect.fn("AgentIsolation.share")(function* (target, file) {
        const key = live.get(threadOf(target))?.at(-1);
        return key === undefined ? file : yield* isolation.share(key, file);
      }),
    };
  }),
).pipe(Generation.hostLayer("agent-isolation", 1));
