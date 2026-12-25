import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { PeerLinkSummary } from "@t3tools/contracts/peerLink";
import { useGT } from "gt-react-native";
import { useState } from "react";

import { ControlPill } from "../../components/ui/ControlPill";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { peerLinkEnvironment } from "../../state/peerLinks";
import { useAtomCommand } from "../../state/use-atom-command";

/** Forgets a link from the environment holding it, after the user confirms. */
export function ForgetLinkMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly link: PeerLinkSummary;
}) {
  const gt = useGT();
  const canUnlink = useAtomValue(peerLinkEnvironment.unlink.permissionAtom(props.environmentId));
  const unlink = useAtomCommand(peerLinkEnvironment.unlink, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  if (!canUnlink) return null;
  const { label } = props.link;
  const forget = async () => {
    setBusy(true);
    const result = await unlink({
      environmentId: props.environmentId,
      input: { environmentId: props.link.environmentId },
    });
    setBusy(false);
    if (result._tag === "Success") {
      if (result.value.removed && result.value.endedThere !== true) {
        Dialog.alert(
          gt`${{ label }} did not answer`,
          gt`Revoke "T3 Code · …" in ${{ label }}'s Sharing & access to end the session there too.`,
        );
      }
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        gt`Could not forget the link`,
        error instanceof Error ? error.message : gt`Try again.`,
      );
    }
  };
  return (
    <Menu
      accessible
      accessibilityRole="button"
      accessibilityLabel={gt`${{ label }} options`}
      title={label}
      actions={[
        { id: "forget", title: gt`Forget`, image: "trash", attributes: { destructive: true } },
      ]}
      onPressAction={() => {
        if (busy) return;
        Dialog.alert(
          gt`Forget ${{ label }}?`,
          gt`Agents here stop working there, and their session on ${{ label }} ends too if it answers.`,
          [
            { text: gt`Cancel`, style: "cancel" },
            { text: gt`Forget`, style: "destructive", onPress: () => void forget() },
          ],
        );
      }}
    >
      <ControlPill icon="ellipsis" accessibilityLabel={gt`${{ label }} options`} loading={busy} />
    </Menu>
  );
}
