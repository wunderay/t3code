import { scopedProjectKey, scopeProjectRef } from "../environment/scoped.ts";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  repositoryGroupingDisplayNameOf,
  repositoryGroupingKeyOf,
  type ScopedProjectRef,
} from "@t3tools/contracts/environment";
import type { SidebarProjectGroupingMode, ClientSettings } from "@t3tools/contracts/settings";
import {
  fileBasename,
  isUncPath,
  isWindowsAbsolutePath,
  normalizeProjectPathForDispatch,
} from "@t3tools/shared/path";

import type { EnvironmentProject, EnvironmentThreadShell } from "./models.ts";
import { normalizeProjectPathForComparison, preferredPathSeparator } from "./projects.ts";
import { scratchProjectDefaultLabel } from "./scratchProjectTitle.ts";
import { mSource, msg, type M } from "gt-i18n";

const SCRATCH_PROJECT_SCOPE_KEY = "\0no-project";
const FOLDER_KEY_PREFIX = "\0folder:";

export interface ProjectGroupingSettings {
  readonly sidebarProjectGroupingMode: SidebarProjectGroupingMode;
  readonly sidebarProjectGroupingOverrides: Record<string, SidebarProjectGroupingMode>;
}

export type ProjectGroupingMode = SidebarProjectGroupingMode;

export interface ProjectGrouping extends ProjectGroupingSettings {
  /**
   * One repository folder is one project on every machine, even where the settings keep machines
   * apart. A project with no known repository goes by its folder name, unless only a "repository"
   * counts: where a namesake would be written to, or asked for what it cannot have.
   */
  readonly acrossMachines?: true | "repository";
}

/** How search and project pickers group, whatever the sidebar does. */
export const ACROSS_MACHINES: ProjectGrouping = {
  sidebarProjectGroupingMode: "repository_path",
  sidebarProjectGroupingOverrides: {},
  acrossMachines: true,
};

export function selectProjectGroupingSettings(settings: ClientSettings): ProjectGroupingSettings {
  return {
    sidebarProjectGroupingMode: settings.sidebarProjectGroupingMode,
    sidebarProjectGroupingOverrides: settings.sidebarProjectGroupingOverrides,
  };
}

function uniqueNonEmptyValues(values: ReadonlyArray<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const unique: string[] = [];
  for (const value of values) {
    const trimmed = value?.trim();
    if (!trimmed || seen.has(trimmed)) {
      continue;
    }
    seen.add(trimmed);
    unique.push(trimmed);
  }
  return unique;
}

function deriveRepositoryRelativeProjectPath(
  project: Pick<EnvironmentProject, "workspaceRoot" | "repositoryIdentity">,
): string | null {
  const rootPath = project.repositoryIdentity?.rootPath?.trim();
  return rootPath ? deriveRelativeFolder(project.workspaceRoot, rootPath) : null;
}

/** The folder's path inside `rootPath`, empty for the root itself, or `null` outside it. */
function deriveRelativeFolder(workspaceRoot: string, rootPath: string): string | null {
  const normalizedProjectPath = normalizeProjectPathForComparison(workspaceRoot);
  // Git for Windows reports UNC roots as `//server/share`; fold that to the backslash form only
  // for a UNC project path, so POSIX `//` roots and incomplete `//host` roots stay as-is.
  const normalizedRootPath = normalizeProjectPathForComparison(
    isUncPath(normalizedProjectPath) && /^\/\/[^/\\]+\/[^/\\]+/.test(rootPath)
      ? `\\\\${rootPath.slice(2)}`
      : rootPath,
  );
  if (normalizedProjectPath.length === 0 || normalizedRootPath.length === 0) {
    return null;
  }

  if (normalizedProjectPath === normalizedRootPath) {
    return "";
  }

  const separator = preferredPathSeparator(normalizedRootPath);
  // A volume root such as `/` or `d:\` already ends with its separator.
  const rootPrefix = normalizedRootPath.endsWith(separator)
    ? normalizedRootPath
    : `${normalizedRootPath}${separator}`;
  if (!normalizedProjectPath.startsWith(rootPrefix)) {
    return null;
  }

  const relativePath = normalizedProjectPath.slice(rootPrefix.length);
  return separator === "\\" ? relativePath.replaceAll("\\", "/") : relativePath;
}

/** The project's workspace root is its repository's git top-level, not a sub-folder. */
export function isRepositoryRootProject(
  project: Pick<EnvironmentProject, "workspaceRoot" | "repositoryIdentity">,
): boolean {
  return deriveRepositoryRelativeProjectPath(project) === "";
}

/** The project's repository with its folder inside it, or `null` without a known repository. */
export function repositoryProjectPath(
  project: Pick<EnvironmentProject, "workspaceRoot" | "repositoryIdentity">,
): string | null {
  const identity = project.repositoryIdentity;
  const repository = identity && (repositoryGroupingDisplayNameOf(identity) ?? identity.name);
  if (!repository) return null;
  const folder = deriveRepositoryRelativeProjectPath(project);
  if (!folder) return repository;
  return `${repository}/${repositoryFolderSpelling(project, folder)}`;
}

/** A copy's machine, with its path when only its folder's name joins it to the others. */
export function projectCopyPlace(
  copy: EnvironmentProject,
  copies: ReadonlyArray<EnvironmentProject>,
  machine: string,
): string {
  return copies.length > 1 && copy.repositoryIdentity == null
    ? `${machine} · ${copy.workspaceRoot}`
    : machine;
}

