import { EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { mSource } from "gt-i18n";
import { expect, it } from "vite-plus/test";

import { AVAILABLE_CONNECTION_STATE, type SupervisorConnectionState } from "../connection/model.ts";
import { presentConnectionState } from "../connection/presentation.ts";
import { createThreadLoadErrorAtom } from "./loadStep.ts";
import { createThreadContentAtom } from "./threadContentPresentation.ts";
import { type EnvironmentThreadStatus, ThreadSyncError } from "./threads.ts";

const ref: ScopedThreadRef = {
  environmentId: EnvironmentId.make("machine"),
  threadId: ThreadId.make("thread"),
};

/** What a phone's open thread says while its machine and its reads come and go. */
function openThread() {
  const connection = Atom.make(AVAILABLE_CONNECTION_STATE);
  const connectionStateAtom = () => Atom.map(connection, (state) => AsyncResult.success(state));
  const status = Atom.make<EnvironmentThreadStatus>("empty");
  const error = Atom.make(Option.none<ThreadSyncError>());
  const hasDetail = Atom.make(false);
  const phase = Atom.make((get) => presentConnectionState(get(connection)).phase);
  const catalog = Atom.make({ isReady: true, entries: new Map() });
  const contentAtom = createThreadContentAtom({
    catalogValueAtom: catalog,
    connectionStateAtom,
    // A machine is known only once the catalogue is read.
    connectionPhaseAtom: () => Atom.make((get) => (get(catalog).isReady ? get(phase) : undefined)),
    hasDetailAtom: () => hasDetail,
    statusAtom: () => status,
    loadErrorAtom: createThreadLoadErrorAtom(connectionStateAtom, {
      statusAtom: () => status,
      errorOptionAtom: () => error,
    }),
    resolve: mSource,
  })(ref);
  const registry = AtomRegistry.make();
  registry.mount(contentAtom);
  const seen = () => {
    const content = registry.get(contentAtom);
    return content.kind === "unavailable" ? content.title : content.kind;
  };
  return {
    connect: (phase: SupervisorConnectionState["phase"], attempt = 1) => {
      registry.set(connection, { ...AVAILABLE_CONNECTION_STATE, desired: true, attempt, phase });
      return seen();
    },
    retry: () => {
      registry.set(status, "synchronizing");
      registry.set(error, Option.none());
      return seen();
    },
    fail: (cause?: unknown) => {
      registry.set(status, "empty");
      registry.set(error, Option.some(new ThreadSyncError({ detail: "gone", cause })));
      return seen();
    },
    readCatalog: (isReady: boolean) => {
      registry.set(catalog, { isReady, entries: new Map() });
      return seen();
    },
    remove: () => {
      registry.set(status, "deleted");
      return seen();
    },
    arrive: () => {
      registry.set(error, Option.none());
      registry.set(status, "live");
      registry.set(hasDetail, true);
      return seen();
    },
    [Symbol.dispose]: () => registry.dispose(),
  };
}
const FAILED = "Could not load conversation";

it("keeps its last word through each retry, until messages arrive", () => {
  using thread = openThread();
  thread.connect("connected");
  expect([
    thread.retry(),
    thread.fail(),
    thread.retry(),
    thread.fail(),
    thread.retry(),
    thread.fail(),
    thread.retry(),
    thread.arrive(),
  ]).toEqual(["loading", "loading", "loading", FAILED, FAILED, FAILED, FAILED, "ready"]);
});

it("ends the wait at a refusal, until another connection may allow it", () => {
  using thread = openThread();
  thread.connect("connected");
  const cause = new EnvironmentAuthorizationError({
    requiredScope: "orchestration:read",
    message: "Refused",
  });
  expect([thread.retry(), thread.fail(cause), thread.retry()]).toEqual(["loading", FAILED, FAILED]);
  thread.connect("connecting");
  expect(thread.connect("connected")).toBe("loading");
});

it("stops waiting for a machine that keeps refusing connections", () => {
  using thread = openThread();
  expect([1, 2, 3, 4].map((attempt) => thread.connect("backoff", attempt))).toEqual([
    "loading",
    "loading",
    "Messages not cached",
    "Messages not cached",
  ]);
});

it("waits for the machines to be read, and says when the thread is gone", () => {
  using thread = openThread();
  expect([thread.readCatalog(false), thread.readCatalog(true)]).toEqual([
    "loading",
    "Messages not cached",
  ]);
  thread.connect("connected");
  expect(thread.remove()).toBe("Thread unavailable");
});
