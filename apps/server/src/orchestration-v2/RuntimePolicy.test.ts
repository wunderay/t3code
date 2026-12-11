import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  type ManagedPolicySummary,
  type ModelSelection,
  type OrchestrationV2AppThread,
  ProjectId,
  ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { acpPermissionDisposition } from "@t3tools/provider-acp/server/clientPolicy";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";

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

const layerWorkspaceFoldersTest = Layer.mock(WorkspaceFolders.WorkspaceFolders)({
  forThread: (input) =>
    Effect.succeed(input.worktreePath === null ? trackedWorkspace : noWorkspace),
});

const layerWithPolicy = (
  policy?: ManagedPolicySummary,
  layerWorkspaceFolders: Layer.Layer<WorkspaceFolders.WorkspaceFolders> = layerWorkspaceFoldersTest,
  workspaceRoot = "/project-root",
) =>
  RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(NodeServices.layer),
    Layer.provide(ServerSettings.layerTest({}, policy)),
    Layer.provide(layerWorkspaceFolders),
    Layer.provide(
      Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
        getInstance: (instanceId) => Effect.succeed(providerInstanceFor(instanceId)),
        listInstances: Effect.succeed([]),
        listUnavailable: Effect.succeed([]),
        streamChanges: Stream.empty,
        subscribeChanges: Effect.never,
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectStore.ProjectStoreV2)({
        get: () =>
          Effect.succeedSome({
            projectId,
            title: "Project",
            workspaceRoot,
            defaultModelSelection: null,
            defaultThreadEnvMode: null,
            hasCustomTitle: false,
            autoPull: false,
            faviconPath: null,
            projectIcon: null,
            scripts: [],
            trackedFolders: [],
            pinnedAt: null,
            archivedAt: null,
            createdAt: "2026-06-21T00:00:00.000Z",
            updatedAt: "2026-06-21T00:00:00.000Z",
            deletedAt: null,
          }),
      }),
    ),
  );

const layerTest = layerWithPolicy();

// The real folder resolution over a recorded task folder, for a project that tracks `/tracked/api`.
const layerTaskFolderStore = TaskFolderStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(NodeServices.layer),
);
const layerTaskFolderPolicy = layerWithPolicy(
  undefined,
  WorkspaceFolders.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerTaskFolderStore,
        Layer.mock(GitVcsDriver.GitVcsDriver)({}),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          get: () =>
            Effect.succeedSome({
              projectId,
              workspaceRoot: "/project-root",
              trackedFolders: [{ name: "api", path: "/tracked/api" }],
            } as never),
        }),
      ),
    ),
    Layer.provide(NodeServices.layer),
    Layer.orDie,
  ),
).pipe(Layer.provideMerge(layerTaskFolderStore));

it.layer(layerTest)("RuntimePolicyV2", (it) => {
  it.effect("asks for Antigravity command approval when a stored Auto thread falls back", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolve = (runtimeMode: RuntimeMode) =>
        policy.resolve({
          thread: makeThread({ now, worktreePath: null, runtimeMode }),
          modelSelection: { instanceId: antigravityInstanceId, model: "test-model" },
        });
      const request = {
        sessionId: "session-1",
        toolCall: { toolCallId: "command-1", title: "Run command", kind: "execute" as const },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" as const }],
      };
      const auto = yield* resolve("auto");
      assert.equal(auto.runtimeMode, "approval-required");
      assert.equal(acpPermissionDisposition(auto, request), "ask");
      assert.equal(acpPermissionDisposition(yield* resolve("auto-accept-edits"), request), "ask");
      assert.equal(acpPermissionDisposition(yield* resolve("full-access"), request), "allow");
    }),
  );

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

  it.effect("carries tracked folders only for a thread in the project's own checkout", () =>
    Effect.gen(function* () {
      const policy = yield* RuntimePolicy.RuntimePolicyV2;
      const now = yield* DateTime.now;
      const resolve = (worktreePath: string | null) =>
        policy.resolve({ thread: makeThread({ now, worktreePath }), modelSelection });

      assert.deepEqual((yield* resolve(null)).workspace, trackedWorkspace);
      assert.notProperty(yield* resolve("/work"), "workspace");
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
      const policy = yield* RuntimePolicy.RuntimePolicyV2.pipe(
        Effect.provide(layerWithPolicy(undefined, layerWorkspaceFoldersTest, project)),
      );
      const now = yield* DateTime.now;
      const resolve = (worktreePath: string | null) =>
        policy.resolve({ thread: makeThread({ now, worktreePath }), modelSelection });

      const inWorktree = yield* resolve(worktree);
      assert.strictEqual(inWorktree.cwd, path.join(worktree, "packages/app"));
      assert.strictEqual(inWorktree.worktreeRoot, worktree);
      assert.deepEqual(inWorktree.workspace?.extraRoots, [worktree]);
      assert.strictEqual(RuntimePolicy.checkpointFolder(inWorktree), worktree);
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
      const throughLink = yield* RuntimePolicy.RuntimePolicyV2.pipe(
        Effect.provide(layerWithPolicy(undefined, layerWorkspaceFoldersTest, linked)),
      );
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