/** The machines that hold an open copy, by name. */
export function projectMachines<TProject extends EnvironmentProject>(
  copies: ReadonlyArray<TProject>,
  machineLabelOf: (copy: TProject) => string | null | undefined,
): string {
  const open = copies.filter(isPickableProjectMember);
  const machines = new Set(
    open.map((copy) => projectCopyPlace(copy, open, machineLabelOf(copy) ?? copy.environmentId)),
  );
  return [...machines].sort((left, right) => left.localeCompare(right)).join(", ");
}

/** One copy's path, or what several share: their folder in the repository and their machines. */
export function projectPlace<TProject extends EnvironmentProject>(
  group: {
    readonly title: string;
    readonly representative: EnvironmentProject;
    readonly projects: ReadonlyArray<TProject>;
  },
  machineLabelOf: (copy: TProject) => string | null | undefined,
): string {
  const copies = group.projects.filter(isPickableProjectMember);
  if (copies.length === 1) return copies[0]!.workspaceRoot;
  const repository = repositoryProjectPath(group.representative);
  return [
    ...(repository === null || repository === group.title ? [] : [repository]),
    projectMachines(copies, machineLabelOf),
  ].join(" · ");
}

/** Both projects have a known repository identity, and it is the same one. */
export function isSameRepository(
  left: EnvironmentProject | null,
  right: EnvironmentProject | null,
): boolean {
  return (
    left?.repositoryIdentity != null &&
    right?.repositoryIdentity != null &&
    repositoryGroupingKeyOf(left.repositoryIdentity) ===
      repositoryGroupingKeyOf(right.repositoryIdentity)
  );
}

/** A workspace root's folder name on any host OS. Empty placeholder roots and drive roots have none. */
function workspaceFolderName(workspaceRoot: string): string | null {
  return /^(?:[a-zA-Z]:)?[/\\]*$/.test(workspaceRoot) ? null : fileBasename(workspaceRoot);
}

function folderGroupKey(workspaceRoot: string): string | null {
  const name = workspaceFolderName(workspaceRoot);
  return name === null ? null : `${FOLDER_KEY_PREFIX}${foldFolderName(name)}`;
}

type RepositoryFolderProject = Pick<EnvironmentProject, "workspaceRoot" | "repositoryIdentity">;

/** The folder as its machine spells it: Windows paths are compared lowercased. */
function repositoryFolderSpelling(project: RepositoryFolderProject, folder: string): string {
  return folder === ""
    ? folder
    : normalizeProjectPathForDispatch(project.workspaceRoot)
        .slice(-folder.length)
        .replaceAll("\\", "/");
}

/**
 * Ranks a candidate against `project`'s folder inside its repository: 2 for the same folder, 1 for
 * one that differs only in letter case next to a Windows machine, which has no case, 0 otherwise.
 * Null when `project`'s folder is unknown.
 */
function repositoryFolderMatcher(project: RepositoryFolderProject) {
  const folder = deriveRepositoryRelativeProjectPath(project);
  if (folder === null) return null;
  const windows = isWindowsAbsolutePath(project.workspaceRoot.trim());
  const folded = folder.toLowerCase();
  const spelling = windows ? repositoryFolderSpelling(project, folder) : folder;
  return (candidate: RepositoryFolderProject): 0 | 1 | 2 => {
    const other = deriveRepositoryRelativeProjectPath(candidate);
    if (other === null) return 0;
    const otherWindows = isWindowsAbsolutePath(candidate.workspaceRoot.trim());
    if (!windows && !otherWindows) return other === folder ? 2 : 0;
    if (other.toLowerCase() !== folded) return 0;
    return (otherWindows ? repositoryFolderSpelling(candidate, other) : other) === spelling ? 2 : 1;
  };
}

/**
 * The open candidate in `project`'s repository at the same folder inside it, if there is one. A
 * folder spelled the same comes before one a Windows machine matches in another letter case.
 */
export function findSameRepositoryFolderProject<
  TProject extends RepositoryFolderProject & Pick<EnvironmentProject, "archivedAt">,
>(project: RepositoryFolderProject, candidates: ReadonlyArray<TProject>): TProject | undefined {
  const repositoryKey = project.repositoryIdentity
    ? repositoryGroupingKeyOf(project.repositoryIdentity)
    : null;
  const rankFolder = repositoryKey === null ? null : repositoryFolderMatcher(project);
  if (rankFolder === null) return undefined;
  let caseless: TProject | undefined;
  for (const candidate of candidates) {
    if (
      !isPickableProjectMember(candidate) ||
      candidate.repositoryIdentity == null ||
      repositoryGroupingKeyOf(candidate.repositoryIdentity) !== repositoryKey
    )
      continue;
    const rank = rankFolder(candidate);
    if (rank === 2) return candidate;
    if (rank === 1) caseless ??= candidate;
  }
  return caseless;
}

/** A group's default checkout for new threads: its repository root, else its first member. */
export function selectGroupDefaultProject<
  TProject extends Pick<EnvironmentProject, "workspaceRoot" | "repositoryIdentity">,
>(projects: ReadonlyArray<TProject>): TProject | undefined {
  if (projects.length < 2) return projects[0];
  return projects.find(isRepositoryRootProject) ?? projects[0];
}

/**
 * The members a group's icon falls back to, in order, when its representative has no icon.
 * A repository root often has none while a project nested in it does.
 */
export function groupIconFallbacks<
  TProject extends Pick<EnvironmentProject, "environmentId" | "id">,
>(members: ReadonlyArray<TProject>, representative: Pick<TProject, "environmentId" | "id">) {
  return members.filter(
    (member) =>
      member.environmentId !== representative.environmentId || member.id !== representative.id,
  );
}

