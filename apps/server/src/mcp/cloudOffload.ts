import type { CloudOffload, ThreadCloudRun } from "@t3tools/contracts/cloudSession";
import {
  CloudWorkerResources,
  type OrchestratorMcpCloudPlanInput,
  type OrchestratorMcpCloudPlanResult,
  type OrchestratorMcpCapabilitiesResult,
  type OrchestratorMcpDelegateTaskInput,
  OrchestratorMcpFailure,
} from "@t3tools/contracts/orchestratorMcp";
import type { HostResourcesSnapshot } from "@t3tools/contracts/resourceTelemetry";
import type { ServerProvider } from "@t3tools/contracts/server";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Effect from "effect/Effect";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as ProcessRunner from "../processRunner.ts";

type Need = OrchestratorMcpDelegateTaskInput["offload"];
type Capacity = NonNullable<OrchestratorMcpCapabilitiesResult["cloudCapacity"]>;
type Runner = ProcessRunner.ProcessRunner["Service"];
const MiB = 1024 * 1024;

export function capacity(host: HostResourcesSnapshot, need?: Need): Capacity {
  const idleCores = host.cpuUtilization === null ? null : host.cpuCount * (1 - host.cpuUtilization);
  const memoryMiB = Math.floor(host.availableMemoryBytes / MiB);
  const storageMiB = host.diskFreeBytes == null ? null : Math.floor(host.diskFreeBytes / MiB);
  const reserve = Math.min(4096, host.totalMemoryBytes / MiB / 10);
  const pressure =
    memoryMiB < reserve + (need?.memoryMiB ?? 0)
      ? "memory"
      : storageMiB !== null && storageMiB < 5120 + (need?.storageMiB ?? 0)
        ? "storage"
        : idleCores !== null && idleCores < Math.max(host.cpuCount * 0.15, need?.cpuCores ?? 0)
          ? "cpu"
          : null;
  return {
    idleCores: idleCores === null ? null : Math.floor(idleCores * 10) / 10,
    memoryMiB,
    storageMiB,
    pressure,
  };
}

export const excluded = (driver: string, model: string) =>
  /^(antigravity|gemini|fairy)$/i.test(driver) || /(?:^|\/)gemini(?:-|$)/i.test(model);

export const candidates = (
  providers: ReadonlyArray<ServerProvider>,
  now: number,
  target?: OrchestratorMcpDelegateTaskInput["target"],
) =>
  providers.flatMap((provider) => {
    const cloud =
      provider.driver === "codex"
        ? ("codex" as const)
        : provider.driver === "claudeAgent"
          ? ("claude" as const)
          : undefined;
    if (
      !cloud ||
      (target?.cloud && cloud !== target.cloud) ||
      (target?.driverKind && target.driverKind !== provider.driver) ||
      (target?.providerInstanceId && target.providerInstanceId !== provider.instanceId) ||
      (target?.model && !provider.models.some((m) => m.slug === target.model)) ||
      provider.auth.status !== "authenticated" ||
      /api.?key|third.?party|bedrock|vertex/i.test(provider.auth.type ?? "") ||
      provider.auth.endpoint ||
      provider.auth.endpointUnknown ||
      provider.models.length === 0 ||
      (provider.supportedRuntimeModes?.length &&
        !provider.supportedRuntimeModes.includes("full-access")) ||
      exhaustedUsageWindow(provider, now, target?.model)
    )
      return [];
    return [{ cloud, providerInstanceId: provider.instanceId, branch: "HEAD" }];
  });

// A second call can arrive before the first network lookup creates its
// child. On equal load rotate logins immediately, without a lock across Git.
export function makePicker() {
  const lastUsed = new Map<string, number>();
  let next = 0;
  return (
    targets: ReturnType<typeof candidates>,
    active: (id: string) => number,
    parent: string,
  ) => {
    const selected = targets.toSorted(
      (a, b) =>
        active(a.providerInstanceId) - active(b.providerInstanceId) ||
        (lastUsed.get(a.providerInstanceId) ?? 0) - (lastUsed.get(b.providerInstanceId) ?? 0) ||
        Number(b.providerInstanceId === parent) - Number(a.providerInstanceId === parent),
    )[0]!;
    lastUsed.set(selected.providerInstanceId, ++next);
    return selected;
  };
}

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const git = (runner: Runner, cwd: string, args: readonly string[]) =>
  runner
    .run({
      command: "git",
      args,
      cwd,
      timeout: "20 seconds",
      maxOutputBytes: 64 * 1024,
      env: { GIT_TERMINAL_PROMPT: "0", GCM_INTERACTIVE: "Never" },
      extendEnv: true,
    })
    .pipe(
      Effect.filterOrFail(
        (out) => out.code === 0,
        () => refused("Could not read the GitHub checkout."),
      ),
      Effect.map((out) => out.stdout.trim()),
      Effect.mapError(() =>
        refused(
          `Cloud offload could not run git ${args[0]}. Check the repository and GitHub sign-in.`,
        ),
      ),
    );

