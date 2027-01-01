import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2AppThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Redacted from "effect/Redacted";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import * as ThreadIsolation from "../provider/threadIsolation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";

const projectId = ProjectId.make("project:runtime-policy");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.5",
} satisfies ModelSelection;

function makeThread(input: {
  readonly now: DateTime.Utc;
  readonly worktreePath: string | null;
  readonly runtimeMode?: RuntimeMode;
}): OrchestrationV2AppThread {
  const threadId = ThreadId.make("thread:runtime-policy");
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: "Runtime policy",
    providerInstanceId,
    modelSelection,
    runtimeMode: input.runtimeMode ?? "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: input.worktreePath,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    forkedFrom: null,
    createdAt: input.now,
    updatedAt: input.now,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
  };
}

const grokInstanceId = ProviderInstanceId.make("grok");
const antigravityInstanceId = ProviderInstanceId.make("antigravity");
const supportedRuntimeModesByInstance = new Map<ProviderInstanceId, ReadonlyArray<RuntimeMode>>([
  [grokInstanceId, ["approval-required", "auto", "full-access"]],
  [antigravityInstanceId, ["approval-required", "auto-accept-edits", "full-access"]],
]);
const providerInstanceFor = (instanceId: ProviderInstanceId) =>
  ({
    driverKind: ProviderDriverKind.make("codex"),
    snapshot: {
      getSnapshot: Effect.succeed({
        supportedRuntimeModes: supportedRuntimeModesByInstance.get(instanceId),
      } as ServerProvider),
    },
  }) as ProviderInstance;

const noWorkspace = { folders: [], extraRoots: [] };
const trackedWorkspace = {
  folders: [
    { name: "api", path: "/project-root/api", isGitRepository: true },
    { name: "docs", path: "/elsewhere/docs", isGitRepository: false },
  ],
  extraRoots: ["/elsewhere/docs"],
};

const layerWorkspaceFoldersTest = (onLookup?: () => void) =>
  Layer.succeed(
    WorkspaceFolders.WorkspaceFolders,
    WorkspaceFolders.WorkspaceFolders.of({
      forThread(input) {
        onLookup?.();
        return Effect.succeed(input.worktreePath === null ? trackedWorkspace : noWorkspace);
      },
      submodules: () => Effect.succeed([]),
      list: () => Effect.succeed({ folders: [] }),
      scan: () =>
        Effect.succeed({
          workspaceRoot: "/project-root",
          isGitRepository: false,
          codeWorkspaceFile: null,
          folders: [],
        }),
    }),
  );

function seededProjectStoreLayer(
  trackedFolders: ReadonlyArray<{ readonly name: string; readonly path: string }> = [],
  workspaceRoot = "/project-root",
) {
  const database = SqlitePersistence.layerMemory;
  const store = ProjectStore.layer.pipe(Layer.provide(database));
  return Layer.effect(
    ProjectStore.ProjectStoreV2,
    Effect.gen(function* () {
      const projects = yield* ProjectStore.ProjectStoreV2;
      yield* projects.apply({
        sequence: 1,
        eventId: EventId.make("event:runtime-policy:project"),
        type: "project.created",
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: "2026-06-21T00:00:00.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          projectId,
          title: "Project",
          workspaceRoot,
          defaultModelSelection: null,
          scripts: [],
          trackedFolders: [...trackedFolders],
          createdAt: "2026-06-21T00:00:00.000Z",
          updatedAt: "2026-06-21T00:00:00.000Z",
        },
      });
      return projects;
    }),
  ).pipe(Layer.provide(store), Layer.provideMerge(database), Layer.orDie);
}