/**
 * The members whose icons a checkout's rows fall back to, in the order its group's own row tries
 * them: the representative first, then the rest, never the checkout itself.
 */
/** Whether two fallback lists name the same projects in order, so a rebuilt list need not re-render. */
export function sameProjects<TProject>(
  left: ReadonlyArray<TProject> | undefined,
  right: ReadonlyArray<TProject> | undefined,
) {
  if (left === right) return true;
  if (left === undefined || right === undefined || left.length !== right.length) return false;
  return left.every((project, index) => project === right[index]);
}

export function memberIconFallbacks<
  TProject extends Pick<EnvironmentProject, "environmentId" | "id">,
>(
  members: ReadonlyArray<TProject>,
  representative: Pick<TProject, "environmentId" | "id">,
  member: Pick<TProject, "environmentId" | "id">,
) {
  const others = groupIconFallbacks(members, member);
  const first = others.find(
    (candidate) =>
      candidate.environmentId === representative.environmentId &&
      candidate.id === representative.id,
  );
  return first ? [first, ...others.filter((candidate) => candidate !== first)] : others;
}

export function derivePhysicalProjectKeyFromPath(environmentId: string, cwd: string): string {
  return `${environmentId}:${normalizeProjectPathForComparison(cwd)}`;
}

export function derivePhysicalProjectKey(
  project: Pick<EnvironmentProject, "environmentId" | "workspaceRoot">,
): string {
  return derivePhysicalProjectKeyFromPath(project.environmentId, project.workspaceRoot);
}

function deriveProjectGroupingOverrideKey(
  project: Pick<EnvironmentProject, "environmentId" | "workspaceRoot">,
): string {
  return derivePhysicalProjectKey(project);
}

export function getProjectOrderKey(
  project: Pick<EnvironmentProject, "environmentId" | "workspaceRoot">,
): string {
  return derivePhysicalProjectKey(project);
}

function resolveProjectGroupingMode(
  project: Pick<EnvironmentProject, "environmentId" | "workspaceRoot">,
  settings: ProjectGroupingSettings,
): SidebarProjectGroupingMode {
  return (
    settings.sidebarProjectGroupingOverrides?.[deriveProjectGroupingOverrideKey(project)] ??
    settings.sidebarProjectGroupingMode
  );
}

function deriveRepositoryScopedKey(
  project: Pick<EnvironmentProject, "workspaceRoot" | "repositoryIdentity">,
  groupingMode: SidebarProjectGroupingMode,
): string | null {
  const canonicalKey = project.repositoryIdentity
    ? repositoryGroupingKeyOf(project.repositoryIdentity)
    : null;
  // A NUL reserves the scratch key namespace outside valid repository identities.
  if (!canonicalKey || canonicalKey.includes("\0")) {
    return null;
  }

  if (groupingMode === "repository") {
    return canonicalKey;
  }

  const relativeProjectPath = deriveRepositoryRelativeProjectPath(project);
  if (relativeProjectPath === null) {
    return canonicalKey;
  }

  return relativeProjectPath.length === 0
    ? canonicalKey
    : `${canonicalKey}::${relativeProjectPath}`;
}

function deriveLogicalProjectKey(
  project: Pick<
    EnvironmentProject,
    "environmentId" | "id" | "workspaceRoot" | "repositoryIdentity" | "isScratch"
  >,
  options?: {
    readonly groupingMode?: SidebarProjectGroupingMode;
    readonly groupScratchProjects?: boolean;
  },
): string {
  if (options?.groupScratchProjects && project.isScratch) return SCRATCH_PROJECT_SCOPE_KEY;
  const groupingMode = options?.groupingMode ?? "repository";
  if (groupingMode === "separate") {
    return derivePhysicalProjectKey(project);
  }

  return (
    deriveRepositoryScopedKey(project, groupingMode) ??
    derivePhysicalProjectKey(project) ??
    scopedProjectKey(scopeProjectRef(project.environmentId, project.id))
  );
}

export function deriveLogicalProjectKeyFromSettings(
  project: Pick<
    EnvironmentProject,
    "environmentId" | "id" | "workspaceRoot" | "repositoryIdentity" | "isScratch"
  >,
  settings: ProjectGroupingSettings,
  options?: { readonly groupScratchProjects?: boolean },
): string {
  return deriveLogicalProjectKey(project, {
    groupingMode: resolveProjectGroupingMode(project, settings),
    groupScratchProjects: options?.groupScratchProjects ?? false,
  });
}

/** The checkout a new thread in `project`'s group starts in on its environment: the group's root. */
export function resolveGroupDefaultProject<TProject extends EnvironmentProject>(
  project: TProject,
  projects: ReadonlyArray<TProject>,
  settings: ProjectGroupingSettings,
): TProject {
  const groupKey = deriveLogicalProjectKeyFromSettings(project, settings);
  return (
    projects.find(
      (candidate) =>
        candidate.environmentId === project.environmentId &&
        isRepositoryRootProject(candidate) &&
        deriveLogicalProjectKeyFromSettings(candidate, settings) === groupKey,
    ) ?? project
  );
}

