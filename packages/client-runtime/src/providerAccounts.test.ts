import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  apiKeyAccountParentId,
  planApiKeyAccount,
  planProviderAccount,
  withClaudeApiKey,
} from "./providerAccounts.ts";

const claude = ProviderDriverKind.make("claudeAgent");
const codex = ProviderDriverKind.make("codex");

// Callers pass the platform's random UUID; distinct values stand in for it here.
let nonces = 0;
const nonce = () => `${(++nonces).toString(16).padStart(6, "0")}00-0000-4000-8000-000000000000`;

describe("planProviderAccount", () => {
  const folder = (plan: ReturnType<typeof planProviderAccount>) =>
    plan.instance.config as { homePath?: string; shadowHomePath?: string };

  it("gives each new account its own folder, even when names collide", () => {
    const first = planProviderAccount({
      driver: claude,
      name: "Work",
      instances: {},
      nonce: nonce(),
    });
    const second = planProviderAccount({
      driver: claude,
      name: "Work",
      instances: { [first.instanceId]: first.instance },
      nonce: nonce(),
    });
    expect(first.instanceId).toBe("claudeAgent_work");
    expect(second.instanceId).toBe("claudeAgent_work_2");
    expect(folder(first).homePath).toMatch(/^~\/\.claude-work-[0-9a-f]{6}$/);
    expect(folder(second).homePath).toMatch(/^~\/\.claude-work_2-[0-9a-f]{6}$/);
  });

  it("gives a name added again after removal a fresh folder, not the old login", () => {
    const before = planProviderAccount({
      driver: claude,
      name: "Work",
      instances: {},
      nonce: nonce(),
    });
    const after = planProviderAccount({
      driver: claude,
      name: "Work",
      instances: {},
      nonce: nonce(),
    });
    expect(after.instanceId).toBe(before.instanceId);
    expect(folder(after).homePath).not.toBe(folder(before).homePath);
  });

  it("keeps Codex accounts on the shared home so threads can move between them", () => {
    const plan = planProviderAccount({
      driver: codex,
      name: "Personal",
      apiKey: "sk-test",
      instances: {},
      nonce: nonce(),
    });
    expect(plan.instance.config).toEqual({
      enabled: true,
      setupMode: "existing",
      shadowHomePath: expect.stringMatching(/^~\/\.codex-personal-[0-9a-f]{6}$/),
    });
    // Codex takes a key through its own sign-in, never as an instance variable.
    expect(plan.instance.environment).toBeUndefined();
  });

  it("runs the CLI the provider's default instance runs, which may not be on PATH", () => {
    const cli = "/opt/codex/bin/codex";
    const plan = (instances: Parameters<typeof planProviderAccount>[0]["instances"]) =>
      planProviderAccount({ driver: codex, name: "Key", instances, nonce: nonce() }).instance
        .config as { binaryPath?: string };
    expect(plan({ codex: { driver: codex, config: { binaryPath: cli } } }).binaryPath).toBe(cli);
    expect(
      plan({
        claudeAgent: { driver: claude, config: { binaryPath: "claude.exe" } },
        codex_work: { driver: codex, config: { binaryPath: ` ${cli} ` } },
      }).binaryPath,
    ).toBe(cli);
    expect(plan({ codex: { driver: codex, config: {} } }).binaryPath).toBeUndefined();
  });

  it("uses an already-signed-in folder as the account's home", () => {
    expect(
      planProviderAccount({
        driver: claude,
        name: " Work ",
        folder: " ~/.claude-willy ",
        instances: { claudeAgent_work: { driver: claude } },
        nonce: nonce(),
      }),
    ).toEqual({
      instanceId: "claudeAgent_work_2",
      instance: {
        driver: "claudeAgent",
        enabled: true,
        displayName: "Work",
        config: { enabled: true, homePath: "~/.claude-willy" },
      },
    });
    expect(
      planProviderAccount({
        driver: codex,
        name: "Old",
        folder: "~/.codex-old",
        instances: {},
        nonce: nonce(),
      }).instance.config,
    ).toEqual({ enabled: true, setupMode: "existing", homePath: "~/.codex-old" });
  });

  it("stores a Claude API key only as a sensitive variable", () => {
    const plan = planProviderAccount({
      driver: claude,
      name: "API",
      apiKey: " sk-ant-test ",
      instances: {},
      nonce: nonce(),
    });
    expect(plan.instance.environment).toEqual([
      { name: "ANTHROPIC_API_KEY", value: "sk-ant-test", sensitive: true },
    ]);
  });
});

describe("API key accounts", () => {
  it("adds a key account beside its login, with a folder of its own", () => {
    const plan = planApiKeyAccount({
      parentId: ProviderInstanceId.make("codex_solenne"),
      driver: codex,
      parentName: "Solenne",
      instances: { codex: { driver: codex, config: { binaryPath: "codex.exe" } } },
      nonce: nonce(),
    });
    expect(plan.instanceId).toBe("codex_solenne_api");
    expect(plan.instance.displayName).toBe("Solenne API");
    expect(plan.instance.config).toMatchObject({
      shadowHomePath: expect.stringMatching(/^~\/\.codex-solenne_api-[0-9a-f]{6}$/),
      binaryPath: "codex.exe",
    });
  });

  it("groups a key account only under an account of the same provider", () => {
    const instances = {
      codex_solenne: { driver: codex },
      codex_solenne_api: { driver: codex },
      codex_api: { driver: codex },
      claudeAgent_x_api: { driver: claude },
      codex_lone_api: { driver: codex },
      custom: { driver: ProviderDriverKind.make("custom") },
      custom_api: { driver: ProviderDriverKind.make("custom") },
    };
    expect(apiKeyAccountParentId("codex_solenne_api", instances)).toBe("codex_solenne");
    // The default slot may have no entry of its own.
    expect(apiKeyAccountParentId("codex_api", instances)).toBe("codex");
    expect(apiKeyAccountParentId("claudeAgent_x_api", instances)).toBeUndefined();
    expect(apiKeyAccountParentId("codex_lone_api", instances)).toBeUndefined();
    expect(apiKeyAccountParentId("custom_api", instances)).toBeUndefined();
    expect(apiKeyAccountParentId("codex_solenne", instances)).toBeUndefined();
  });
});

describe("withClaudeApiKey", () => {
  const other = { name: "HTTPS_PROXY", value: "http://proxy", sensitive: false };
  const old = { name: "ANTHROPIC_API_KEY", value: "sk-old", sensitive: true };

  it("replaces the stored key and keeps other variables", () => {
    expect(withClaudeApiKey([other, old], " sk-new ")).toEqual([
      other,
      { name: "ANTHROPIC_API_KEY", value: "sk-new", sensitive: true },
    ]);
  });

  it("removes the key when given an empty or blank one", () => {
    expect(withClaudeApiKey([other, old], "  ")).toEqual([other]);
    expect(withClaudeApiKey(undefined, "")).toEqual([]);
  });
});