const layerWithPolicy = (
  policy?: ManagedPolicySummary,
  options?: {
    readonly workspaceFolders?: Layer.Layer<WorkspaceFolders.WorkspaceFolders>;
    readonly agentEnvironment?: Layer.Layer<AgentSourceControlEnvironment.AgentSourceControlEnvironment>;
    readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
    readonly providers?: ReadonlyArray<ServerProvider>;
    readonly afterInitialChecks?: Parameters<typeof ProviderRegistryMock.layer>[1];
    readonly trackedFolders?: ReadonlyArray<{ readonly name: string; readonly path: string }>;
    readonly workspaceRoot?: string;
  },
) =>
  RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(NodeServices.layer),
    Layer.provide(ServerSettings.layerTest(options?.settings ?? {}, policy)),
    Layer.provide(ProviderRegistryMock.layer(options?.providers, options?.afterInitialChecks)),
    Layer.provide(options?.agentEnvironment ?? AgentSourceControlEnvironment.layerNone),
    Layer.provide(options?.workspaceFolders ?? layerWorkspaceFoldersTest()),
    Layer.provide(
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (instanceId) => Effect.succeed(providerInstanceFor(instanceId)),
        listInstances: Effect.succeed([]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
    Layer.provide(seededProjectStoreLayer(options?.trackedFolders, options?.workspaceRoot)),
  );

const layerTest = layerWithPolicy();

// The real folder resolution over a recorded task folder, for a project that tracks `/tracked/api`.
const layerTaskFolderDb = seededProjectStoreLayer([{ name: "api", path: "/tracked/api" }]);
const layerTaskFolderStore = TaskFolderStore.layer.pipe(
  Layer.provide(layerTaskFolderDb),
  Layer.provide(NodeServices.layer),
);
const layerRealGitDriver = GitVcsDriver.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provide(
    ServerConfig.layerTest(process.cwd(), { prefix: "runtime-policy-" }).pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);
const layerTaskFolderPolicy = layerWithPolicy(undefined, {
  trackedFolders: [{ name: "api", path: "/tracked/api" }],
  workspaceFolders: WorkspaceFolders.layer.pipe(
    Layer.provide(Layer.mergeAll(layerTaskFolderStore, layerRealGitDriver, layerTaskFolderDb)),
    Layer.provide(NodeServices.layer),
    Layer.orDie,
  ),
}).pipe(Layer.provideMerge(layerTaskFolderStore));

it.effect("uses T3 subagents only for automatic turns with another eligible login", () => {
  const alternate = ProviderInstanceId.make("codex-other");
  const providers = [providerInstanceId, alternate].map((instanceId): ServerProvider => ({
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-09-03T11:00:00.000Z",
    models: [
      {
        slug: modelSelection.model,
        name: modelSelection.model,
        isCustom: false,
        capabilities: null,
      },
    ],
    slashCommands: [],
    skills: [],
  }));
  const checked: Array<ReadonlyArray<ProviderInstanceId>> = [];
  const resolve = (
    accounts: ReadonlyArray<ServerProvider>,
    enabled = true,
    allowAlternate = true,
  ) =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
      const input = { thread, modelSelection };
      assert.isUndefined(
        (yield* policy.resolve({ ...input, accountPinned: true })).balanceSubagents,
      );
      return (yield* policy.resolve(input)).balanceSubagents;
    }).pipe(
      Effect.provide(
        layerWithPolicy(undefined, {
          providers: accounts,
          afterInitialChecks: (ids) =>
            Effect.sync(() => {
              checked.push(ids);
              return providers;
            }),
          settings: {
            balanceCodexAccounts: enabled,
            projectSettingsOverrides: {
              [projectId]: { providerInstances: { [alternate]: { enabled: allowAlternate } } },
            },
            providerInstances: {
              [providerInstanceId]: { driver: "codex", enabled: true },
              [alternate]: { driver: "codex", enabled: true },
            },
          },
        }),
      ),
    );
  return Effect.gen(function* () {
    assert.equal(yield* resolve(providers), true);
    assert.isUndefined(yield* resolve(providers, false));
    assert.isUndefined(yield* resolve(providers.slice(0, 1)));
    const pending = providers.map((p) => ({
      ...p,
      installed: false,
      status: "warning" as const,
      models: [],
    }));
    assert.isUndefined(yield* resolve(pending, false));
    assert.isUndefined(yield* resolve(pending, true, false));
    assert.isUndefined(yield* resolve(pending.slice(0, 1)));
    assert.isUndefined(yield* resolve([pending[0]!, { ...pending[1]!, enabled: false }]));
    assert.isUndefined(
      yield* resolve([
        pending[0]!,
        { ...pending[1]!, driver: ProviderDriverKind.make("claudeAgent") },
      ]),
    );
    assert.deepStrictEqual(checked, []);
    assert.equal(yield* resolve(pending), true);
    assert.deepStrictEqual(checked, [[providerInstanceId, alternate]]);
    // The saved catalog can predate a new login even when every CLI was already installed.
    assert.equal(yield* resolve([providers[0]!, { ...providers[1]!, models: [] }]), true);
  });
});

