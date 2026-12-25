import { ForwardCompatibleArray } from "@t3tools/contracts/baseSchemas";
import { ComposerContextRecord } from "@t3tools/contracts/composerContext";
import { replaceComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** Keeps the stash menu scannable; the user decides what to drop. */
export const MAX_PROMPT_STASH_ENTRIES = 20;
const PREVIEW_LENGTH = 60;

const PromptStashEntrySchema = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.String,
  text: Schema.String,
  context: Schema.optional(
    Schema.Struct({
      version: Schema.Literal(1),
      records: ForwardCompatibleArray(ComposerContextRecord),
    }),
  ),
});
export type PromptStashEntry = typeof PromptStashEntrySchema.Type;

const decodeStashFile = Schema.decodeUnknownSync(
  Schema.Struct({ entries: Schema.Array(Schema.Unknown) }),
);
const decodeEntry = Schema.decodeUnknownOption(PromptStashEntrySchema);

/** The saved stash; an entry that no longer decodes is dropped alone, not with the rest. */
export function decodePromptStash(json: unknown): ReadonlyArray<PromptStashEntry> {
  return decodeStashFile(json).entries.flatMap((entry) => Option.toArray(decodeEntry(entry)));
}

/** The menu line for a stashed prompt: its first line, chips shown by their labels. */
export function stashPreview(text: string): string {
  const line =
    replaceComposerContextReferences(text, (reference) => reference.label)
      .trim()
      .split("\n")[0] ?? "";
  return line.length > PREVIEW_LENGTH ? `${line.slice(0, PREVIEW_LENGTH - 1)}…` : line;
}

export interface StashedPromptText {
  readonly text: string;
}

/** The stash with `entry` on top, or null when it is full or the prompt is empty. */
export function withStashedPrompt<Entry extends StashedPromptText>(
  entries: ReadonlyArray<Entry>,
  entry: Entry,
): ReadonlyArray<Entry> | null {
  if (entries.length >= MAX_PROMPT_STASH_ENTRIES || entry.text.trim().length === 0) return null;
  return [entry, ...entries];
}
