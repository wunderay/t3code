import { useAtomValue } from "@effect/atom-react";
import type { StaticScreenProps } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { GATEWAY_OFF_MESSAGES } from "@t3tools/client-runtime/tools-settings";
import type { AgentMcpServer } from "@t3tools/contracts/agentTools";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { McpGatewayServer } from "@t3tools/contracts/provider";
import { fileDisplayName } from "@t3tools/shared/path";
import * as Haptics from "expo-haptics";
import { msg, T, useGT, useMessages } from "gt-react-native";
import { useRef, useState } from "react";
import { ScrollView } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ControlPill } from "../../components/ui/ControlPill";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Sheet } from "../../components/ui/Sheet";
import { tryOpenExternalUrl } from "../../lib/openExternalUrl";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import {
  ProviderSettingsPage,
  SettingsError,
  useProviderEnvironment,
} from "./ProviderSettingsPage";

const NO_GATEWAY_SERVERS: ReadonlyArray<McpGatewayServer> = [];
const NO_AGENT_SERVERS: ReadonlyArray<AgentMcpServer> = [];

// Signed in first, then servers waiting for a sign-in, then the rest, as web's Settings → Tools.
const rank = (server: McpGatewayServer) =>
  server.signIn === "signed-in" ? 0 : offersSignIn(server) ? 1 : 2;

/** T3 can sign the server in for every agent: it asks for one and nothing else stands in the way. */
function offersSignIn(server: McpGatewayServer) {
  return server.signIn === "signed-out" && server.unavailable === undefined;
}

/** What a row says about the server's state; the gateway being off is said once for the list. */
function useGatewayStatus() {
  const gt = useGT();
  return (server: McpGatewayServer): string => {
    const signedIn = server.signIn === "signed-in";
    switch (server.unavailable) {
      case "turned-off":
        return signedIn
          ? gt`Turned off in settings. T3 Code still holds its sign-in.`
          : gt`Turned off in settings.`;
      case "runs-locally":
        return signedIn
          ? gt`Runs on this machine. T3 Code still holds its sign-in.`
          : gt`Runs on this machine; agents start it themselves.`;
      case "insecure-address":
        return signedIn
          ? gt`Plain HTTP to another machine; T3 Code won't send it a sign-in. T3 Code still holds its sign-in.`
          : gt`Plain HTTP to another machine; T3 Code won't send it a sign-in.`;
      case "labs-off":
      case undefined:
        break;
    }
    switch (server.signIn) {
      case "signed-in":
        return gt({ context: "MCP server status" })`Signed in`;
      case "signed-out":
        return gt({ context: "MCP server status" })`Needs sign-in`;
      case "no-sign-in":
        return gt`Needs no sign-in. Every agent gets it.`;
      case "unreachable":
        return gt`Couldn't reach it to check for a sign-in.`;
    }
  };
}

/**
 * Settings → Providers → MCP servers: the environment's own MCP servers with the sign-ins T3 holds
 * for them (web's Settings → Tools), and the servers agents load from their own configs.
 */