const github = (url: string) => {
  const name =
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)\/?$/i
      .exec(url)?.[1]
      ?.replace(/\.git$/i, "");
  return name && !name.split("/").some((part) => part === "." || part === ".." || !part)
    ? name
    : undefined;
};

export const repositoryFolder = Effect.fn("CloudOffload.repositoryFolder")(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  root: string,
  folder: string,
) {
  const invalid = () => refused("Choose a repository folder directly inside this project.");
  if (folder && (!/^[^/\\:\0]+$/.test(folder) || folder === ".." || folder === "."))
    return yield* invalid();
  const parent = yield* fs.realPath(root).pipe(Effect.mapError(invalid));
  if (!folder) return parent;
  const child = yield* fs.realPath(path.join(parent, folder)).pipe(Effect.mapError(invalid));
  if (path.dirname(child) !== parent) return yield* invalid();
  return child;
});

export const matchOrigin = Effect.fn("CloudOffload.matchOrigin")(function* (
  runner: Runner,
  cwd: string,
) {
  const origin = github(yield* git(runner, cwd, ["remote", "get-url", "--all", "origin"]));
  if (
    !origin ||
    origin !== github(yield* git(runner, cwd, ["remote", "get-url", "--push", "--all", "origin"]))
  ) {
    return yield* refused("Cloud offload requires a single GitHub origin for both fetch and push.");
  }
  return origin;
});

// A published ref, never a workspace upload. The provider can verify exactly which tree it received.
export const plan = Effect.fn("CloudOffload.plan")(function* (input: {
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly runner: Runner;
  readonly cwd: string;
  readonly source: Need;
  readonly reason: CloudOffload["reason"];
  readonly id: string;
  readonly target: ReturnType<typeof candidates>[number];
}) {
  // A caller may know the GitHub slug instead of the project layout. It
  // can confirm this repo, never select an arbitrary remote or parent path.
  const requested = input.source?.repository ?? "";
  const slug = /^[\w.-]+\/[\w.-]+$/.test(requested) ? requested : undefined;
  const folder = slug ? "" : requested;
  const cwd = yield* repositoryFolder(input.fs, input.path, input.cwd, folder);
  const repository = yield* matchOrigin(input.runner, cwd);
  if (slug && repository.toLowerCase() !== slug.toLowerCase()) {
    return yield* refused("That repository does not match this project's GitHub origin.");
  }
  const run = (args: readonly string[]) => git(input.runner, cwd, args);
  let branch = input.source?.branch;
  let local: string | undefined;
  if (!branch) {
    local = yield* run(["rev-parse", "--verify", "HEAD"]);
    const current = yield* run(["branch", "--show-current"]);
    const published = (yield* run([
      "for-each-ref",
      "--points-at",
      local,
      "--format=%(refname:strip=3)",
      "refs/remotes/origin/",
    ]))
      .split(/\r?\n/)
      .filter((ref) => ref && ref !== "HEAD");
    branch = published.includes(current)
      ? current
      : (published.find((ref) => ref === "main") ?? published[0] ?? current);
  }
  if (!branch || !/^[A-Za-z0-9_][\w./-]*$/.test(branch) || branch.includes("..")) {
    return yield* refused("Choose a published branch on the GitHub origin.");
  }
  const ref = `refs/heads/${branch}`;
  const line = yield* run(["ls-remote", "--refs", "origin", ref]);
  const [base, found] = line.split(/\s+/);
  if (
    !base ||
    !/^[a-f0-9]{40,64}$/.test(base) ||
    found !== ref ||
    (local !== undefined && base !== local)
  ) {
    return yield* refused(
      "The requested commit is not on that GitHub branch. Push the intended work or name offload.branch and attach the changes.",
    );
  }
  const { cloud, providerInstanceId: instanceId } = input.target;
  return {
    cloud,
    instanceId,
    environmentId: "",
    environmentName: repository,
    offload: {
      folder,
      repository,
      branch,
      base,
      resultBranch: `t3/offload/${input.id}`,
      reason: input.reason,
    },
  } satisfies ThreadCloudRun;
});

