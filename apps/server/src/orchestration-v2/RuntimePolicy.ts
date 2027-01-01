import { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { managedRuntimeModeCeilingMessage } from "@t3tools/contracts/managedPolicy";
import { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  isBillingAccountId,
  resolveProjectProviderInstanceEnabled,
  type ServerSettings as Settings,
} from "@t3tools/contracts/settings";
import { isRuntimeModeAbove, RuntimeMode } from "@t3tools/contracts/providerPolicy";
import {
  accountBalancingEnabled,
  balanceAccount,
  cloudRunHoldsAccount,
} from "@t3tools/shared/usageLimits";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as LinkedFiles from "../linkedFiles.ts";
import * as ServerSettings from "../serverSettings.ts";
import { matchOrigin, repositoryFolder } from "../mcp/cloudOffload.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ThreadIsolation from "../provider/threadIsolation.ts";
import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";

export class RuntimePolicyResolveError extends Schema.TaggedError<RuntimePolicyResolveError>()(
  "RuntimePolicyResolveError",
  {
    projectId: ProjectId,
    providerInstanceId: ProviderInstanceId,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to resolve runtime policy for provider instance ${this.providerInstanceId} in project ${this.projectId}.`;
  }
}

/**
 * A turn would start in a mode above the policy's ceiling. The orchestrator refuses those when
 * they are dispatched; this catches the ones it never saw, such as a run resumed after a restart
 * on a thread whose mode predates the policy.
 */
export class RuntimePolicyAboveCeilingError extends Schema.TaggedError<RuntimePolicyAboveCeilingError>()(
  "RuntimePolicyAboveCeilingError",
  {
    threadId: ThreadId,
    runtimeMode: RuntimeMode,
    maxRuntimeMode: RuntimeMode,
    organization: Schema.String,
  },
) {
  override get message(): string {
    return `${managedRuntimeModeCeilingMessage(this.organization, this.maxRuntimeMode)} Switch this thread's mode to continue.`;
  }
}

export const isRuntimePolicyAboveCeilingError = Schema.is(RuntimePolicyAboveCeilingError);

export const RuntimePolicyV2Error = Schema.Union([
  RuntimePolicyResolveError,
  RuntimePolicyAboveCeilingError,
]);
export type RuntimePolicyV2Error = typeof RuntimePolicyV2Error.Type;

export const RuntimePolicyV2Override = Schema.Struct({
  cwd: Schema.optional(Schema.String),
  approvalPolicy: Schema.optional(Schema.Unknown),
  sandboxPolicy: Schema.optional(Schema.Unknown),
  reasoningEffort: Schema.optional(Schema.String),
});
export type RuntimePolicyV2Override = typeof RuntimePolicyV2Override.Type;

type RuntimePolicyThread = Pick<
  OrchestrationV2AppThread,
  "id" | "projectId" | "runtimeMode" | "interactionMode" | "worktreePath"
>;

export interface RuntimePolicyV2Shape {
  readonly resolve: (input: {
    readonly thread: OrchestrationV2AppThread | RuntimePolicyThread;
    readonly modelSelection: ModelSelection;
    readonly includeWorkspace?: boolean;
    readonly accountPinned?: boolean | undefined;
  }) => Effect.Effect<ProviderAdapter.ProviderAdapterRuntimePolicy, RuntimePolicyV2Error>;
}

export class RuntimePolicyV2 extends Context.Service<RuntimePolicyV2, RuntimePolicyV2Shape>()(
  "t3/orchestration-v2/RuntimePolicy/RuntimePolicyV2",
) {}

export function providerRuntimeMode(
  runtimeMode: RuntimeMode,
  supportedRuntimeModes: ReadonlyArray<RuntimeMode> | undefined,
): RuntimeMode {
  return supportedRuntimeModes === undefined ||
    supportedRuntimeModes.length === 0 ||
    supportedRuntimeModes.includes(runtimeMode)
    ? runtimeMode
    : "approval-required";
}

const refuseAboveCeiling = (
  managedPolicy: ServerSettings.ServerSettingsService["Service"]["managedPolicy"],
  thread: RuntimePolicyThread,
) => {
  const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
  return managedPolicy !== undefined &&
    maxRuntimeMode !== undefined &&
    isRuntimeModeAbove(thread.runtimeMode, maxRuntimeMode)
    ? Effect.fail(
        new RuntimePolicyAboveCeilingError({
          threadId: thread.id,
          runtimeMode: thread.runtimeMode,
          maxRuntimeMode,
          organization: managedPolicy.organization,
        }),
      )
    : Effect.void;
};

/** Lays the policy's ceiling over another runtime policy, as `layerFromProjectStore` does. */
export const layerEnforcingCeiling: Layer.Layer<
  RuntimePolicyV2,
  never,
  RuntimePolicyV2 | ServerSettings.ServerSettingsService
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const base = yield* RuntimePolicyV2;
    const { managedPolicy } = yield* ServerSettings.ServerSettingsService;
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolveWithinCeiling")(function* (input) {
        yield* refuseAboveCeiling(managedPolicy, input.thread);
        return yield* base.resolve(input);
      }),
    });
  }),
);