it.effect("resolves the checkpoint root without walking the workspace until turn start", () => {
  let lookups = 0;
  const workspaceFolders = layerWorkspaceFoldersTest(() => {
    lookups++;
  });
  return Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
    const checkpoint = yield* policy.resolve({ thread, modelSelection, includeWorkspace: false });
    assert.equal(lookups, 0);
    assert.equal(checkpoint.cwd, "/project-root");
    assert.isUndefined(checkpoint.workspace);
    const turn = yield* policy.resolve({ thread, modelSelection });
    assert.equal(lookups, 1);
    assert.equal(turn.cwd, checkpoint.cwd);
    assert.deepEqual(turn.workspace, trackedWorkspace);
  }).pipe(Effect.provide(layerWithPolicy(undefined, { workspaceFolders })));
});

it.effect(
  "hands a turn its checkout's forge variables, kept secret until an adapter reads them",
  () => {
    const checkouts: Array<string> = [];
    const agentEnvironment = Layer.succeed(
      AgentSourceControlEnvironment.AgentSourceControlEnvironment,
      AgentSourceControlEnvironment.AgentSourceControlEnvironment.of({
        forCheckout: (cwd) =>
          Effect.sync(() => {
            checkouts.push(cwd);
            return { GH_TOKEN: Redacted.make("work-token") };
          }),
      }),
    );
    return Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
      const checkpoint = yield* policy.resolve({ thread, modelSelection, includeWorkspace: false });
      assert.isUndefined(checkpoint.environment);
      const turn = yield* policy.resolve({ thread, modelSelection });
      assert.deepEqual(checkouts, ["/project-root"]);
      assert.notInclude(JSON.stringify(turn), "work-token");
      assert.deepEqual(ProviderAdapter.runtimePolicyEnvironment(turn), { GH_TOKEN: "work-token" });
    }).pipe(Effect.provide(layerWithPolicy(undefined, { agentEnvironment })));
  },
);

it.effect("gives a local thread the linked files that exist, by their real paths", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: "linked-files-" });
    const names = path.join(folder, "names.txt");
    yield* fs.writeFileString(names, "Marlowe = reviewer");
    const linkedFiles = [
      { label: "Team names", path: names, shareWithCloud: false },
      { label: "Gone", path: path.join(folder, "gone.txt"), shareWithCloud: true },
    ];
    const resolved = yield* Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
      return yield* policy.resolve({ thread, modelSelection });
    }).pipe(Effect.provide(layerWithPolicy(undefined, { settings: { linkedFiles } })));
    assert.deepEqual(resolved.linkedFiles, [
      { label: "Team names", path: yield* fs.realPath(names), shareWithCloud: false },
    ]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("keeps the checkout's GitHub token out of a sandboxed thread", () => {
  const agentEnvironment = Layer.succeed(
    AgentSourceControlEnvironment.AgentSourceControlEnvironment,
    AgentSourceControlEnvironment.AgentSourceControlEnvironment.of({
      forCheckout: () => Effect.succeed({ GH_TOKEN: Redacted.make("work-token") }),
    }),
  );
  return Effect.gen(function* () {
    const isolation = yield* ThreadIsolation.ThreadIsolation;
    const environmentWhen = (isolated: boolean) =>
      Effect.gen(function* () {
        const policy = yield* RuntimePolicy.RuntimePolicyV2;
        const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
        return (yield* policy.resolve({ thread, modelSelection })).environment;
      }).pipe(
        Effect.provide(layerWithPolicy(undefined, { agentEnvironment })),
        Effect.provideService(ThreadIsolation.ThreadIsolation, {
          ...isolation,
          isolates: () => Effect.succeed(isolated),
        }),
      );
    assert.isUndefined(yield* environmentWhen(true));
    assert.isDefined(yield* environmentWhen(false));
  });
});

it.effect("leaves a provider instance's own GitHub token in charge of its agents", () =>
  Effect.gen(function* () {
    const policy = yield* RuntimePolicy.RuntimePolicyV2;
    const thread = makeThread({ now: yield* DateTime.now, worktreePath: null });
    const turn = yield* policy.resolve({ thread, modelSelection });
    assert.isUndefined(turn.environment);
  }).pipe(
    Effect.provide(
      layerWithPolicy(undefined, {
        agentEnvironment: Layer.succeed(
          AgentSourceControlEnvironment.AgentSourceControlEnvironment,
          AgentSourceControlEnvironment.AgentSourceControlEnvironment.of({
            forCheckout: Effect.fn("test.forCheckout")(function* () {
              return yield* Effect.succeed({ GH_TOKEN: Redacted.make("work-token") });
            }),
          }),
        ),
        settings: {
          providerInstances: {
            [modelSelection.instanceId]: {
              driver: "codex",
              environment: [{ name: "GH_TOKEN", value: "instance-token", sensitive: true }],
            },
          },
        },
      }),
    ),
  ),
);

it.layer(layerTest)("RuntimePolicyV2", (it) => {
  it.effect("runs a mode the provider does not offer in Supervised", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const modeFor = (instanceId: ProviderInstanceId, runtimeMode: RuntimeMode) =>
        policy
          .resolve({
            thread: makeThread({ now, worktreePath: null, runtimeMode }),
            modelSelection: { instanceId, model: "test-model" },
          })
          .pipe(Effect.map((resolved) => resolved.runtimeMode));

      assert.equal(yield* modeFor(grokInstanceId, "auto-accept-edits"), "approval-required");
      assert.equal(yield* modeFor(grokInstanceId, "auto"), "auto");
      assert.equal(yield* modeFor(grokInstanceId, "full-access"), "full-access");
      assert.equal(yield* modeFor(providerInstanceId, "auto-accept-edits"), "auto-accept-edits");
    }),
  );

  it.effect("names the project's folder for a thread in a worktree of it, which it may read", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolve = (worktreePath: string | null) =>
        policy.resolve({ thread: makeThread({ now, worktreePath }), modelSelection });

      assert.strictEqual((yield* resolve("/work")).projectRoot, "/project-root");
      assert.notProperty(yield* resolve(null), "projectRoot");
    }),
  );
});

