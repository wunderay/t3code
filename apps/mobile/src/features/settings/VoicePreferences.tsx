import { speechLanguageLabel } from "@t3tools/client-runtime/speech-model-search";
import { useAtomValue } from "@effect/atom-react";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  SpeechCustomWords,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts/speech";
import { cloudSpeechLanguages, effectiveSpeechLanguage } from "@t3tools/shared/speech";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT, useLocale } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentScope } from "../../state/session";
import { useEnvironmentQuery } from "../../state/query";
import { voiceSpeechStatusAtom } from "../voice-input/voiceDestination";
import type { VoiceGrant } from "../voice-input/voiceGrantStorage";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import {
  SettingsTextInput,
  SettingsError,
  useEnvironmentSettingsWrite,
} from "./ProviderSettingsPage";
import { useSettingsEnvironmentFilter } from "./settings-environment-filter";
import {
  resolveMobileSettingsTargets,
  managedSettingReason,
  planMobileScopedSettingsClear,
  planMobileScopedSettingsPatch,
  type ScopedMobileSettingsTarget,
} from "./settings-scoped-server";

const valid = Schema.is(SpeechCustomWords);
function DictionaryEditor({
  words,
  disabled,
  save,
}: {
  readonly words: SpeechCustomWords;
  readonly disabled: boolean;
  readonly save: (words: SpeechCustomWords) => Promise<boolean>;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [aliasFor, setAliasFor] = useState<string | null>(null);
  const entries = draft
    .split(/[,\n]/)
    .map((s) => s.trim().replace(/\s+/g, " "))
    .filter(Boolean);
  const next =
    aliasFor === null
      ? [...words, ...entries.map((term) => ({ term, aliases: [] }))]
      : words.map((w) => (w.term === aliasFor ? { ...w, aliases: [...w.aliases, ...entries] } : w));
  const reset = () => {
    setAliasFor(null);
    setDraft("");
  };
  const hint = aliasFor ? gt`Alias for ${{ term: aliasFor }}` : gt`Add words, separated by commas`;
  const invalid = !valid(next);
  return (
    <View className="gap-2 p-4">
      <SettingsTextInput
        editable={!disabled}
        value={draft}
        onChangeText={setDraft}
        accessibilityLabel={hint}
        placeholder={hint}
      />
      {invalid ? (
        <Text className="text-sm text-danger-foreground">{gt`Use unique words of up to 50 characters. Limit 100 terms and 8 aliases per term.`}</Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button
          size="compact"
          disabled={disabled || !entries.length || invalid}
          label={gt`Add`}
          onPress={async () => {
            if (await save(next)) reset();
          }}
        />
        {aliasFor ? <Button size="compact" tone="text" label={gt`Cancel`} onPress={reset} /> : null}
      </View>
      {words.map(({ term, aliases }) => (
        <View key={term} className="gap-1 border-t border-border-subtle pt-2">
          <View className="flex-row items-center gap-1">
            <Text className="flex-1 text-base text-foreground">{term}</Text>
            <Button
              size="compact"
              tone="text"
              disabled={disabled || aliases.length >= 8}
              label={gt`Alias`}
              accessibilityLabel={gt`Add an alias for ${{ term }}`}
              onPress={() => {
                setAliasFor(term);
                setDraft("");
              }}
            />
            <Button
              size="compact"
              tone="text"
              disabled={disabled}
              label={gt`Remove`}
              accessibilityLabel={gt`Remove ${{ term }}`}
              onPress={async () => {
                if ((await save(words.filter((w) => w.term !== term))) && aliasFor === term)
                  reset();
              }}
            />
          </View>
          {aliases.map((entry) => (
            <View key={entry} className="flex-row items-center pl-4">
              <Text className="flex-1 text-sm text-foreground-muted">{entry}</Text>
              <Button
                size="compact"
                tone="text"
                disabled={disabled}
                label={gt`Remove`}
                accessibilityLabel={gt`Remove ${{ entry }}`}
                onPress={() =>
                  void save(
                    words.map((w) =>
                      w.term === term ? { ...w, aliases: aliases.filter((a) => a !== entry) } : w,
                    ),
                  )
                }
              />
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

function SharedDictionary({
  target,
  label,
}: {
  readonly target: ScopedMobileSettingsTarget;
  readonly label: string;
}) {
  const gt = useGT();
  const id = target.environment.environmentId;
  const { write, error, pending } = useEnvironmentSettingsWrite(id);
  const canWrite = useEnvironmentScope(id, AuthSettingsWriteScope);
  const disabled =
    !canWrite || pending || !!managedSettingReason([target], ["speechProjectCustomWords"]);
  const project = target.projectId !== null;
  const save = async (words: SpeechCustomWords | null) => {
    const [update] =
      words === null
        ? planMobileScopedSettingsClear([target], ["speechProjectCustomWords"])
        : planMobileScopedSettingsPatch([target], project, { speechProjectCustomWords: words });
    return !!update && write(update.patch);
  };
  return (
    <SettingsSection
      title={project ? gt`Project dictionary` : gt`Shared dictionary`}
      footer={
        project
          ? gt`Used by everyone who dictates in ${{ label }}.`
          : gt`Used by everyone who dictates on this environment.`
      }
    >
      <Text className="px-4 pt-3 text-sm text-foreground-muted">
        {target.environment.label}
        {project ? " · " + label : ""}
      </Text>
      <DictionaryEditor
        words={target.settings.speechProjectCustomWords}
        disabled={disabled}
        save={save}
      />
      {project && target.sources.speechProjectCustomWords === "project" ? (
        <Button
          label={gt`Use defaults`}
          tone="text"
          disabled={disabled}
          onPress={() => void save(null)}
        />
      ) : null}
      <SettingsError message={error} />
    </SettingsSection>
  );
}

function RecognitionOptions({
  grant,
  options,
  sendWords,
  save,
  setGrant,
  disabled,
}: {
  readonly grant: VoiceGrant;
  readonly options: SpeechTranscriptionOptions;
  readonly sendWords: boolean;
  readonly save: (patch: Partial<SpeechTranscriptionOptions>) => void;
  readonly setGrant: (v: boolean) => void;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [open, setOpen] = useState(false);
  const { destination } = grant;
  const { data: status } = useEnvironmentQuery(
    destination.kind === "environment" ? voiceSpeechStatusAtom(destination.environmentId) : null,
  );
  const model =
    destination.kind === "cloud"
      ? cloudSpeechLanguages
      : status?.supported && status.languages
        ? {
            languages: status.languages,
            supportsLanguageDetection: status.supportsLanguageDetection ?? false,
          }
        : null;
  const choices = model
    ? [...(model.supportsLanguageDetection ? ["auto"] : []), ...model.languages]
    : [];
  const display = (code: string) =>
    code === "auto"
      ? gt({ context: "automatic language detection" })`Auto`
      : speechLanguageLabel(code, locale);
  const language = model ? effectiveSpeechLanguage(model, options.speechLanguage) : "auto";
  return (
    <SettingsSection title={gt`Transcription`}>
      {choices.length ? (
        <View className="gap-2 p-3">
          <Button
            label={gt`Language` + " · " + display(language)}
            disabled={disabled || choices.length === 1}
            onPress={() => setOpen(!open)}
          />
          {open
            ? choices.map((code) => (
                <ListChoiceRow
                  key={code}
                  label={display(code)}
                  selected={code === language}
                  onPress={() => {
                    save({ speechLanguage: code });
                    setOpen(false);
                  }}
                />
              ))
            : null}
        </View>
      ) : null}
      {destination.kind === "environment" && status?.supported && status.supportsTranslation ? (
        <SettingsSwitchRow
          label={gt`Translate to English`}
          subtitle={gt`Speak any language and get English text.`}
          icon="globe"
          value={options.speechTranslateToEnglish}
          disabled={disabled}
          onValueChange={(speechTranslateToEnglish) => save({ speechTranslateToEnglish })}
        />
      ) : null}
      {destination.kind !== "cloud" || destination.provider !== "openai" ? (
        <SettingsSwitchRow
          icon="clock"
          label={gt`Silence filtering`}
          subtitle={gt`Skip silence and background noise before transcribing.`}
          disabled={disabled}
          value={options.speechSilenceFiltering}
          onValueChange={(speechSilenceFiltering) => save({ speechSilenceFiltering })}
        />
      ) : null}
      <SettingsSwitchRow
        icon="bolt.circle"
        label={gt`Remove filler words`}
        subtitle={gt`Drop “um” and “uh” from transcripts.`}
        disabled={disabled}
        value={options.speechRemoveFillerWords}
        onValueChange={(speechRemoveFillerWords) => save({ speechRemoveFillerWords })}
      />
      <SettingsSwitchRow
        icon="globe"
        label={gt`Dictionary`}
        subtitle={gt`Send dictionary terms, aliases and project names with recordings to this destination, including its selected cloud provider.`}
        value={sendWords}
        disabled={disabled}
        onValueChange={setGrant}
      />
    </SettingsSection>
  );
}

export function VoicePreferences({ grant }: { readonly grant: VoiceGrant | null }) {
  const gt = useGT();
  const prefs = useAtomValue(mobilePreferencesAtom);
  const write = useAtomCommand(saveMobilePreferences);
  const ready = AsyncResult.isSuccess(prefs) && !prefs.waiting;
  const options =
    (AsyncResult.isSuccess(prefs) && prefs.value.speechOptions) ||
    DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS;
  const save = async (patch: Partial<SpeechTranscriptionOptions>) =>
    AsyncResult.isSuccess(
      await write({
        transform: (p) => ({
          speechOptions: { ...(p.speechOptions ?? DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS), ...patch },
        }),
      }),
    );
  const { selectedTargets, selectedProjectKey, projectGroups } = useSettingsEnvironmentFilter();
  const project = projectGroups.find((group) => group.key === selectedProjectKey);
  const targets = resolveMobileSettingsTargets(
    selectedTargets,
    selectedProjectKey === null ? null : (project?.members.map((m) => m.project) ?? []),
  );
  return (
    <>
      {grant ? (
        <RecognitionOptions
          key={grant.id}
          grant={grant}
          options={options}
          disabled={!ready}
          save={(patch) => void save(patch)}
          sendWords={AsyncResult.isSuccess(prefs) && prefs.value.vocabularyGrantId === grant.id}
          setGrant={(on) => void write({ vocabularyGrantId: on ? grant.id : "" })}
        />
      ) : null}
      <SettingsSection
        title={gt`Your dictionary`}
        footer={gt`Names and terms to spell your way, saved on this device.`}
      >
        <DictionaryEditor
          words={options.speechCustomWords}
          save={(speechCustomWords) => save({ speechCustomWords })}
          disabled={!ready}
        />
      </SettingsSection>
      {targets.map((target) => (
        <SharedDictionary
          key={JSON.stringify([target.environment.environmentId, target.projectId])}
          target={target}
          label={project?.label ?? target.environment.label}
        />
      ))}
    </>
  );
}
