import { describe, expect, it } from "@effect/vitest";
import {
  AVAILABLE_CONNECTION_STATE,
  ConnectionTransientError,
  presentConnectionState,
  type SupervisorConnectionState,
} from "@t3tools/client-runtime/connection";
import { createThreadLoadErrorAtom } from "@t3tools/client-runtime/state/shell";
import {
  type EnvironmentThreadStatus,
  ThreadSyncError,
  threadErrorText,
} from "@t3tools/client-runtime/state/threads";
import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";

import {
  createConnectionGaveUpAtom,
  projectThreadContentPresentation,
} from "@t3tools/client-runtime/state/thread-content-presentation";
import { threadRouteIsHydrating } from "./thread-route-hydration";

describe("thread content presentation", () => {
  it("renders cached detail while its environment reconnects", () => {
    expect(
      projectThreadContentPresentation({
        hasDetail: true,
        detailError: null,
        detailDeleted: false,
        connectionState: "reconnecting",
        connectionGaveUp: true,
      }),
    ).toEqual({ kind: "ready" });
  });

  it("explains uncached detail while disconnected instead of loading forever", () => {
    expect(
      projectThreadContentPresentation({
        hasDetail: false,
        detailError: null,
        detailDeleted: false,
        connectionState: "error",
        connectionGaveUp: true,
      }),
    ).toEqual({
      kind: "unavailable",
      title: "Messages not cached",
      detail: "Reconnect this environment to load the conversation.",
    });
  });

  it("stops waiting for uncached messages while a machine keeps refusing, until it connects", () => {
    const state = Atom.keepAlive(
      Atom.make(AsyncResult.success<SupervisorConnectionState>(AVAILABLE_CONNECTION_STATE)),
    );
    const registry = AtomRegistry.make();
    const gaveUp = createConnectionGaveUpAtom(() => state)(EnvironmentId.make("environment-1"));
    registry.mount(gaveUp);
    const refused = new ConnectionTransientError({ reason: "transport", detail: "Refused." });
    const steps = [
      ["connecting", 1, "loading"],
      ["backoff", 1, "loading"],
      ["connecting", 2, "loading"],
      ["backoff", 2, "loading"],
      ["connecting", 3, "loading"],
      ["backoff", 3, "unavailable"],
      ["connecting", 4, "unavailable"],
      // Returning to the app starts the attempts over.
      ["connecting", 1, "unavailable"],
      ["backoff", 1, "unavailable"],
      ["connected", 2, "loading"],
      ["connecting", 1, "loading"],
      ["offline", 1, "unavailable"],
      ["connecting", 1, "unavailable"],
      ["connected", 1, "loading"],
      ["blocked", 1, "unavailable"],
    ] satisfies ReadonlyArray<readonly [SupervisorConnectionState["phase"], number, string]>;
    const seen = steps.map(([phase, attempt]) => {
      const next = { ...AVAILABLE_CONNECTION_STATE, phase, attempt, lastFailure: refused };
      registry.set(state, AsyncResult.success(next));
      const { kind } = projectThreadContentPresentation({
        hasDetail: false,
        detailError: null,
        detailDeleted: false,
        connectionState: presentConnectionState(next).phase,
        connectionGaveUp: registry.get(gaveUp),
      });
      return [phase, attempt, kind];
    });
    expect(seen).toEqual(steps);
    registry.dispose();
  });

  it("ends the wait for messages that keep failing on a connected machine", () => {
    const connection = Atom.make(AsyncResult.success(AVAILABLE_CONNECTION_STATE));
    const status = Atom.make<EnvironmentThreadStatus>("empty");
    const error = Atom.make(Option.none<ThreadSyncError>());
    const loadError = createThreadLoadErrorAtom(() => connection, {
      statusAtom: () => status,
      errorOptionAtom: () => error,
    })({ environmentId: EnvironmentId.make("machine"), threadId: ThreadId.make("thread") });
    const registry = AtomRegistry.make();
    registry.mount(loadError);
    const connect = (phase: SupervisorConnectionState["phase"]) =>
      registry.set(connection, AsyncResult.success({ ...AVAILABLE_CONNECTION_STATE, phase }));
    /** What an open thread says, and whether the screen of one no list holds still loads. */
    const seen = () => {
      const detailError = registry.get(loadError);
      const content = projectThreadContentPresentation({
        hasDetail: false,
        detailError: detailError === null ? null : threadErrorText(detailError),
        detailDeleted: false,
        connectionState: "connected",
        connectionGaveUp: false,
      });
      const hydrating = threadRouteIsHydrating({
        isLoadingConnections: false,
        environmentRegistered: true,
        localCacheRead: true,
        connectionState: "connected",
        shellStatus: "live",
        shellHasError: false,
        detailStatus: registry.get(status),
        detailHasError: detailError !== null,
      });
      return [content.kind === "unavailable" ? content.detail : content.kind, hydrating];
    };
    const sync = () => {
      registry.set(status, "synchronizing");
      registry.set(error, Option.none());
      return seen();
    };
    const fail = (detail: string, cause?: unknown) => {
      registry.set(status, "empty");
      registry.set(error, Option.some(new ThreadSyncError({ detail, cause })));
      return seen();
    };
    const waits = ["loading", true];

    connect("connected");
    expect([sync(), fail("one"), sync(), fail("two"), sync(), fail("three"), sync()]).toEqual([
      waits,
      waits,
      waits,
      ["two", false],
      ["two", false],
      ["three", false],
      ["three", false],
    ]);

    // Trying again does not help a refused read, until another connection may allow it. The
    // thread keeps the refusal until that connection reads it.
    connect("connecting");
    connect("connected");
    expect(sync()).toEqual(waits);
    const refusal = new EnvironmentAuthorizationError({
      requiredScope: "orchestration:read",
      message: "Refused",
    });
    expect(fail("refused", refusal)).toEqual(["refused", false]);
    connect("connecting");
    connect("connected");
    expect([seen(), sync(), fail("one"), sync(), fail("two")]).toEqual([
      waits,
      waits,
      waits,
      waits,
      ["two", false],
    ]);

    // The new connection reads before it is ready, and a refusal then ends the wait as well.
    connect("connecting");
    sync();
    fail("refused", refusal);
    connect("connected");
    expect(seen()).toEqual(["refused", false]);
    registry.dispose();
  });
});
