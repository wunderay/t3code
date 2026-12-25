import type { MenuAction } from "@react-native-menu/menu";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ENVIRONMENT_MACHINE_KINDS,
  isEnvironmentMachineKind,
} from "@t3tools/contracts/environment";
import { resolveEnvironmentMachineKind, type ServerConfig } from "@t3tools/contracts/server";
import { useGT, useMessages } from "gt-react-native";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import {
  ENVIRONMENT_MACHINE_KIND_LABELS,
  ENVIRONMENT_MACHINE_SYMBOLS,
  EnvironmentMachineSymbol,
} from "../../components/EnvironmentMachineSymbol";
import * as Dialog from "../../components/ui/Dialog";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Menu } from "../../components/ui/Menu";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { serverEnvironment } from "../../state/server";

/** The icon every client shows for the environment, stored in its server settings. */
export function EnvironmentIconRow(props: {
  readonly environmentId: EnvironmentId;
  readonly config: ServerConfig;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const canWrite = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    reportFailure: false,
  });
  const detected = props.config.environment.platform.machine;
  const resolved = resolveEnvironmentMachineKind(props.config);
  const actions: MenuAction[] = ENVIRONMENT_MACHINE_KINDS.map((kind) => ({
    id: kind,
    title: resolve(ENVIRONMENT_MACHINE_KIND_LABELS[kind]),
    subtitle:
      kind === (detected ?? "server")
        ? detected
          ? gt({ context: "machine kind detected automatically" })`detected`
          : gt({ context: "machine kind used when none is detected" })`default`
        : undefined,
    image: ENVIRONMENT_MACHINE_SYMBOLS[kind],
    state: kind === resolved ? "on" : "off",
  }));
  const row = (
    <ListRowLayout
      leading={
        <EnvironmentMachineSymbol kind={resolved} size={22} tintColorClassName="accent-icon" />
      }
      label={gt`Icon`}
      description={
        canWrite ? undefined : gt`Your session on this environment cannot change its settings.`
      }
      detail={resolve(ENVIRONMENT_MACHINE_KIND_LABELS[resolved])}
      disabled={!canWrite}
    />
  );
  if (!canWrite) return row;
  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt`Environment icon`}
      title={gt`Environment icon`}
      actions={actions}
      onPressAction={({ nativeEvent }) => {
        const next = nativeEvent.event;
        if (!isEnvironmentMachineKind(next) || next === resolved) return;
        if (!readEnvironmentScope(props.environmentId, AuthSettingsWriteScope)) return;
        void updateSettings({
          environmentId: props.environmentId,
          input: { patch: { environmentIcon: next === (detected ?? "server") ? null : next } },
        }).then((result) => {
          if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
          const error = squashAtomCommandFailure(result);
          Dialog.alert(
            gt`Could not change the icon`,
            error instanceof Error ? error.message : gt`Try again.`,
          );
        });
      }}
    >
      {row}
    </Menu>
  );
}
