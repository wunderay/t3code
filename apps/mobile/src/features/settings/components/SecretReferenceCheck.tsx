import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { SecretReference } from "@t3tools/contracts/secretReference";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../../components/ui/AppText";
import { ControlPill } from "../../../components/ui/ControlPill";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";

type SecretCheck =
  | { readonly status: "checking" }
  | { readonly status: "resolved" }
  | { readonly status: "failed"; readonly detail: string };

/**
 * Asks the server to resolve a typed reference, so a typo shows here and not when the key is
 * first used. Hidden where the server cannot check secrets.
 */
export function SecretReferenceCheck(props: {
  readonly environmentId: EnvironmentId;
  readonly secret: SecretReference;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const { environmentId, secret } = props;
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.secretSourceCheck === true,
  );
  const canCheck = useAtomValue(serverEnvironment.checkSecretSource.permissionAtom(environmentId));
  const checkSecretSource = useAtomCommand(serverEnvironment.checkSecretSource, {
    reportFailure: false,
  });
  const secretKey = `${secret.provider}\u0000${secret.reference}`;
  const [check, setCheck] = useState<{
    readonly secretKey: string;
    readonly state: SecretCheck;
  } | null>(null);
  // A result belongs to the reference it checked; editing the field clears it.
  const state = check?.secretKey === secretKey ? check.state : undefined;

  const run = async () => {
    const pending = { secretKey, state: { status: "checking" } } as const;
    setCheck(pending);
    const response = await checkSecretSource({ environmentId, input: { source: secret } });
    const next: SecretCheck =
      response._tag !== "Success"
        ? { status: "failed", detail: gt`Could not reach the server` }
        : response.value._tag === "Resolved"
          ? { status: "resolved" }
          : { status: "failed", detail: response.value.detail };
    setCheck((previous) => (previous === pending ? { secretKey, state: next } : previous));
  };

  if (!supported) return null;
  const description = !canCheck
    ? gt`You cannot check secrets on this environment`
    : state === undefined
      ? gt`Check that the secret resolves`
      : state.status === "checking"
        ? gt`Checking the secret`
        : state.status === "resolved"
          ? gt`Secret resolved`
          : state.detail;
  return (
    <View className="flex-row items-center gap-3">
      <Text
        textRole="footnote"
        className={`min-w-0 flex-1 ${state?.status === "failed" ? "text-danger-foreground" : "text-foreground-muted"}`}
      >
        {description}
      </Text>
      <ControlPill
        variant="pill"
        icon={state?.status === "resolved" ? "checkmark" : "arrow.clockwise"}
        label={gt({ context: "button, checks that a secret reference resolves" })`Check`}
        disabled={props.disabled === true || !canCheck || state?.status === "checking"}
        onPress={() => void run()}
      />
    </View>
  );
}
