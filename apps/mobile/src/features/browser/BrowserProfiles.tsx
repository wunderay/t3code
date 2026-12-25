import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  BROWSER_PROFILE_NAME_MAX_LENGTH,
  BROWSER_PROFILE_MAX_COUNT,
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
  resolveBrowserProfiles,
  isBuiltInBrowserProfileId,
} from "@t3tools/contracts/browserProfile";
import {
  BROWSER_RECORDING_FRAME_RATES,
  DEFAULT_BROWSER_RECORDING_FRAME_RATE,
  type PreviewReportProfilesInput,
} from "@t3tools/contracts/preview";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import * as Dialog from "../../components/ui/Dialog";
import { Button } from "../../components/ui/Button";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { ListSection } from "../../components/ui/ListSection";
import { uuidv4 } from "../../lib/uuid";
import { previewEnvironment } from "../../state/preview";
import { saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { PreviewField, previewSucceeded } from "./PreviewControls";

export function BrowserProfiles({
  environmentId,
  saved,
  disabled,
}: {
  environmentId: EnvironmentId;
  saved: PreviewReportProfilesInput | undefined;
  disabled: boolean;
}) {
  const gt = useGT();
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const save = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const report = useAtomCommand(previewEnvironment.reportProfiles, { reportFailure: false });
  const clear = useAtomCommand(previewEnvironment.clearProfile, { reportFailure: false });
  const settings = saved ?? { profiles: [], defaultProfileId: DEFAULT_BROWSER_PROFILE_ID };
  const profiles = resolveBrowserProfiles(settings.profiles);
  const selected =
    profiles.find((profile) => profile.id === settings.defaultProfileId) ?? profiles[0]!;
  const blocked = busy || disabled;
  const update = async (input: PreviewReportProfilesInput) => {
    setBusy(true);
    const result = await save({
      transform: (current) => ({
        browserProfilesByEnvironment: {
          ...current.browserProfilesByEnvironment,
          [environmentId]: input,
        },
      }),
    });
    const applied =
      previewSucceeded(result) && previewSucceeded(await report({ environmentId, input }));
    setBusy(false);
    return applied;
  };
  const add = async () => {
    const id = uuidv4();
    if (
      await update({
        ...settings,
        defaultProfileId: id,
        profiles: [...settings.profiles, { id, name: name.trim(), kind: "persistent" }],
      })
    )
      setName("");
  };
  const clearData = (remove: boolean) => {
    const title = remove ? gt`Remove profile and data` : gt`Clear cookies and cache`;
    Dialog.confirm({
      title,
      message:
        selected.name +
        "\n" +
        gt`You are signed out of its sites. Server browser tabs open in this profile close now.`,
      confirmText: gt`Clear data`,
      destructive: true,
      onConfirm: () => {
        setBusy(true);
        void clear({ environmentId, input: { profileId: selected.id } })
          .then(async (result) => {
            if (previewSucceeded(result) && remove)
              await update({
                ...settings,
                defaultProfileId: DEFAULT_BROWSER_PROFILE_ID,
                profiles: settings.profiles.filter((profile) => profile.id !== selected.id),
              });
          })
          .finally(() => setBusy(false));
      },
    });
  };
  return (
    <>
      <ListSection title={gt`Browser profiles`}>
        {profiles.map((profile) => (
          <ListChoiceRow
            key={profile.id}
            label={
              profile.id === DEFAULT_BROWSER_PROFILE_ID
                ? gt`Default`
                : profile.id === INCOGNITO_BROWSER_PROFILE_ID
                  ? gt`Incognito`
                  : profile.name
            }
            selected={selected.id === profile.id}
            disabled={blocked}
            onPress={() => void update({ ...settings, defaultProfileId: profile.id })}
          />
        ))}
        {settings.profiles.length < BROWSER_PROFILE_MAX_COUNT ? (
          <View className="gap-3 px-4 py-3">
            <PreviewField
              label={gt`New profile`}
              value={name}
              maxLength={BROWSER_PROFILE_NAME_MAX_LENGTH}
              onChangeText={setName}
            />
            <Button
              label={gt`Add profile`}
              disabled={
                blocked ||
                !name.trim() ||
                profiles.some((profile) => profile.name.toLowerCase() === name.trim().toLowerCase())
              }
              onPress={() => void add()}
            />
          </View>
        ) : null}
        <ListActionRow
          label={gt`Clear cookies and cache`}
          tone="danger"
          disabled={blocked}
          onPress={() => clearData(false)}
        />
        {!isBuiltInBrowserProfileId(selected.id) ? (
          <ListActionRow
            label={gt`Remove profile and data`}
            tone="danger"
            disabled={blocked}
            onPress={() => clearData(true)}
          />
        ) : null}
      </ListSection>
      <ListSection title={gt`Recording frame rate`}>
        {BROWSER_RECORDING_FRAME_RATES.map((rate) => (
          <ListChoiceRow
            key={rate}
            label={String(rate)}
            selected={
              (settings.recordingFrameRate ?? DEFAULT_BROWSER_RECORDING_FRAME_RATE) === rate
            }
            disabled={blocked}
            onPress={() => void update({ ...settings, recordingFrameRate: rate })}
          />
        ))}
      </ListSection>
    </>
  );
}