/** Every open copy of `project` on every machine, `project` itself included. */
export function projectCopiesAcrossMachines<TProject extends EnvironmentProject>(
  project: TProject,
  projects: ReadonlyArray<TProject>,
  options: { readonly sameFolder: boolean } = { sameFolder: true },
): TProject[] {
  const resolved = resolvePhysicalProjects(projects, ACROSS_MACHINES);
  const physicalKey = derivePhysicalProjectKey(project);
  const key = resolved.get(physicalKey)?.logicalKey;
  const others = [...resolved.values()].flatMap((entry) =>
    entry.logicalKey === key &&
    entry.physicalProjectKey !== physicalKey &&
    isPickableProjectMember(entry.winner)
      ? [entry.winner]
      : [],
  );
  if (!options.sameFolder || others.length < 2) return [project, ...others];
  // Keep every checkout selectable. A keyboard switch uses the first one on the destination.
  const first = new Set(selectGroupProjectPerEnvironment(project, others, null, options));
  return [...first, ...others.filter((copy) => !first.has(copy))];
}

/**
 * The copy of a picked project a new thread starts in: the current one, else a connected
 * machine's, trying the current machine, then the last used copy, then the preferred one.
 */
export function selectNewThreadProject<TProject extends EnvironmentProject>(input: {
  readonly copies: ReadonlyArray<TProject>;
  readonly current: ScopedProjectRef | null;
  readonly preferred: Pick<EnvironmentProject, "environmentId" | "id">;
  readonly connectedEnvironmentIds: ReadonlySet<EnvironmentId>;
  readonly threads: ReadonlyArray<
    Pick<EnvironmentThreadShell, "environmentId" | "projectId" | "updatedAt">
  >;
}): TProject | undefined {
  const open = input.copies.filter(isPickableProjectMember);
  const current = open.find(
    (project) =>
      project.environmentId === input.current?.environmentId &&
      project.id === input.current.projectId,
  );
  if (current || open.length < 2) return current ?? open[0];
  const lastUsedAt = new Map(
    open.map((project) => [
      scopedProjectKey(scopeProjectRef(project.environmentId, project.id)),
      0,
    ]),
  );
  for (const thread of input.threads) {
    const key = scopedProjectKey(scopeProjectRef(thread.environmentId, thread.projectId));
    const known = lastUsedAt.get(key);
    if (known !== undefined) lastUsedAt.set(key, Math.max(known, Date.parse(thread.updatedAt)));
  }
  const rank = (project: TProject) => [
    Number(input.connectedEnvironmentIds.has(project.environmentId)),
    Number(project.environmentId === input.current?.environmentId),
    lastUsedAt.get(scopedProjectKey(scopeProjectRef(project.environmentId, project.id))) ?? 0,
    Number(
      project.environmentId === input.preferred.environmentId && project.id === input.preferred.id,
    ),
  ];
  return open.reduce((best, project) => {
    const candidate = rank(project);
    const leading = rank(best);
    const decisive = candidate.findIndex((value, index) => value !== leading[index]);
    return decisive !== -1 && candidate[decisive]! > leading[decisive]! ? project : best;
  });
}

/**
 * `project`'s group on each machine that has a member of it: `project` on its own machine and the
 * machine's first member elsewhere. With `sameFolder`, for an unsent chat that may move there, an
 * open member at `project`'s folder of the repository comes before that first member.
 */
export function selectGroupProjectPerEnvironment<TProject extends EnvironmentProject>(
  project: TProject,
  projects: ReadonlyArray<TProject>,
  settings: ProjectGroupingSettings | null,
  options: { readonly sameFolder: boolean },
): TProject[] {
  // The cross-machine picker supplies an already resolved group, including older servers.
  const key = settings && deriveLogicalProjectKeyFromSettings(project, settings);
  const byMachine = new Map<EnvironmentId, TProject[]>();
  for (const candidate of projects) {
    if (candidate.environmentId === project.environmentId) continue;
    if (settings && deriveLogicalProjectKeyFromSettings(candidate, settings) !== key) continue;
    const onMachine = byMachine.get(candidate.environmentId);
    if (onMachine) onMachine.push(candidate);
    else byMachine.set(candidate.environmentId, [candidate]);
  }
  const selected = [project];
  for (const candidates of byMachine.values()) {
    const same = options.sameFolder
      ? findSameRepositoryFolderProject(project, candidates)
      : undefined;
    selected.push(same ?? candidates[0]!);
  }
  return selected;
}

export function resolveScratchProjectScopeKey(
  key: string | null,
  projects: ReadonlyArray<
    Pick<
      EnvironmentProject,
      "environmentId" | "id" | "workspaceRoot" | "repositoryIdentity" | "isScratch"
    >
  >,
  settings: ProjectGroupingSettings = {
    sidebarProjectGroupingMode: "repository",
    sidebarProjectGroupingOverrides: {},
  },
): string | null {
  if (key === null || key === SCRATCH_PROJECT_SCOPE_KEY) return key;
  if (
    projects.some(
      (project) =>
        deriveLogicalProjectKeyFromSettings(project, settings, { groupScratchProjects: true }) ===
        key,
    )
  ) {
    return key;
  }
  return projects.some((project) => {
    if (!project.isScratch) return false;
    const mode = resolveProjectGroupingMode(project, settings);
    return (
      derivePhysicalProjectKey(project) === key ||
      (mode !== "separate" && deriveRepositoryScopedKey(project, mode) === key)
    );
  })
    ? SCRATCH_PROJECT_SCOPE_KEY
    : key;
}

/**
 * The shown group a saved filter key stands for. The key follows from the copies present, so a
 * machine filter, a copy that gained a remote or another grouping can leave it naming no group;
 * the projects it named among all of them then find theirs.
 */
