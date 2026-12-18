import { useAtomValue } from "@effect/atom-react";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type {
  CloudEnvironment,
  CloudEnvironmentListResult,
  CloudSessionCloud,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadCloudRun,
  ThreadId,
} from "@t3tools/contracts";
import { CloudIcon, RefreshCwIcon, LaptopIcon, PlusIcon, Settings2Icon } from "lucide-react";
import { T, useGT } from "gt-react";
import { useMediaQuery } from "~/hooks/useMediaQuery";
import { useRef, useState } from "react";

import { ComposerContextLabel } from "../ComposerContextLabel";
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
import { toastManager } from "../ui/toast";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { serverEnvironment } from "~/state/server";
import { useAtomCommand } from "~/state/use-atom-command";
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
const LOCAL = "local";
const valueOf = (cloud: CloudSessionCloud, id: string) => `${cloud}:${id}`;

const openPage = (url: string) => window.open(url, "_blank", "noopener,noreferrer");

/**
 * "Runs on" for a new thread: this machine, or a Claude Code or Codex cloud environment as
 * those apps list them for this machine's sign-ins. The choice is the thread's own setting,
 * read when its first session opens, as its sandbox choices are.
 */
export function ComposerRunsOnControl(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly selectedDriver: ProviderDriverKind | null;
  readonly selectedInstanceId: ProviderInstanceId | null;
}) {
  const { environmentId, threadId, selectedDriver, selectedInstanceId } = props;
  const gt = useGT();

  const canChoose = useAtomValue(
    serverEnvironment.listCloudEnvironments.permissionAtom(environmentId),
  );
  const listEnvironments = useAtomCommand(serverEnvironment.listCloudEnvironments, {
    label: "cloud environments list",
    reportFailure: false,
  });
  const current = useEnvironmentSettings(
    environmentId,
    (settings) => settings.threadCloudRuns[threadId] ?? null,
  );
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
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
    updateSettings(
      {
        threadCloudRuns: {
          [threadId]: run && selectedInstanceId ? { ...run, instanceId: selectedInstanceId } : run,
        },
      },
      {
        onFailed: () =>
          toastManager.add({ type: "error", title: gt`Could not change where this thread runs` }),
      },
    );

  if (!canChoose) return null;

  return (
    <ComposerLocationMenu {...{ usable, current, selectedDriver, listed, loading, load, choose }} />
  );
}

export function ComposerLocationMenu({
  usable,
  current,
  selectedDriver,
  listed,
  loading,
  load,
  choose,
}: {
  readonly usable: ThreadCloudRun | null;
  readonly current: ThreadCloudRun | null;
  readonly selectedDriver: ProviderDriverKind | null;
  readonly listed: CloudEnvironmentListResult | null;
  readonly loading: boolean;
  readonly load: () => void;
  readonly choose: (run: ThreadCloudRun | null) => void;
}) {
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
          <p className="px-2 py-1 text-muted-foreground text-xs">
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

  const label = usable ? usable.environmentName : gt`This computer`;
  return (
    <div className="pointer-events-auto relative mx-3 -mb-4 rounded-t-2xl bg-foreground/[0.065] px-1.5 pt-1.5 pb-5.5">
      <Menu
        onOpenChange={(open) => {
          if (open && !loading) void load();
        }}
      >
        <MenuTrigger
          render={
            <ComposerControl
              size="xs"
              className="max-w-full rounded-full bg-foreground/[0.085] px-2.5 text-foreground sm:h-7 sm:text-xs dark:text-foreground"
            />
          }
          aria-label={gt`Runs on: ${{ place: label }}`}
          data-composer-context-control
        >
          {usable ? <CloudIcon className="size-3" /> : <LaptopIcon className="size-3" />}
          <ComposerContextLabel>{label}</ComposerContextLabel>
        </MenuTrigger>
        <MenuPopup align="start" side="top" width="content" variant="compact" {...menuProps}>
          <MenuGroup>
            <MenuGroupLabel>
              <T>Work in</T>
            </MenuGroupLabel>
            <MenuSeparator />
            <MenuRadioGroup
              value={usable ? valueOf(usable.cloud, usable.environmentId) : LOCAL}
              onValueChange={(value) => {
                if (value === LOCAL) {
                  if (current !== null) choose(null);
                  return;
                }
                const environment = environments.find(
                  (item) => valueOf(item.cloud, item.id) === value,
                );
                if (!environment || selectedDriver !== DRIVER[environment.cloud]) return;
                choose({
                  cloud: environment.cloud,
                  environmentId: environment.id,
                  environmentName: environment.name,
                  kind: environment.kind,
                });
              }}
            >
              <MenuRadioItem value={LOCAL} closeOnClick>
                <span className="flex min-w-0 items-center gap-1.5">
                  <LaptopIcon className="size-3" />
                  <span className="min-w-0 truncate">
                    <T>This computer</T>
                  </span>
                </span>
              </MenuRadioItem>
              <MenuSub>
                <MenuSubTrigger>
                  <span className="flex min-w-0 items-center gap-1.5">
                    <CloudIcon className="size-3" />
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
            </MenuRadioGroup>
          </MenuGroup>
        </MenuPopup>
      </Menu>
    </div>
  );
}
