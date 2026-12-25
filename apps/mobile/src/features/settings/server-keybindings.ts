import {
  KeybindingRule,
  type KeybindingCommand,
  type ResolvedKeybindingRule,
  type ResolvedKeybindingsConfig,
} from "@t3tools/contracts/keybindings";
import {
  compileResolvedKeybindingRule,
  defaultBindingForBinding,
  shortcutToKeybindingInput,
  whenAstToExpression,
} from "@t3tools/shared/keybindings";
import * as Schema from "effect/Schema";

const isRule = Schema.is(KeybindingRule);
export function bindingTarget(binding: ResolvedKeybindingRule): KeybindingRule {
  const when = whenAstToExpression(binding.whenAst);
  return {
    command: binding.command,
    key: shortcutToKeybindingInput(binding.shortcut),
    ...(when ? { when } : {}),
  };
}
export function bindingRows(bindings: ResolvedKeybindingsConfig) {
  const rows = bindings.map((binding) => {
    const rule = bindingTarget(binding);
    const original = defaultBindingForBinding(binding, bindings);
    const reset = original ? bindingTarget(original) : null;
    const isDefault = rule.key === reset?.key && rule.when === reset.when;
    const unassigned = rule.when === "false" && rule.key === reset?.key;
    return { rule, reset, isDefault, unassigned, id: JSON.stringify(rule) };
  });
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}
export type BindingRow = ReturnType<typeof bindingRows>[number];
export function bindingDraft(command: KeybindingCommand, key: string, when: string) {
  const rule = { command, key: key.trim(), ...(when.trim() ? { when: when.trim() } : {}) };
  if (!isRule(rule)) return null;
  const resolved = compileResolvedKeybindingRule(rule);
  return resolved ? bindingTarget(resolved) : null;
}

export function shortcutConflicts(
  rows: readonly BindingRow[],
  draft: KeybindingRule,
  except?: string,
) {
  return rows
    .filter(
      (row) =>
        row.id !== except &&
        row.rule.key === draft.key &&
        row.rule.when !== "false" &&
        draft.when !== "false",
    )
    .map((row) => row.rule.command);
}
