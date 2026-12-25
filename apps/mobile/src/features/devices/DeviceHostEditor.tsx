import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DeviceEasAccount, DeviceHostConfig } from "@t3tools/contracts/device";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { DeviceChoice } from "./DeviceChoice";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListSection } from "../../components/ui/ListSection";
import { uuidv4 } from "../../lib/uuid";
import { deviceEnvironment } from "../../state/device";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { PreviewControls, PreviewField, previewSucceeded } from "../browser/PreviewControls";
import { deviceHostDraft, hostPatch } from "./deviceHosts";

export function DeviceHostEditor({
  environmentId,
  settings,
  editing,
  onClose,
}: {
  environmentId: EnvironmentId;
  settings: ServerSettings;
  editing: DeviceHostConfig | DeviceHostConfig["kind"];
  onClose: () => void;
}) {
  const gt = useGT();
  const existing = typeof editing === "string" ? null : editing;
  const [host, setHost] = useState<DeviceHostConfig>(() => {
    if (existing) return existing;
    const id = uuidv4();
    if (editing === "eas")
      return {
        kind: "eas",
        id,
        label: gt`Expo Simulators`,
        accessToken: "",
        maxSessionMinutes: 30,
        idleMinutes: 10,
        maxConcurrentSessions: 2,
      };
    if (editing === "simlock")
      return {
        kind: "simlock",
        id,
        label: "Simlock",
        gatewayUrl: "",
        agentToken: "",
        maxLeases: 2,
        maxLeaseMinutes: 60,
      };
    return { kind: "ssh", id, label: "", target: "" };
  });
  const [token, setToken] = useState<string | null>(null);
  const [account, setAccount] = useState<DeviceEasAccount | null>(null);
  const [action, setAction] = useState<"save" | "remove" | "check" | null>(null);
  const busy = action !== null;
  const update = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const testHost = useAtomCommand(deviceEnvironment.testHost, { reportFailure: false });
  const checkExpo = useAtomCommand(deviceEnvironment.easAccount, { reportFailure: false });
  const checkSimlock = useAtomCommand(deviceEnvironment.simlockIdentity, { reportFailure: false });
  const moved =
    existing?.kind === "simlock" &&
    host.kind === "simlock" &&
    (existing.gatewayUrl !== host.gatewayUrl ||
      settings.simlockDeviceHosts.find((entry) => entry.id === host.id)?.gatewayUrl !==
        host.gatewayUrl);
  const draft = deviceHostDraft(host, moved ? (token ?? "") : token, settings);
  const save = async (item: DeviceHostConfig, remove: boolean) => {
    setAction(remove ? "remove" : "save");
    const result = await update({
      environmentId,
      input: { patch: hostPatch(settings, item, remove) },
    }).finally(() => setAction(null));
    if (previewSucceeded(result)) onClose();
  };
  const check = async () => {
    setAction("check");
    const hostId = existing && !moved && token === null ? existing.id : undefined;
    if (host.kind === "eas") {
      const result = await checkExpo({
        environmentId,
        input: { hostId, accessToken: token?.trim() },
      });
      setAccount(previewSucceeded(result) ? result.value : null);
    } else if (host.kind === "simlock") {
      const result = await checkSimlock({
        environmentId,
        input: { hostId, gatewayUrl: host.gatewayUrl.trim(), agentToken: token?.trim() },
      });
      if (previewSucceeded(result)) Dialog.alert(result.value.signedInAs, result.value.gatewayUrl);
    } else if (draft?.kind === "ssh") {
      const result = await testHost({ environmentId, input: draft });
      if (previewSucceeded(result))
        Dialog.alert(
          gt`Connected`,
          result.value.platforms
            .map((p) => [p.platform, p.reason].filter(Boolean).join(" · "))
            .join("\n"),
        );
    }
    setAction(null);
  };
  const numeric = (label: string, value: number | undefined, change: (next: number) => void) => (
    <PreviewField
      editable={!busy}
      label={label}
      keyboardType="number-pad"
      value={value ? String(value) : ""}
      onChangeText={(text) => change(Number(text))}
    />
  );
  const notice =
    host.kind === "simlock"
      ? gt`A lease ends after the lease minutes even while in use. Saving restarts this host, which releases its devices.`
      : gt`Saving restarts this host and stops its running sessions.`;
  return (
    <PreviewControls
      title={existing ? gt`Edit device host` : gt`Add device host`}
      onClose={onClose}
    >
      <ListSection footer={existing ? notice : undefined}>
        <View className="gap-3 p-4">
          <PreviewField
            editable={!busy}
            label={gt`Name`}
            value={host.label}
            onChangeText={(label) => setHost({ ...host, label })}
          />
          {host.kind === "ssh" ? (
            <>
              <PreviewField
                editable={!busy}
                label={gt`SSH target`}
                placeholder={gt`user@host or SSH alias`}
                value={host.target}
                onChangeText={(target) => setHost({ ...host, target })}
              />
              {numeric(gt`Port`, host.port, (port) =>
                setHost({ ...host, port: port || undefined }),
              )}
              <PreviewField
                editable={!busy}
                label={gt`Identity file`}
                value={host.identityFile ?? ""}
                onChangeText={(identityFile) =>
                  setHost({ ...host, identityFile: identityFile || undefined })
                }
              />
            </>
          ) : (
            <>
              {host.kind === "simlock" ? (
                <PreviewField
                  editable={!busy}
                  label={gt`Gateway URL`}
                  keyboardType="url"
                  value={host.gatewayUrl}
                  onChangeText={(gatewayUrl) => {
                    if (gatewayUrl.trim() !== host.gatewayUrl.trim() && token) setToken(null);
                    setHost({ ...host, gatewayUrl });
                  }}
                />
              ) : null}
              <PreviewField
                editable={!busy}
                label={host.kind === "eas" ? gt`Expo access token` : gt`Agent token`}
                secureTextEntry
                autoComplete="off"
                placeholder={
                  token === null &&
                  !moved &&
                  (draft?.kind === "eas"
                    ? draft.accessToken
                    : draft?.kind === "simlock" && draft.agentToken)
                    ? gt`Saved`
                    : gt`Optional`
                }
                value={token ?? ""}
                onChangeText={(value) => {
                  setAccount(null);
                  setToken(value || null);
                }}
              />
              {existing ? (
                <Button
                  label={host.kind === "eas" ? gt`Clear access token` : gt`Clear agent token`}
                  tone="text"
                  disabled={busy}
                  onPress={() => {
                    setAccount(null);
                    setToken("");
                  }}
                />
              ) : null}
              {host.kind === "eas" ? (
                <>
                  {account ? (
                    <>
                      <AppText textRole="footnote" className="text-foreground-muted">
                        {gt`Signed in`} · {account.signedInAs}
                      </AppText>
                      <DeviceChoice
                        label={gt`Expo project`}
                        disabled={busy}
                        options={[
                          ["from-thread", gt`From the thread's project`],
                          ...(host.appId && !account.apps.some((app) => app.id === host.appId)
                            ? [[host.appId, host.appId] as const]
                            : []),
                          ...account.apps.map((app) => [app.id, app.fullName] as const),
                        ]}
                        selected={host.appId ?? "from-thread"}
                        onSelect={(id) =>
                          setHost({ ...host, appId: id === "from-thread" ? undefined : id })
                        }
                      />
                    </>
                  ) : null}
                  <PreviewField
                    editable={!busy}
                    label={account ? gt`Project ID` : gt`Expo project`}
                    placeholder={gt`From the thread's project`}
                    value={host.appId ?? ""}
                    onChangeText={(appId) => setHost({ ...host, appId: appId || undefined })}
                  />
                  <AppText textRole="footnote" className="text-foreground-muted">
                    {gt`Sessions bill the project's Expo account. "From the thread's project" reads extra.eas.projectId from the project's app config.`}
                  </AppText>
                  {numeric(
                    gt`Session minutes` + " (1–115)",
                    host.maxSessionMinutes,
                    (maxSessionMinutes) => setHost({ ...host, maxSessionMinutes }),
                  )}
                  {numeric(gt`Idle minutes` + " (1–60)", host.idleMinutes, (idleMinutes) =>
                    setHost({ ...host, idleMinutes }),
                  )}
                  {host.maxSessionMinutes > 0 && host.idleMinutes >= host.maxSessionMinutes ? (
                    <AppText textRole="footnote" className="text-destructive">
                      {gt`Idle minutes must be smaller than session minutes.`}
                    </AppText>
                  ) : null}
                  {numeric(
                    gt`Sessions at once` + " (1–20)",
                    host.maxConcurrentSessions,
                    (maxConcurrentSessions) => setHost({ ...host, maxConcurrentSessions }),
                  )}
                </>
              ) : (
                <>
                  {numeric(gt`Lease minutes`, host.maxLeaseMinutes, (maxLeaseMinutes) =>
                    setHost({ ...host, maxLeaseMinutes }),
                  )}
                  {numeric(gt`Devices at once`, host.maxLeases, (maxLeases) =>
                    setHost({ ...host, maxLeases }),
                  )}
                </>
              )}
            </>
          )}
        </View>
        <ListActionRow
          label={host.kind === "eas" ? gt`Check account` : gt`Test connection`}
          loading={action === "check"}
          disabled={busy || (host.kind === "ssh" && !draft)}
          onPress={() => void check()}
        />
      </ListSection>
      <Button
        label={gt`Save host`}
        loading={action === "save"}
        tone="primary"
        fullWidth
        disabled={busy || draft === null}
        onPress={() => draft && void save(draft, false)}
      />
      {existing ? (
        <Button
          label={gt`Remove`}
          loading={action === "remove"}
          tone="danger"
          fullWidth
          disabled={busy}
          onPress={() =>
            Dialog.confirm({
              title: existing.label,
              message: notice,
              confirmText: gt`Remove`,
              destructive: true,
              onConfirm: () => void save(existing, true),
            })
          }
        />
      ) : null}
    </PreviewControls>
  );
}