export function resolveSavedProjectGroup<TGroup>(input: {
  readonly key: string;
  readonly groups: ReadonlyArray<TGroup>;
  readonly keyOf: (group: TGroup) => string;
  readonly projectsOf: (group: TGroup) => ReadonlyArray<EnvironmentProject>;
  readonly allProjects: ReadonlyArray<EnvironmentProject>;
  readonly settings: ProjectGroupingSettings;
}): TGroup | undefined {
  const { key, groups, settings } = input;
  const exact = groups.find((group) => input.keyOf(group) === key);
  if (exact) return exact;
  const resolved = [
    ...resolvePhysicalProjects(input.allProjects, { ...settings, acrossMachines: true }).values(),
  ];
  const named = resolved.filter(
    ({ logicalKey, winner }) =>
      logicalKey === key || deriveLogicalProjectKeyFromSettings(winner, settings) === key,
  );
  const namesakes = resolved.filter(
    ({ winner }) => !winner.isScratch && folderGroupKey(winner.workspaceRoot) === key,
  );
  const members =
    named.length > 0 || new Set(namesakes.map((entry) => entry.logicalKey)).size !== 1
      ? named
      : namesakes;
  const memberKeys = new Set(members.map((entry) => entry.physicalProjectKey));
  return groups.find((group) =>
    input.projectsOf(group).some((project) => memberKeys.has(derivePhysicalProjectKey(project))),
  );
}

export function isSubfolderOfRepositoryGroup(
  groupKey: string,
  member: Pick<EnvironmentProject, "repositoryIdentity" | "workspaceRoot">,
): boolean {
  return (
    member.repositoryIdentity != null &&
    groupKey === repositoryGroupingKeyOf(member.repositoryIdentity) &&
    Boolean(deriveRepositoryRelativeProjectPath(member))
  );
}

/** Each checkout's name in a thread row: its group's, except a subfolder, which keeps its own title. */
export function projectDisplayNamesByKey(
  projects: ReadonlyArray<EnvironmentProject>,
  groups: ReadonlyArray<Pick<ProjectGroup, "key" | "label" | "memberProjectRefs">>,
): ReadonlyMap<string, string> {
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  return new Map(
    groups.flatMap((group) =>
      group.memberProjectRefs.map((ref) => {
        const key = `${ref.environmentId}:${ref.projectId}` as const;
        const project = projectByKey.get(key);
        return [
          key,
          project && isSubfolderOfRepositoryGroup(group.key, project) ? project.title : group.label,
        ] as const;
      }),
    ),
  );
}

function singleGroupRenameTitle(
  groupKey: string,
  members: ReadonlyArray<
    Pick<EnvironmentProject, "title" | "hasCustomTitle" | "repositoryIdentity" | "workspaceRoot">
  >,
): string | null {
  // A rename reaches only the checkouts that exist at that moment; one added later, on any
  // environment, still has its folder title. A renamed subfolder doesn't name the repository.
  const renamedTitles = uniqueNonEmptyValues(
    members
      .filter(
        (member) =>
          member.hasCustomTitle === true && !isSubfolderOfRepositoryGroup(groupKey, member),
      )
      .map((member) => member.title),
  );
  return renamedTitles.length === 1 ? renamedTitles[0]! : null;
}

export function deriveProjectGroupLabel(input: {
  readonly groupKey: string;
  readonly representative: Pick<EnvironmentProject, "title" | "repositoryIdentity">;
  readonly members: ReadonlyArray<
    Pick<EnvironmentProject, "title" | "hasCustomTitle" | "repositoryIdentity" | "workspaceRoot">
  >;
}): string {
  const renamedTitle = singleGroupRenameTitle(input.groupKey, input.members);
  if (renamedTitle !== null) {
    return renamedTitle;
  }
  // A subfolder group is named for its folder, never for the repository around it.
  if (
    input.members.some(
      ({ repositoryIdentity }) =>
        repositoryIdentity != null &&
        input.groupKey.startsWith(`${repositoryGroupingKeyOf(repositoryIdentity)}::`),
    )
  ) {
    return input.representative.title;
  }
  const sharedTitles = uniqueNonEmptyValues(input.members.map((member) => member.title));
  const sharedDisplayNames = uniqueNonEmptyValues(
    input.members.map((member) =>
      member.repositoryIdentity ? repositoryGroupingDisplayNameOf(member.repositoryIdentity) : null,
    ),
  );
  const sharedRepositoryNames = uniqueNonEmptyValues(
    input.members.map((member) => member.repositoryIdentity?.name),
  );
  const sharedTitle = sharedTitles[0];
  if (
    sharedTitles.length === 1 &&
    sharedTitle !== undefined &&
    (input.members.some((member) => member.hasCustomTitle === true) ||
      (!sharedDisplayNames.includes(sharedTitle) && !sharedRepositoryNames.includes(sharedTitle)))
  ) {
    return sharedTitle;
  }
  if (sharedDisplayNames.length === 1) {
    return sharedDisplayNames[0]!;
  }

  if (sharedRepositoryNames.length === 1) {
    return sharedRepositoryNames[0]!;
  }

  // A whole-repository group is named for the repository, not one member's folder:
  // clones can disagree on its casing.
  const representativeIdentity = input.representative.repositoryIdentity;
  if (
    representativeIdentity &&
    input.groupKey === repositoryGroupingKeyOf(representativeIdentity)
  ) {
    return (
      repositoryGroupingDisplayNameOf(representativeIdentity) ??
      representativeIdentity.name ??
      input.representative.title
    );
  }
  return input.representative.title;
}

export interface ProjectGroupMember<TProject extends EnvironmentProject = EnvironmentProject> {
  readonly physicalProjectKey: string;
  readonly project: TProject;
}

