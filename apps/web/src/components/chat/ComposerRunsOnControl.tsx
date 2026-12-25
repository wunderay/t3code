import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  CloudEnvironment,
  CloudEnvironmentListResult,
  CloudSessionCloud,
  ThreadCloudRun,
} from "@t3tools/contracts/cloudSession";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CloudIcon, PlusIcon, RefreshCwIcon, ScaleIcon, Settings2Icon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useRef, useState } from "react";

import type { EnvironmentOption } from "../BranchToolbar.logic";
import { ComposerContextLabel } from "../ComposerContextLabel";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  AddToMachineSubmenu,
  AUTO_MACHINE_VALUE,
  findMachineChoice,
  MachineMenuItems,
  machineValue,
  useMachineMenu,
} from "../MachineMenuItems";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
  MenuTrigger,
} from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import type { AddProjectTarget } from "~/hooks/useAddProjectTargets";
import { useThreadCloudRun } from "~/hooks/useThreadCloudRun";
import { shortcutLabelForCommand } from "~/keybindings";
import { primaryServerKeybindingsAtom, serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
import { textDirection } from "~/textDirection";
import { ComposerControl } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";

/** Where each cloud's own app makes and edits environments. */
const MANAGE_PAGE: Record<CloudSessionCloud, string> = {
  claude: "https://claude.ai/code",
  codex: "https://chatgpt.com/codex/settings/environments",
};
const DRIVER: Record<CloudSessionCloud, ProviderDriverKind> = {
  claude: "claudeAgent" as ProviderDriverKind,
  codex: "codex" as ProviderDriverKind,
};
const CLOUDS = ["claude", "codex"] as const satisfies ReadonlyArray<CloudSessionCloud>;
const valueOf = (cloud: CloudSessionCloud, id: string) => `${cloud}:${id}`;

const openPage = (url: string) => window.open(url, "_blank", "noopener,noreferrer");

interface MachineChoiceProps {
  readonly environmentId: EnvironmentId;
  /** The machines that have the project, `environmentId`'s included. */
  readonly environments: readonly EnvironmentOption[];
  /** False when the machine goes without saying: the app's own, with no other to pick. */
  readonly showMachine: boolean;
  /** Absent when the thread must stay on its machine. */
  readonly onEnvironmentChange:
    | ((environmentId: EnvironmentId, projectId: ProjectId | null) => void)
    | undefined;
  readonly autoEnvironmentLabel: string | undefined;
  readonly onAutoEnvironment: (() => void) | undefined;
  readonly addTargets: readonly AddProjectTarget[];
  readonly onAddToMachine: (environmentId: EnvironmentId) => void;
}

export interface ComposerRunsOnControlProps extends MachineChoiceProps {
  readonly threadId: ThreadId;
  readonly selectedDriver: ProviderDriverKind | null;
  readonly selectedInstanceId: ProviderInstanceId | null;
}

/**
 * "Work in" for a new thread: one of the project's machines, or a Claude Code or Codex cloud
 * environment as those apps list them for the machine's sign-ins. A cloud choice is the thread's
 * own setting on that machine, read when its first session opens, as its sandbox choices are.
 */
export function ComposerRunsOnControl(props: ComposerRunsOnControlProps) {
  const { environmentId, threadId, selectedDriver, selectedInstanceId, ...machines } = props;
  const gt = useGT();

  const canChoose = useAtomValue(
    serverEnvironment.listCloudEnvironments.permissionAtom(environmentId),
  );
  const listEnvironments = useAtomCommand(serverEnvironment.listCloudEnvironments, {
    label: "cloud environments list",
    reportFailure: false,
  });
  const { current, setCloudRun } = useThreadCloudRun(environmentId, threadId);
  const [listed, setListed] = useState<CloudEnvironmentListResult | null>(null);
  const [loading, setLoading] = useState(false);

  // A choice for the other provider's cloud waits until a model of that provider is picked.
  const usable = current !== null && selectedDriver === DRIVER[current.cloud] ? current : null;

  const load = async () => {
    setLoading(true);
    // One list per cloud, each with the selected instance's sign-in when it is that cloud's.
    const results = await Promise.all(
      CLOUDS.map((cloud) =>
        listEnvironments({
          environmentId,
          input: {
            cloud,
            ...(selectedDriver === DRIVER[cloud] && selectedInstanceId
              ? { providerInstanceId: selectedInstanceId }
              : {}),
          },
        }),
      ),
    );
    setLoading(false);
    const listedNow = results.flatMap((result) =>
      result._tag === "Success" ? [result.value] : [],
    );
    if (listedNow.length > 0)
      setListed({
        environments: listedNow.flatMap((result) => result.environments),
        problems: listedNow.flatMap((result) => result.problems),
      });
    if (results.some((result) => result._tag !== "Success" && !isAtomCommandInterrupted(result)))
      toastManager.add({ type: "error", title: gt`Could not list cloud environments` });
  };

  const choose = (run: ThreadCloudRun | null) =>
    setCloudRun(run && selectedInstanceId ? { ...run, instanceId: selectedInstanceId } : run);

  return (
    <ComposerLocationMenu
      {...machines}
      environmentId={environmentId}
      cloud={canChoose ? { usable, current, selectedDriver, listed, loading, load, choose } : null}
    />
  );
}

interface CloudChoice {
  readonly usable: ThreadCloudRun | null;
  readonly current: ThreadCloudRun | null;
  readonly selectedDriver: ProviderDriverKind | null;
  readonly listed: CloudEnvironmentListResult | null;
  readonly loading: boolean;
  readonly load: () => void;
  readonly choose: (run: ThreadCloudRun | null) => void;
}

export function ComposerLocationMenu({
  environmentId,
  environments,
  showMachine,
  onEnvironmentChange,
  autoEnvironmentLabel,
  onAutoEnvironment,
  addTargets,
  onAddToMachine,
  cloud,
}: MachineChoiceProps & {
  /** `null` when this connection may not list the machine's cloud environments. */
  readonly cloud: CloudChoice | null;
}) {
  const gt = useGT();
  const menuProps = useComposerMenuProps();
  const [open, setOpen] = useState(false);
  const machineMenu = useMachineMenu(environments, open);
  const shortcutLabel = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "composer.host",
  );
  if (cloud === null && !showMachine) return null;

  const machine = environments.find((env) => env.environmentId === environmentId);
  const usable = cloud?.usable ?? null;
  const label =
    usable?.environmentName ?? autoEnvironmentLabel ?? machine?.label ?? String(environmentId);
  const chip = (
    <>
      {usable ? (
        <CloudIcon className="size-3" />
      ) : autoEnvironmentLabel ? (
        <ScaleIcon className="size-3" />
      ) : (
        <EnvironmentMachineIcon kind={machine?.machine ?? "server"} className="size-3" />
      )}
      <ComposerContextLabel collapses={false}>
        <span dir={textDirection(label)}>{label}</span>
      </ComposerContextLabel>
    </>
  );
  if (cloud === null && onEnvironmentChange === undefined && addTargets.length === 0) {
    return (
      <SharedTooltipTrigger
        render={
          <span className="inline-flex min-w-0 items-center gap-1.5" data-composer-context-control>
            {chip}
          </span>
        }
        label={label}
      />
    );
  }

  const chooseCloud = ({ cloud: provider, id, name, kind }: CloudEnvironment) => {
    if (cloud?.selectedDriver !== DRIVER[provider]) return;
    // The environment belongs to this machine's sign-in, so auto balance must not move the thread.
    if (autoEnvironmentLabel) onEnvironmentChange?.(environmentId, machine?.projectId ?? null);
    cloud.choose({ cloud: provider, environmentId: id, environmentName: name, kind });
  };
  return (
    <Menu open={open} onOpenChange={setOpen}>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={<ComposerControl size="xs" className="min-w-0 max-w-full shrink" />}
            aria-label={gt`Runs on: ${{ place: label }}`}
            data-composer-shortcut="composer.host"
            data-composer-context-control
          />
        }
        label={
          <>
            {label}
            {shortcutLabel ? ` · ${shortcutLabel}` : null}
          </>
        }
      >
        {chip}
      </SharedTooltipTrigger>
      <MenuPopup
        align="start"
        side="top"
        width="content"
        variant="compact"
        onKeyDown={machineMenu.onKeyDown}
        {...menuProps}
      >
        <MenuGroup>
          <MenuGroupLabel>
            <T>Work in</T>
          </MenuGroupLabel>
          <MenuSeparator />
          <MenuRadioGroup
            value={
              usable
                ? valueOf(usable.cloud, usable.environmentId)
                : autoEnvironmentLabel
                  ? AUTO_MACHINE_VALUE
                  : machineValue(environmentId, machine?.projectId ?? null)
            }
            onValueChange={(value: string) => {
              if (value === AUTO_MACHINE_VALUE) return onAutoEnvironment?.();
              const choice = findMachineChoice(environments, value);
              const cloudEnvironment = cloud?.listed?.environments.find(
                (item) => valueOf(item.cloud, item.id) === value,
              );
              if (cloudEnvironment) chooseCloud(cloudEnvironment);
              else if (choice && onEnvironmentChange)
                onEnvironmentChange(choice.environmentId, choice.projectId);
              // With no machine to change to, the row stands for leaving the cloud.
              else if (choice && cloud?.current) cloud.choose(null);
            }}
          >
            <MachineMenuItems
              menu={machineMenu}
              environmentId={environmentId}
              canChange={onEnvironmentChange !== undefined}
              checkmark
              autoEnvironmentLabel={autoEnvironmentLabel}
              onAutoEnvironment={onAutoEnvironment}
            />
            {cloud ? <CloudSubmenu {...cloud} /> : null}
          </MenuRadioGroup>
          <AddToMachineSubmenu
            targets={addTargets}
            onAdd={onAddToMachine}
            popupProps={{ width: "content", variant: "compact", ...menuProps }}
          />
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}

