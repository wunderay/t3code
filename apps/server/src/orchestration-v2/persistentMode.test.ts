import { expect, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { checkpointWorkspace } from "@t3tools/provider-testing/replayWorkspace";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Result from "effect/Result";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { makeRun, makeTurnItem } from "../../testkit/PersistenceFixtures.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import { OrchestrationEffectWorkerV2 } from "./EffectWorker.ts";
import { EventSinkV2 } from "./EventSink.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import { ThreadManagementService } from "./ThreadManagementService.ts";

import {
  checkPersistentReport,
  nextPersistentStep,
  persistentDeadline,
  persistentDeadlineReached,
  persistentInstructions,
  persistentStepAfterTurn,
} from "./persistentMode.ts";

const now = DateTime.makeUnsafe("2026-01-01T12:00:00Z");
const first = {
  status: "working",
  turns: 1,
  runId: RunId.make("first"),
  requestId: MessageId.make("message"),
  deadlineAt: persistentDeadline(now),
} as const;

it("accepts a terminal status line without MCP and sends gaps found in verification back to work", () => {
  const review = nextPersistentStep(first, undefined, "Verified: initial tests pass", now);
  expect(review.status).toBe("verifying");
  const next = nextPersistentStep(review, undefined, "One regression.\nUp next: fix retry", now);
  expect(next).toMatchObject({
    status: "working",
    turns: 3,
    progress: "One regression.",
    next: "fix retry",
  });
  expect(nextPersistentStep(next, undefined, "Blocked: need credentials", now)).toMatchObject({
    status: "blocked",
    progress: "need credentials",
  });
  const waiting = nextPersistentStep(
    next,
    undefined,
    "Fix pushed.\nRecheck in 120s: check CI",
    now,
  );
  expect(waiting).toMatchObject({
    status: "waiting",
    next: "check CI",
    wakeAt: "2026-01-01T12:02:00.000Z",
  });
  expect(nextPersistentStep(review, undefined, "Verified: build passed", now).status).toBe(
    "complete",
  );
});

it("ignores quoted, incomplete, and out-of-range reports and pauses after an unanswered check", () => {
  for (const text of [
    "> Verified: yes",
    "Verified: yes\nStill investigating.",
    "Recheck in 0s: retry",
    "Recheck in 86401s: retry",
    "",
  ]) {
    const check = nextPersistentStep(first, undefined, text, now);
    expect(check.status).toBe("verifying");
    expect(nextPersistentStep(check, undefined, text, now)).toMatchObject({
      status: "paused",
      pauseReason: "unconfirmed",
    });
  }
  for (const json of [
    "{}",
    '{"status":"continue","progress":"moving"}',
    '{"status":"wait","seconds":1,"progress":"pending","next":"refresh"}',
    '{"status":"done","progress":"   "}',
  ]) {
    expect(Result.isFailure(checkPersistentReport(json))).toBe(true);
  }
});

it("lets plain text agents deliver a result before monitoring ends", () => {
  const instructions = persistentInstructions(first, false);
  expect(instructions).not.toContain("t3_submit_output");
  expect(instructions).toContain("Result ready. Recheck");
  const wait = nextPersistentStep(
    first,
    undefined,
    "Patch attached.\nResult ready. Recheck in 30s: Build status",
    now,
  );
  expect(wait).toMatchObject({
    status: "waiting",
    resultReady: true,
    progress: "Patch attached.",
    next: "Build status",
  });
});

it("halts repeated work and lets a productive request go past 32 turns within a single day", () => {
  const report = { status: "continue", progress: "No change", next: "Retry" };
  const second = nextPersistentStep(first, report, "Verified: misleading text", now);
  expect(nextPersistentStep(second, report, "", now)).toMatchObject({
    status: "paused",
    pauseReason: "stalled",
  });
  const later = nextPersistentStep(
    { ...first, turns: 65 },
    report,
    "",
    DateTime.add(now, { hours: 23 }),
  );
  expect(later).toMatchObject({
    turns: 66,
    status: "working",
    deadlineAt: "2026-01-02T12:00:00.000Z",
  });
  const verified = nextPersistentStep(
    { ...later, status: "verifying" },
    { status: "done", progress: "Passed" },
    "",
    DateTime.add(now, { hours: 23 }),
  );
  expect(verified).toMatchObject({ status: "complete", turns: 66 });
  expect(verified.wakeAt).toBeUndefined();
});

it("counts waits and downtime against the same deadline and never checks past it", () => {
  const lastMinute = DateTime.subtract(DateTime.makeUnsafe(first.deadlineAt), { seconds: 60 });
  const expiry = DateTime.add(now, { hours: 24 });
  expect(persistentDeadlineReached(first, lastMinute)).toBe(false);
  expect(persistentDeadlineReached(first, expiry)).toBe(true);
  const report = { status: "wait", progress: "Queued", next: "Check the job", seconds: 120 };
  const waiting = nextPersistentStep(first, report, "", lastMinute);
  expect(waiting.status).toBe("waiting");
  expect(waiting.wakeAt).toBeUndefined();
  for (const status of ["wait", "continue", "done"]) {
    expect(nextPersistentStep(first, { ...report, status, seconds: 60 }, "", expiry)).toMatchObject(
      { status: "paused", pauseReason: "limit" },
    );
  }
});

it("rechecks an answer when newer guidance arrives during verification", () => {
  const threadId = ThreadId.make("thread:steer");
  const run = makeRun(threadId, first.runId, now, {
    output: {
      value: { status: "done", progress: "All tests passed" },
      submittedAt: DateTime.formatIso(now),
    },
  });
  const steer = makeTurnItem(
    threadId,
    TurnItemId.make("steer"),
    DateTime.add(now, { seconds: 1 }),
    {
      type: "user_message",
      runId: run.id,
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make("steered"),
      inputIntent: "steer",
      text: "Include the release build",
      attachments: [],
    },
  );
  const next = persistentStepAfterTurn(
    { ...first, status: "verifying" },
    run,
    undefined,
    [steer],
    DateTime.add(now, { seconds: 2 }),
  );
  expect(next).toMatchObject({
    status: "verifying",
    turns: 2,
    guidanceId: steer.messageId,
    deadlineAt: first.deadlineAt,
  });
});

it.effect.each([
  "verified",
  "running",
  "no-interrupt",
  "opening",
  "overdue",
  "off",
  "stop",
  "guidance",
] as const)("applies the request deadline across provider runs and durable checks (%s)", (end) =>
  Effect.gen(function* () {
    const name = "persistent-mode";
    const threadId = ThreadId.make(`thread:${name}`);
    const cwd = yield* checkpointWorkspace(name);
    const driver = ProviderDriverKind.make("codex");
    const instanceId = ProviderInstanceId.make("codex");
    const modelSelection = { instanceId, model: "test-model" };
    const turns: McpToolkitSupport.ScriptedStartedTurn[] = [];
    const interrupts: string[] = [];
    const adapter = McpToolkitSupport.makeScriptedProviderAdapter({
      ...modelSelection,
      driver,
      cwd,
      turns,
      capabilities:
        end === "no-interrupt"
          ? {
              ...CodexProviderCapabilities,
              turns: { ...CodexProviderCapabilities.turns, supportsInterrupt: false },
            }
          : CodexProviderCapabilities,
      onInterrupt: (input) =>
        Effect.gen(function* () {
          interrupts.push(input.providerTurnId);
          const { events, turn } = turns.at(-1)!;
          yield* Queue.offer(events, {
            type: "turn.terminal",
            driver,
            providerThreadId: turn.providerThread.id,
            providerTurnId: input.providerTurnId,
            runOrdinal: turn.runOrdinal,
            status: "interrupted",
            failure: null,
            threadDisposition: "reusable",
          });
        }),
    });
    const layer = McpToolkitSupport.makeMcpTestBaseLayer({
      name,
      adapterRegistry: ProviderAdapterRegistry.layerSingle(
        end === "opening"
          ? {
              ...adapter,
              openSession: (input) =>
                adapter.openSession(input).pipe(Effect.tap(() => TestClock.adjust("1 second"))),
            }
          : adapter,
      ),
    });
    yield* TestClock.setTime(DateTime.toEpochMillis(now));
    yield* Effect.gen(function* () {
      const orchestrator = yield* OrchestratorV2;
      const worker = yield* OrchestrationEffectWorkerV2;
      const threads = yield* ThreadManagementService;
      const sink = yield* EventSinkV2;
      const mode = orchestrator
        .getThreadShell(threadId)
        .pipe(Effect.map((shell) => shell?.persistentMode));
      const finish = Effect.fn("finish")(function* (report: unknown) {
        const { turn, events } = turns.at(-1)!;
        yield* threads.submitRunOutput({
          commandId: CommandId.make(`report:${turn.runId}`),
          threadId,
          json: JSON.stringify(report),
        });
        const from = yield* sink.latestSequence();
        yield* Queue.offer(events, {
          type: "turn.terminal",
          driver,
          providerThreadId: turn.providerThread.id,
          providerTurnId: ProviderTurnId.make(`provider-turn:${turn.attemptId}`),
          runOrdinal: turn.runOrdinal,
          status: "completed",
          failure: null,
          threadDisposition: "reusable",
        });
        yield* orchestrator.streamDomainEventsFrom(from).pipe(
          Stream.filter(
            (event) =>
              event.type === "run.updated" &&
              event.payload.id === turn.runId &&
              event.payload.status === "completed",
          ),
          Stream.runHead,
        );
        yield* worker.drain();
      });
      yield* orchestrator.dispatch({
        type: "thread.create",
        commandId: CommandId.make("create"),
        threadId,
        projectId: ProjectId.make(`project:${name}`),
        title: "Check the build",
        modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: cwd,
        createdBy: end === "off" ? "agent" : "user",
        creationSource: end === "off" ? "mcp" : "web",
        persistentMode: true,
        initialMessage: {
          messageId: first.requestId,
          ...(end === "verified" ? { accountPinned: true as const } : {}),
          text: "Fix the build and watch it pass",
          attachments: [],
        },
      });
      if (end === "opening") yield* TestClock.adjust("86399 seconds");
      yield* worker.drain();
      if (end === "opening") {
        expect(turns).toHaveLength(0);
        expect(yield* mode).toMatchObject({ status: "paused", pauseReason: "limit" });
        return;
      }
      expect(turns).toHaveLength(1);
      expect(turns[0]!.turn.message.text).toContain(first.deadlineAt);
      expect((yield* orchestrator.getThreadProjection(threadId)).messages[0]?.text).toBe(
        "Fix the build and watch it pass",
      );
      yield* finish({
        status: "wait",
        progress: "Fix ready",
        next: "Check CI",
        seconds: 60,
        resultReady: true,
      });
      expect(yield* mode).toMatchObject({
        status: "waiting",
        resultReady: true,
        deadlineAt: first.deadlineAt,
      });
      if (end === "stop" || end === "guidance") {
        yield* TestClock.adjust("30 seconds");
        if (end === "stop") {
          yield* orchestrator.dispatch({
            type: "thread.stop",
            threadId,
            commandId: CommandId.make("stop"),
          });
          expect((yield* mode)?.status).toBe("paused");
          yield* orchestrator.dispatch({
            type: "thread.metadata.update",
            threadId,
            commandId: CommandId.make("resume"),
            persistentMode: "resume",
          });
        } else {
          yield* orchestrator.dispatch({
            type: "message.dispatch",
            threadId,
            commandId: CommandId.make("guide"),
            messageId: MessageId.make("guide"),
            text: "Include Windows",
            attachments: [],
            createdBy: "user",
            creationSource: "mobile",
            dispatchMode: { type: "start_immediately" },
          });
        }
        yield* worker.drain();
        expect(yield* mode).toMatchObject({
          status: "working",
          turns: 2,
          deadlineAt: first.deadlineAt,
        });
        yield* TestClock.adjust("30 seconds");
        yield* worker.drain();
        expect(turns).toHaveLength(2);
        yield* finish({ status: "done", progress: "CI green" });
        expect(turns[2]?.turn.message.text).toContain("Fix the build and watch it pass");
        if (end === "guidance") expect(turns[2]?.turn.message.text).toContain("Include Windows");
        yield* finish({ status: "done", progress: "All required checks passed" });
        expect((yield* mode)?.status).toBe("complete");
        return;
      }
      if (end === "off") {
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          threadId,
          commandId: CommandId.make("off"),
          persistentMode: "disable",
        });
      }
      if (end === "overdue" || end === "off") {
        yield* TestClock.adjust("25 hours");
        yield* worker.drain();
        expect(turns).toHaveLength(1);
        if (end === "off") {
          expect(yield* mode).toBeNull();
          return;
        }
        expect(yield* mode).toMatchObject({ status: "paused", pauseReason: "limit" });
        yield* orchestrator.dispatch({
          type: "thread.metadata.update",
          threadId,
          commandId: CommandId.make("resume"),
          persistentMode: "resume",
        });
        yield* worker.drain();
        expect(turns).toHaveLength(2);
        expect((yield* mode)?.deadlineAt).toBe(persistentDeadline(yield* DateTime.now));
        return;
      }
      yield* TestClock.adjust("1 minute");
      yield* worker.drain();
      expect(turns).toHaveLength(2);
      expect(turns[1]!.turn.message.text).toContain("Check CI");
      expect(turns[1]!.turn.message.createdBy).toBe("agent");
      expect(turns[1]!.turn.runtimePolicy.runtimeMode).toBe("approval-required");
      expect((yield* mode)?.deadlineAt).toBe(first.deadlineAt);
      if (end === "verified") {
        yield* finish({ status: "done", progress: "Green" });
        expect((yield* mode)?.status).toBe("verifying");
        yield* finish({ status: "done", progress: "All checks passed" });
        expect((yield* mode)?.status).toBe("complete");
      }
      yield* TestClock.adjust("1439 minutes");
      yield* worker.drain();
      if (end === "verified" || end === "running") {
        const projection = yield* orchestrator.getThreadProjection(threadId);
        expect(projection.runs.map((run) => run.accountPinned)).toEqual(
          end === "verified" ? [true, true, true] : [undefined, undefined],
        );
      }
      if (end === "verified") {
        expect(turns).toHaveLength(3);
        expect(interrupts).toEqual([]);
        expect((yield* mode)?.status).toBe("complete");
      } else {
        expect(interrupts).toEqual(
          end === "running" ? [`provider-turn:${turns[1]!.turn.attemptId}`] : [],
        );
        expect(yield* mode).toMatchObject({ status: "paused", pauseReason: "limit" });
        if (end === "no-interrupt") {
          const projection = yield* orchestrator.getThreadProjection(threadId);
          expect(
            projection.turnItems.some(
              (item) =>
                item.type === "run_interrupt_request" && item.runId === turns[1]!.turn.runId,
            ),
          ).toBe(true);
        }
      }
    }).pipe(Effect.provide(layer));
  }),
);
