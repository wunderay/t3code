import { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind, ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import { T, useGT, Var } from "gt-react";
import {
  FolderPlusIcon,
  ListTreeIcon,
  CheckIcon,
  ChevronDownIcon,
  FolderXIcon,
} from "lucide-react";
import { useAtomValue } from "@effect/atom-react";
import { useRef, useState, createContext, use, type ReactNode } from "react";

import { openCommandPalette } from "~/commandPaletteBus";
import { shortcutLabelForCommand } from "~/keybindings";
import { primaryServerKeybindingsAtom } from "~/state/server";
import { useNewThreadHandler } from "~/hooks/useHandleNewThread";
import { useOrderWhileOpen } from "~/hooks/useOrderWhileOpen";
import { moveDraftToProject } from "~/lib/moveDraftToProject";
import { readNewThreadGroupProject, projectPlace } from "~/lib/newThreadProject";
import { useProjectPin } from "~/hooks/useProjectGroupUpdate";
import { useScratchProject } from "~/hooks/useScratchProject";
import { textDirection } from "~/textDirection";
import { isTriagePrompt } from "@t3tools/shared/triagePrompt";
import {
  groupIconFallbacks,
  isPickableProjectMember,
  pickableProjectGroups,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectPickerEntries,
  projectGroupsSpanEnvironments,
  type SidebarProjectPickerEntry,
  type SidebarProjectSnapshot,
} from "~/sidebarProjectGrouping";
import { useProjects } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { ProjectEnvironmentBadge } from "../ProjectEnvironmentBadge";
import { ProjectFavicon } from "../ProjectFavicon";
import { isProjectPinShortcut, ProjectPinButton } from "../ProjectPinButton";
import { useSortedProjectGroups } from "../CommandPaletteLookups";
import { useVirtualizedCombobox, VirtualizedComboboxList } from "../VirtualizedComboboxList";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "../ui/combobox";
import { Tooltip, TooltipPopup, TooltipScrollDismissArea, TooltipTrigger } from "../ui/tooltip";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { InlineButton } from "../ui/button";
import { DraftProjectName } from "./DraftProjectName";
import { DraftHeroProjectHeading } from "./DraftHeroProjectHeading";
import { TriageDraftHero } from "./TriageDraftHero";
import { useRouter } from "@tanstack/react-router";
import { MiddleTruncate } from "../ui/middle-truncate";
import {
  captureDraftProjectSelection,
  invalidateDraftProjectSelection,
} from "~/lib/draftProjectSelection";

const ADD_PROJECT_VALUE = "add-project";
const NO_PROJECT_VALUE = "no-project";
const DraftProjectPickerContext = createContext<{ header: ReactNode; hero: ReactNode }>({
  header: null,
  hero: null,
});
export function DraftProjectPicker({ variant = "hero" }: { variant?: "hero" | "header" }) {
  return use(DraftProjectPickerContext)[variant];
}

const EMPTY_STRING_LIST: readonly string[] = [];
const EMPTY_PICKER_ENTRY_MAP: ReadonlyMap<string, SidebarProjectPickerEntry> = new Map();

function identityKey(value: string) {
  return value;
}

interface DraftProjectPickerProps {
  readonly children: ReactNode;
  readonly draftId: DraftId | null;
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly activeProjectTitle: string | null;
}

export function DraftProjectPickerProvider({
  children,
  draftId,
  activeProjectRef,
  activeProjectTitle,
}: DraftProjectPickerProps) {
  const gt = useGT();
  const router = useRouter();
  const projects = useProjects();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  // A boolean, so typing in a draft does not re-render the hero.
  const isTriageDraftPrompt = useComposerDraftStore((store) =>
    draftId ? isTriagePrompt(store.getComposerDraft(draftId)?.prompt ?? "") : false,
  );
  const groupName = useComposerDraftStore((store) =>
    draftId ? (store.getDraftSession(draftId)?.group?.name ?? null) : null,
  );
  // A machine with Thread groups off starts the thread ungrouped, so the draft names no group.
  const sendsToGroup =
    environments.find((entry) => entry.environmentId === activeProjectRef?.environmentId)
      ?.serverConfig?.settings.threadGroupsEnabled === true;
  const openAddProject = () => {
    if (draftId) invalidateDraftProjectSelection(draftId);
    openCommandPalette({ open: "add-project", draftId });
  };
  const { scratchEnvironmentId, scratchWorkspaceRootFor, openScratchProject } = useScratchProject();
  const openProjectDraft = useNewThreadHandler();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);

  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectGroups = useSortedProjectGroups(environmentLabelById);
  const pickableGroups = pickableProjectGroups(projectGroups);
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  const environmentMachineById = new Map(
    environments.map(
      (environment) =>
        [
          environment.environmentId,
          resolveEnvironmentMachineKind(environment.serverConfig),
        ] as const,
    ),
  );
  const activeProjectGroup =
    activeProjectRef === null
      ? null
      : (projectGroups.find((group) =>
          group.memberProjectRefs.some(
            (projectRef) => scopedProjectKey(projectRef) === scopedProjectKey(activeProjectRef),
          ),
        ) ?? null);
  const hasResolvedProject = activeProjectTitle !== null;
  const canChooseProject = pickableGroups.some((group) =>
    group.memberProjects.some(isPickableProjectMember),
  );
  const activeProject =
    activeProjectRef === null
      ? null
      : (projects.find(
          (project) =>
            project.environmentId === activeProjectRef.environmentId &&
            project.id === activeProjectRef.projectId,
        ) ?? null);
  // The picker's name for it, so the project keeps its name whichever machine is chosen.
  const resolvedProjectTitle = activeProjectGroup?.displayName ?? activeProjectTitle;
  const scratchTargetEnvironmentId = scratchEnvironmentId(activeProjectRef?.environmentId ?? null);
  const scratchWorkspaceRoot = scratchWorkspaceRootFor(scratchTargetEnvironmentId);
  const isScratchDraft =
    activeProject !== null &&
    isScratchProject(activeProject, scratchWorkspaceRootFor(activeProject.environmentId));

  const activeProjectKey = isScratchDraft
    ? NO_PROJECT_VALUE
    : (activeProjectGroup?.projectKey ?? "");
  const selectProject = (project: (typeof projects)[number]) => {
    if (!draftId) {
      return;
    }
    invalidateDraftProjectSelection(draftId);
    if (
      activeProjectRef?.environmentId === project.environmentId &&
      activeProjectRef.projectId === project.id
    )
      return;
    if (!moveDraftToProject(draftId, project)) {
      const projectRef = scopeProjectRef(project.environmentId, project.id);
      const group = useComposerDraftStore.getState().getDraftSession(draftId)?.group;
      return group ? openProjectDraft(projectRef, { group }) : openProjectDraft(projectRef);
    }
  };
  const startScratch = async (): Promise<boolean> => {
    if (scratchTargetEnvironmentId === null || isScratchDraft) {
      return false;
    }
    using selection = captureDraftProjectSelection(draftId);
    const pathname = router.latestLocation.pathname;
    const project = await openScratchProject(scratchTargetEnvironmentId);
    if (!project || !selection.isCurrent() || router.latestLocation.pathname !== pathname) {
      return false;
    }
    await selectProject(project);
    return true;
  };

  const projectSelector = (variant: "header" | "hero") => (
    <DraftHeroProjectPicker
      variant={variant}
      pickableGroups={pickableGroups}
      activeProjectRef={activeProjectRef}
      activeProject={activeProject}
      activeProjectKey={activeProjectKey}
      resolvedProjectTitle={resolvedProjectTitle}
      isScratchDraft={isScratchDraft}
      showProjectEnvironments={showProjectEnvironments}
      primaryEnvironmentId={primaryEnvironmentId}
      environmentMachineById={environmentMachineById}
      keybindings={keybindings}
      scratchWorkspaceRootFor={scratchWorkspaceRootFor}
      canStartScratch={scratchWorkspaceRoot !== null}
      onStartScratch={startScratch}
      onSelectProject={selectProject}
      onOpenAddProject={openAddProject}
    />
  );
  const heroProjectSelector = projectSelector("hero");

  const noProjectShortcut = shortcutLabelForCommand(keybindings, "chat.newWithoutProject");
  const orStartWithoutProject =
    scratchWorkspaceRoot !== null && !isScratchDraft && (hasResolvedProject || canChooseProject) ? (
      <Tooltip>
        <TooltipTrigger
          render={
            <InlineButton
              tone="muted"
              className="pointer-events-auto"
              onClick={() =>
                void startScratch().then((started) => {
                  if (started) {
                    document
                      .querySelector<HTMLElement>('[data-draft-project-trigger="hero"]')
                      ?.focus();
                  }
                })
              }
            />
          }
        >
          <T>or start without a project</T>
        </TooltipTrigger>
        {noProjectShortcut ? <TooltipPopup side="bottom">{noProjectShortcut}</TooltipPopup> : null}
      </Tooltip>
    ) : null;

  const scratchEnvironment = environments.find(
    (entry) => entry.environmentId === activeProject?.environmentId,
  );
  const hero =
    isScratchDraft && isTriageDraftPrompt ? (
      <TriageDraftHero
        machineLabel={scratchEnvironment?.label ?? null}
        serverVersion={scratchEnvironment?.serverConfig?.environment.serverVersion ?? null}
        connected={scratchEnvironment?.connection.phase === "connected"}
      />
    ) : (
      <div className="mx-auto flex w-full max-w-5xl flex-col items-center">
        {hasResolvedProject && !isScratchDraft ? (
          <DraftHeroProjectHeading projectName={resolvedProjectTitle ?? gt`Choose a project`}>
            {heroProjectSelector}
          </DraftHeroProjectHeading>
        ) : (
          <h1 className="w-full text-center font-normal text-2xl text-foreground tracking-tight sm:text-3xl">
            {isScratchDraft ? (
              <T>What should we work on?</T>
            ) : (
              <T>
                <Var>{heroProjectSelector}</Var> to start
              </T>
            )}
          </h1>
        )}
        {scratchWorkspaceRoot === null ? null : (
          <p className="mt-2 flex h-6 w-full items-center justify-center text-sm">
            {isScratchDraft ? heroProjectSelector : orStartWithoutProject}
          </p>
        )}
        {groupName === null || !sendsToGroup ? null : (
          <p className="mt-2 flex max-w-full items-center justify-center gap-1.5 text-muted-foreground text-sm">
            <ListTreeIcon aria-hidden className="size-4 shrink-0" />
            <span className="min-w-0 truncate">{gt`In group ${{ name: groupName }}`}</span>
          </p>
        )}
      </div>
    );
  return (
    <DraftProjectPickerContext value={{ header: projectSelector("header"), hero }}>
      {children}
    </DraftProjectPickerContext>
  );
}

