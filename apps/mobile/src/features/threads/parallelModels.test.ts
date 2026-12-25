import {
  CommandId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it, vi } from "vite-plus/test";
import type { QueuedThreadMessage } from "../../state/thread-outbox-model";
import { parallelTask } from "./parallelModels";

vi.mock("expo-crypto", () => {
  let id = 0;
  return { randomUUID: () => String(++id) };
});

it("gives each model an independent worktree task without changing the original account or reusing a PR checkout", () => {
  const creation = {
    projectId: ProjectId.make("p"),
    workspaceMode: "worktree" as const,
    branch: "main",
    worktreePath: null,
    balanceAccount: true,
    repositories: ["app"],
  };
  const message: QueuedThreadMessage = {
    environmentId: EnvironmentId.make("e"),
    threadId: ThreadId.make("thread"),
    messageId: MessageId.make("message"),
    commandId: CommandId.make("command"),
    text: "Compare",
    attachments: [],
    createdAt: "2026-12-12T00:00:00.000Z",
    creation,
  };
  const model = { instanceId: ProviderInstanceId.make("codex"), model: "example" };
  const a = parallelTask(message, model);
  const b = parallelTask(message, { ...model, model: "other" });
  expect(a).toMatchObject({
    modelSelection: model,
    creation: { ...creation, balanceAccount: false },
  });
  expect(creation.balanceAccount).toBe(true);
  const single = {
    ...message,
    creation: { ...creation, isolation: { disabled: true as const, refuseUnisolated: true } },
  };
  expect(parallelTask(single, model).creation?.isolation).toEqual({ refuseUnisolated: true });
  expect(single.creation.isolation.disabled).toBe(true);
  for (const key of ["threadId", "messageId", "commandId"] as const)
    expect(new Set([message[key], a[key], b[key]]).size).toBe(3);
  expect(() =>
    parallelTask({ ...message, creation: { ...creation, pullRequestReference: "123" } }, model),
  ).toThrow("worktree");
  expect(() =>
    parallelTask({ ...message, creation: { ...creation, workspaceMode: "local" } }, model),
  ).toThrow("worktree");
});