const probe =
  'Before substantial work, measure this VM. Report one plain line like T3_CAPACITY {"cpuCores":4,"memoryMiB":8100,"storageMiB":0,"writable":false,"editorWritable":true,"pool":"012345abcdef"} with measured values or null if untested. Use the lower of affinity and CPU quota, available RAM within cgroup and host, and free MiB on the work volume. Use only task-authorized operations. Verify creation, edit and readback separately for each tool. If testing with scratch files, use fresh names in an existing checkout directory and clean up only your files. writable means shell output, editorWritable means native file editing. A read-only shell has 0 usable storage even if the editor works. Respect read-only tasks and denials. Never change permissions. For pool report only the first 12 lowercase hex digits of SHA-256 of this job’s repository name plus VM boot ID to identify shared machines. Never expose the ID.';

export const cloudBrief = (task: string, route: CloudOffload, need?: Need) =>
  [
    task,
    "",
    `T3 cloud assignment in ${route.repository}. Verify origin and base ${route.base} (branch ${route.branch}) before editing. If necessary and permitted, fetch that branch and check out that commit. If the base is unavailable, report it and work only from verified inputs.`,
    ...(need?.storageMiB || need?.fileEdits
      ? [
          ...(task.includes(probe) ? [] : [probe]),
          need.storageMiB
            ? `Confirm shell writes and ${need.storageMiB} MiB free before starting disk work. If unavailable, report the blocked step to the parent.`
            : "Use the permitted source editor for requested edits and read changes back. Editing can work independently of shell output.",
        ]
      : []),
    `For authorized changes, push only to ${route.resultBranch}, never force or merge. Report any provider-assigned branch and commit. Return work this turn because a replacement VM can lose local files. If a commit or push is unavailable, return git diff --binary ${route.base} for your changes plus git diff --no-index --binary /dev/null PATH for each new untracked file in one fenced diff block. If neither editor nor shell can write, use authorized reads and return files in chat. Report blocked steps.`,
    "If a decision is needed, ask the parent in your reply, including the proposed action and why. Do not wait for a person in the cloud UI.",
  ].join("\n");

const decodeResources = Schema.decodeUnknownOption(Schema.fromJsonString(CloudWorkerResources));

