import * as NodeV8 from "node:v8";
import * as NodeVM from "node:vm";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  TERMINAL_BRACKETED_PASTE_END,
  TERMINAL_BRACKETED_PASTE_START,
  type TerminalAttachStreamEvent,
} from "@t3tools/contracts/terminal";
import type { PtyExitEvent, PtyProcess } from "@t3tools/shared/PtyAdapter";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import { expect } from "vite-plus/test";

import * as Duty from "../hot/Duty.ts";
import * as Generation from "../hot/Generation.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as Generations from "./generations.ts";
import * as TerminalManager from "./Manager.ts";

const node = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
const services = Layer.mergeAll(node, ProcessRunner.layer.pipe(Layer.provide(node)));

const until = (condition: () => boolean) =>
  Effect.promise(() => expect.poll(condition, { timeout: 5_000 }).toBe(true));

NodeV8.setFlagsFromString("--expose-gc");
const collectGarbage = NodeVM.runInNewContext("gc") as () => void;
// WeakRefs created in a job keep their targets alive until it ends.
const eventLoopTurn = Effect.promise(
  // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- a zero-delay macrotask boundary that ends the job holding the WeakRef target, not a wait for time
  () => new Promise<void>((resolve) => setImmediate(resolve)),
);

/** One process with a fake shell, and server generations that each have their own manager. */
const makeProcess = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-terminal-generations-" });
  const host = Generation.makeHost(Layer.makeMemoMapUnsafe());
  const hearing = new Set<(data: string) => void>();
  const awaitingExit = new Set<(event: PtyExitEvent) => void>();
  const written: Array<string> = [];
  const shell = {
    written,
    killed: false,
    print: (data: string) => hearing.forEach((hear) => hear(data)),
    exit: () => awaitingExit.forEach((exit) => exit({ exitCode: 3, signal: null })),
  };
  const spawn = (): PtyProcess => ({
    pid: 9000,
    write: (data) => void written.push(String(data)),
    resize: () => {},
    kill: () => {
      shell.killed = true;
      shell.exit();
    },
    onData: (listener) => {
      hearing.add(listener);
      return () => void hearing.delete(listener);
    },
    onExit: (listener) => {
      awaitingExit.add(listener);
      return () => void awaitingExit.delete(listener);
    },
  });

  const start = Effect.fnUntraced(function* (duty: Duty.DutyRecord, spawning = Effect.void) {
    const scope = yield* Scope.make();
    yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
    const manager = yield* TerminalManager.makeWithOptions({
      logsDir: cwd,
      processKillGraceMs: 0,
      ptyAdapter: { spawn: () => Effect.as(spawning, spawn()) },
      processTable: Effect.succeed([]),
      foregroundProcessGroup: (pid) => Effect.succeed(pid),
      canonicalInput: () => Effect.succeed(false),
    }).pipe(
      Effect.provideService(SpawnExecutableResolution, (command) => command),
      Effect.provideService(Generation.Host, host),
      Effect.provideService(Duty.Duty, duty),
      Scope.provide(scope),
    );
    return { manager, duty, close: Scope.close(scope, Exit.void) };
  });
  const swap = (from: Duty.DutyRecord, to: Duty.DutyRecord) => {
    Duty.endShift(from, 0);
    Duty.startShift(to, 0);
  };
  const { terminals, first } = yield* Effect.gen(function* () {
    const terminals = yield* Generations.shared;
    const duty = Duty.make(true);
    Duty.startShift(duty, undefined);
    return { terminals, first: duty };
  }).pipe(Effect.provideService(Generation.Host, host));
  const input = { cwd, threadId: "thread", terminalId: "term-1" };
  return { shell, start, swap, terminals, first, input };
});

/** What a viewer's screen got, from the snapshot on. */
const watch = (manager: TerminalManager.TerminalManager["Service"], input: { cwd: string }) =>
  Effect.gen(function* () {
    const events: Array<TerminalAttachStreamEvent> = [];
    yield* manager.attachStream({ threadId: "thread", terminalId: "term-1", ...input }, (event) =>
      Effect.sync(() => void events.push(event)),
    );
    return {
      events,
      output: () =>
        events
          .map((event) =>
            event.type === "output"
              ? event.data
              : event.type === "snapshot"
                ? event.snapshot.history
                : "",
          )
          .join(""),
    };
  });

