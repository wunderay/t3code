import { AuthFilesystemReadScope, AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { LoadingLine } from "../../components/ui/Loading";
import { useEnvironmentServerConfig, useProject } from "../../state/entities";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { SettingsError, SettingsTextInput } from "../settings/ProviderSettingsPage";
import { cloneFilePath, COPY_FILE_LIMIT, COPY_BYTE_LIMIT } from "./AddProjectScreen.logic";

export function useIgnoredFileCopy(
  ref: ScopedProjectRef | undefined,
  targetId: EnvironmentId | null,
  disabled: boolean,
) {
  const gt = useGT();
  const project = useProject(ref ?? null);
  const capabilities = useEnvironmentServerConfig(ref?.environmentId ?? null)?.environment
    .capabilities;
  const canRead = useEnvironmentScope(ref?.environmentId ?? null, AuthFilesystemReadScope);
  const canWrite = useEnvironmentScope(targetId, AuthFilesystemWriteScope);
  const available =
    project &&
    project.environmentId !== targetId &&
    canRead &&
    canWrite &&
    capabilities?.ignoredFileListing;
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [query, setQuery] = useState("");
  const scope = JSON.stringify([
    project?.environmentId,
    project?.id,
    project?.workspaceRoot,
    targetId,
  ]);
  const [previousScope, setPreviousScope] = useState(scope);
  const [selected, setSelected] = useState<readonly string[]>([]);
  if (scope !== previousScope) {
    setPreviousScope(scope);
    setSelected([]);
  }
  const listing = useEnvironmentQuery(
    open && available
      ? projectEnvironment.listIgnoredFiles({
          environmentId: project.environmentId,
          input: { cwd: project.workspaceRoot, ...(query ? { query } : {}) },
        })
      : null,
  );
  const options = { reportFailure: false, reportDefect: false };
  const read = useAtomQueryRunner(projectEnvironment.readFile, { ...options, refresh: true });
  const write = useAtomCommand(projectEnvironment.writeFile, options);
  const files = listing.data?.files ?? [];
  const title = gt`Copy ignored files`;
  const copy = async (cwd: string) => {
    if (!selected.length) return null;
    if (!available || !targetId) return gt`The connection dropped before this finished.`;
    for (const path of selected) {
      const relativePath = cloneFilePath(
        project.repositoryIdentity?.rootPath,
        project.workspaceRoot,
        path,
      );
      const failure = gt`Could not copy ${{ path }}.`;
      if (!relativePath) return failure;
      const result = await read({
        environmentId: project.environmentId,
        input: { cwd: project.workspaceRoot, relativePath: path },
      });
      if (
        result._tag !== "Success" ||
        result.value.readOnly ||
        result.value.truncated ||
        result.value.byteLength > COPY_BYTE_LIMIT
      )
        return failure;
      const saved = await write({
        environmentId: targetId,
        input: { cwd, relativePath, contents: result.value.contents },
      });
      if (saved._tag !== "Success") return failure;
      setSelected((current) => current.filter((item) => item !== path));
    }
    return null;
  };
  const picker =
    available || selected.length ? (
      <SettingsSection>
        <ListActionRow
          label={title}
          description={gt`${{ selected: selected.length }} of ${{ total: COPY_FILE_LIMIT }}`}
          disabled={disabled}
          onPress={() => setOpen(!open)}
        />
        {open ? (
          <>
            {capabilities?.ignoredFileSearch ? (
              <View className="px-4 py-2">
                <SettingsTextInput
                  placeholder={gt`Search ignored files`}
                  accessibilityLabel={gt`Search ignored files`}
                  editable={!disabled}
                  value={draft}
                  maxLength={256}
                  onChangeText={(text) => {
                    setDraft(text);
                    if (!text.trim()) setQuery("");
                  }}
                  returnKeyType="search"
                  onSubmitEditing={() => setQuery(draft.trim())}
                />
              </View>
            ) : null}
            <SettingsError message={listing.error} />
            {listing.isPending ? (
              <LoadingLine label={gt`Finding ignored files…`} className="p-4" />
            ) : null}
            {listing.isSuccess && !files.length ? (
              <ListRowLayout
                label={query ? gt`No ignored files match.` : gt`No ignored files to copy.`}
              />
            ) : null}
            {files.map((file) => {
              const checked = selected.includes(file.path);
              const tooLarge = file.byteLength > COPY_BYTE_LIMIT;
              return (
                <SettingsSwitchRow
                  key={file.path}
                  label={file.path}
                  subtitle={tooLarge ? gt`Too large to copy.` : undefined}
                  disabled={
                    disabled || tooLarge || (!checked && selected.length >= COPY_FILE_LIMIT)
                  }
                  value={checked}
                  onValueChange={(value) =>
                    setSelected((current) =>
                      value
                        ? [...current, file.path]
                        : current.filter((item) => item !== file.path),
                    )
                  }
                />
              );
            })}
            {listing.data?.truncated ? (
              <ListRowLayout label={gt`Showing the first ${{ count: files.length }} files.`} />
            ) : null}
            {selected.length ? (
              <ListActionRow
                label={gt`Select none`}
                disabled={disabled}
                onPress={() => setSelected([])}
              />
            ) : null}
          </>
        ) : null}
      </SettingsSection>
    ) : null;
  return { picker, copy };
}
