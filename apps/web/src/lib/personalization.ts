import { type M, mSource, msg } from "gt-react";
import { randomUUID } from "~/lib/utils";
import * as Schema from "effect/Schema";
import {
  ComposerContextId,
  COMPOSER_CONTEXT_MAX_RECORDS,
  type OrchestrationMessageContext,
} from "@t3tools/contracts/composerContext";
import { formatComposerContextReference } from "@t3tools/shared/composerContextReferences";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "../hooks/useLocalStorage";

const storage = "t3code:personalization:v1";
export const limit = 2400;
const field = Schema.String.check(Schema.isMaxLength(limit));
const PreferencesSchema = Schema.Struct({
  enabled: Schema.Boolean,
  instructions: field,
  sharedEnabled: Schema.Boolean,
  profile: Schema.String,
  profiles: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, speech: field })),
  providers: Schema.Record(
    Schema.String,
    Schema.Struct({ profile: Schema.String, instructions: field }),
  ),
  threads: Schema.Record(Schema.String, Schema.String),
  learning: Schema.Boolean,
  memory: field,
});
export type Preferences = typeof PreferencesSchema.Type;
export const defaults: Preferences = {
  enabled: false,
  instructions: "",
  sharedEnabled: true,
  profile: "",
  profiles: [],
  providers: {},
  threads: {},
  learning: false,
  memory: "",
};
export const usePersonalization = () => useLocalStorage(storage, defaults, PreferencesSchema);
export const readPreferences = () => readLocalStorageValue(storage, defaults, PreferencesSchema);
export const scopeKey = (environment: string, thread: string) =>
  JSON.stringify([environment, thread]);
function choice(p: Preferences, driver: string, key: string) {
  const provider = p.providers[driver]?.profile;
  const thread = p.threads[key];
  return !p.enabled || provider === "off" ? "off" : thread || provider || p.profile;
}
type Message = { readonly text: string; readonly context: OrchestrationMessageContext | undefined };
export function personalize(
  input: Message,
  p: Preferences,
  driver: string,
  key: string,
  m: M = mSource,
): Message {
  const id = choice(p, driver, key);
  if (id === "off" || input.text.trimStart().startsWith("/")) return input;
  const speech = p.profiles.find((profile) => profile.id === id)?.speech.trim();
  const instructions = p.sharedEnabled ? p.instructions.trim() : "";
  const provider = p.providers[driver]?.instructions.trim();
  const memory = p.memory.trim();
  if (!speech && !instructions && !provider && !memory) return input;
  const records = input.context?.records ?? [];
  if (
    records.length >= COMPOSER_CONTEXT_MAX_RECORDS ||
    records.some((r) => r.kind === "personalization")
  )
    return input;
  const record = {
    version: 1 as const,
    kind: "personalization",
    contextId: ComposerContextId.make("personalization_" + randomUUID()),
    label: m(msg("Personalization")),
    payload: {
      ...(speech ? { personalityAndSpeakingStyle: speech } : {}),
      ...(instructions ? { userInstructions: instructions } : {}),
      ...(provider ? { providerInstructions: provider } : {}),
      ...(memory ? { rememberedPreferences: memory } : {}),
    },
  };
  return {
    text: input.text + "\n\n" + formatComposerContextReference(record),
    context: { version: 1, ...input.context, records: [...records, record] },
  };
}
export function learn(p: Preferences, text: string, driver: string, key: string): Preferences {
  if (!p.learning || choice(p, driver, key) === "off") return p;
  const note = /^remember that[ \t]+(.+)$/iu.exec(text.trim())?.[1]?.trim();
  if (!note || p.memory.split("\n").includes(note)) return p;
  const memory = [p.memory.trim(), note].filter(Boolean).join("\n");
  return memory.length <= limit ? { ...p, memory } : p;
}
export function rememberPreference(text: string, driver: string, key: string) {
  const p = readPreferences();
  const next = learn(p, text, driver, key);
  if (next !== p) writeLocalStorageValue(storage, next, defaults, PreferencesSchema);
}
export function setThreadProfile(key: string, id: string) {
  writeLocalStorageValue(
    storage,
    (p) => {
      const threads = { ...p.threads };
      if (id === "default") delete threads[key];
      else threads[key] = id;
      return { ...p, threads };
    },
    defaults,
    PreferencesSchema,
  );
}
export function inheritProfile(from: string, to: string) {
  const value = readPreferences().threads[from];
  if (value)
    writeLocalStorageValue(
      storage,
      (p) => ({ ...p, threads: { ...p.threads, [to]: value } }),
      defaults,
      PreferencesSchema,
    );
}
