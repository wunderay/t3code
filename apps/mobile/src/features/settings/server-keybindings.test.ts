import { it, expect } from "vite-plus/test";
import {
  DEFAULT_RESOLVED_KEYBINDINGS,
  compileResolvedKeybindingsConfig,
  compileResolvedKeybindingRule,
} from "@t3tools/shared/keybindings";
import { bindingRows, bindingDraft, bindingTarget, shortcutConflicts } from "./server-keybindings";

it("round-trips desktop shortcuts with conditions, including space, plus and escape", () => {
  const rules = compileResolvedKeybindingsConfig([
    { command: "thread.pin", key: "ctrl++", when: "!(terminalFocus || composerFocus)" },
    { command: "thread.pin", key: "ctrl+space", when: "terminalFocus" },
    { command: "thread.pin", key: "escape", when: "!terminalFocus" },
  ]);
  expect(rules).toHaveLength(3);
  for (const rule of [...DEFAULT_RESOLVED_KEYBINDINGS, ...rules])
    expect(compileResolvedKeybindingRule(bindingTarget(rule))).toEqual(rule);
  expect(bindingRows(rules).map((r) => r.id)).toEqual(
    rules.map((r) => JSON.stringify(bindingTarget(r))),
  );
});
it("rejects invalid shortcuts and conditions and warns about overlapping bindings", () => {
  expect(bindingDraft("thread.pin", "ctrl+", "")).toBeNull();
  expect(bindingDraft("thread.pin", "ctrl+k", "!")).toBeNull();
  const rows = bindingRows(DEFAULT_RESOLVED_KEYBINDINGS);
  expect(shortcutConflicts(rows, bindingDraft("thread.pin", " MOD+B ", "")!)).toContain(
    "sidebar.toggle",
  );
  const row = rows.find((r) => r.rule.command === "sidebar.toggle")!;
  expect(shortcutConflicts(rows, row.rule, row.id)).not.toContain("sidebar.toggle");
});
it("recovers the original default for an unassigned shortcut even with siblings", () => {
  const rows = bindingRows(
    compileResolvedKeybindingsConfig([
      { command: "workspace.focusNext", key: "f6", when: "false" },
      { command: "workspace.focusNext", key: "mod+f6" },
    ]),
  );
  expect(rows[0]).toMatchObject({
    unassigned: true,
    reset: { command: "workspace.focusNext", key: "f6" },
  });
  expect(rows[1]?.isDefault).toBe(true);
});
