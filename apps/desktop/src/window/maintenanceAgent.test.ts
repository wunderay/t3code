import { assert, it } from "@effect/vitest";
import { agentArgs, agentConfig, agentPrompt, describe, verdict } from "./maintenanceAgent.ts";

it("maps T3 permission levels onto each CLI, defaulting to full access", () => {
  const config = agentConfig({ cli: "codex", mode: "nonsense", model: 'bad"model' });
  assert.equal(config.mode, "full-access");
  assert.equal(config.model, "");
  assert.include(agentArgs(config, "C:/w"), "--dangerously-bypass-approvals-and-sandbox");
  assert.includeMembers(agentArgs({ ...config, mode: "approval-required" }, "C:/w"), [
    "--sandbox",
    "read-only",
  ]);
  const claude = agentArgs({ ...config, cli: "claude", mode: "auto-accept-edits", model: "m" }, "");
  assert.includeMembers(claude, ["--permission-mode", "acceptEdits", "--model", "m"]);
});

it("turns both CLIs' streams into readable lines and finds the verdict", () => {
  assert.equal(
    describe(
      JSON.stringify({ type: "item.started", item: { type: "command_execution", command: "ls" } }),
    )?.text,
    "$ ls",
  );
  const claude = describe(
    JSON.stringify({
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "Looking" },
          { type: "tool_use", name: "Bash", input: { command: "git status" } },
        ],
      },
    }),
  );
  assert.equal(claude?.text, "Looking\nBash git status");
  assert.isUndefined(describe("not json"));
  assert.deepEqual(
    verdict('Done.\nT3_MAINTENANCE {"fixed": true, "built": false, "summary": "Restarted."}'),
    { fixed: true, built: false, summary: "Restarted." },
  );
  assert.isUndefined(verdict("No verdict here"));
});

it("keeps the agent on the failure and away from user data", () => {
  const prompt = agentPrompt({
    label: "T3 server failed to start",
    evidence: { event: { target: "backend" } },
    worktree: "W",
    branch: "t3code/maintenance-x",
    version: "0.1.1604",
    logDir: "L",
    occurredAt: "now",
  });
  assert.include(prompt, "Your only job is to find the cause, fix it");
  assert.include(prompt, "Do not open chats or thread contents");
  assert.include(prompt, "T3_MAINTENANCE");
});