it.layer(services, { excludeTestServices: true })("terminals of server generations", (it) => {
  it.effect("a shell goes on under the next build's manager, and back under this one's", () =>
    Effect.gen(function* () {
      const { shell, start, swap, terminals, first, input } = yield* makeProcess;
      const one = yield* start(first);
      const { pid } = yield* one.manager.open(input);
      const viewer = yield* watch(one.manager, input);
      shell.print("one\n");

      const two = yield* start(Duty.make(false));
      const ofOne = terminals.owner;
      shell.print("two\n");
      swap(one.duty, two.duty);
      shell.print("three\n");
      yield* until(() => terminals.owner !== ofOne);
      shell.print("four \u001b[6");
      shell.print("nfive\n");
      yield* until(() => viewer.output().endsWith("five\n"));
      assert.strictEqual(viewer.output(), "one\ntwo\nthree\nfour \u001b[6nfive\n");
      const sequences = viewer.events.flatMap((event) =>
        event.type === "output" ? [event.sequence!] : [],
      );
      assert.deepStrictEqual(
        sequences,
        sequences.map((_, index) => sequences[0]! + index),
      );

      // The new one knows the whole history and the process; the old one asks it.
      const later = yield* watch(two.manager, input);
      assert.strictEqual(later.output(), "one\ntwo\nthree\nfour five\n");
      yield* one.manager.write({ ...input, data: "typed in the old one\r" });
      yield* two.manager.write({ ...input, data: "typed in the new one\r" });
      assert.deepStrictEqual(shell.written, ["typed in the old one\r", "typed in the new one\r"]);
      assert.deepStrictEqual(
        (yield* one.manager.listMetadata).map((terminal) => terminal.pid),
        [pid],
      );

      // To a client it is one terminal manager, so what it knows of closed terminals holds.
      const ids: Array<string> = [];
      for (const { manager } of [one, two]) {
        yield* manager.subscribeMetadata((event) =>
          Effect.sync(() => {
            if (event.type === "snapshot") ids.push(event.managerId!);
          }),
        );
      }
      assert.deepStrictEqual(ids, [terminals.managerId, terminals.managerId]);

      // A client that saw this much gets only what follows, in the same session.
      const seen = viewer.events.at(-1)!;
      const snapshot = later.events[0]!;
      assert(seen.type === "output" && snapshot.type === "snapshot");
      const back: Array<TerminalAttachStreamEvent> = [];
      swap(two.duty, one.duty);
      yield* until(() => terminals.owner === ofOne);
      shell.print("six\n");
      yield* until(() => viewer.output().endsWith("six\n"));
      yield* two.manager.observeStream(
        {
          ...input,
          afterSequence: seen.sequence!,
          sessionGeneration: snapshot.snapshot.sessionGeneration!,
        },
        (event) => Effect.sync(() => void back.push(event)),
      );
      assert(back[0]?.type === "snapshot");
      assert.deepInclude(back[0].snapshot, { incremental: true, history: "six\n", pid });

      // Only the generation that owns the shell stops it.
      yield* two.close;
      assert.isFalse(shell.killed);
      shell.exit();
      yield* until(() => viewer.events.at(-1)?.type === "exited");
      yield* one.manager.open(input);
      yield* one.close;
      assert.isTrue(shell.killed);
    }).pipe(Effect.scoped),
  );

  it.effect("output around the change stays in order, and a sequence cut in half stays whole", () =>
    Effect.gen(function* () {
      const { shell, start, swap, terminals, first, input } = yield* makeProcess;
      const one = yield* start(first);
      yield* one.manager.open(input);
      const reads = yield* Deferred.make<void>();
      const read: Array<string> = [];
      let reading = false;
      yield* one.manager.attachStream(input, (event) =>
        Effect.gen(function* () {
          if (event.type !== "output") return;
          if (event.data.includes("old")) {
            reading = true;
            yield* Deferred.await(reads);
          }
          read.push(event.data);
        }),
      );
      const two = yield* start(Duty.make(false));
      const ofOne = terminals.owner;
      shell.print("old \u001b[6");
      yield* until(() => reading);
      swap(one.duty, two.duty);
      yield* until(() => terminals.owner !== ofOne);
      shell.print("nnew\n");
      for (let turn = 0; turn < 50; turn++) yield* Effect.yieldNow;
      yield* Deferred.succeed(reads, undefined);
      yield* until(() => read.join("").includes("new"));
      assert.strictEqual(read.join(""), "old \u001b[6nnew\n");
      const later = yield* watch(two.manager, input);
      assert.strictEqual(later.output(), "old new\n");
    }).pipe(Effect.scoped),
  );

  it.effect(
    "a generation with a call in progress keeps the terminals, and stays, until it ends",
    () =>
      Effect.gen(function* () {
        const { start, swap, terminals, first, input } = yield* makeProcess;
        const spawning = yield* Deferred.make<void>();
        const spawned = yield* Deferred.make<void>();
        const one = yield* start(
          first,
          Effect.andThen(Deferred.succeed(spawning, undefined), Deferred.await(spawned)),
        );
        const ofOne = terminals.owner;
        const two = yield* start(Duty.make(false));
        const opening = yield* Effect.forkChild(one.manager.open(input));
        yield* Deferred.await(spawning);
        swap(one.duty, two.duty);
        for (let turn = 0; turn < 20; turn++) yield* Effect.yieldNow;
        assert.strictEqual(terminals.owner, ofOne);
        assert.isFalse(one.duty.activity.isIdle());

        yield* Deferred.succeed(spawned, undefined);
        const { status } = yield* Fiber.join(opening);
        assert.strictEqual(status, "running");
        yield* until(() => terminals.owner !== ofOne);
        yield* one.duty.activity.awaitIdle;
        assert.strictEqual((yield* two.manager.listMetadata).length, 1);
      }).pipe(Effect.scoped),
  );

  it.effect("the history file goes on where the build before left it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const saving = yield* Deferred.make<void>();
      const saved = yield* Deferred.make<void>();
      let file = "";
      const slowFirstSave = FileSystem.FileSystem.of({
        ...fs,
        writeFileString: (_path, data, options) =>
          Deferred.succeed(saving, undefined).pipe(
            Effect.andThen(Deferred.await(saved)),
            Effect.andThen(
              Effect.sync(() => {
                file = options?.flag === "a" ? file + data : data;
              }),
            ),
          ),
      });
      const { shell, start, swap, terminals, first, input } = yield* makeProcess;
      const startSaving = (duty: Duty.DutyRecord) =>
        start(duty).pipe(Effect.provideService(FileSystem.FileSystem, slowFirstSave));
      const one = yield* startSaving(first);
      yield* one.manager.open(input);
      const viewer = yield* watch(one.manager, input);
      shell.print("one\n");
      yield* Deferred.await(saving);
      // The old manager has to save this after the save it is at, which the change overtakes.
      shell.print("two\n");
      yield* until(() => viewer.output().endsWith("two\n"));

      const two = yield* startSaving(Duty.make(false));
      const ofOne = terminals.owner;
      swap(one.duty, two.duty);
      yield* until(() => terminals.owner !== ofOne);
      yield* Deferred.succeed(saved, undefined);
      yield* until(() => file === "one\ntwo\n");
      shell.print("three\n");
      yield* until(() => file.endsWith("three\n"));
      assert.strictEqual(file, "one\ntwo\nthree\n");
    }).pipe(Effect.scoped),
  );

  it.effect("a paste left unfinished ends when the generation it began in closes", () =>
    Effect.gen(function* () {
      const { shell, start, swap, terminals, first, input } = yield* makeProcess;
      const one = yield* start(first);
      yield* one.manager.open(input);
      const begin = `${TERMINAL_BRACKETED_PASTE_START}cut`;
      yield* one.manager.write({ ...input, data: begin, bracketedPaste: "start" }, "viewer");
      const two = yield* start(Duty.make(false));
      const ofOne = terminals.owner;
      swap(one.duty, two.duty);
      yield* until(() => terminals.owner !== ofOne);
      yield* one.close;
      assert.deepStrictEqual(shell.written, [begin, TERMINAL_BRACKETED_PASTE_END]);
      yield* two.manager.write({ ...input, data: "\u0003" });
      assert.strictEqual(shell.written.at(-1), "\u0003");
    }).pipe(Effect.scoped),
  );

  it.effect("an exited terminal does not keep the build it exited under in memory", () =>
    Effect.gen(function* () {
      const { shell, start, swap, terminals, first, input } = yield* makeProcess;
      // Its own function and no strong reference in `until`, which vitest keeps: either would hold it.
      const takeOver = Effect.fnUntraced(function* () {
        const one = yield* start(first);
        const ofOne = new WeakRef(terminals.owner!);
        yield* one.manager.open(input);
        shell.exit();
        yield* until(() => terminals.owner!.summaryOf("thread", "term-1")?.status === "exited");
        const two = yield* start(Duty.make(false));
        swap(one.duty, two.duty);
        yield* until(() => terminals.owner !== ofOne.deref());
        yield* one.close;
        return ofOne;
      });
      const ofOne = yield* takeOver();
      const [exited] = terminals.owner!.terminals();
      assert.deepInclude(exited?.session, { processListener: null, processEventDrain: null });
      yield* eventLoopTurn;
      collectGarbage();
      assert.isTrue(ofOne.deref() === undefined);
    }).pipe(Effect.scoped),
  );

  it.effect("a build that cannot take the terminals over fails, and leaves them alone", () =>
    Effect.gen(function* () {
      const { shell, start, swap, terminals, first, input } = yield* makeProcess;
      const one = yield* start(first);
      yield* one.manager.open(input);
      const viewer = yield* watch(one.manager, input);
      const ofOne = terminals.owner!;
      const two = yield* start(Duty.make(false));
      terminals.owner = {
        ...ofOne,
        terminals: () => {
          throw new Error("unreadable session");
        },
      };
      swap(one.duty, two.duty);
      assert.include(yield* Deferred.await(two.duty.failed), "unreadable session");
      terminals.owner = ofOne;
      swap(two.duty, one.duty);
      shell.print("still here\n");
      yield* until(() => viewer.output().endsWith("still here\n"));
    }).pipe(Effect.scoped),
  );
});
