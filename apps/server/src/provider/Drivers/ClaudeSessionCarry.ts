import { ClaudeSettings, type ServerSettings } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { resolveClaudeHomePath } from "./ClaudeHome.ts";

const decodeClaudeSettings = Schema.decodeUnknownOption(ClaudeSettings);

/** The Claude homes of every configured Claude account, the default one included. */
export const claudeSessionHomes = Effect.fn("claudeSessionHomes")(function* (
  settings: Pick<ServerSettings, "providerInstances">,
  environment: NodeJS.ProcessEnv,
) {
  const homes = new Set([yield* resolveClaudeHomePath({ homePath: "" }, environment)]);
  for (const instance of Object.values(settings.providerInstances)) {
    if (instance.driver !== "claudeAgent") continue;
    const config = decodeClaudeSettings(instance.config ?? {});
    if (Option.isNone(config)) continue;
    // An account may name its home in its own environment instead of its settings.
    const own = instance.environment?.find((variable) => variable.name === "CLAUDE_CONFIG_DIR");
    homes.add(
      yield* resolveClaudeHomePath(
        config.value,
        typeof own?.value === "string"
          ? { ...environment, CLAUDE_CONFIG_DIR: own.value }
          : environment,
      ),
    );
  }
  return [...homes];
});

/**
 * Copies session `sessionId` into `projectsDir` when another Claude home holds a newer copy, so
 * an account resumes the conversation another account left, subagent transcripts included.
 * Returns whether it copied.
 */
export const carryClaudeSession = Effect.fn("carryClaudeSession")(function* (input: {
  readonly projectsDir: string;
  readonly homes: ReadonlyArray<string>;
  readonly sessionId: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const transcript = `${input.sessionId}.jsonl`;
  const newestIn = Effect.fnUntraced(function* (projectsDir: string) {
    let newest:
      | { readonly project: string; readonly mtime: number; readonly modified: Date | undefined }
      | undefined;
    for (const project of yield* fileSystem
      .readDirectory(projectsDir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
      const info = yield* fileSystem
        .stat(path.join(projectsDir, project, transcript))
        .pipe(Effect.option);
      if (Option.isNone(info) || info.value.type !== "File") continue;
      const modified = Option.getOrUndefined(info.value.mtime);
      const mtime = modified?.getTime() ?? 0;
      if (newest === undefined || mtime > newest.mtime) newest = { project, mtime, modified };
    }
    return newest;
  });
  const own = path.resolve(input.projectsDir);
  let source:
    | {
        readonly dir: string;
        readonly project: string;
        readonly mtime: number;
        readonly modified: Date | undefined;
      }
    | undefined;
  for (const home of input.homes) {
    const dir = path.resolve(home, "projects");
    if (dir === own) continue;
    const found = yield* newestIn(dir);
    if (found !== undefined && (source === undefined || found.mtime > source.mtime)) {
      source = { dir, ...found };
    }
  }
  if (source === undefined) return false;
  const current = yield* newestIn(own);
  if (current !== undefined && current.mtime >= source.mtime) return false;
  const target = path.join(own, source.project);
  yield* fileSystem.makeDirectory(target, { recursive: true });
  // Subagent transcripts and saved tool results sit in a folder named after the session.
  const extras = path.join(source.dir, source.project, input.sessionId);
  if (yield* fileSystem.exists(extras).pipe(Effect.orElseSucceed(() => false))) {
    yield* fileSystem.copy(extras, path.join(target, input.sessionId), { overwrite: true });
  }
  // Claude never sees a half-copied transcript.
  const partial = path.join(target, `.${transcript}.carry`);
  yield* fileSystem.copyFile(path.join(source.dir, source.project, transcript), partial);
  // Keeping the source's time stops the copy from looking newer and being carried back unchanged.
  if (source.modified !== undefined) {
    yield* fileSystem.utimes(partial, source.modified, source.modified);
  }
  yield* fileSystem.rename(partial, path.join(target, transcript));
  return true;
});
