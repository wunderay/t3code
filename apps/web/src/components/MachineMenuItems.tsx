import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { PlusIcon, ScaleIcon } from "lucide-react";
import { T, useGT } from "gt-react";
import { Fragment, type ComponentProps, type KeyboardEvent } from "react";

import type { AddProjectTarget } from "../hooks/useAddProjectTargets";
import {
  handleHighlightedPinKeyDown,
  isPinnedSectionBoundary,
  useSetEnvironmentPinned,
} from "../hooks/useEnvironmentPin";
import { useOrderWhileOpen } from "../hooks/useOrderWhileOpen";
import { shortcutLabelForCommand } from "../keybindings";
import { primaryServerKeybindingsAtom } from "../state/server";
import { ADD_TO_MACHINE_LABEL_CLASS, type EnvironmentOption } from "./BranchToolbar.logic";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { ProjectPinButton } from "./ProjectPinButton";
import { MiddleTruncate } from "./ui/middle-truncate";
import {
  MenuItem,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "./ui/menu";
import { textDirection } from "~/textDirection";

/** Radio values of a machine menu. A caller's own values must not start with `machine:`. */
export const AUTO_MACHINE_VALUE = "auto";
export const machineValue = (environmentId: EnvironmentId, projectId: ProjectId | null) =>
  `machine:${environmentId}:${projectId ?? ""}`;

const checkoutsOf = (environment: EnvironmentOption) =>
  environment.checkouts ?? [{ projectId: environment.projectId, workspaceRoot: null }];

/** The machine, and the project's folder on it, that a radio value stands for. */
export function findMachineChoice(environments: readonly EnvironmentOption[], value: string) {
  for (const environment of environments) {
    const { environmentId } = environment;
    const checkout = checkoutsOf(environment).find(
      ({ projectId }) => machineValue(environmentId, projectId) === value,
    );
    if (checkout) return { environmentId, projectId: checkout.projectId };
  }
  return null;
}

/** Order and pinning for a menu that lists machines; `onKeyDown` belongs on its popup. */
export function useMachineMenu(environments: readonly EnvironmentOption[], open: boolean) {
  const setEnvironmentPinned = useSetEnvironmentPinned();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const ordered = useOrderWhileOpen(environments, (env) => env.environmentId, open);
  const togglePin = (env: EnvironmentOption) =>
    setEnvironmentPinned(env.environmentId, !env.pinned);
  return {
    ordered,
    togglePin,
    pinShortcutLabel: shortcutLabelForCommand(keybindings, "thread.pin"),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) =>
      handleHighlightedPinKeyDown(
        event,
        keybindings,
        ordered,
        (env) => env.environmentId,
        togglePin,
      ),
  };
}

/** Auto balance and the project's machines, inside a `MenuRadioGroup`. */
export function MachineMenuItems({
  menu,
  environmentId,
  canChange,
  disabled = false,
  checkmark = false,
  autoEnvironmentLabel,
  onAutoEnvironment,
}: {
  readonly menu: ReturnType<typeof useMachineMenu>;
  readonly environmentId: EnvironmentId;
  /** False when the thread must stay where it is, which is then the only row enabled. */
  readonly canChange: boolean;
  readonly disabled?: boolean;
  /** For a compact menu, which does not shade the chosen row. */
  readonly checkmark?: boolean;
  readonly autoEnvironmentLabel: string | undefined;
  readonly onAutoEnvironment: (() => void) | undefined;
}) {
  const gt = useGT();
  const current = menu.ordered.find((env) => env.environmentId === environmentId);
  const currentValue = machineValue(environmentId, current?.projectId ?? null);
  return (
    <>
      {onAutoEnvironment ? (
        <MenuRadioItem
          value={AUTO_MACHINE_VALUE}
          disabled={disabled}
          closeOnClick
          // Choosing it again checks the machines again, which is no change of value.
          onClick={() => {
            if (autoEnvironmentLabel) onAutoEnvironment();
          }}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <ScaleIcon className="size-3" aria-hidden="true" />
            <span className="min-w-0 truncate">{autoEnvironmentLabel ?? gt`Auto balance`}</span>
            {checkmark ? <MenuRadioItemIndicator className="ml-auto" /> : null}
          </span>
        </MenuRadioItem>
      ) : null}
      {menu.ordered.map((env, index) => (
        <Fragment key={env.environmentId}>
          {isPinnedSectionBoundary(menu.ordered, index, (other) => other.pinned === true) ? (
            <MenuSeparator />
          ) : null}
          {(canChange ? checkoutsOf(env) : [{ projectId: env.projectId, workspaceRoot: null }]).map(
            ({ projectId, workspaceRoot }) => {
              const value = machineValue(env.environmentId, projectId);
              return (
                <MenuRadioItem
                  key={value}
                  data-pin-item-id={env.environmentId}
                  disabled={disabled || (!canChange && value !== currentValue)}
                  value={value}
                  closeOnClick
                >
                  <span className="flex w-full min-w-0 items-center gap-1.5">
                    <EnvironmentMachineIcon kind={env.machine} className="size-3 shrink-0" />
                    <span className="flex min-w-0 max-w-72 flex-1 flex-col">
                      <span className="truncate" dir={textDirection(env.label)}>
                        {env.label}
                      </span>
                      {workspaceRoot === null ? null : (
                        <span className="flex min-w-0 text-muted-foreground text-xs">
                          <MiddleTruncate value={workspaceRoot} />
                        </span>
                      )}
                    </span>
                    <ProjectPinButton
                      name={env.label}
                      pinned={env.pinned === true}
                      shortcutLabel={menu.pinShortcutLabel}
                      onToggle={() => menu.togglePin(env)}
                    />
                    {checkmark ? <MenuRadioItemIndicator /> : null}
                  </span>
                </MenuRadioItem>
              );
            },
          )}
        </Fragment>
      ))}
    </>
  );
}

export function AddToMachineSubmenu({
  targets,
  onAdd,
  popupProps,
}: {
  readonly targets: readonly AddProjectTarget[];
  readonly onAdd: (environmentId: EnvironmentId) => void;
  readonly popupProps?: ComponentProps<typeof MenuSubPopup>;
}) {
  if (targets.length === 0) return null;
  return (
    <MenuSub>
      <MenuSubTrigger>
        <span className={ADD_TO_MACHINE_LABEL_CLASS}>
          <PlusIcon className="-mx-0.5 size-3" />
          <span className="min-w-0 truncate">
            <T>Add to another machine</T>
          </span>
        </span>
      </MenuSubTrigger>
      <MenuSubPopup {...popupProps}>
        {targets.map((target) => (
          <MenuItem key={target.environmentId} onClick={() => onAdd(target.environmentId)}>
            <span className="flex min-w-0 items-center gap-1.5">
              <EnvironmentMachineIcon kind={target.machine} className="size-3" />
              <span className="min-w-0 truncate" dir={textDirection(target.label)}>
                {target.label}
              </span>
            </span>
          </MenuItem>
        ))}
      </MenuSubPopup>
    </MenuSub>
  );
}
