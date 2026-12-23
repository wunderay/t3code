/**
 * Child process of units.test.ts: runs the real server twice in one process, each from
 * its own copy of our modules and of Effect, as two builds would be.
 * usage: node testkit/ServerGenerationsRunner.ts <empty home folder>
 */
// oxlint-disable effecttsgo/node-builtin-import -- outside both generations' copies of Effect.
import * as NodeAsyncHooks from "node:async_hooks";
import * as NodeHttp from "node:http";
import * as NodeModule from "node:module";
import * as NodeNet from "node:net";
import * as NodeTimersPromises from "node:timers/promises";
import * as NodeWorkerThreads from "node:worker_threads";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import { answersApps } from "../src/hot/check.ts";
import * as Handover from "../src/hot/Handover.ts";
import { isHandler } from "../src/hot/units.ts";
import type { load } from "./ServerGeneration.ts";

const home = process.argv[2];
if (home === undefined) throw new Error("usage: ServerGenerationsRunner.ts <empty home folder>");

// What a `?generation=N` module imports is generation N's own copy too. Packages outside our own
// and Effect's hold no layers and stay shared.
NodeModule.registerHooks({
  resolve(specifier, context, nextResolve) {
    const generation = /\?generation=\d+$/.exec(context.parentURL ?? "")?.[0];
    const resolved = nextResolve(specifier, context);
    const { url } = resolved;
    if (generation === undefined || !/^file:[^?]*\.m?[jt]s$/.test(url)) return resolved;
    if (url.includes("/node_modules/") && !url.includes("effect")) return resolved;
    return { ...resolved, url: url + generation };
  },
});

// The second build differs from the first: its threads have one more field, a subagent's shell row
// leaves out their creation, and a terminal has another label.
const changesOfSecond = [
  {
    file: "/orchestrationV2.ts",
    code: "export const OrchestrationV2AppThread = Schema.Struct({",
    added: " laterField: Schema.optional(Schema.String),",
  },
  {
    file: "/ShellStream.ts",
    code: 'export function isSubagentTranscriptEvent(event: OrchestrationV2StoredEvent["event"]): boolean {',
    added: ' if (event.type === "thread.created") return true;',
  },
  {
    file: "/terminal/Manager.ts",
    code: "function terminalWireLabel(session: TerminalSessionState): string {",
    added: ' if (session.pid !== null) return "Later terminal";',
  },
];
NodeModule.registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    const change = changesOfSecond.find(({ file }) => url.endsWith(`${file}?generation=2`));
    if (change === undefined) return loaded;
    const [before, after, ...rest] = String(loaded.source).split(change.code);
    if (after === undefined || rest.length > 0) throw new Error(`Cannot find: ${change.code}`);
    return { ...loaded, source: `${before}${change.code}${change.added}${after}` };
  },
});

let sentTelemetry = false;
// Node's own sockets read `lookup` from this object.
const dns = process.getBuiltinModule("node:dns");
Object.assign(dns, {
  lookup: new Proxy(dns.lookup, {
    apply: (lookup, self, args) => {
      sentTelemetry ||= args[0] === "ingest.t3.codes";
      return Reflect.apply(lookup, self, args);
    },
  }),
});

const loadBuild = async (generation: number) => {
  const module: { readonly load: typeof load } = await import(
    `./ServerGeneration.ts?generation=${generation}`
  );
  const { build, ...loaded } = await module.load(home);
  let isClosed = false;
  const standingBy = Promise.withResolvers<void>();
  return {
    ...loaded,
    standingBy: standingBy.promise,
    build: {
      ...build,
      start: (...input: Parameters<typeof build.start>) => {
        const { built, close } = build.start(...input);
        void Effect.runPromise(Deferred.await(input[1].standingBy)).then(standingBy.resolve);
        return { built, close: () => close().then(() => void (isClosed = true)) };
      },
    },
    isClosed: () => isClosed,
  };
};

// The process's own part keeps the time: a minute's probation passes when told to.
const kernelScope = Scope.makeUnsafe();
const kernel = await Effect.runPromise(
  Layer.buildWithScope(Layer.merge(TestClock.layer(), NodeServices.layer), kernelScope),
);
const runKernel = Effect.runPromiseWith(kernel);
const pass = (time: Duration.Input) => runKernel(TestClock.adjust(time));

const firstBuild = await loadBuild(1);
const server = await runKernel(
  Handover.make(firstBuild.build, firstBuild.memoMap, {
    check: (duty) => TestClock.withLive(answersApps(duty)),
  }).pipe(Scope.provide(kernelScope)),
);
const first = await firstBuild.running;
await Effect.runPromise(Deferred.await(first.duty.ready));
const { port } = first.server.address() as { readonly port: number };
const status = () =>
  new Promise<number | string | undefined>((resolve) => {
    NodeHttp.get({ host: "127.0.0.1", port, path: "/.well-known/t3/environment" }, (response) => {
      response.resume().on("end", () => resolve(response.statusCode));
    }).on("error", (error: NodeJS.ErrnoException) => resolve(error.code));
  });
const observe = async (generation: typeof first) => ({
  status: await status(),
  homeIsFree: await generation.homeIsFree(),
});

