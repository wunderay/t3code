import {
  AuthFilesystemReadScope,
  AuthSettingsWriteScope,
  AuthOrchestrationOperateScope,
} from "@t3tools/contracts/auth";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import type { ProjectScript, ProjectReadFileResult } from "@t3tools/contracts/project";
import { T3_PROJECT_FILE_NAME, type T3ProjectFileScript } from "@t3tools/contracts/t3ProjectFile";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { clearProjectSettingsOverrides } from "@t3tools/shared/projectSettings";
import {
  buildProjectScript,
  releaseClaimedRoles,
  nextProjectScriptId,
  projectScriptIdsInEnvironment,
  resolveProjectScripts,
  type ProjectScriptInput,
} from "@t3tools/shared/projectScripts";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import { msg, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { AppText as Text } from "../../components/ui/AppText";
import { LoadingLine } from "../../components/ui/Loading";
import { useEnvironmentScope } from "../../state/session";
import { useProjects } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import {
  SettingsError,
  SettingsTextInput,
  useEnvironmentSettingsWrite,
} from "./ProviderSettingsPage";
import type { SettingsTarget } from "./settings-environment-filter";

const icons = [
  { id: "play", label: msg({ context: "icon name, play symbol" })`Play` },
  { id: "test", label: msg("Test") },
  { id: "lint", label: msg("Lint") },
  { id: "configure", label: msg("Configure") },
  { id: "build", label: msg("Build") },
  { id: "debug", label: msg("Debug") },
] as const;

type Draft = ProjectScriptInput & { readonly id: string | null };
function actionDraft(script?: ProjectScript | T3ProjectFileScript): Draft {
  return {
    id: script && "id" in script ? script.id : null,
    name: script?.name ?? "",
    command: script?.command ?? "",
    icon: script?.icon ?? "play",
    runOnWorktreeCreate: script?.runOnWorktreeCreate ?? false,
    waitForSetup: script?.async === false,
    runOnSettle: script?.runOnSettle ?? false,
    stopOnSettle: script?.stopOnSettle ?? false,
    previewUrl: script?.previewUrl ?? null,
    autoOpenPreview: script?.autoOpenPreview ?? false,
  };
}

export function ProjectActionsSection({
  target,
  project,
}: {
  readonly target: SettingsTarget;
  readonly project?: EnvironmentProject;
}) {
  const gt = useGT();
  const m = useMessages();
  const {
    environmentId,
    serverConfig: { settings, managedPolicy, keybindings },
  } = target;
  const projects = useProjects();
  const { write, pending, error } = useEnvironmentSettingsWrite(environmentId);
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const disabled =
    pending ||
    !canWrite ||
    !canOperate ||
    isManagedSettingPath(managedPolicy, "defaultProjectScripts") ||
    Boolean(project && isManagedSettingPath(managedPolicy, "projectSettingsOverrides"));
  const scripts = project
    ? resolveProjectScripts(settings, project)
    : settings.defaultProjectScripts;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [importing, setImporting] = useState(false);
  const file = useEnvironmentQuery(
    importing && canRead && project
      ? projectEnvironment.readFile({
          environmentId,
          input: {
            cwd: project.workspaceRoot,
            relativePath: T3_PROJECT_FILE_NAME,
            allowMissing: true,
          },
        })
      : null,
  );
  const data = file.data as ProjectReadFileResult | null;
  const parsed = data?.exists && !data.truncated ? parseT3ProjectFile(data.contents) : null;
  const available =
    parsed?.scripts?.filter(
      (item) =>
        !scripts.some(
          (s) => s.command === item.command || s.name.toLowerCase() === item.name.toLowerCase(),
        ),
    ) ?? [];
  const edit = (next: Draft | null) => {
    setConfirm(false);
    setImporting(false);
    setDraft(next);
  };
  const persist = async (next: readonly ProjectScript[] | null) => {
    if (disabled) return;
    const saved = await write(
      project
        ? {
            projectSettingsOverrides: {
              [project.id]:
                next === null
                  ? clearProjectSettingsOverrides(settings, project.id, ["defaultProjectScripts"])
                  : {
                      ...settings.projectSettingsOverrides[project.id],
                      defaultProjectScripts: next,
                    },
            },
          }
        : { defaultProjectScripts: next ?? [] },
    );
    if (saved) edit(null);
  };
  const save = () => {
    if (!draft) return;
    const input = {
      ...draft,
      name: draft.name.trim(),
      command: draft.command.trim(),
      previewUrl: draft.previewUrl?.trim() || null,
    };
    if (!input.name || !input.command) return;
    const id =
      draft.id ??
      nextProjectScriptId(
        input.name,
        projectScriptIdsInEnvironment(
          settings,
          projects.filter((p) => p.environmentId === environmentId),
        ),
      );
    const next = buildProjectScript(id, input);
    const changed = scripts.map((s) => (s.id === id ? next : releaseClaimedRoles(s, input)));
    void persist(draft.id === null ? [...changed, next] : changed);
  };
  const bound = (s: ProjectScript) =>
    keybindings.some((rule) => rule.command === "script." + s.id + ".run");
  const inherited =
    project && settings.projectSettingsOverrides[project.id]?.defaultProjectScripts === undefined;
  return (
    <SettingsSection title={gt`Actions`}>
      <View className="gap-3 p-4">
        <Text className="text-sm text-foreground-muted">
          {target.label}
          {project ? " · " + project.workspaceRoot : ""}
        </Text>
        {disabled && !pending ? (
          <Text className="text-sm text-foreground-muted">{gt`This connection cannot change project actions.`}</Text>
        ) : null}
        {draft ? (
          <>
            <Text className="text-base text-foreground">
              {draft.id ? gt`Edit Action` : gt`Add Action`}
            </Text>
            <SettingsTextInput
              accessibilityLabel={gt`Name`}
              placeholder={gt`Name`}
              value={draft.name}
              editable={!disabled}
              onChangeText={(name) => setDraft({ ...draft, name })}
            />
            <SettingsTextInput
              accessibilityLabel={gt`Command`}
              placeholder={gt`Command`}
              multiline
              value={draft.command}
              editable={!disabled}
              onChangeText={(command) => setDraft({ ...draft, command })}
            />
            <SettingsTextInput
              accessibilityLabel={gt`Preview URL (optional)`}
              placeholder={gt`Preview URL (optional)`}
              value={draft.previewUrl ?? ""}
              editable={!disabled}
              onChangeText={(previewUrl) => setDraft({ ...draft, previewUrl })}
            />
            <Text className="text-sm text-foreground-muted">{gt`Choose icon`}</Text>
            <View className="flex-row flex-wrap gap-2">
              {icons.map(({ id, label }) => (
                <Button
                  key={id}
                  size="compact"
                  disabled={disabled}
                  label={m(label)}
                  tone={draft.icon === id ? "primary" : "secondary"}
                  onPress={() => setDraft({ ...draft, icon: id })}
                />
              ))}
            </View>
            <SettingsSwitchRow
              icon="arrow.triangle.branch"
              label={gt`Run automatically on worktree creation`}
              value={draft.runOnWorktreeCreate}
              disabled={disabled}
              onValueChange={(runOnWorktreeCreate) => setDraft({ ...draft, runOnWorktreeCreate })}
            />
            {draft.runOnWorktreeCreate ? (
              <SettingsSwitchRow
                icon="clock"
                label={gt`Wait for it to finish before the agent starts`}
                value={draft.waitForSetup}
                disabled={disabled}
                onValueChange={(waitForSetup) => setDraft({ ...draft, waitForSetup })}
              />
            ) : null}
            <SettingsSwitchRow
              icon="arrow.triangle.branch"
              label={gt`Run in the thread's worktree when the thread settles`}
              value={draft.runOnSettle}
              disabled={disabled}
              onValueChange={(runOnSettle) => setDraft({ ...draft, runOnSettle })}
            />
            <SettingsSwitchRow
              icon="clock"
              label={gt`Stop this action when the thread settles`}
              value={draft.stopOnSettle ?? false}
              disabled={disabled}
              onValueChange={(stopOnSettle) => setDraft({ ...draft, stopOnSettle })}
            />
            {draft.previewUrl?.trim() ? (
              <SettingsSwitchRow
                icon="globe"
                label={gt`Open preview automatically when this action runs`}
                value={draft.autoOpenPreview}
                disabled={disabled}
                onValueChange={(autoOpenPreview) => setDraft({ ...draft, autoOpenPreview })}
              />
            ) : null}
            <View className="flex-row flex-wrap gap-2">
              <Button label={gt`Cancel`} disabled={pending} onPress={() => edit(null)} />
              <Button
                tone="primary"
                label={gt`Save action`}
                disabled={disabled || !draft.command.trim() || !draft.name.trim()}
                onPress={save}
              />
            </View>
            {draft.id !== null && !scripts.some((s) => s.id === draft.id && bound(s)) ? (
              <Button
                tone="danger"
                disabled={disabled}
                label={confirm ? gt`Confirm` : gt`Delete action`}
                onPress={() =>
                  confirm
                    ? void persist(scripts.filter((s) => s.id !== draft.id))
                    : setConfirm(true)
                }
              />
            ) : null}
          </>
        ) : (
          <>
            <View className="-mx-4 -mb-2">
              {scripts.map((script) => (
                <ListActionRow
                  icon="chevron.right"
                  key={script.id}
                  label={script.name}
                  disabled={disabled}
                  onPress={() => edit(actionDraft(script))}
                />
              ))}

              <ListActionRow
                icon="plus"
                label={gt`Add action`}
                disabled={disabled}
                onPress={() => edit(actionDraft())}
              />
              {canRead && project ? (
                <ListActionRow
                  icon={importing ? "xmark" : "doc.text"}
                  label={importing ? gt`Cancel` : gt`Import from t3.json`}
                  disabled={disabled}
                  onPress={() => {
                    setConfirm(false);
                    setImporting(!importing);
                  }}
                />
              ) : null}
              {project && !inherited && !scripts.some(bound) ? (
                <ListActionRow
                  icon="arrow.clockwise"
                  disabled={disabled}
                  label={confirm ? gt`Confirm` : gt`Reset to default`}
                  onPress={() => (confirm ? void persist(null) : setConfirm(true))}
                />
              ) : null}
            </View>
            {importing ? (
              file.isPending ? (
                <LoadingLine label={gt`Loading…`} />
              ) : available.length ? (
                available.map((item) => (
                  <Button
                    key={item.name}
                    label={item.name}
                    onPress={() => edit(actionDraft(item))}
                  />
                ))
              ) : (
                <Text className="text-sm text-foreground-muted">
                  {file.error
                    ? gt`Failed to import action.`
                    : data?.exists && !parsed
                      ? gt`t3.json is invalid`
                      : gt`No project scripts`}
                </Text>
              )
            ) : null}
          </>
        )}
        <SettingsError message={error} />
      </View>
    </SettingsSection>
  );
}