export function SettingsMcpServersRouteScreen({
  route,
}: StaticScreenProps<{ readonly environmentId: EnvironmentId }>) {
  const gt = useGT();
  const { environmentId } = route.params;
  const { environment } = useProviderEnvironment(environmentId);
  const canManage = useAtomValue(
    serverEnvironment.mcpGatewaySignInStart.permissionAtom(environmentId),
  );
  const gateway = useEnvironmentQuery(
    environment ? serverEnvironment.mcpGatewayServers({ environmentId, input: {} }) : null,
  );
  const agents = useEnvironmentQuery(
    environment ? serverEnvironment.agentMcpServers({ environmentId, input: {} }) : null,
  );
  const signOut = useAtomCommand(serverEnvironment.mcpGatewaySignOut, {
    label: "sign out of MCP server",
    reportFailure: false,
    reportDefect: false,
  });
  const status = useGatewayStatus();
  const m = useMessages();
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const [signingOut, setSigningOut] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!environment) return <ProviderSettingsPage title={gt`MCP servers`} connected={false} />;

  const servers = [...(gateway.data?.servers ?? NO_GATEWAY_SERVERS)].sort(
    (left, right) => rank(left) - rank(right) || left.name.localeCompare(right.name),
  );
  const gatewayOff = gateway.data?.enabled === false;
  const agentServers = [...(agents.data?.servers ?? NO_AGENT_SERVERS)].sort((left, right) =>
    left.name.localeCompare(right.name),
  );
  const leave = async (server: string) => {
    setSigningOut(server);
    setError(null);
    const result = await signOut({ environmentId, input: { server } });
    setSigningOut(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      setError(
        errorDisplayMessage(squashAtomCommandFailure(result), m) ??
          gt`Couldn't sign out of ${{ server }}`,
      );
    }
  };

  return (
    <ProviderSettingsPage title={gt`MCP servers`} connected>
      <SettingsSection
        title={environment.label}
        footer={
          gatewayOff
            ? m(GATEWAY_OFF_MESSAGES["sign-in"])
            : gt`Every agent in this environment gets these servers. T3 Code holds their sign-ins.`
        }
      >
        {servers.map((server) => (
          <ListRowLayout
            key={server.name}
            icon="server.rack"
            label={server.name}
            description={status(server)}
            detail={server.summary}
            disabled={server.unavailable === "turned-off"}
            accessory={
              !canManage ? undefined : server.signIn === "signed-in" ? (
                <ControlPill
                  variant="pill"
                  label={signingOut === server.name ? gt`Signing out…` : gt`Sign out`}
                  accessibilityLabel={gt`Sign out of ${{ server: server.name }}`}
                  disabled={signingOut !== null}
                  onPress={() => void leave(server.name)}
                />
              ) : offersSignIn(server) ? (
                <ControlPill
                  variant="primary"
                  label={gt`Sign in`}
                  accessibilityLabel={gt`Sign in to ${{ server: server.name }}`}
                  onPress={() => setSigningIn(server.name)}
                />
              ) : server.signIn === "unreachable" ? (
                <ControlPill
                  variant="pill"
                  label={gateway.isPending ? gt`Checking…` : gt`Check again`}
                  accessibilityLabel={gt`Check ${{ server: server.name }} again`}
                  disabled={gateway.isPending}
                  onPress={gateway.refresh}
                />
              ) : undefined
            }
          />
        ))}
        {servers.length === 0 ? (
          gateway.isPending && gateway.data === null ? (
            <AppActivityIndicator className="my-6" />
          ) : gateway.error === null ? (
            <Text className="px-4 py-3 text-sm text-foreground-muted">
              <T>No MCP servers yet. Add one in Settings on the desktop or web app.</T>
            </Text>
          ) : null
        ) : null}
        <SettingsError message={error ?? gateway.error} />
      </SettingsSection>
      <SettingsSection
        title={gt`From agent configs`}
        footer={gt`Servers your agents load from their own config files. Add one to T3 Code from Settings on the desktop or web app.`}
      >
        {agentServers.map((server) => (
          <ListRowLayout
            key={`${server.name}\n${server.sources.map((source) => source.file).join("\n")}`}
            icon="server.rack"
            label={server.name}
            description={agentSources(server)}
            detail={
              server.unsupported === "sse"
                ? gt`Uses SSE, which T3 Code can't run`
                : server.sources.every((source) => source.disabled === true)
                  ? gt({ context: "MCP server status" })`Turned off`
                  : undefined
            }
          />
        ))}
        {agentServers.length === 0 ? (
          agents.isPending && agents.data === null ? (
            <AppActivityIndicator className="my-6" />
          ) : agents.error === null ? (
            <Text className="px-4 py-3 text-sm text-foreground-muted">
              <T>No agent on this environment names an MCP server in its config.</T>
            </Text>
          ) : null
        ) : null}
        <SettingsError message={agents.error} />
      </SettingsSection>
      {signingIn !== null ? (
        <McpGatewaySignInSheet
          environmentId={environmentId}
          server={signingIn}
          onClose={() => setSigningIn(null)}
        />
      ) : null}
    </ProviderSettingsPage>
  );
}

