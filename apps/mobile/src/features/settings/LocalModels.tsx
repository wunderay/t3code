import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { LocalModel } from "@t3tools/contracts/providerSetup";
import { useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { ControlPill } from "../../components/ui/ControlPill";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsError } from "./ProviderSettingsPage";

const NO_LOCAL_MODELS: ReadonlyArray<LocalModel> = [];

export function LocalModels(props: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const query = useEnvironmentQuery(
    serverEnvironment.localModels({ environmentId: props.environmentId, input: {} }),
  );
  const canStop = useAtomValue(
    serverEnvironment.stopLocalModel.permissionAtom(props.environmentId),
  );
  const stopModel = useAtomCommand(serverEnvironment.stopLocalModel, {
    reportFailure: false,
    reportDefect: false,
  });
  const [stopping, setStopping] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const models = (query.data?.models ?? NO_LOCAL_MODELS).filter(
    (model) => model.instanceId === props.instanceId,
  );
  if (models.length === 0) {
    return query.error ? (
      <SettingsSection title={gt`Local models`}>
        <SettingsError message={query.error} />
      </SettingsSection>
    ) : null;
  }
  const stop = async (model: LocalModel, stopServer: boolean) => {
    if (stopping !== null) return;
    setStopping(model.model);
    setError(null);
    const result = await stopModel({
      environmentId: props.environmentId,
      input: {
        instanceId: model.instanceId,
        model: model.model,
        ...(stopServer ? { stopServer } : {}),
      },
    });
    setStopping(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setError(
        failure instanceof Error
          ? (errorDisplayMessage(failure, messages) ?? failure.message)
          : gt`Could not stop the local model.`,
      );
    }
  };
  return (
    <SettingsSection
      title={gt`Local models`}
      footer={gt`Stopping a server T3 Code started also ends any other app's use of it.`}
    >
      {models.map((model) => {
        const runtime = model.runtime ?? "Ollama";
        return (
          <View key={model.model} className="border-b border-border-subtle">
            <ListRowLayout
              label={model.runtimeModel}
              description={[
                model.loaded ? gt`Loaded in ${{ runtime }}` : gt`Not loaded`,
                model.serverStartedByT3 ? gt`${{ runtime }} started by T3 Code` : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            />
            {canStop && (model.loaded || model.serverStartedByT3) ? (
              <View className="flex-row justify-end gap-2 px-4 pb-3">
                {model.loaded ? (
                  <ControlPill
                    variant="pill"
                    label={gt`Unload`}
                    accessibilityLabel={gt`Stop and unload ${{ model: model.runtimeModel }}`}
                    disabled={stopping !== null}
                    onPress={() => void stop(model, false)}
                  />
                ) : null}
                {model.serverStartedByT3 ? (
                  <ControlPill
                    variant="pill"
                    label={gt`Stop ${{ runtime }}`}
                    disabled={stopping !== null}
                    onPress={() => void stop(model, true)}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
      <SettingsError message={error ?? query.error} />
    </SettingsSection>
  );
}
