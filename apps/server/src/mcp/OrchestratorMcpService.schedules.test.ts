import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  CommandId,
  EventId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as Schedules from "../scheduledTasks/ScheduledTaskService.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as Mcp from "./OrchestratorMcpService.ts";
import * as DateTime from "effect/DateTime";
import { makeRun, makeThread } from "../../testkit/PersistenceFixtures.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectService from "../project/ProjectService.ts";

const environment = descriptorOf("schedule-test", "Schedule test");

const layerCore = McpToolkitSupport.makeMcpTestBaseLayer({
  prefix: "t3-mcp-schedules-test-",
  name: "mcp-schedules-test",
  environmentDescriptor: environment,
});

const client: McpInvocationScope = {
  environmentId: EnvironmentId.make("schedule-test"),
  requestNamespace: "client",
  thread: undefined,
  client: { sessionId: "client", label: "Test", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const fixture = Effect.gen(function* () {
  const schedules = yield* Schedules.ScheduledTaskService;
  const { task } = yield* schedules.upsert({
    title: "Scheduled review",
    prompt: "Review",
    projectId: ProjectId.make("project"),
    schedule: { type: "interval", everyMs: 60_000 },
    enabled: true,
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
    runtimeMode: "full-access",
    interactionMode: "default",
  });
  return { schedules, id: task.id };
});

it.effect("an MCP edit cannot recreate a concurrently deleted schedule", () =>
  Effect.gen(function* () {
    const { schedules, id } = yield* fixture;
    const editing = Schedules.ScheduledTaskService.of({
      ...schedules,
      list: () => schedules.list().pipe(Effect.tap(() => schedules.delete({ id }))),
    });
    const result = yield* Mcp.OrchestratorMcpService.pipe(
      Effect.flatMap((mcp) =>
        mcp.updateScheduledTask(client, { scheduledTaskId: id, enabled: false }),
      ),
      Effect.provide(Mcp.layer),
      Effect.provideService(Schedules.ScheduledTaskService, editing),
      Effect.result,
    );
    expect((yield* schedules.list()).tasks).toEqual([]);
    expect(result._tag).toBe("Failure");
  }).pipe(Effect.provide(layerCore)),
);

it.effect("an agent schedules a message to one thread on another thread's event", () =>
  Effect.gen(function* () {
    const { schedules } = yield* fixture;
    const projects = yield* ProjectService.ProjectService;
    const { id: projectId } = yield* projects.create({
      commandId: CommandId.make("create-project"),
      projectId: ProjectId.make("project"),
      title: "Threads",
      workspaceRoot: process.cwd(),
    });
    const now = yield* DateTime.now;
    const [watched, target] = [ThreadId.make("thread:watched"), ThreadId.make("thread:target")];
    yield* (yield* EventSink.EventSinkV2).write({
      events: [watched, target].map((threadId) => ({
        id: EventId.make(`seed:${threadId}`),
        type: "thread.created" as const,
        threadId,
        occurredAt: now,
        payload: makeThread(threadId, now, { projectId }),
      })),
    });
    const mcp = yield* Mcp.OrchestratorMcpService.pipe(Effect.provide(Mcp.layer));
    const input = {
      title: "Review",
      prompt: "Review what the other thread built.",
      projectId,
    };
    const schedule = { type: "thread_event", threadId: watched, event: "settled" } as const;
    yield* mcp.scheduleTask(client, { ...input, threadId: target, schedule });
    expect((yield* schedules.list()).tasks).toContainEqual(
      expect.objectContaining({ threadId: target, threadMode: "continue", schedule }),
    );
    const missing = { ...schedule, threadId: ThreadId.make("thread:missing") };
    const refused = yield* Effect.result(
      mcp.scheduleTask(client, { ...input, threadId: target, schedule: missing }),
    );
    expect(refused._tag).toBe("Failure");
  }).pipe(Effect.provide(layerCore)),
);

it.effect("an agent cannot schedule a message it could not send itself", () =>
  Effect.gen(function* () {
    const schedules = yield* Schedules.ScheduledTaskService;
    const projects = yield* ProjectService.ProjectService;
    const eventSink = yield* EventSink.EventSinkV2;
    const { id: projectId } = yield* projects.create({
      commandId: CommandId.make("create-project"),
      projectId: ProjectId.make("project"),
      title: "Threads",
      workspaceRoot: process.cwd(),
    });
    const now = yield* DateTime.now;
    const caller = makeThread(ThreadId.make("thread:caller"), now, {
      projectId,
      runtimeMode: "approval-required",
    });
    const target = makeThread(ThreadId.make("thread:target"), now, { projectId });
    yield* eventSink.write({
      events: [caller, target].map((thread) => ({
        id: EventId.make(`seed:${thread.id}`),
        type: "thread.created" as const,
        threadId: thread.id,
        occurredAt: now,
        payload: thread,
      })),
    });
    const run = makeRun(caller.id, RunId.make("run:caller"), now, { status: "running" });
    const mcp = yield* Mcp.OrchestratorMcpService.pipe(Effect.provide(Mcp.layer));
    const scope: McpInvocationScope = {
      environmentId: client.environmentId,
      requestNamespace: "session",
      thread: {
        threadId: caller.id,
        providerSessionId: "session",
        providerInstanceId: run.providerInstanceId,
      },
      client: undefined,
      capabilities: client.capabilities,
      issuedAt: 1,
    };
    const refusal = mcp
      .scheduleTask(scope, {
        prompt: "Review",
        threadId: target.id,
        schedule: { type: "interval", everyMs: 3_600_000 },
      })
      .pipe(Effect.flip);
    expect(yield* refusal).toMatchObject({ code: "parent_not_active" });

    yield* eventSink.write({
      events: [
        {
          id: EventId.make("run:caller"),
          type: "run.created",
          threadId: caller.id,
          occurredAt: now,
          payload: run,
        },
      ],
    });
    expect(yield* refusal).toMatchObject({ code: "runtime_mode_escalation_denied" });
    expect((yield* schedules.list()).tasks).toEqual([]);
  }).pipe(Effect.provide(layerCore)),
);

it.effect("an agent's message is not sent once its thread is raised above the agent", () =>
  Effect.gen(function* () {
    const schedules = yield* Schedules.ScheduledTaskService;
    const eventSink = yield* EventSink.EventSinkV2;
    const { id: projectId } = yield* (yield* ProjectService.ProjectService).create({
      commandId: CommandId.make("create-project"),
      projectId: ProjectId.make("project"),
      title: "Threads",
      workspaceRoot: process.cwd(),
    });
    const now = yield* DateTime.now;
    const runtimeMode = "approval-required" as const;
    const target = makeThread(ThreadId.make("thread:target"), now, { projectId, runtimeMode });
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("seed:target"),
          type: "thread.created",
          threadId: target.id,
          occurredAt: now,
          payload: target,
        },
      ],
    });
    const mcp = yield* Mcp.OrchestratorMcpService.pipe(Effect.provide(Mcp.layer));
    const supervised = { ...client, client: { ...client.client!, access: runtimeMode } };
    const { scheduledTaskId } = yield* mcp.scheduleTask(supervised, {
      prompt: "Review",
      threadId: target.id,
      schedule: { type: "interval", everyMs: 3_600_000 },
    });
    yield* mcp.updateScheduledTask(supervised, { scheduledTaskId, title: "Renamed" });
    yield* eventSink.write({
      events: [
        {
          id: EventId.make("raise:target"),
          type: "thread.runtime-mode-updated",
          threadId: target.id,
          occurredAt: now,
          payload: { ...target, runtimeMode: "full-access" },
        },
      ],
    });
    const refused = yield* schedules.runNow({ id: scheduledTaskId });
    expect(refused.threadId).toBeNull();
    expect(refused.task.lastRunError).toContain("broader permissions");
  }).pipe(Effect.provide(layerCore)),
);