/** "Claude, Codex · app": each agent once, with the project folder for a project's own config. */
function agentSources(server: AgentMcpServer): string {
  const labels = server.sources.map((source) =>
    source.project === undefined
      ? source.agent
      : `${source.agent} · ${fileDisplayName(source.project)}`,
  );
  return [...new Set(labels)].join(", ");
}

/**
 * Signs a server in for every agent, through T3's MCP gateway. The user approves in a browser, then
 * pastes back the address it lands on, which is often a localhost page on another machine.
 */
function McpGatewaySignInSheet(props: {
  readonly environmentId: EnvironmentId;
  readonly server: string;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const { server } = props;
  const start = useAtomCommand(serverEnvironment.mcpGatewaySignInStart, {
    label: "start MCP gateway sign-in",
    reportFailure: false,
    reportDefect: false,
  });
  const complete = useAtomCommand(serverEnvironment.mcpGatewaySignInComplete, {
    label: "finish MCP gateway sign-in",
    reportFailure: false,
    reportDefect: false,
  });
  const [url, setUrl] = useState<string | null>(null);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A result that lands after the sheet closed must not open a browser or report anything.
  const closed = useRef(false);
  const close = () => {
    closed.current = true;
    props.onClose();
  };
  const failed = (result: AtomCommandResult<unknown, unknown> & { readonly _tag: "Failure" }) => {
    if (isAtomCommandInterrupted(result)) return;
    setError(
      errorDisplayMessage(squashAtomCommandFailure(result), m) ??
        m(msg("The sign-in couldn't continue. Try again.")),
    );
  };
  const openSignInPage = async () => {
    setBusy(true);
    setError(null);
    let page = url;
    if (page === null) {
      const result = await start({ environmentId: props.environmentId, input: { server } });
      if (closed.current) return;
      if (result._tag === "Failure") {
        setBusy(false);
        failed(result);
        return;
      }
      page = result.value.authorizationUrl;
      setUrl(page);
    }
    setBusy(false);
    if (!(await tryOpenExternalUrl(page, "provider-auth"))) {
      setError(gt`Could not open the sign-in page.`);
    }
  };
  const finish = async () => {
    const pasted = callbackUrl.trim();
    if (pasted.length === 0) return;
    setBusy(true);
    setError(null);
    const result = await complete({
      environmentId: props.environmentId,
      input: { server, callbackUrl: pasted },
    });
    if (closed.current) return;
    setBusy(false);
    if (result._tag === "Failure") {
      failed(result);
      return;
    }
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    close();
  };

  return (
    <Sheet title={gt`Sign in to ${{ server }}`} onClose={close}>
      <ScrollView
        className="flex-1 bg-sheet-solid"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="gap-5 p-5"
        contentContainerStyle={{ paddingBottom: insets.bottom + 20 }}
        keyboardShouldPersistTaps="handled"
      >
        <Text className="font-sans text-sm leading-5 text-foreground-muted">
          <T>
            Approve access in your browser. It then opens a page that may not load: copy that page's
            address and paste it here.
          </T>
        </Text>
        <Button
          label={gt`Open sign-in page`}
          icon="globe"
          tone="secondary"
          disabled={busy}
          onPress={() => void openSignInPage()}
          fullWidth
        />
        {url !== null ? (
          <TextInput
            accessibilityLabel={gt`Address of the page your browser opened`}
            placeholder="http://127.0.0.1:…/callback?code=…"
            value={callbackUrl}
            onChangeText={setCallbackUrl}
            editable={!busy}
            autoCorrect={false}
            autoCapitalize="none"
            keyboardType="url"
            spellCheck={false}
            returnKeyType="done"
            onSubmitEditing={() => void finish()}
          />
        ) : null}
        {error !== null ? (
          <Text
            accessibilityRole="alert"
            accessibilityLiveRegion="polite"
            className="font-sans text-sm text-danger-foreground"
          >
            {error}
          </Text>
        ) : null}
        {url !== null ? (
          <Button
            label={gt`Finish sign-in`}
            tone="primary"
            loading={busy}
            disabled={busy || callbackUrl.trim().length === 0}
            onPress={() => void finish()}
            fullWidth
          />
        ) : null}
      </ScrollView>
    </Sheet>
  );
}
