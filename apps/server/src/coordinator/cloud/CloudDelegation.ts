// oxlint-disable-next-line effecttsgo/node-builtin-import -- a run's id is a SHA-256 of the caller's request key.
import * as NodeCrypto from "node:crypto";
import {
  CommandId,
  EnvironmentId,
  type NodeId,
  type ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { CoordinatorGuildBinding } from "@t3tools/contracts/coordinator";
import type { OrchestrationV2Subagent } from "@t3tools/contracts/orchestrationV2";
import {
  type OrchestratorMcpCapabilitiesResult,
  type OrchestratorMcpCloud,
  type OrchestratorMcpDelegateTaskInput,
  OrchestratorMcpFailure,
  type OrchestratorMcpTaskCancelResult,
} from "@t3tools/contracts/orchestratorMcp";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import { duringShift } from "../../hot/Duty.ts";
import type * as McpInvocationContext from "../../mcp/McpInvocationContext.ts";
import { taskPrompt } from "../../mcp/delegatedTaskModes.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import { forkParked } from "../../serverActivation.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as Supervisor from "../Supervisor.ts";
import * as CloudRuns from "./CloudRuns.ts";
import { cloudBlocker, isCloudTask } from "./dispatch.ts";

const POLL_INTERVAL = "1 minute";
const FOLLOW_MAX_FAILURES = 3;
const LABELS = { codex: "Codex cloud", claude: "Claude Code cloud" } as const;
const WHERE = "Settings → Coordinator";

type ThreadScope = McpInvocationContext.McpThreadInvocationScope;
type CloudTargets = NonNullable<OrchestratorMcpCapabilitiesResult["cloudTargets"]>;

const decodeBindings = Schema.decodeUnknownEffect(
  Schema.Struct({
    configuration: Schema.Struct({
      guildBindings: Schema.optional(Schema.Array(CoordinatorGuildBinding)),
    }),
  }),
);

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

/**
 * `delegate_task` to Codex cloud or Claude Code cloud, when the owner turned
 * `delegateToCloud` on. The run is the Coordinator's kind of cloud run, from the
 * project's cloud binding; the parent records it like a task in a linked
 * environment, and a follower completes it once the run is collected.
 */
export class CloudDelegation extends Context.Service<
  CloudDelegation,
  {
    /** The clouds a thread of this project can delegate to now; none while the setting is off. */
    readonly targets: (projectId: ProjectId) => Effect.Effect<CloudTargets>;
    readonly delegate: (
      scope: ThreadScope,
      input: OrchestratorMcpDelegateTaskInput,
      cloud: OrchestratorMcpCloud,
    ) => Effect.Effect<{ readonly taskId: NodeId }, OrchestratorMcpFailure>;
    /** Ends the task here. Neither cloud can be stopped, so its run may go on. */
    readonly cancel: (
      task: OrchestrationV2Subagent,
      reason: string | undefined,
    ) => Effect.Effect<OrchestratorMcpTaskCancelResult, OrchestratorMcpFailure>;
    /** Follows every open cloud task until its run ends, including after a restart. */
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/coordinator/cloud/CloudDelegation") {}

const make = Effect.gen(function* () {
  const cloudRuns = yield* CloudRuns.CloudRuns;
  const supervisor = yield* Supervisor.Supervisor;
  const settings = yield* ServerSettings.ServerSettingsService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectService.ProjectService;
  const random = yield* SecureRandom.SecureRandom;
  const followers = yield* Scope.Scope;

  const enabled = settings.getSettings.pipe(
    Effect.map((value) => value.delegateToCloud),
    Effect.orElseSucceed(() => false),
  );

  /** This project's cloud bindings; none while the Coordinator's store is off or unreadable. */
  const bindings = (projectId: ProjectId) =>
    supervisor.request("snapshot", { limit: 1 }).pipe(
      Effect.flatMap(decodeBindings),
      Effect.map(({ configuration }) =>
        (configuration.guildBindings ?? []).flatMap((binding) =>
          binding.cloud?.projectId === projectId
            ? [{ ...binding.cloud, providerInstanceId: binding.providerInstanceId }]
            : [],
        ),
      ),
      Effect.orElseSucceed(() => []),
    );

  const readTask = (parentThreadId: ThreadId, taskId: NodeId) =>
    threads
      .getThreadRecords(parentThreadId, ["subagents"], { subagentIds: [taskId] })
      .pipe(Effect.map(({ subagents }) => subagents[0]));

  /** Completes the task here; one that already has its result keeps it. */
  const complete = Effect.fn("CloudDelegation.complete")(function* (
    task: OrchestrationV2Subagent,
    status: "completed" | "failed" | "cancelled" | "interrupted",
    result: string,
    // Nothing is left to stop either way: the run ended, or no cloud run can be stopped.
    stoppedThere: "ran-out" | "stopped" = "ran-out",
  ) {
    yield* threads
      .dispatch({
        type: "delegated_task.remote.complete",
        commandId: CommandId.make(
          `command:cloud-task-complete:${task.id}:${yield* random.uuidV4()}`,
        ),
        parentThreadId: task.threadId,
        taskId: task.id,
        status,
        result,
        stoppedThere,
        ...(task.remoteChild?.stopCount === undefined
          ? {}
          : { stopCount: task.remoteChild.stopCount }),
      })
      .pipe(
        Effect.catch((error) =>
          readTask(task.threadId, task.id).pipe(
            Effect.flatMap((current) =>
              current?.result != null ? Effect.void : Effect.fail(error),
            ),
          ),
        ),
      );
  });

  /** One look at the task's run; true once the task here is done. */
  const followOnce = Effect.fn("CloudDelegation.followOnce")(function* (
    parentThreadId: ThreadId,
    taskId: NodeId,
  ) {
    const task = yield* readTask(parentThreadId, taskId);
    if (task?.remoteChild === undefined || !isCloudTask(task)) return true;
    const assignmentId = task.remoteChild.threadId;
    if (task.result !== null) {
      // Cancelled or stopped here: its run is listed for the owner as still running.
      yield* cloudRuns.release(assignmentId).pipe(Effect.ignore);
      if (task.remoteChild.stoppedThere !== true)
        yield* complete(
          task,
          task.status === "completed" || task.status === "failed" || task.status === "interrupted"
            ? task.status
            : "cancelled",
          task.result,
          "stopped",
        );
      return true;
    }
    const outcome = yield* cloudRuns.poll(assignmentId).pipe(
      // No run was recorded for it; anything else (the store off, a dropped call) is retried.
      Effect.catchIf(
        (error) => error.reason === "invalid",
        () => Effect.succeed({ status: "failed" as const, reason: "No cloud run is recorded." }),
      ),
      Effect.orElseSucceed(() => ({ status: "running" as const })),
    );
    if (outcome.status === "running") return false;
    if (outcome.status === "failed") {
      yield* complete(task, "failed", outcome.reason);
      return true;
    }
    const run = yield* cloudRuns.get(assignmentId).pipe(Effect.orElseSucceed(() => null));
    yield* complete(
      task,
      "completed",
      `${task.remoteChild.label} run ${run?.handle ?? assignmentId} finished. Its work is commit ${outcome.head} on origin branch ${run?.branch ?? "(unknown)"}, started from ${run?.base ?? "(unknown)"}. Nothing was merged.`,
    );
    return true;
  });

  const following = new Set<NodeId>();
  /** `followOnce` each minute until the task is done; three failed looks in a row end it until a restart. */
  const follow = (parentThreadId: ThreadId, taskId: NodeId) =>
    Effect.suspend(() => {
      if (following.has(taskId)) return Effect.void;
      following.add(taskId);
      let failures = 0;
      return followOnce(parentThreadId, taskId).pipe(
        Effect.tap(() =>
          Effect.sync(() => {
            failures = 0;
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("A cloud task's follower failed a look", cause).pipe(
            Effect.as(++failures >= FOLLOW_MAX_FAILURES),
          ),
        ),
        Effect.tap((done) => (done ? Effect.void : Effect.sleep(POLL_INTERVAL))),
        Effect.repeat({ while: (done) => !done }),
        Effect.ensuring(Effect.sync(() => following.delete(taskId))),
        Effect.asVoid,
      );
    });

  return CloudDelegation.of({
    targets: Effect.fn("CloudDelegation.targets")(function* (projectId) {
      if (!(yield* enabled)) return [];
      return (yield* bindings(projectId)).flatMap((binding): CloudTargets => {
        const cloud =
          binding.destination === "cloud:codex"
            ? "codex"
            : binding.destination === "cloud:claude"
              ? "claude"
              : undefined;
        return cloud === undefined
          ? []
          : [
              {
                cloud,
                branch: binding.branch,
                ...(cloud === "claude" ? { model: binding.guildModel } : {}),
              },
            ];
      });
    }),
    delegate: Effect.fn("CloudDelegation.delegate")(function* (scope, input, cloud) {
      const destination = `cloud:${cloud}`;
      const label = LABELS[cloud];
      const parent = yield* threads
        .getThreadRecords(scope.thread.threadId, ["runs"])
        .pipe(Effect.mapError(() => refused("The calling thread was not found.")));
      const parentRun = parent.runs
        .filter(ThreadManagement.isActiveRun)
        .toSorted((left, right) => right.ordinal - left.ordinal)[0];
      if (
        parentRun === undefined ||
        parentRun.rootNodeId === null ||
        parentRun.providerInstanceId !== scope.thread.providerInstanceId
      )
        return yield* new OrchestratorMcpFailure({
          code: "parent_not_active",
          message: "Delegated tasks require an active run owned by this MCP provider session.",
        });
      // A cloud run edits and commits freely; it cannot keep a plan-only or approval limit.
      const runtimeMode =
        input.runtimeMode === undefined || input.runtimeMode === "inherit"
          ? parent.thread.runtimeMode
          : input.runtimeMode;
      const interactionMode =
        input.interactionMode === undefined || input.interactionMode === "inherit"
          ? parent.thread.interactionMode
          : input.interactionMode;
      if (
        parent.thread.runtimeMode !== "full-access" ||
        runtimeMode !== "full-access" ||
        parent.thread.interactionMode === "plan" ||
        interactionMode === "plan"
      )
        return yield* refused(
          `${label} cannot keep this thread's limits (${runtimeMode}, ${interactionMode} mode). Run the task here.`,
        );
      const allowed = yield* enabled;
      const binding = allowed
        ? (yield* bindings(parent.thread.projectId)).find(
            (item) => item.destination === destination,
          )
        : undefined;
      const project = yield* projects.getById(parent.thread.projectId).pipe(
        Effect.map(Option.getOrUndefined),
        Effect.orElseSucceed(() => undefined),
      );
      const selected = [
        ...(input.target?.options ?? []),
        ...(parent.thread.modelSelection.options ?? []),
      ].find((option) => option.id === "effort" || option.id === "reasoningEffort")?.value;
      const effort = typeof selected === "string" ? selected : null;
      const model =
        cloud === "claude" ? (input.target?.model ?? binding?.guildModel ?? null) : null;
      const blocker = cloudBlocker({
        destination,
        allowed,
        bound: binding !== undefined && project !== undefined && cloudRuns.supports(destination),
        routeModel: "provider-selected",
        model,
        effort,
      });
      if (blocker !== undefined || binding === undefined || project === undefined)
        return yield* refused(
          !allowed
            ? `"Delegate to provider clouds" is off in Settings, so no cloud is offered. Run the task here.`
            : binding === undefined
              ? `This project has no ${label} binding. Turn the Coordinator on and add one in ${WHERE}, or run the task here.`
              : `${label}: ${blocker} Run the task here instead.`,
        );
      const key = input.clientRequestId ?? (yield* random.uuidV4());
      const assignmentId = `delegate-${NodeCrypto.createHash("sha256")
        .update(`${scope.thread.threadId}\n${scope.requestNamespace}\n${key}`)
        .digest("hex")
        .slice(0, 24)}`;
      // A retry with the same key finds the run it already sent.
      const sent = yield* cloudRuns.get(assignmentId).pipe(Effect.orElseSucceed(() => null));
      const run =
        sent ??
        (yield* cloudRuns
          .submit({
            assignmentId,
            destination,
            repository: project.workspaceRoot,
            base: binding.head,
            sourceBranch: binding.branch,
            environment: binding.environment,
            brief: taskPrompt(input),
            model,
            effort,
            login: null,
          })
          .pipe(
            Effect.mapError((error) =>
              refused(
                `${label} did not take the task: ${error.message} If a run started anyway, it is listed in ${WHERE} under cloud runs to check.`,
              ),
            ),
          ));
      const recorded = yield* threads
        .dispatch({
          type: "delegated_task.remote.request",
          commandId: CommandId.make(`command:cloud-delegate:${encodeURIComponent(assignmentId)}`),
          parentThreadId: scope.thread.threadId,
          parentRunId: parentRun.id,
          parentNodeId: parentRun.rootNodeId,
          task: taskPrompt(input),
          ...(input.title === undefined ? {} : { title: input.title }),
          driver: ProviderDriverKind.make("remote"),
          modelSelection: {
            instanceId: ProviderInstanceId.make(binding.providerInstanceId),
            model: model ?? "provider-selected",
          },
          // No thread exists for a cloud run: the id names its run record.
          remoteChild: {
            environmentId: EnvironmentId.make(destination),
            threadId: ThreadId.make(assignmentId),
            label,
            title: run.handle,
          },
          completionWake: input.mode === "wait" ? "settled_only" : "always",
        })
        .pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Cloud delegation could not record its task", { cause }),
          ),
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: `The ${label} run ${run.handle} was sent, but its task was not recorded; retry with the same clientRequestId to record it.`,
              }),
          ),
        );
      const taskEvent = recorded.storedEvents.find(
        (stored) => stored.event.type === "subagent.updated",
      );
      const taskId =
        taskEvent?.event.type === "subagent.updated"
          ? taskEvent.event.payload.id
          : yield* threads.getThreadRecords(scope.thread.threadId, ["subagents"]).pipe(
              Effect.map(
                ({ subagents }) =>
                  subagents.find((task) => task.remoteChild?.threadId === assignmentId)?.id,
              ),
              Effect.orElseSucceed(() => undefined),
            );
      if (taskId === undefined)
        return yield* new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "The delegated task was not recorded.",
        });
      yield* follow(scope.thread.threadId, taskId).pipe(duringShift, Effect.forkIn(followers));
      return { taskId };
    }),
    cancel: Effect.fn("CloudDelegation.cancel")(function* (task, reason) {
      if (task.result === null) {
        const running = yield* cloudRuns
          .release(task.remoteChild?.threadId ?? task.id)
          .pipe(Effect.orElseSucceed(() => []));
        yield* complete(
          task,
          "cancelled",
          `${reason === undefined ? "Cancelled." : `Cancelled: ${reason}`}${running.length === 0 ? "" : ` Its cloud run cannot be stopped and may still push its branch: ${running.join("; ")}.`}`,
        ).pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Cloud delegation could not record a cancellation", { cause }),
          ),
          Effect.mapError(
            () =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: "Unable to record the cancellation.",
              }),
          ),
        );
        return { taskId: task.id, status: "cancel_requested" };
      }
      return {
        taskId: task.id,
        status:
          task.status === "completed" || task.status === "failed" || task.status === "interrupted"
            ? task.status
            : "cancelled",
      };
    }),
    start: Effect.fn("CloudDelegation.start")(function* () {
      yield* forkParked(
        projections.getOpenRemoteDelegatedTasks.pipe(
          Effect.flatMap(
            Effect.forEach(
              ({ parentThreadId, taskId }) =>
                follow(parentThreadId, taskId).pipe(duringShift, Effect.forkIn(followers)),
              { discard: true },
            ),
          ),
          Effect.ignoreCause({ log: true }),
          // Not done before the shift is, so each shift follows them again.
          Effect.andThen(Effect.never),
        ),
      );
    }),
  });
});

export const layer = Layer.effect(CloudDelegation, make);
