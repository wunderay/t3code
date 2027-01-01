import type { LinkedFileState } from "@t3tools/contracts/server";
import { LINKED_FILES_MAX_COUNT, type LinkedFile } from "@t3tools/contracts/settings";
import { isAbsolutePath } from "@t3tools/shared/path";
import { msg } from "gt-i18n";

export const LINKED_FILES_COPY = {
  title: msg("Linked files"),
  description: msg(
    "Every thread is told where these files are, and reads one when you use a name or term it may define.",
  ),
  add: msg("Add file"),
  share: msg("Share with cloud threads"),
  shareDescription: msg(
    "Cloud threads can't open files here, so they get the text. While this is off, they get neither the text nor the path.",
  ),
  pathProblem: msg("Enter the full path of the file on this environment."),
};

const PROBLEMS = {
  unreadable: msg("This file is missing or can't be read. Threads start without it."),
  tooLarge: msg(
    "Too large for cloud threads: shared files can hold 16 KB in all. Other threads still read it.",
  ),
};

/** What is wrong with a listed file, once the environment has looked at it. */
export function linkedFileProblem(
  file: LinkedFile,
  states: ReadonlyArray<LinkedFileState> | null,
): string | undefined {
  const state = states?.find(({ path }) => path === file.path)?.state;
  return state === undefined || state === "ready" ? undefined : PROBLEMS[state];
}

/** The file a form describes, or null while it can't be saved. */
export function linkedFileFrom(draft: LinkedFile): LinkedFile | null {
  const label = draft.label.trim();
  const path = draft.path.trim();
  return label !== "" && label.length <= 64 && path.length <= 1024 && isAbsolutePath(path)
    ? { label, path, shareWithCloud: draft.shareWithCloud }
    : null;
}

/** The list with `next` in place of `previous`: null adds or removes. A path is listed once. */
export function withLinkedFile(
  files: ReadonlyArray<LinkedFile>,
  previous: LinkedFile | null,
  next: LinkedFile | null,
): ReadonlyArray<LinkedFile> {
  const at = files.findIndex(({ path }) => path === previous?.path);
  const rest = files.filter(({ path }) => path !== previous?.path && path !== next?.path);
  if (next !== null) rest.splice(at === -1 ? rest.length : at, 0, next);
  return rest;
}

export const canAddLinkedFile = (files: ReadonlyArray<LinkedFile>) =>
  files.length < LINKED_FILES_MAX_COUNT;
