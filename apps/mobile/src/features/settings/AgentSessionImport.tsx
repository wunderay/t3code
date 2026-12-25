import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  AgentSessionProjectCandidate,
  AgentSessionScanResult,
} from "@t3tools/contracts/agentSessions";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { CommandId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { useGT } from "gt-react-native";
import { useState } from "react";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { connectionAtomRuntime } from "../../connection/runtime";
import { uuidv4 } from "../../lib/uuid";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsError } from "./ProviderSettingsPage";
import type { SettingsTarget } from "./settings-environment-filter";
import { settingsActionOptions, useSettingsAction } from "./useSettingsAction";

const scanSessions = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:agent-sessions:scan",
  tag: WS_METHODS.agentSessionsScan,
});
const importSessions = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:agent-sessions:import",
  tag: WS_METHODS.agentSessionsImport,
});

const pageSize = 15;
export function AgentSessionImport({ environment }: { readonly environment: SettingsTarget }) {
  const gt = useGT();
  const { environmentId } = environment;
  const canScan = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canImport = useAtomValue(importSessions.permissionAtom(environmentId));
  const scan = useAtomCommand(scanSessions, settingsActionOptions);
  const create = useAtomCommand(projectEnvironment.create, settingsActionOptions);
  const load = useAtomCommand(importSessions, settingsActionOptions);
  const action = useSettingsAction();
  const [result, setResult] = useState<AgentSessionScanResult>();
  const [limit, setLimit] = useState(pageSize);
  const [summary, setSummary] = useState("");
  const [completed, setCompleted] = useState<readonly string[]>([]);
  if (!canScan || !canImport) return null;
  const search = async () => {
    setSummary("");
    setLimit(pageSize);
    setCompleted([]);
    setResult(await action.run(() => scan({ environmentId, input: {} })));
  };
  const importProject = async (candidate: AgentSessionProjectCandidate) => {
    setSummary("");
    const projectId = candidate.projectId ?? ProjectId.make(uuidv4());
    const update = (patch: Partial<AgentSessionProjectCandidate>) =>
      setResult(
        (current) =>
          current && {
            ...current,
            candidates: current.candidates.map((row) =>
              row.path === candidate.path ? { ...row, ...patch } : row,
            ),
          },
      );
    if (!candidate.projectId) {
      const created = await action.run(() =>
        create({
          environmentId,
          input: {
            projectId,
            commandId: CommandId.make(uuidv4()),
            title: candidate.title,
            workspaceRoot: candidate.path,
            createWorkspaceRootIfMissing: false,
            defaultModelSelection: null,
          },
        }),
      );
      if (!created) return;
      update({ projectId });
    }
    const imported = await action.run(() =>
      load({ environmentId, input: { projectId, expectedWorkspaceRoot: candidate.path } }),
    );
    if (!imported) return;
    if (!imported.skippedCount) setCompleted((paths) => [...paths, candidate.path]);
    setSummary(
      gt`Imported ${{ count: imported.importedCount }} · Skipped ${{ skipped: imported.skippedCount }}`,
    );
  };
  const title = gt`Import projects and their threads`;
  return (
    <SettingsSection title={title}>
      <ListActionRow
        icon="magnifyingglass"
        label={result ? gt`Scan again` : gt`Scan for agent sessions`}
        description={environment.label}
        loading={action.pending}
        onPress={() => void search()}
      />
      <SettingsError message={action.error} />
      {summary ? <ListRowLayout label={summary} /> : null}
      {result?.candidates.length === 0 ? <ListRowLayout label={gt`No results`} /> : null}
      {result?.candidates.slice(0, limit).map((item) => (
        <ListActionRow
          key={item.path}
          label={item.title}
          description={item.path}
          detail={completed.includes(item.path) ? gt`Imported` : gt`Import`}
          disabled={action.pending || completed.includes(item.path)}
          onPress={() =>
            Dialog.alert(
              item.projectId ? gt`Import threads` : title,
              [environment.label, item.path, item.sources.join(", ")].join("\n"),
              [
                { text: gt`Cancel`, style: "cancel" },
                { text: gt`Import`, onPress: () => void importProject(item) },
              ],
            )
          }
        />
      ))}
      {result && result.candidates.length > limit ? (
        <ListActionRow label={gt`Load more`} onPress={() => setLimit(limit + pageSize)} />
      ) : null}
      {result?.truncated ? (
        <ListRowLayout label={gt`The scan stopped before checking all sessions.`} />
      ) : null}
    </SettingsSection>
  );
}