export const reportedResources = (text: string) => {
  // Some workers put just the JSON in inline code. Keep the marker and both ends strict.
  const line = text.match(/^T3_CAPACITY[ \t]+(`?)(\{[^\r\n]{1,320}\})\1[ \t]*$/m);
  const resources = line ? Option.getOrUndefined(decodeResources(line[2]!)) : undefined;
  // df can report free space on read-only mounts.
  return resources?.writable === false ? { ...resources, storageMiB: 0 } : resources;
};

type Worker = OrchestratorMcpCloudPlanResult["workers"][number];
type WriteNeeds = Pick<OrchestratorMcpCloudPlanInput, "fileEdits" | "storageMiB">;

// Codex can edit a checkout through its native editor even when the terminal gets EROFS.
// Old reports only measured shell writes, so a negative result leaves editor access unknown.
function writeSupport(need: WriteNeeds, resources: CloudWorkerResources): boolean | undefined {
  const shell =
    resources.writable === false || resources.storageMiB === 0
      ? false
      : resources.writable === true && resources.storageMiB !== null
        ? true
        : undefined;
  if (need.storageMiB) return shell;
  if (!need.fileEdits || shell || resources.editorWritable) return true;
  if (shell === false && resources.editorWritable === false) return false;
  return undefined;
}

export function writeTargets(
  targets: ReturnType<typeof candidates>,
  workers: readonly Worker[],
  need: WriteNeeds,
) {
  const usable = new Set<string>();
  const unavailable = new Set<string>();
  for (const { providerInstanceId, resources } of workers) {
    if (!resources) continue;
    const supported = writeSupport(need, resources);
    if (supported === true) usable.add(providerInstanceId);
    if (supported === false) unavailable.add(providerInstanceId);
  }
  const verified = targets.filter((target) => usable.has(target.providerInstanceId));
  return verified.length
    ? verified
    : targets.filter((target) => !unavailable.has(target.providerInstanceId));
}

const partitionCount = (need: OrchestratorMcpCloudPlanInput, available: CloudWorkerResources) => {
  if (!writeSupport(need, available)) return null;
  let parts = 1;
  for (const key of ["cpuCores", "memoryMiB", "storageMiB"] as const) {
    const total = need[key];
    if (!total) continue;
    const value = available[key];
    if (value == null || value <= 0) return null;
    // Leave headroom for the provider, dependencies and temporary build output.
    const usable =
      key === "cpuCores"
        ? Math.max(Math.min(1, value), Math.floor(value * 0.8))
        : Math.floor(value * 0.8);
    if (usable <= 0) return null;
    parts = Math.max(parts, Math.ceil(total / usable));
  }
  return parts;
};

// Prefer reusing idle sessions, then the least fragmentation. A VM with an
// unverified identity contributes at most once per account. A busy pool is
// unavailable even if another session on that VM is idle.
export function planWork(
  need: OrchestratorMcpCloudPlanInput,
  workers: readonly Worker[],
  accounts: ReadonlyArray<Worker["providerInstanceId"]>,
): OrchestratorMcpCloudPlanResult {
  const pending = {
    workers,
    probe,
    partitions: null,
    reuse: [],
    additionalSessions: null,
    startNow: 0,
    startOn: [],
  };
  const pool = (w: Worker) => w.resources?.pool ?? w.providerInstanceId;
  const busy = new Set(workers.filter((w) => w.busy).map(pool));
  const measured = workers
    .flatMap((w) => {
      const parts = w.resources && partitionCount(need, w.resources);
      return parts === null ? [] : [{ w, parts }];
    })
    .toSorted((a, b) => a.parts - b.parts);
  if (!need.cpuCores && !need.memoryMiB && !need.storageMiB && !need.fileEdits)
    return {
      ...pending,
      next: "Inventory only. Probe missing or stale workers, then plan with total requirements.",
    };
  const known = new Set(workers.map((w) => w.providerInstanceId));
  const usable = new Set(measured.map(({ w }) => w.providerInstanceId));
  const launch = accounts
    .filter((id) => !known.has(id) || usable.has(id))
    .toSorted((a, b) => Number(usable.has(b)) - Number(usable.has(a)));
  if (!measured.length) {
    const probeExisting = workers.some(
      (w) =>
        !w.resources ||
        writeSupport(need, w.resources) === undefined ||
        (need.cpuCores && w.resources.cpuCores == null) ||
        (need.memoryMiB && w.resources.memoryMiB == null),
    );
    const startOn = probeExisting ? [] : launch.slice(0, 1);
    return {
      ...pending,
      startNow: startOn.length,
      startOn,
      next: probeExisting
        ? "Send the probe to workers missing measurements with t3_thread_send, then replan."
        : startOn.length
          ? "Start one small real partition on the listed account with the probe. Check its limits before heavier work."
          : "No measured worker fits. Use a verified editor for source changes and a shell writer for build output. Return files in chat if permitted.",
    };
  }
  let partitions = measured[0]!.parts;
  let additional = partitions;
  const reuse: Worker["threadId"][] = [];
  const considered: Worker["threadId"][] = [];
  for (const { w, parts } of measured) {
    if (busy.has(pool(w))) continue;
    busy.add(pool(w));
    considered.push(w.threadId);
    const count = Math.max(parts, considered.length);
    if (need.independentParts !== undefined && count > need.independentParts) break;
    if (count - considered.length < additional) {
      partitions = count;
      additional = count - considered.length;
      reuse.splice(0, reuse.length, ...considered);
      if (additional === 0) break;
    }
  }
  if (need.independentParts !== undefined && partitions > need.independentParts)
    return {
      ...pending,
      partitions,
      next: "This job cannot be divided far enough to fit the measured limits. Reduce peak use or choose a larger worker. Never duplicate indivisible work.",
    };
  const startOn = launch.slice(0, additional);
  return {
    workers,
    probe,
    partitions,
    reuse,
    additionalSessions: additional,
    startNow: startOn.length,
    startOn,
    next: [
      "Assign disjoint parts within each worker's limits.",
      ...(reuse.length ? ["Reuse the listed threads with t3_thread_send."] : []),
      ...(additional
        ? [
            `Start ${startOn.length} more cloud sessions with delegate_task on the startOn accounts. Include the probe, then replan only the unassigned work. Check for shared pools and quota limits.`,
          ]
        : ["No new sessions needed."]),
    ].join(" "),
  };
}