function CloudSubmenu({ selectedDriver, listed, loading, load }: CloudChoice) {
  const gt = useGT();
  const menuProps = useComposerMenuProps();
  const environments = listed?.environments ?? [];
  const narrow = useMediaQuery("max-sm");
  const providerPopup = useRef<HTMLDivElement>(null);
  const providers = [
    { cloud: "codex", title: gt`Codex` },
    { cloud: "claude", title: gt`Claude Code` },
  ] as const;
  const renderGroup = (cloud: CloudSessionCloud) => {
    const matches = selectedDriver === DRIVER[cloud];
    const items = environments.filter((environment) => environment.cloud === cloud);
    const problem = listed?.problems.find((entry) => entry.cloud === cloud)?.message;
    return (
      <MenuGroup>
        {loading && listed === null ? (
          <p className="flex items-center gap-2 px-2 py-1 text-muted-foreground text-xs">
            <Spinner size="xs" aria-hidden />
            <T>Loading environments…</T>
          </p>
        ) : null}
        {!matches && items.length > 0 ? (
          <p className="px-2 py-1 text-muted-foreground text-xs">
            {cloud === "codex" ? (
              <T>Pick a Codex model to run in these.</T>
            ) : (
              <T>Pick a Claude model to run in these.</T>
            )}
          </p>
        ) : null}

        {problem ? (
          <p className="max-w-72 px-2 py-1 text-muted-foreground text-xs">{problem}</p>
        ) : null}
        {listed !== null && !problem && items.length === 0 ? (
          <p className="px-2 py-1 text-muted-foreground text-xs">
            <T>No environments yet.</T>
          </p>
        ) : null}
        {items.map((environment: CloudEnvironment) => (
          <MenuRadioItem
            disabled={!matches}
            key={valueOf(cloud, environment.id)}
            value={valueOf(cloud, environment.id)}
            closeOnClick
          >
            <span className="flex min-w-0 items-center gap-1.5">
              <CloudIcon className="size-3 shrink-0" />
              <span className="min-w-0 truncate">{environment.name}</span>
              <MenuRadioItemIndicator className="ml-auto" />
            </span>
          </MenuRadioItem>
        ))}
        <MenuSeparator />
        <MenuItem onClick={() => openPage(MANAGE_PAGE[cloud])}>
          <PlusIcon />
          <T>Create environment</T>
        </MenuItem>
        <MenuItem onClick={() => openPage(MANAGE_PAGE[cloud])}>
          <Settings2Icon />
          <T>Manage environments</T>
        </MenuItem>
        <MenuItem closeOnClick={false} disabled={loading} onClick={() => void load()}>
          <RefreshCwIcon />
          <T>Refresh environments</T>
        </MenuItem>
      </MenuGroup>
    );
  };

  return (
    <MenuSub
      onOpenChange={(open) => {
        if (open && !loading) load();
      }}
    >
      <MenuSubTrigger>
        <span className="flex min-w-0 items-center gap-1.5">
          <CloudIcon className="-mx-0.5 size-3" />
          <span className="min-w-0 truncate">
            <T>Cloud</T>
          </span>
        </span>
      </MenuSubTrigger>
      <MenuSubPopup
        align="end"
        ref={providerPopup}
        alignOffset={-6}
        sideOffset={8}
        width="content"
        variant="compact"
        {...menuProps}
      >
        {providers.map(({ cloud, title }) => (
          <MenuSub key={cloud}>
            <MenuSubTrigger>{title}</MenuSubTrigger>
            <MenuPopup
              side={narrow ? "top" : "inline-end"}
              anchor={narrow ? providerPopup : undefined}
              align="end"
              sideOffset={4}
              width="content"
              variant="compact"
              {...menuProps}
            >
              {renderGroup(cloud)}
            </MenuPopup>
          </MenuSub>
        ))}
      </MenuSubPopup>
    </MenuSub>
  );
}