export interface ProjectGroup<TProject extends EnvironmentProject = EnvironmentProject> {
  readonly key: string;
  readonly label: string;
  readonly representative: TProject;
  readonly members: ReadonlyArray<ProjectGroupMember<TProject>>;
  readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
  /** Clients write every member together. When members still disagree, the project stays visible. */
  readonly pinned: boolean;
  readonly archived: boolean;
}

/** The groups a project picker offers: archived groups left out, pinned ones first. */
export function pickableProjectGroups<
  TGroup extends { readonly pinned: boolean; readonly archived: boolean },
>(groups: ReadonlyArray<TGroup>): TGroup[] {
  const open = groups.filter((group) => !group.archived);
  return [...open.filter((group) => group.pinned), ...open.filter((group) => !group.pinned)];
}

export function isPickableProjectMember(member: Pick<EnvironmentProject, "archivedAt">): boolean {
  return member.archivedAt == null;
}

/** Whether a thread can move to this project. Its own project counts only from a worktree. */
export function isMoveThreadTarget(
  project: Pick<EnvironmentProject, "id" | "environmentId" | "archivedAt">,
  environmentId: EnvironmentId,
  thread: Pick<EnvironmentThreadShell, "projectId" | "worktreePath"> | null | undefined,
): boolean {
  return (
    project.environmentId === environmentId &&
    isPickableProjectMember(project) &&
    (project.id !== thread?.projectId || thread.worktreePath !== null)
  );
}

function projectFreshnessTime(project: EnvironmentProject): number {
  const updatedAtTime = Date.parse(project.updatedAt);
  if (Number.isFinite(updatedAtTime)) {
    return updatedAtTime;
  }
  const createdAtTime = Date.parse(project.createdAt);
  return Number.isFinite(createdAtTime) ? createdAtTime : 0;
}

function shouldReplacePhysicalProjectWinner<TProject extends EnvironmentProject>(
  existing: TProject,
  candidate: TProject,
): boolean {
  const freshnessDelta = projectFreshnessTime(candidate) - projectFreshnessTime(existing);
  return freshnessDelta > 0 || (freshnessDelta === 0 && candidate.id > existing.id);
}

function selectProjectIdentitySource<TProject extends EnvironmentProject>(
  projects: ReadonlyArray<TProject>,
  winner: TProject,
): TProject {
  if (winner.repositoryIdentity !== null) {
    return winner;
  }

  let freshestIdentifiedProject: TProject | null = null;
  for (const project of projects) {
    if (project.repositoryIdentity === null) {
      continue;
    }
    if (
      freshestIdentifiedProject === null ||
      shouldReplacePhysicalProjectWinner(freshestIdentifiedProject, project)
    ) {
      freshestIdentifiedProject = project;
    }
  }
  return freshestIdentifiedProject ?? winner;
}

interface ResolvedPhysicalProject<TProject extends EnvironmentProject> {
  readonly physicalProjectKey: string;
  readonly winner: TProject;
  readonly identitySource: TProject;
  readonly logicalKey: string;
}

// Windows paths compare in lower case, so a folder's case must not split it from other machines.
const foldFolderName = (name: string) => name.normalize("NFC").toLowerCase();

/**
 * Older servers name a project's repository but not its root, so a folder inside it would pass for
 * the whole. The machine's other such copies tell: one inside another is that folder of it, and of
 * those side by side only the one named after the repository is the root.
 */
function inferRepositoryFolder(
  workspaceRoot: string,
  repository: string,
  copies: ReadonlyArray<string>,
): string | null {
  const inside = copies.flatMap((copy) => deriveRelativeFolder(workspaceRoot, copy) || []);
  if (inside.length > 0) return inside.reduce((a, b) => (b.length > a.length ? b : a));
  const folder = foldFolderName(workspaceFolderName(workspaceRoot) ?? "");
  return folder === foldFolderName(repository.slice(repository.lastIndexOf("/") + 1)) ||
    copies.every(
      (copy) =>
        deriveRelativeFolder(copy, workspaceRoot) !== null ||
        foldFolderName(workspaceFolderName(copy) ?? "") === folder,
    )
    ? ""
    : null;
}

/**
 * Folder names decide only where they are unambiguous: a machine's two folders of one name stay
 * apart, and a name that two known repositories share joins neither.
 */
