import { useAtomValue } from "@effect/atom-react";
import type { OrchestrationMessageContext } from "@t3tools/contracts/composerContext";
import * as Atom from "effect/reactivity/Atom";
import { useEffect } from "react";

import { writeFileAtomically } from "../lib/atomic-file";
import { uuidv4 } from "../lib/uuid";
import { appAtomRegistry } from "./atom-registry";
import { decodePromptStash, withStashedPrompt, type PromptStashEntry } from "./promptStash.logic";

const STASH_DIRECTORY = "composer-drafts";
const STASH_FILE = "prompt-stash.json";

export const promptStashAtom = Atom.make<ReadonlyArray<PromptStashEntry>>([]).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile-prompt-stash"),
);

let loadPromise: Promise<void> | null = null;

async function stashFile() {
  const { Directory, File, Paths } = await import("expo-file-system");
  const directory = new Directory(Paths.document, STASH_DIRECTORY);
  directory.create({ idempotent: true, intermediates: true });
  return new File(directory, STASH_FILE);
}

function loadPromptStash(): Promise<void> {
  loadPromise ??= stashFile()
    .then(async (file) => {
      if (!file.exists) return;
      const entries = decodePromptStash(JSON.parse(await file.text()));
      // A stash made before loading finished goes on top of what was saved.
      appAtomRegistry.set(promptStashAtom, [...appAtomRegistry.get(promptStashAtom), ...entries]);
    })
    .catch((error: unknown) => console.warn("[prompt-stash] failed to load", error));
  return loadPromise;
}

// Writes after loading, so a stash made meanwhile cannot replace what was saved.
async function persist(): Promise<void> {
  await loadPromptStash();
  const entries = appAtomRegistry.get(promptStashAtom);
  await writeFileAtomically(await stashFile(), JSON.stringify({ entries }));
}

export function usePromptStash(): ReadonlyArray<PromptStashEntry> {
  const entries = useAtomValue(promptStashAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts loading the stash from native storage on first use
  useEffect(() => {
    void loadPromptStash();
  }, []);
  return entries;
}

/** Saves a prompt for later. False when the stash is full. */
export function stashPrompt(text: string, context: OrchestrationMessageContext | undefined) {
  const next = withStashedPrompt(appAtomRegistry.get(promptStashAtom), {
    id: uuidv4(),
    createdAt: new Date().toISOString(),
    text,
    ...(context && context.records.length > 0 ? { context } : {}),
  });
  if (next === null) return false;
  appAtomRegistry.set(promptStashAtom, next);
  void persist().catch((error: unknown) => console.warn("[prompt-stash] failed to save", error));
  return true;
}

/** Removes an entry from the stash and returns it. */
export function takeStashedPrompt(id: string): PromptStashEntry | null {
  const entries = appAtomRegistry.get(promptStashAtom);
  const entry = entries.find((candidate) => candidate.id === id) ?? null;
  if (entry === null) return null;
  const next = entries.filter((candidate) => candidate.id !== id);
  appAtomRegistry.set(promptStashAtom, next);
  void persist().catch((error: unknown) => console.warn("[prompt-stash] failed to save", error));
  return entry;
}