/** What a thread's checkpoints cover: its whole worktree, also when it works in a package of it. */
export const checkpointFolder = (policy: ProviderAdapter.ProviderAdapterRuntimePolicy) =>
  policy.worktreeRoot ?? policy.cwd;

// A parent fixes its native child tools at turn start. The first account checks can
// replace either an uninstalled placeholder or a cached catalog from a previous login.
const canBalanceSubagents = Effect.fn("RuntimePolicyV2.canBalanceSubagents")(function* (
  registry: ProviderRegistry.ProviderRegistry["Service"],
  settings: Settings,
  thread: RuntimePolicyThread,
  selection: ModelSelection,
) {
  const parent = selection.instanceId;
  if (settings.billingPriority?.enabled || isBillingAccountId(parent)) return false;
  const current = yield* registry.getProviders;
  const from = current.find((provider) => provider.instanceId === parent);
  if (!from) return false;
  const eligible = (providers: ReadonlyArray<ServerProvider>, now: number) =>
    balanceAccount({
      selection,
      providers,
      now,
      settings,
      projectId: thread.projectId,
      subagent: { parent, load: [], runtimeMode: thread.runtimeMode },
    }) !== null;
  const ready = eligible(current, yield* Clock.currentTimeMillis);
  if ((from.installed && ready) || !registry.afterInitialChecks) return ready;
  const pool = current.filter(
    (provider) =>
      provider.driver === from.driver &&
      provider.enabled &&
      !isBillingAccountId(provider.instanceId) &&
      resolveProjectProviderInstanceEnabled(settings, thread.projectId, provider.instanceId),
  );
  if (pool.length < 2) return ready;
  const settled = yield* registry.afterInitialChecks(pool.map((provider) => provider.instanceId));
  return eligible(settled, yield* Clock.currentTimeMillis);
});

export const layerFromProjectStore: Layer.Layer<
  RuntimePolicyV2,
  never,
  | ProjectStore.ProjectStoreV2
  | ProviderInstanceRegistry.ProviderInstanceRegistry
  | ServerSettings.ServerSettingsService
  | WorkspaceFolders.WorkspaceFolders
  | FileSystem.FileSystem
  | Path.Path
  | AgentSourceControlEnvironment.AgentSourceControlEnvironment