function deriveAcrossMachinesKeys(
  entries: ReadonlyArray<{
    readonly physicalProjectKey: string;
    readonly identitySource: EnvironmentProject;
  }>,
  byFolderName: boolean,
): Map<string, string> {
  const keys = new Map<string, string>();
  const repositoriesByFolder = new Map<string, Set<string>>();
  const machinesByRepository = new Map<string, Set<EnvironmentId>>();
  const unidentifiedByFolder = new Map<string, Array<(typeof entries)[number]>>();
  const rootlessCopies = new Map<string, string[]>();
  const add = <T>(map: Map<string, Set<T>>, key: string, value: T) =>
    map.set(key, (map.get(key) ?? new Set<T>()).add(value));

  const repositoryOf = (project: EnvironmentProject) =>
    project.isScratch ? null : deriveRepositoryScopedKey(project, "repository");
  const machineRepository = (project: EnvironmentProject, repository: string) =>
    `${project.environmentId}\0${repository}`;

  for (const { identitySource: project } of entries) {
    const repository = repositoryOf(project);
    if (repository === null || project.repositoryIdentity?.rootPath) continue;
    const machine = machineRepository(project, repository);
    rootlessCopies.set(machine, [...(rootlessCopies.get(machine) ?? []), project.workspaceRoot]);
  }
  for (const entry of entries) {
    const { identitySource: project, physicalProjectKey } = entry;
    const folderName = workspaceFolderName(project.workspaceRoot);
    const folder = folderName === null ? null : foldFolderName(folderName);
    const repository = repositoryOf(project);
    if (repository !== null) {
      const path = project.repositoryIdentity?.rootPath
        ? (deriveRepositoryRelativeProjectPath(project) ?? "")
        : inferRepositoryFolder(
            project.workspaceRoot,
            repository,
            rootlessCopies.get(machineRepository(project, repository))!,
          );
      if (path === null) {
        keys.set(physicalProjectKey, physicalProjectKey);
        continue;
      }
      const key = path === "" ? repository : `${repository}::${foldFolderName(path)}`;
      keys.set(physicalProjectKey, key);
      add(machinesByRepository, key, project.environmentId);
      if (folder !== null) add(repositoriesByFolder, folder, key);
    } else if (folder === null || project.isScratch || !byFolderName) {
      keys.set(physicalProjectKey, physicalProjectKey);
    } else {
      unidentifiedByFolder.set(folder, [...(unidentifiedByFolder.get(folder) ?? []), entry]);
    }
  }
  for (const [folder, namesakes] of unidentifiedByFolder) {
    const repositories = [...(repositoriesByFolder.get(folder) ?? [])];
    const repository = repositories.length === 1 ? repositories[0]! : null;
    for (const { identitySource: project, physicalProjectKey } of namesakes) {
      const alone =
        namesakes.filter((other) => other.identitySource.environmentId === project.environmentId)
          .length === 1;
      keys.set(
        physicalProjectKey,
        !alone
          ? physicalProjectKey
          : repository !== null && !machinesByRepository.get(repository)?.has(project.environmentId)
            ? repository
            : `${FOLDER_KEY_PREFIX}${folder}`,
      );
    }
  }
  return keys;
}

/** Joins what the settings keep apart by machine, without splitting a repository they group. */
function joinMachines<
  TEntry extends Omit<ResolvedPhysicalProject<EnvironmentProject>, "logicalKey">,
>(
  entries: ReadonlyArray<TEntry>,
  settings: ProjectGrouping,
  settingsKeyOf: (entry: TEntry) => string,
): (entry: TEntry) => string {
  const keys = deriveAcrossMachinesKeys(entries, settings.acrossMachines === true);
  const repositories = new Map<string, string>();
  for (const entry of entries) {
    if (
      entry.identitySource.repositoryIdentity &&
      !entry.identitySource.isScratch &&
      resolveProjectGroupingMode(entry.winner, settings) === "repository"
    ) {
      repositories.set(keys.get(entry.physicalProjectKey)!, settingsKeyOf(entry));
    }
  }
  return (entry) => {
    const key = keys.get(entry.physicalProjectKey)!;
    return repositories.get(key) ?? key;
  };
}

function resolvePhysicalProjects<TProject extends EnvironmentProject>(
  projects: ReadonlyArray<TProject>,
  settings: ProjectGrouping,
  groupScratchProjects = false,
): Map<string, ResolvedPhysicalProject<TProject>> {
  const projectsByPhysicalKey = new Map<string, TProject[]>();
  for (const project of projects) {
    const physicalProjectKey = derivePhysicalProjectKey(project);
    const existing = projectsByPhysicalKey.get(physicalProjectKey);
    if (existing) {
      existing.push(project);
    } else {
      projectsByPhysicalKey.set(physicalProjectKey, [project]);
    }
  }

  const entries = Array.from(projectsByPhysicalKey, ([physicalProjectKey, physicalProjects]) => {
    const winner = physicalProjects.reduce((current, candidate) =>
      shouldReplacePhysicalProjectWinner(current, candidate) ? candidate : current,
    );
    const identitySource = selectProjectIdentitySource(physicalProjects, winner);
    return { physicalProjectKey, winner, identitySource };
  });
  const settingsKeyOf = ({ winner, identitySource }: (typeof entries)[number]) =>
    deriveLogicalProjectKey(identitySource, {
      groupingMode: resolveProjectGroupingMode(winner, settings),
    });
  const keyOf = settings.acrossMachines
    ? joinMachines(entries, settings, settingsKeyOf)
    : settingsKeyOf;
  return new Map(
    entries.map((entry) => [
      entry.physicalProjectKey,
      {
        ...entry,
        logicalKey:
          groupScratchProjects && entry.identitySource.isScratch
            ? SCRATCH_PROJECT_SCOPE_KEY
            : keyOf(entry),
      },
    ]),
  );
}

function memberWithResolvedIdentity<TProject extends EnvironmentProject>(
  entry: ResolvedPhysicalProject<TProject>,
): Pick<EnvironmentProject, "title" | "hasCustomTitle" | "repositoryIdentity" | "workspaceRoot"> {
  return {
    title: entry.winner.title,
    hasCustomTitle: entry.winner.hasCustomTitle,
    repositoryIdentity: entry.identitySource.repositoryIdentity,
    workspaceRoot: entry.winner.workspaceRoot,
  };
}

