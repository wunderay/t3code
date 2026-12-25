import {
  EnvironmentId,
  ProjectId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import {
  dismissMcpFailures,
  isMcpFailureDismissed,
  type McpFailure,
  McpFailureDismissals,
} from "./mcpFailureDismissals.ts";

const decodeStored = Schema.decodeSync(Schema.fromJsonString(McpFailureDismissals));
const studio = EnvironmentId.make("studio");
const laptop = EnvironmentId.make("laptop");
const signIn = {
  threadId: ThreadId.make("thread"),
  providerThreadId: ProviderThreadId.make("provider-thread"),
};
const failure = (overrides: Partial<McpFailure> = {}): McpFailure => ({
  instanceId: ProviderInstanceId.make("claude"),
  name: "linear",
  canDisable: true,
  definedBy: "agent",
  projectId: null,
  since: 1_000,
  ...overrides,
});

it("keeps every dismissed failure away over a reload, until something new happens", () => {
  const linear = failure({ signIn });
  const docs = failure({ name: "docs", since: 2_000 });
  const stored = JSON.stringify(
    dismissMcpFailures(
      [],
      [
        { environmentId: studio, failures: [linear, docs] },
        { environmentId: laptop, failures: [linear] },
      ],
    ),
  );
  const dismissals = decodeStored(stored);
  const dismissed = (entry: McpFailure, environmentId = studio) =>
    isMcpFailureDismissed(dismissals, environmentId, entry);

  expect([dismissed(linear), dismissed(docs), dismissed(linear, laptop)]).toEqual([
    true,
    true,
    true,
  ]);
  // Another repository can define its own server of the same name.
  expect(dismissed({ ...linear, projectId: ProjectId.make("other") })).toBe(false);
  expect(dismissed(failure({ name: "figma" }))).toBe(false);
  expect(dismissed(failure())).toBe(false);
  expect(dismissed({ ...linear, since: 9_000 })).toBe(false);
  expect(dismissed({ ...linear, instanceId: ProviderInstanceId.make("codex") })).toBe(false);
  expect(dismissed(docs, laptop)).toBe(false);
});

it("dismisses an agent's own server at once when its projects report different start times", () => {
  const flaky = [2_000, 1_000].map((since) =>
    failure({ since, projectId: ProjectId.make(`project-${since}`) }),
  );
  const dismissals = dismissMcpFailures([], [{ environmentId: studio, failures: flaky }]);
  const dismissed = (entry: McpFailure) => isMcpFailureDismissed(dismissals, studio, entry);
  expect(flaky.map(dismissed)).toEqual([true, true]);
  expect(dismissed(failure({ since: 3_000 }))).toBe(false);
});

it("replaces the dismissal of a problem that came back instead of piling them up", () => {
  const dismiss = (current: McpFailureDismissals, since: number) =>
    dismissMcpFailures(current, [{ environmentId: studio, failures: [failure({ since })] }]);
  const again = dismiss(dismiss([], 1_000), 9_000);
  expect(again).toHaveLength(1);
  expect(isMcpFailureDismissed(again, studio, failure({ since: 9_000 }))).toBe(true);
});
