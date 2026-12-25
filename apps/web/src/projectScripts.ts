import { SCRIPT_RUN_COMMAND_PATTERN, type KeybindingCommand } from "@t3tools/contracts/keybindings";
import type { ProjectScript } from "@t3tools/contracts/project";
export {
  type ProjectScriptInput,
  buildProjectScript,
  releaseClaimedRoles,
  nextProjectScriptId,
  projectScriptIdsInEnvironment,
} from "@t3tools/shared/projectScripts";
import * as Schema from "effect/Schema";
const isScriptRunCommand = Schema.is(SCRIPT_RUN_COMMAND_PATTERN);

export function commandForProjectScript(scriptId: string): KeybindingCommand | null {
  const command = `script.${scriptId}.run`;
  return isScriptRunCommand(command) ? command : null;
}

const [SCRIPT_RUN_PREFIX, , SCRIPT_RUN_SUFFIX] = SCRIPT_RUN_COMMAND_PATTERN.parts;

export function projectScriptIdFromCommand(command: string): string | null {
  const trimmed = command.trim();
  // Shortcut matching calls this on keystrokes, and the schema check is slow.
  if (!trimmed.startsWith(SCRIPT_RUN_PREFIX.literal) || !isScriptRunCommand(trimmed)) {
    return null;
  }
  return trimmed.slice(SCRIPT_RUN_PREFIX.literal.length, -SCRIPT_RUN_SUFFIX.literal.length);
}

export function primaryProjectScript(scripts: ReadonlyArray<ProjectScript>): ProjectScript | null {
  const regular = scripts.find((script) => !script.runOnWorktreeCreate && !script.runOnSettle);
  return regular ?? scripts.find((script) => !script.runOnSettle) ?? null;
}