it.effect("saves the agent's limit with every prompt it writes for a thread but its own", () =>
  Effect.gen(function* () {
    const { schedules, id: scheduledTaskId } = yield* fixture;
    const { id: projectId } = yield* (yield* ProjectService.ProjectService).create({
      commandId: CommandId.make("create-project"),
      projectId: ProjectId.make("project"),
      title: "Threads",
      workspaceRoot: process.cwd(),
    });
    const now = yield* DateTime.now;
    const runtimeMode = "approval-required" as const;
    const caller = makeThread(ThreadId.make("thread:caller"), now, { projectId, runtimeMode });
    const target = makeThread(ThreadId.make("thread:target"), now, { projectId, runtimeMode });
    yield* (yield* EventSink.EventSinkV2).write({
      events: [caller, target].map((thread) => ({
        id: EventId.make(`seed:${thread.id}`),
        type: "thread.created" as const,
        threadId: thread.id,
        occurredAt: now,
        payload: thread,
      })),
    });
    const limits: Array<unknown> = [];
    const mcp = yield* Mcp.OrchestratorMcpService.pipe(
      Effect.provide(Mcp.layer),
      Effect.provideService(
        Schedules.ScheduledTaskService,
        Schedules.ScheduledTaskService.of({
          ...schedules,
          upsert: (input, modeLimit) => {
            limits.push(modeLimit);
            return schedules.upsert(input, modeLimit);
          },
        }),
      ),
    );
    const limitOf = <A, E, R>(call: Effect.Effect<A, E, R>) =>
      call.pipe(Effect.map(() => limits.pop()));
    const prompt = "Review";
    const schedule = { type: "interval", everyMs: 3_600_000 } as const;
    const own: McpInvocationScope = {
      ...client,
      thread: {
        threadId: caller.id,
        providerSessionId: "session",
        providerInstanceId: caller.modelSelection.instanceId,
      },
      client: undefined,
    };
    expect(yield* limitOf(mcp.scheduleTask(own, { prompt, schedule }))).toBeNull();
    // The thread its first run starts can be raised too.
    const unbound = { bindToCurrentThread: false, freshSession: true };
    expect(yield* limitOf(mcp.scheduleTask(own, { prompt, schedule, ...unbound }))).toEqual({
      runtimeMode,
      interactionMode: "default",
    });
    const update = { scheduledTaskId };
    const full = { runtimeMode: "full-access", interactionMode: "default" };
    expect(yield* limitOf(mcp.updateScheduledTask(client, { ...update, prompt }))).toEqual(full);
    expect(
      yield* limitOf(mcp.updateScheduledTask(client, { ...update, threadId: target.id })),
    ).toEqual(full);
    expect(yield* limitOf(mcp.updateScheduledTask(client, { ...update, title: "New" }))).toBe(
      "keep",
    );
  }).pipe(Effect.provide(layerCore)),
);