const firstAlone = await observe(first);
const { pid } = await first.openTerminal(home);
// A request still being sent when the second generation takes over.
const unfinished = NodeNet.connect(port, "127.0.0.1").on("error", () => {});
const received = new Promise((resolve) => first.server.once("request", resolve));
unfinished.write(
  "POST /oauth/token HTTP/1.1\r\nHost: t3\r\nContent-Type: application/x-www-form-urlencoded\r\nContent-Length: 9\r\n\r\n",
);
await received;

// What the second generation's own code changes in the database.
const bySecond = new NodeAsyncHooks.AsyncLocalStorage<true>();
const writes: Array<string> = [];
let sentAsOne = false;
const { postMessage } = NodeWorkerThreads.Worker.prototype;
Object.assign(NodeWorkerThreads.Worker.prototype, {
  postMessage(
    this: NodeWorkerThreads.Worker,
    message: {
      readonly sql?: string;
      readonly batch?: ReadonlyArray<{ readonly sql: string }>;
      readonly atomic?: boolean;
    },
    ...rest: Array<never>
  ) {
    sentAsOne ||= message.atomic === true;
    for (const { sql } of [message, ...(message.batch ?? [])]) {
      if (bySecond.getStore() && /^\s*(insert|update|delete|replace)\b/i.test(sql ?? "")) {
        writes.push(String(sql).replace(/\s+/g, " ").trim().slice(0, 160));
      }
    }
    return Reflect.apply(postMessage, this, [message, ...rest]);
  },
});
const secondBuild = await loadBuild(2);
// The first's apps are sent on once the second has answered one. Checking that takes real time.
const tookOver = new Promise((resolve) => first.duty.clients.add(resolve));
const handover = bySecond.run(true, () => runKernel(server.next(secondBuild.build)));
await secondBuild.standingBy;
const writtenBeforeItsShift = writes.splice(0);
const second = await secondBuild.running;
await Effect.runPromise(Deferred.await(second.duty.ready));

// Each hears the first thread from the log, so it is listening when the next ones are recorded.
const heard = { byFirst: Array<string | undefined>(), bySecond: Array<string | undefined>() };
void first.watchLaterField(heard.byFirst);
void second.watchLaterField(heard.bySecond);
const heardByBoth = async (count: number) => {
  while (heard.byFirst.length < count || heard.bySecond.length < count) {
    await NodeTimersPromises.setTimeout(5);
  }
};
await first.createThread("of-the-first", "later");
await heardByBoth(1);
await second.createThread("of-the-second", "later");
await heardByBoth(2);
const events = {
  heard: [heard.byFirst[1], heard.bySecond[1]],
  read: [
    await second.readLaterField("of-the-second"),
    (await first.readLaterField("of-the-second")) ?? "unknown",
    (await second.readLaterField("of-the-first")) ?? "not recorded",
  ],
  inSubagentRow: [
    await second.isInSubagentRow("of-the-first"),
    await first.isInSubagentRow("of-the-second"),
  ],
};
const terminalIsSecond = async (generation: typeof first) => {
  const [terminal] = await generation.terminals();
  return terminal?.pid === pid && terminal.label === "Later terminal";
};
while (!(await terminalIsSecond(second))) await NodeTimersPromises.setTimeout(5);
const firstShowsIt = await terminalIsSecond(first);
await Promise.race([tookOver, handover]);
await NodeTimersPromises.setTimeout(5);
await pass("1 minute");
await handover;
await pass("1 hour");
const heldByRequest = !firstBuild.isClosed();
unfinished.destroy();
while (!firstBuild.isClosed()) {
  await pass("5 seconds");
  await NodeTimersPromises.setTimeout(5);
}
const claimsWork = writes.some((sql) => sql.includes("lease_owner = ?"));
const secondAlone = { ...(await observe(second)), rows: await second.queryDatabase() };
const [{ status: shell } = { status: "gone" }] = await second.terminals();
sentAsOne = false;
await second.commitBatch();
const commitsInOneMessage = sentAsOne;

// A primitive or null has no identity to share: building it again is a rebuild.
const isShared = (key: string) =>
  [...(second.built.get(key) ?? [])].every(
    (service) => service === Object(service) && first.built.get(key)?.has(service) === true,
  );
const units = Object.fromEntries(
  [...new Set([...first.built.keys(), ...second.built.keys()])]
    .filter((key) => !isHandler(key))
    .toSorted()
    .map((key) => [key, isShared(key) ? "host" : "swap"]),
);
for (const name of second.moduleStates.keys()) units[`modules/${name}`] = "host";
// Last: it builds a layer more.
const tablesOfOwnDatabase = await second.tablesOfOwnDatabase();

await Effect.runPromise(Scope.close(kernelScope, Exit.void));
const closed = { status: await status() };

process.stdout.write(
  `\nRESULT:${JSON.stringify({ firstAlone, writtenBeforeItsShift, claimsWork, commitsInOneMessage, events, heldByRequest, secondAlone, terminal: { firstShowsIt, shell }, tablesOfOwnDatabase, closed, sentTelemetry, units })}\n`,
  () => process.exit(0),
);