/** The policy over its own project store, which stays open for the test. */
const scopedPolicy = (workspaceRoot: string) =>
  Layer.build(Layer.fresh(layerWithPolicy(undefined, { workspaceRoot }))).pipe(
    Effect.map(Context.get(RuntimePolicy.RuntimePolicyV2)),
  );

it.effect(
  "starts a monorepo package's worktree thread in its package, with the whole worktree",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const base = yield* fs.makeTempDirectoryScoped();
      const project = path.join(base, "repo/packages/app");
      const worktree = path.join(base, "wt");
      yield* fs.makeDirectory(path.join(base, "repo/.git"), { recursive: true });
      yield* fs.makeDirectory(project, { recursive: true });
      yield* fs.makeDirectory(path.join(worktree, "packages/app"), { recursive: true });
      yield* fs.writeFileString(path.join(worktree, ".git"), "gitdir: ../repo/.git/worktrees/wt\n");
      const policy = yield* scopedPolicy(project);
      const now = yield* DateTime.now;
      const resolve = (worktreePath: string | null) =>
        policy.resolve({ thread: makeThread({ now, worktreePath }), modelSelection });

      const inWorktree = yield* resolve(worktree);
      assert.strictEqual(inWorktree.cwd, path.join(worktree, "packages/app"));
      assert.strictEqual(inWorktree.worktreeRoot, worktree);
      assert.deepEqual(inWorktree.workspace?.extraRoots, [worktree]);
      assert.strictEqual(RuntimePolicy.checkpointFolder(inWorktree), worktree);
      const checkpoint = yield* policy.resolve({
        thread: makeThread({ now, worktreePath: worktree }),
        modelSelection,
        includeWorkspace: false,
      });
      assert.strictEqual(checkpoint.cwd, inWorktree.cwd);
      assert.strictEqual(RuntimePolicy.checkpointFolder(checkpoint), worktree);
      assert.deepEqual(ProviderAdapter.runtimeIsolationFolders(inWorktree), {
        folders: [project],
        root: worktree,
      });
      const local = yield* resolve(null);
      assert.strictEqual(local.cwd, project);
      assert.notProperty(local, "worktreeRoot");
      assert.strictEqual(RuntimePolicy.checkpointFolder(local), project);
      // The empty .git a sandboxed local thread leaves in the package, and a link to the package.
      yield* fs.writeFileString(path.join(project, ".git"), "");
      const linked = path.join(base, "app-link");
      yield* fs.symlink(project, linked);
      const throughLink = yield* scopedPolicy(linked);
      assert.strictEqual(
        (yield* throughLink.resolve({
          thread: makeThread({ now, worktreePath: worktree }),
          modelSelection,
        })).cwd,
        path.join(worktree, "packages/app"),
      );
      // A worktree whose package is a file, or absent, refuses to start rather than run at its root.
      yield* fs.remove(path.join(worktree, "packages/app"), { recursive: true });
      yield* fs.writeFileString(path.join(worktree, "packages/app"), "");
      const asFile = yield* resolve(worktree).pipe(Effect.flip);
      assert.instanceOf(asFile, RuntimePolicy.RuntimePolicyResolveError);
      assert.include(String(asFile.cause), path.join("packages", "app"));
      yield* fs.remove(path.join(worktree, "packages"), { recursive: true });
      const absent = yield* resolve(worktree).pipe(Effect.flip);
      assert.instanceOf(absent, RuntimePolicy.RuntimePolicyResolveError);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.layer(layerTaskFolderPolicy)("RuntimePolicyV2 in a task folder", (it) => {
  it.effect("reaches the task folder's worktrees, never the checkouts they were made from", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const taskFolders = yield* TaskFolderStore.TaskFolderStore;
      const worktreePath = "/worktrees/task/project-root";
      yield* taskFolders.put({
        root: "/worktrees/task",
        projectId,
        projectRoot: "/project-root",
        anchor: "/",
        projectPath: worktreePath,
        projectIsWorktree: true,
        repositories: [
          {
            repositoryPath: "/tracked/api",
            worktreePath: "/worktrees/task/tracked/api",
            name: "api",
          },
        ],
      });

      const { workspace } = yield* policy.resolve({
        thread: makeThread({ now: yield* DateTime.now, worktreePath }),
        modelSelection,
      });

      assert.deepEqual(
        { folders: workspace?.folders.map((folder) => folder.path), roots: workspace?.extraRoots },
        { folders: ["/worktrees/task/tracked/api"], roots: ["/worktrees/task/tracked/api"] },
      );
    }),
  );

  it.effect("starts in the one folder a repository's worktree is limited to", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const taskFolders = yield* TaskFolderStore.TaskFolderStore;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const worktreePath = path.join(root, "project-root");
      const api = path.join(worktreePath, "api");
      yield* fs.makeDirectory(path.join(api, "packages/app"), { recursive: true });
      const taskFolder = {
        root,
        projectId,
        projectRoot: "/project-root",
        anchor: "/",
        projectPath: worktreePath,
        projectIsWorktree: false,
        repositories: [
          {
            repositoryPath: "/tracked/api",
            worktreePath: api,
            name: "api",
            folder: "packages/app",
          },
        ],
      };
      yield* taskFolders.put(taskFolder);
      const resolve = policy.resolve({
        thread: makeThread({ now: yield* DateTime.now, worktreePath }),
        modelSelection,
      });

      const limited = yield* resolve;
      assert.strictEqual(limited.cwd, path.join(api, "packages/app"));
      assert.strictEqual(RuntimePolicy.checkpointFolder(limited), worktreePath);
      assert.deepEqual(limited.workspace?.extraRoots, [worktreePath]);

      // A link in the folder's place leads outside the worktree, so the thread stays in its own.
      const outside = yield* fs.makeTempDirectoryScoped();
      yield* fs.remove(path.join(api, "packages/app"));
      yield* fs.symlink(outside, path.join(api, "packages/app"));
      assert.strictEqual((yield* resolve).cwd, worktreePath);

      // Two limited repositories name no single folder to start in.
      yield* taskFolders.put({
        ...taskFolder,
        repositories: [
          ...taskFolder.repositories,
          { repositoryPath: "/tracked/web", worktreePath: api, name: "web", folder: "packages" },
        ],
      });
      assert.strictEqual((yield* resolve).cwd, worktreePath);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

it.layer(
  layerWithPolicy({
    organization: "Example Corp",
    lockedSettings: [],
    limits: { maxRuntimeMode: "auto-accept-edits" },
  }),
)("RuntimePolicyV2 under a runtime mode ceiling", (it) => {
  it.effect("refuses to start a turn above the ceiling, such as one resumed after a restart", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolve = (runtimeMode: RuntimeMode) =>
        policy.resolve({
          thread: makeThread({ now, worktreePath: "/work", runtimeMode }),
          modelSelection,
        });

      const refused = yield* resolve("full-access").pipe(Effect.flip);
      assert.equal(refused._tag, "RuntimePolicyAboveCeilingError");
      assert.equal(
        refused.message,
        "Example Corp limits threads to Auto-accept edits. Switch this thread's mode to continue.",
      );
      const allowed = yield* resolve("auto-accept-edits");
      assert.equal(allowed.runtimeMode, "auto-accept-edits");
      assert.equal(allowed.maxRuntimeMode, "auto-accept-edits");
    }),
  );
});
