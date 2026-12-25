import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestListInput, PullRequestListResult } from "@t3tools/contracts/pullRequest";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { act, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

type ListOverride = (
  input: PullRequestListInput,
) => Partial<PullRequestListResult> | Promise<Partial<PullRequestListResult>>;
const mocks = vi.hoisted(() => ({ failPage: false, onList: null as ListOverride | null }));

vi.mock("../../connection/catalog", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    environmentCatalog: {
      sessionGenerationAtom: Atom.family((_environmentId: string) => Atom.make(0)),
    },
  };
});

vi.mock("../../state/presentation", async () => {
  const Atom = await import("effect/reactivity/Atom");
  return {
    environmentPresentations: {
      connectionPhaseAtom: Atom.family((environmentId: string) =>
        Atom.make(environmentId === "offline" ? "reconnecting" : "connected"),
      ),
    },
  };
});

vi.mock("../../state/pull-requests", async () => {
  const AsyncResult = await import("effect/reactivity/AsyncResult");
  const Atom = await import("effect/reactivity/Atom");
  const Effect = await import("effect/Effect");
  const Schema = await import("effect/Schema");
  class PullRequestListTestError extends Schema.TaggedError<PullRequestListTestError>()(
    "PullRequestListTestError",
    { message: Schema.String },
  ) {}
  const page = (nextCursors: PullRequestListResult["nextCursors"]): PullRequestListResult => ({
    entries: [],
    nextCursors,
    truncated: false,
    viewers: {},
    providers: [],
    errors: [],
  });
  const list = Atom.family((key: string) => {
    const target: { environmentId: string; input: PullRequestListInput } = JSON.parse(key);
    const response = page(target.input.cursors ? {} : { "github.com org/repo": "next" });
    return Atom.make(
      // Like the saved copy, which every read looks up first.
      Effect.flatMap(
        Effect.promise(() => Promise.resolve()),
        () => {
          if (target.environmentId === "slow") return Effect.never;
          if (target.environmentId === "offline")
            return Effect.fail(
              new PullRequestListTestError({ message: "Environment is not connected." }),
            );
          if (target.input.cursors && mocks.failPage)
            return Effect.fail(new PullRequestListTestError({ message: "Page failed." }));
          const answer = mocks.onList?.(target.input);
          const merge = (patch: Partial<PullRequestListResult>) => ({ ...page({}), ...patch });
          return answer instanceof Promise
            ? Effect.promise(() => answer.then(merge))
            : Effect.succeed(answer ? merge(answer) : response);
        },
      ),
    );
  });
  const { EMPTY_PULL_REQUEST_STATS_CACHE, pullRequestListHead } = await import("./pullRequestList");
  const pages = Atom.family((_key: string) =>
    Atom.make<ReturnType<typeof pullRequestListHead> | null>(null),
  );
  return {
    pullRequestListPagesKey: (target: unknown) => JSON.stringify(target),
    pullRequestListPagesFamily: pages,
    pullRequestListStatsFamily: Atom.family(() => Atom.make(EMPTY_PULL_REQUEST_STATS_CACHE)),
    composerPullRequests: {
      list: (target: unknown) => list(JSON.stringify(target)),
      listStats: Atom.family(() => Atom.make(AsyncResult.success({ stats: [] }))),
      invalidate: {
        run: async () => AsyncResult.success({}),
      },
    },
  };
});

import { composerPullRequests } from "../../state/pull-requests";
import { usePullRequestList } from "./usePullRequestList";

function setup(ids: readonly string[], onList: ListOverride | null = null) {
  mocks.failPage = false;
  mocks.onList = onList;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const registry = AtomRegistry.make();
  const targets = ids.map((id) => ({
    environmentId: EnvironmentId.make(id),
    input: { state: "open" as const },
  }));
  let latest: ReturnType<typeof usePullRequestList>;
  function Probe() {
    const result = usePullRequestList(targets);
    useLayoutEffect(() => {
      latest = result;
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  act(() => {
    root.render(
      <RegistryContext.Provider value={registry}>
        <Probe />
      </RegistryContext.Provider>,
    );
  });
  return {
    refreshHead: (index = 0) => registry.refresh(composerPullRequests.list(targets[index]!)),
    get latest() {
      return latest;
    },
    [Symbol.dispose]() {
      act(() => root.unmount());
      registry.dispose();
    },
  };
}

it("keeps a refresh failure in the source errors and allows healthy pagination", async () => {
  using probe = setup(["healthy", "offline"]);
  await act(async () => probe.latest.onRefresh());
  expect(probe.latest.data.errors.map((error) => error.message)).toEqual([
    "Environment is not connected.",
  ]);
  expect(probe.latest.refreshing).toBe(false);
  expect(probe.latest.loadMoreError).toBeNull();

  await act(async () => probe.latest.loadMore());
  expect(probe.latest.continued).toBe(true);
  expect(probe.latest.hasMore).toBe(false);
  expect(probe.latest.loadMoreError).toBeNull();
});

it("keeps load-more failures retryable", async () => {
  using probe = setup(["healthy"]);
  await act(async () => probe.latest.onRefresh());
  mocks.failPage = true;
  await act(async () => probe.latest.loadMore());
  expect(probe.latest.loadMoreError).toBe("Page failed.");
  expect(probe.latest.hasMore).toBe(true);
  expect(probe.latest.continued).toBe(false);

  mocks.failPage = false;
  await act(async () => probe.latest.loadMore(true));
  expect(probe.latest.loadMoreError).toBeNull();
  expect(probe.latest.hasMore).toBe(false);
  expect(probe.latest.continued).toBe(true);
});

it("waits for each machine's first answer only, not for one it cannot reach", async () => {
  using slow = setup(["healthy", "slow"]);
  await act(async () => {});
  expect(slow.latest.isPending).toBe(true);

  using offline = setup(["healthy", "offline"]);
  await act(async () => {});
  const seen = [offline.latest.isPending];
  for (const machine of [0, 1]) {
    act(() => offline.refreshHead(machine));
    seen.push(offline.latest.isPending);
    await act(async () => {});
  }
  expect(seen).toEqual([false, false, false]);
});
