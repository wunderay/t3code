import { describe, expect, it } from "vite-plus/test";

import { worktreeLayoutApprovalStep } from "./worktreeLayoutApproval.logic";

const create = { kind: "create", command: "./setup.sh", approved: false } as const;
const remove = { kind: "remove", command: "./teardown.sh", approved: true } as const;

describe("worktreeLayoutApprovalStep", () => {
  it("asks only about the commands not approved as written", () => {
    expect(
      worktreeLayoutApprovalStep({
        commands: [create, remove],
        policyDenied: false,
        canApprove: true,
      }),
    ).toEqual({ step: "ask", commands: [create] });
  });

  it.each([
    ["nothing is declared", [], false, true, "proceed"],
    ["everything is approved", [remove], false, true, "proceed"],
    ["a policy turns the commands off", [create], true, true, "proceed"],
    ["this connection cannot approve", [create], false, false, "blocked"],
  ] as const)("when %s", (_, commands, policyDenied, canApprove, step) => {
    expect(worktreeLayoutApprovalStep({ commands, policyDenied, canApprove }).step).toBe(step);
  });
});