function DraftHeroProjectPicker({
  variant,
  activeProject,
  canStartScratch,
  onStartScratch,
  pickableGroups,
  activeProjectRef,
  activeProjectKey,
  resolvedProjectTitle,
  isScratchDraft,
  showProjectEnvironments,
  primaryEnvironmentId,
  environmentMachineById,
  keybindings,
  scratchWorkspaceRootFor,
  onSelectProject,
  onOpenAddProject,
}: {
  readonly variant: "header" | "hero";
  readonly activeProject: ReturnType<typeof useProjects>[number] | null;
  readonly canStartScratch: boolean;
  readonly onStartScratch: () => Promise<boolean>;
  readonly pickableGroups: readonly SidebarProjectSnapshot[];
  readonly activeProjectRef: ScopedProjectRef | null;
  readonly activeProjectKey: string;
  readonly resolvedProjectTitle: string | null;
  readonly isScratchDraft: boolean;
  readonly showProjectEnvironments: boolean;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly environmentMachineById: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>;
  readonly keybindings: ResolvedKeybindingsConfig;
  readonly scratchWorkspaceRootFor: (environmentId: EnvironmentId) => string | null;
  readonly onSelectProject: (project: EnvironmentProject) => void;
  readonly onOpenAddProject: () => void;
}) {
  const gt = useGT();
  const triggerLabel = isScratchDraft
    ? gt`No project`
    : (resolvedProjectTitle ?? gt`Choose a project`);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [popupMounted, setPopupMounted] = useState(false);
  const hasPopupContent = pickerOpen || popupMounted;
  const [pickerQuery, setPickerQuery] = useState("");
  const allowAddProjectEnterRef = useRef(false);
  const baseFilter = ComboboxPrimitive.useFilter();
  const combobox = useVirtualizedCombobox();
  const { canPinProjectGroup, toggleProjectGroupPin } = useProjectPin();

  const projectPickerEntries = hasPopupContent
    ? buildSidebarProjectPickerEntries({
        groups: pickableGroups,
        preferredProjectRef: activeProjectRef,
      })
    : [];
  const projectEntryByKey: ReadonlyMap<string, SidebarProjectPickerEntry> = hasPopupContent
    ? new Map(projectPickerEntries.map((entry) => [entry.group.projectKey, entry] as const))
    : EMPTY_PICKER_ENTRY_MAP;
  const menuEntries = hasPopupContent
    ? projectPickerEntries.filter(
        ({ targetProject }) =>
          !isScratchProject(targetProject, scratchWorkspaceRootFor(targetProject.environmentId)),
      )
    : [];
  // The active project always leads buildSidebarProjectPickerEntries, so seeding it while closed
  // lets Base UI resolve selectedIndex = 0 before open without building every picker entry.
  const baseKeys: readonly string[] = hasPopupContent
    ? [
        ...menuEntries.map(({ group }) => group.projectKey),
        ...(canStartScratch ? [NO_PROJECT_VALUE] : []),
        ADD_PROJECT_VALUE,
      ]
    : activeProjectKey.length > 0
      ? [activeProjectKey]
      : EMPTY_STRING_LIST;

  // Pinning from a row keeps rows in place while the picker is open.
  const orderedKeys = useOrderWhileOpen(baseKeys, identityKey, hasPopupContent);

  const pickerSearch = hasPopupContent ? pickerQuery.trim().normalize("NFC") : "";
  const filteredKeys =
    !hasPopupContent || pickerSearch.length === 0
      ? orderedKeys
      : orderedKeys.filter((key) => {
          if (key === ADD_PROJECT_VALUE) return true;
          if (key === NO_PROJECT_VALUE) return baseFilter.contains(gt`No project`, pickerSearch);
          const entry = projectEntryByKey.get(key);
          return (
            entry !== undefined &&
            baseFilter.contains(
              [
                entry.group.displayName,
                projectPlace(entry.group),
                ...entry.group.memberProjects.flatMap((project) => [
                  project.title,
                  project.workspaceRoot,
                ]),
              ]
                .join(" ")
                .normalize("NFC"),
              pickerSearch,
            )
          );
        });
  const labelForKey = (key: string) =>
    key === ADD_PROJECT_VALUE
      ? gt`Add project`
      : key === NO_PROJECT_VALUE
        ? gt`No project`
        : (projectEntryByKey.get(key)?.group.displayName ?? key);
  const selectedKey =
    activeProjectKey.length > 0 && orderedKeys.includes(activeProjectKey) ? activeProjectKey : null;
  const initialSelectedIndex =
    hasPopupContent && selectedKey !== null ? orderedKeys.indexOf(selectedKey) : -1;
  const pinShortcutLabel = hasPopupContent
    ? shortcutLabelForCommand(keybindings, "thread.pin")
    : null;

  const commitSelection = (key: string) => {
    setPickerOpen(false);
    setPickerQuery("");
    combobox.clearHighlight();
    if (key === ADD_PROJECT_VALUE) {
      onOpenAddProject();
      return;
    }
    if (key === NO_PROJECT_VALUE) {
      void onStartScratch();
      return;
    }
    const entry = projectEntryByKey.get(key);
    const project = entry && readNewThreadGroupProject(entry.group, activeProjectRef);
    if (project) onSelectProject(project);
  };

  const listExtraData = {
    showProjectEnvironments,
    primaryEnvironmentId,
    environmentMachineById,
    pinShortcutLabel,
    pickableGroups,
  };

  return (
    <Combobox
      items={orderedKeys}
      filteredItems={filteredKeys}
      autoHighlight={
        pickerSearch.length === 0 || filteredKeys.some((key) => key !== ADD_PROJECT_VALUE)
      }
      virtualized
      itemToStringLabel={labelForKey}
      open={pickerOpen}
      onItemHighlighted={(key, eventDetails) => {
        combobox.onItemHighlighted(pickerOpen, key, eventDetails);
      }}
      onOpenChange={(open) => {
        setPickerOpen(open);
        if (open) setPopupMounted(true);
        setPickerQuery("");
        allowAddProjectEnterRef.current = false;
        if (!open) combobox.clearHighlight();
      }}
      onOpenChangeComplete={(open) => {
        if (!open) setPopupMounted(false);
      }}
      value={selectedKey}
      onValueChange={(key) => {
        if (!key) return;
        commitSelection(key);
      }}
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <ComboboxTrigger
              render={<InlineButton tone={variant === "header" ? "muted" : "picker"} />}
              // A combobox is named only by attributes, never by the project name inside it.
              aria-label={gt`Choose project`}
              data-draft-project-trigger={variant}
              className="pointer-events-auto min-w-0 max-w-full align-baseline"
            />
          }
        >
          {variant === "header" ? (
            <span className="inline-flex min-w-0 items-center gap-1.5">
              {activeProject ? (
                <ProjectFavicon project={activeProject} className="size-3.5" />
              ) : null}
              <MiddleTruncate
                data-slot="workspace-breadcrumb-text"
                value={triggerLabel}
                showTitle={false}
                variant="cap-aligned"
              />
              <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
            </span>
          ) : (
            <DraftProjectName value={triggerLabel} singleLine />
          )}
        </TooltipTrigger>
        {resolvedProjectTitle && !isScratchDraft ? (
          <TooltipPopup side="top" dir={textDirection(resolvedProjectTitle)}>
            {resolvedProjectTitle}
          </TooltipPopup>
        ) : null}
      </Tooltip>
      <ComboboxPopup
        align={variant === "header" ? "start" : "center"}
        className="w-80 overflow-hidden"
        render={<TooltipScrollDismissArea holdPositionOnExit />}
      >
        <ComboboxSearchInput
          aria-label={gt`Search projects`}
          placeholder={gt`Search projects...`}
          value={pickerQuery}
          onChange={(event) => {
            setPickerQuery(event.target.value);
            allowAddProjectEnterRef.current = false;
          }}
          onKeyDownCapture={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (
              event.key === "Enter" &&
              pickerSearch.length > 0 &&
              filteredKeys.every((key) => key === ADD_PROJECT_VALUE) &&
              !allowAddProjectEnterRef.current
            ) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "ArrowDown" || event.key === "ArrowUp")
              allowAddProjectEnterRef.current = true;
            const highlighted = combobox.getHighlightedKey();
            const group = highlighted ? projectEntryByKey.get(highlighted)?.group : undefined;
            if (group && canPinProjectGroup(group) && isProjectPinShortcut(event, keybindings)) {
              event.preventDefault();
              event.stopPropagation();
              toggleProjectGroupPin(group);
            }
          }}
        />
        <ComboboxEmpty>
          <T>No matching projects.</T>
        </ComboboxEmpty>
        {pickerSearch.length > 0 && filteredKeys.every((key) => key === ADD_PROJECT_VALUE) ? (
          <div className="p-2 text-center text-muted-foreground text-sm">
            <T>No matching projects.</T>
          </div>
        ) : null}
        <VirtualizedComboboxList
          items={filteredKeys}
          controller={combobox}
          extraData={listExtraData}
          initialSelectedIndex={initialSelectedIndex}
          searchQuery={pickerQuery}
          renderItem={(key, index) => {
            const label = labelForKey(key);
            const entry = projectEntryByKey.get(key);
            return (
              <ComboboxItem
                key={key}
                index={index}
                aria-posinset={index + 1}
                aria-setsize={filteredKeys.length}
                hideIndicator
                value={key}
              >
                {key === ADD_PROJECT_VALUE ? (
                  <FolderPlusIcon className="size-4 shrink-0" />
                ) : key === NO_PROJECT_VALUE ? (
                  <FolderXIcon className="size-4 shrink-0" />
                ) : entry ? (
                  <ProjectFavicon
                    project={entry.group}
                    fallbackProjects={groupIconFallbacks(entry.group.memberProjects, entry.group)}
                    className="size-4 shrink-0"
                    defer
                  />
                ) : null}
                <SharedTooltipTrigger
                  render={<span className="min-w-0 flex-1 text-sm" />}
                  label={label}
                >
                  <DraftProjectName value={label} />
                  <span
                    className={
                      key === ADD_PROJECT_VALUE
                        ? "block whitespace-normal text-muted-foreground text-xs"
                        : "block truncate text-muted-foreground text-xs"
                    }
                  >
                    {entry
                      ? projectPlace(entry.group)
                      : key === NO_PROJECT_VALUE
                        ? gt`Start without a project folder`
                        : gt`Create a project, open a folder, or clone a repository`}
                  </span>
                </SharedTooltipTrigger>
                {key === activeProjectKey ? (
                  <CheckIcon aria-hidden className="size-3.5 shrink-0" />
                ) : null}
                {entry && canPinProjectGroup(entry.group) ? (
                  <ProjectPinButton
                    name={entry.group.displayName}
                    pinned={entry.group.pinned}
                    shortcutLabel={pinShortcutLabel}
                    onToggle={() => toggleProjectGroupPin(entry.group)}
                  />
                ) : null}
                {entry && showProjectEnvironments ? (
                  <ProjectEnvironmentBadge
                    group={entry.group}
                    primaryEnvironmentId={primaryEnvironmentId}
                    machineByEnvironmentId={environmentMachineById}
                  />
                ) : null}
              </ComboboxItem>
            );
          }}
        />
      </ComboboxPopup>
    </Combobox>
  );
}