> = Layer.effect(
  RuntimePolicyV2,
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    // An empty .git file is the placeholder a sandboxed thread's folder holds, not a repository.
    const holdsGit = (folder: string) =>
      fileSystem.stat(path.join(folder, ".git")).pipe(
        Effect.map((stat) => stat.type === "Directory" || Number(stat.size) > 0),
        Effect.orElseSucceed(() => false),
      );
    // A project in a subfolder of its repository (a monorepo package) works in that subfolder of
    // its thread's worktree, which still holds the whole repository.
    const packageFolder = Effect.fn("RuntimePolicyV2.packageFolder")(function* (
      projectFolder: string,
      worktree: string,
    ) {
      // A task folder's project path is already the package's.
      if (!(yield* holdsGit(worktree))) return undefined;
      const project = yield* fileSystem.realPath(projectFolder).pipe(Effect.option);
      if (project._tag === "None") return undefined;
      let repository = project.value;
      while (!(yield* holdsGit(repository))) {
        const parent = path.dirname(repository);
        if (parent === repository) return undefined;
        repository = parent;
      }
      if (repository === project.value) return undefined;
      const relative = path.relative(repository, project.value);
      const inside = path.join(worktree, relative);
      // Starting at the worktree's root instead would work on the wrong project unnoticed.
      const isFolder = yield* fileSystem.stat(inside).pipe(
        Effect.map((stat) => stat.type === "Directory"),
        Effect.orElseSucceed(() => false),
      );
      return isFolder ? { inside } : { missing: relative };
    });
    const projects = yield* ProjectStore.ProjectStoreV2;
    const agentEnvironment = yield* AgentSourceControlEnvironment.AgentSourceControlEnvironment;
    const threadIsolation = yield* ThreadIsolation.ThreadIsolation;
    const workspaceFolders = yield* WorkspaceFolders.WorkspaceFolders;
    const providerInstances = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
    const providers = Option.getOrUndefined(
      yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry),
    );
    // The same ceiling the orchestrator enforces, fixed for the server's life.
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const { managedPolicy } = serverSettings;
    const runner = yield* Effect.serviceOption(ProcessRunner.ProcessRunner);
    const maxRuntimeMode = managedPolicy?.limits?.maxRuntimeMode;
    return RuntimePolicyV2.of({
      resolve: Effect.fn("RuntimePolicyV2.resolve")(function* (input) {
        yield* refuseAboveCeiling(managedPolicy, input.thread);
        const instance = yield* providerInstances.getInstance(input.modelSelection.instanceId);
        const supportedRuntimeModes =
          instance === undefined
            ? undefined
            : (yield* instance.snapshot.getSnapshot).supportedRuntimeModes;
        const projectFolder = projects.get(input.thread.projectId).pipe(
          Effect.mapError(
            (cause) =>
              new RuntimePolicyResolveError({
                projectId: input.thread.projectId,
                providerInstanceId: input.modelSelection.instanceId,
                cause,
              }),
          ),
          Effect.flatMap(
            Option.match({
              onNone: () =>
                Effect.fail(
                  new RuntimePolicyResolveError({
                    projectId: input.thread.projectId,
                    providerInstanceId: input.modelSelection.instanceId,
                    cause: "Project not found.",
                  }),
                ),
              onSome: (project) => Effect.succeed(project.workspaceRoot),
            }),
          ),
        );
        const worktree = input.thread.worktreePath;
        // A worktree thread runs without its project's record too; it then reads no project.
        const projectRoot =
          worktree === null
            ? yield* projectFolder
            : yield* projectFolder.pipe(Effect.orElseSucceed(() => undefined));
        const found =
          worktree === null || projectRoot === undefined
            ? undefined
            : yield* packageFolder(projectRoot, worktree);
        if (found !== undefined && "missing" in found) {
          return yield* new RuntimePolicyResolveError({
            projectId: input.thread.projectId,
            providerInstanceId: input.modelSelection.instanceId,
            cause: `The thread's worktree has no folder ${found.missing}: its branch lacks the project, or the worktree's sparse rules leave it out.`,
          });
        }
        const policyIn = (cwd: string, worktreeRoot: string | undefined) => ({
          runtimeMode: providerRuntimeMode(input.thread.runtimeMode, supportedRuntimeModes),
          interactionMode: input.thread.interactionMode,
          cwd,
          ...(maxRuntimeMode === undefined ? {} : { maxRuntimeMode }),
          ...(projectRoot === undefined || cwd === projectRoot ? {} : { projectRoot }),
          ...(worktreeRoot === undefined ? {} : { worktreeRoot }),
        });
        const failCloud = (cause: unknown) =>
          new RuntimePolicyResolveError({
            projectId: input.thread.projectId,
            providerInstanceId: input.modelSelection.instanceId,
            cause,
          });
        const settings = yield* serverSettings.getSettings.pipe(Effect.mapError(failCloud));
        const route = settings.threadCloudRuns[input.thread.id];
        if (route?.offload) {
          if (
            Option.isNone(runner) ||
            route.instanceId !== input.modelSelection.instanceId ||
            instance?.driverKind !== (route.cloud === "claude" ? "claudeAgent" : "codex") ||
            input.thread.runtimeMode !== "full-access" ||
            input.thread.interactionMode !== "default"
          )
            return yield* failCloud(
              "The cloud account or permission mode changed. Restore the original destination.",
            );
          const cwd = yield* repositoryFolder(
            fileSystem,
            path,
            worktree ?? projectRoot!,
            route.offload.folder,
          ).pipe(Effect.mapError(failCloud));
          const origin = yield* matchOrigin(runner.value, cwd).pipe(Effect.mapError(failCloud));
          if (route.offload.repository !== origin)
            return yield* failCloud("The offloaded thread's GitHub repository changed.");
          return ProviderAdapter.ProviderAdapterRuntimePolicy.make(policyIn(cwd, undefined));
        }
        if (input.includeWorkspace === false)
          return ProviderAdapter.ProviderAdapterRuntimePolicy.make(
            policyIn(
              found?.inside ?? worktree ?? projectRoot!,
              found === undefined ? undefined : worktree!,
            ),
          );
        // The turn can still run in its own cwd, as a single-folder thread does.
        const readWorkspace = workspaceFolders
          .forThread({
            projectId: input.thread.projectId,
            worktreePath: input.thread.worktreePath,
          })
          .pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not resolve the thread's tracked folders.", cause).pipe(
                Effect.as(undefined),
              ),
            ),
          );
        // Resolve the effective working folder before looking up its credentials.
        // An isolated thread gets only the credentials its policy granted.
        const [workspace, linkedFiles, isolated] = yield* Effect.all(
          [
            readWorkspace,
            // A cloud thread cannot open them; its transport sends the shared ones' text.
            route === undefined
              ? LinkedFiles.local(settings.linkedFiles).pipe(
                  Effect.provideService(FileSystem.FileSystem, fileSystem),
                )
              : Effect.succeed([]),
            instance === undefined
              ? Effect.succeed(false)
              : (threadIsolation.isolates?.({
                  driver: instance.driverKind,
                  thread: input.thread.id,
                }) ?? Effect.succeed(false)),
          ],
          { concurrency: 3 },
        );
        // A thread limited to one folder of one repository works there, as in a package. With
        // several, none is the obvious one, so it stays in its own folder.
        const limited = workspace?.folders.filter((folder) => folder.folder !== undefined) ?? [];
        const picked = limited.length === 1 ? path.join(limited[0]!.path, limited[0]!.folder!) : "";
        // A link put in the folder's place must not start the thread outside its worktree.
        const inPackage =
          found?.inside ??
          (picked !== "" &&
          (yield* Effect.all([
            fileSystem.realPath(picked),
            fileSystem.realPath(limited[0]!.path),
            fileSystem.stat(picked),
          ]).pipe(
            Effect.map(
              ([real, root, stat]) => stat.type === "Directory" && isWithinRoot(path, real, root),
            ),
            Effect.orElseSucceed(() => false),
          ))
            ? picked
            : undefined);
        const cwd = inPackage ?? worktree ?? projectRoot!;
        // Providers grant extra roots as their own writable folders.
        const withRoot =
          inPackage === undefined
            ? workspace
            : {
                folders: workspace?.folders ?? [],
                extraRoots: [...new Set([worktree!, ...(workspace?.extraRoots ?? [])])],
              };
        const { instanceId } = input.modelSelection;
        const instanceSetsToken = settings?.providerInstances[instanceId]?.environment?.some(
          (variable) => variable.name === "GH_TOKEN" || variable.name === "GITHUB_TOKEN",
        );
        const environment =
          instanceSetsToken || isolated ? {} : yield* agentEnvironment.forCheckout(cwd);
        // Native children inherit one login. Only route through T3 when another can run this model.
        const balanceSubagents =
          !input.accountPinned &&
          providers !== undefined &&
          settings !== undefined &&
          instance !== undefined &&
          accountBalancingEnabled(settings, instance.driverKind) &&
          !cloudRunHoldsAccount(settings.threadCloudRuns[input.thread.id], instanceId) &&
          (yield* canBalanceSubagents(providers, settings, input.thread, input.modelSelection));
        return ProviderAdapter.ProviderAdapterRuntimePolicy.make({
          ...policyIn(cwd, inPackage === undefined ? undefined : worktree!),
          ...(balanceSubagents ? { balanceSubagents: true } : {}),
          ...(withRoot === undefined ||
          (withRoot.folders.length === 0 && withRoot.extraRoots.length === 0)
            ? {}
            : { workspace: withRoot }),
          ...(linkedFiles.length === 0
            ? {}
            : {
                linkedFiles: linkedFiles.map(({ label, path, shareWithCloud }) => ({
                  label,
                  path,
                  shareWithCloud,
                })),
              }),
          ...(Object.keys(environment).length === 0 ? {} : { environment }),
        });
      }),
    });
  }),
);

export function layerWithOverride(
  override: RuntimePolicyV2Override,
): Layer.Layer<RuntimePolicyV2, never, RuntimePolicyV2> {
  return Layer.effect(
    RuntimePolicyV2,
    Effect.gen(function* () {
      const base = yield* RuntimePolicyV2;
      return {
        resolve: (input) =>
          base.resolve(input).pipe(
            Effect.map((policy) =>
              ProviderAdapter.ProviderAdapterRuntimePolicy.make({
                ...policy,
                ...(override.cwd === undefined ? {} : { cwd: override.cwd }),
                ...(override.approvalPolicy === undefined
                  ? {}
                  : { approvalPolicy: override.approvalPolicy }),
                ...(override.sandboxPolicy === undefined
                  ? {}
                  : { sandboxPolicy: override.sandboxPolicy }),
                ...(override.reasoningEffort === undefined
                  ? {}
                  : { reasoningEffort: override.reasoningEffort }),
              }),
            ),
          ),
      } satisfies RuntimePolicyV2Shape;
    }),
  );
}