export function buildProjectGroups<TProject extends EnvironmentProject>(
  input: {
    readonly projects: ReadonlyArray<TProject>;
    readonly settings: ProjectGrouping;
    readonly preferredEnvironmentId?: EnvironmentId | null;
    readonly groupScratchProjects?: boolean;
  },
  resolve: M = mSource,
): ReadonlyArray<ProjectGroup<TProject>> {
  const resolvedPhysicalProjects = resolvePhysicalProjects(
    input.projects,
    input.settings,
    input.groupScratchProjects ?? false,
  );
  const groupedMembers = new Map<string, ResolvedPhysicalProject<TProject>[]>();
  for (const entry of resolvedPhysicalProjects.values()) {
    const existing = groupedMembers.get(entry.logicalKey);
    if (existing) {
      existing.push(entry);
    } else {
      groupedMembers.set(entry.logicalKey, [entry]);
    }
  }

  const projectRefsByLogicalKey = new Map<string, ScopedProjectRef[]>();
  const seenProjectRefs = new Set<string>();
  for (const project of input.projects) {
    const physicalProjectKey = derivePhysicalProjectKey(project);
    const logicalKey = resolvedPhysicalProjects.get(physicalProjectKey)!.logicalKey;
    const projectRefKey = scopedProjectKey(scopeProjectRef(project.environmentId, project.id));
    if (seenProjectRefs.has(projectRefKey)) continue;
    seenProjectRefs.add(projectRefKey);
    const projectRef = scopeProjectRef(project.environmentId, project.id);
    const existing = projectRefsByLogicalKey.get(logicalKey);
    if (existing) {
      existing.push(projectRef);
    } else {
      projectRefsByLogicalKey.set(logicalKey, [projectRef]);
    }
  }

  const preferredEnvironmentId = input.preferredEnvironmentId ?? null;
  return Array.from(groupedMembers, ([key, entries]) => {
    const members: ProjectGroupMember<TProject>[] = entries.map(
      ({ physicalProjectKey, winner }) => ({
        physicalProjectKey,
        project: winner,
      }),
    );
    const projects = entries.map((entry) => entry.winner);
    const pickableProjects = projects.filter(isPickableProjectMember);
    const candidates = pickableProjects.length > 0 ? pickableProjects : projects;
    const representative =
      (preferredEnvironmentId
        ? selectGroupDefaultProject(
            candidates.filter((project) => project.environmentId === preferredEnvironmentId),
          )
        : undefined) ?? selectGroupDefaultProject(candidates)!;
    return {
      key,
      label:
        (input.groupScratchProjects && representative.isScratch
          ? resolve(msg("No project"))
          : scratchProjectDefaultLabel(representative, resolve)) ??
        (members.length > 1
          ? deriveProjectGroupLabel({
              groupKey: key,
              representative,
              members: entries.map(memberWithResolvedIdentity),
            })
          : representative.title),
      representative,
      members,
      memberProjectRefs: projectRefsByLogicalKey.get(key) ?? [],
      pinned: members.some((member) => member.project.pinnedAt != null),
      archived: pickableProjects.length === 0,
    };
  });
}

type ProjectGroupOrder = ReadonlyArray<{
  readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
  readonly pinned: boolean;
  readonly archived: boolean;
}>;

/** Whether two group orders rank every project the same, for atoms that recompute on each shell update. */
export function sameProjectGroupOrder(previous: ProjectGroupOrder, next: ProjectGroupOrder) {
  return (
    previous.length === next.length &&
    previous.every((group, index) => {
      const other = next[index]!;
      return (
        group.pinned === other.pinned &&
        group.archived === other.archived &&
        group.memberProjectRefs.length === other.memberProjectRefs.length &&
        group.memberProjectRefs.every(
          (ref, member) =>
            ref.environmentId === other.memberProjectRefs[member]!.environmentId &&
            ref.projectId === other.memberProjectRefs[member]!.projectId,
        )
      );
    })
  );
}

export function sortProjectsByGroupOrder<
  TProject extends { readonly id: string; readonly environmentId: string },
>(
  projects: ReadonlyArray<TProject>,
  groups: ReadonlyArray<{
    readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef>;
    readonly pinned: boolean;
    readonly archived: boolean;
  }>,
): TProject[] {
  const rankByProject = new Map<string, number>();
  pickableProjectGroups(groups).forEach((group, rank) => {
    for (const ref of group.memberProjectRefs) {
      const key = `${ref.environmentId}\0${ref.projectId}`;
      if (!rankByProject.has(key)) rankByProject.set(key, rank);
    }
  });
  const rankOf = (project: TProject) =>
    rankByProject.get(`${project.environmentId}\0${project.id}`) ?? groups.length;
  return projects
    .map((project) => ({ project, rank: rankOf(project) }))
    .sort((left, right) => left.rank - right.rank)
    .map(({ project }) => project);
}

export function resolveProjectDisplayTitle(
  project: EnvironmentProject,
  projects: ReadonlyArray<EnvironmentProject>,
  settings: ProjectGroupingSettings,
): string {
  if (project.hasCustomTitle === true || project.isScratch || projects.length <= 1) {
    return project.title;
  }
  const resolved = resolvePhysicalProjects(projects, settings);
  const target = resolved.get(derivePhysicalProjectKey(project));
  if (!target || isSubfolderOfRepositoryGroup(target.logicalKey, target.identitySource)) {
    return project.title;
  }
  const groupMembers: Array<
    Pick<EnvironmentProject, "title" | "hasCustomTitle" | "repositoryIdentity" | "workspaceRoot">
  > = [];
  for (const entry of resolved.values()) {
    if (entry.logicalKey !== target.logicalKey) continue;
    groupMembers.push(memberWithResolvedIdentity(entry));
  }
  if (groupMembers.length <= 1) {
    return project.title;
  }
  return singleGroupRenameTitle(target.logicalKey, groupMembers) ?? project.title;
}
