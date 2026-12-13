import * as NodeAssert from "node:assert/strict";
import {
  T3_CODE_CLOUD_DELEGATION_INSTRUCTIONS,
  T3_CODE_COORDINATOR_INSTRUCTIONS,
} from "@t3tools/provider-core/server/orchestrationInstructions";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{ browser: true, device: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });
});
describe("Codex Coordinator context", () => {
  const context = (coordinator?: boolean, cloudDelegation?: boolean) =>
    buildCodexAdditionalContext(
      { model: "gpt-6.1-sol" },
      {
        browser: true,
        device: false,
        ...(coordinator === undefined ? {} : { coordinator }),
        ...(cloudDelegation === undefined ? {} : { cloudDelegation }),
      },
    );

  it("gives only the Coordinator's session its rules, in one entry Codex keeps whole", () => {
    NodeAssert.equal(context(true).t3_code_coordinator?.value, T3_CODE_COORDINATOR_INSTRUCTIONS);
    NodeAssert.ok(
      new TextEncoder().encode(T3_CODE_COORDINATOR_INSTRUCTIONS).length <=
        CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
    );
    // Any other thread's context is what it was before the role existed.
    NodeAssert.deepEqual(context(false), context());
    NodeAssert.ok(!("t3_code_coordinator" in context(false)));
  });

  it("gives the cloud delegation section only while the setting is on, in one entry Codex keeps whole", () => {
    NodeAssert.equal(
      context(undefined, true).t3_code_cloud_delegation?.value,
      T3_CODE_CLOUD_DELEGATION_INSTRUCTIONS,
    );
    NodeAssert.ok(
      new TextEncoder().encode(T3_CODE_CLOUD_DELEGATION_INSTRUCTIONS).length <=
        CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
    );
    NodeAssert.deepEqual(context(undefined, false), context());
    NodeAssert.ok(!JSON.stringify(context()).includes("cloud delegation"));
  });
});
