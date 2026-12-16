import { assert, it } from "@effect/vitest";

import { environmentArgs } from "./claudeCloudClient.ts";
import {
  parseClaudeEnvironments,
  parseCodexEnvironments,
  uniqueCodexRepository,
} from "./cloudEnvironments.ts";

it("reads Claude Code's environments under any usual list key", () => {
  const body = JSON.stringify({
    environments: [
      {
        environment_id: "env_1",
        name: "Default - trusted network access",
        kind: "anthropic_cloud",
      },
      { id: "env_2", kind: "byoc" },
      { name: "no id" },
    ],
  });
  assert.deepStrictEqual(parseClaudeEnvironments(body), [
    {
      cloud: "claude",
      id: "env_1",
      name: "Default - trusted network access",
      kind: "anthropic_cloud",
      pinned: false,
    },
    { cloud: "claude", id: "env_2", name: "env_2", kind: "byoc", pinned: false },
  ]);
  assert.deepStrictEqual(parseClaudeEnvironments(JSON.stringify({ data: [] })), []);
  assert.equal(parseClaudeEnvironments("<html>"), undefined);
  assert.equal(parseClaudeEnvironments(JSON.stringify({ error: "nope" })), undefined);
});

it("reads Codex cloud environments from a bare list", () => {
  const body = JSON.stringify([{ id: "e1", label: "Avalon", is_pinned: true }, { id: "e2" }]);
  assert.deepStrictEqual(parseCodexEnvironments(body), [
    { cloud: "codex", id: "e1", name: "Avalon", kind: null, pinned: true },
    { cloud: "codex", id: "e2", name: "e2", kind: null, pinned: false },
  ]);
});

it("names a self-hosted Claude environment and makes a hosted one the default", () => {
  assert.deepStrictEqual(environmentArgs(undefined), []);
  assert.deepStrictEqual(environmentArgs({ id: "env_9", kind: "byoc" }), [
    "--environment",
    "env_9",
  ]);
  assert.deepStrictEqual(environmentArgs({ id: "env_1", kind: "anthropic_cloud" }), [
    "--settings",
    '{"remote":{"defaultEnvironmentId":"env_1"}}',
  ]);
});

it("uses only a unique single GitHub repository from the selected account", () => {
  const entry = {
    id: "saved",
    label: "wrong/name",
    repos: ["github-12"],
    repo_map: {
      "github-12": { repository_full_name: "owner/repo", clone_url: "https://invalid.example" },
    },
  };
  const resolve = (entries: unknown[]) => uniqueCodexRepository(JSON.stringify(entries), "saved");
  assert.equal(resolve([entry]), "owner/repo");
  assert.isUndefined(resolve([{ ...entry, id: "other" }]));
  assert.isUndefined(resolve([entry, { ...entry, id: "duplicate" }]));
  assert.isUndefined(resolve([{ ...entry, repos: ["github-12", "github-13"] }]));
  assert.isUndefined(resolve([{ ...entry, repo_map: {} }]));
  assert.isUndefined(
    resolve([{ ...entry, repo_map: { "github-12": { repository_full_name: "bad/.." } } }]),
  );
});
