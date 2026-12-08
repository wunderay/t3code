import * as NodeAssert from "node:assert/strict";

import { it as effectIt } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import { describe, it } from "vite-plus/test";

import {
  applyCodexCredential,
  codexAppServerArgs,
  mergeCodexProcessEnvironment,
  codexExecLaunchArgs,
  codexMcpListLaunchArgs,
  resolveCodexLaunchArgs,
} from "./codexLaunchArgs.ts";

it("privacy mode disables optional Codex exports while preserving coding configuration", () => {
  const args = codexAppServerArgs(
    resolveCodexLaunchArgs('--config model=\\"gpt-6-luna\\"', {
      T3CODE_DISABLE_OPTIONAL_EGRESS: "true",
    }),
  );
  NodeAssert.ok(args.includes('model="gpt-6-luna"'));
  for (const value of [
    "analytics.enabled=false",
    "feedback.enabled=false",
    'otel.exporter="none"',
    "otel.log_user_prompt=false",
  ])
    NodeAssert.ok(args.includes(value));
});

describe("codexAppServerArgs", () => {
  it.each([
    {
      name: "preserves escaped TOML quotes in config values",
      launchArgs: String.raw`--config model=\"gpt-6.1-sol\" --strict-config`,
      version: "0.167.0",
      expected: ["--config", 'model="gpt-6.1-sol"', "--strict-config"],
    },
    {
      name: "lets launch args override the unload delay",
      launchArgs: "-c thread_unload_delay_secs=1800",
      expected: ["-c", "thread_unload_delay_secs=1800"],
    },
    {
      name: "preserves an escaped trailing space in the environment override",
      launchArgs: "--strict-config",
      environment: { T3CODE_CODEX_LAUNCH_ARGS: "--cloud-skills-snapshot skills.json\\ " },
      expected: ["--cloud-skills-snapshot", "skills.json "],
    },
    {
      name: "uses configured arguments when the environment override is blank",
      launchArgs: "--strict-config",
      environment: { T3CODE_CODEX_LAUNCH_ARGS: " \t " },
      version: "0.167.0",
      expected: ["--strict-config"],
    },
  ])("asks Codex to unload unsubscribed threads immediately and $name", (row) => {
    const launchArgs = resolveCodexLaunchArgs(row.launchArgs, row.environment ?? {});
    NodeAssert.deepStrictEqual(codexAppServerArgs(launchArgs, row.version), [
      "app-server",
      "-c",
      "thread_unload_delay_secs=0",
      ...row.expected,
    ]);
  });

  it.each(["0.153.0", null])(
    "keeps strict config on Codex %s without adding an unknown key",
    (version) => {
      NodeAssert.deepStrictEqual(codexAppServerArgs("--strict-config", version), [
        "app-server",
        "--strict-config",
      ]);
    },
  );
});

describe("codexExecLaunchArgs", () => {
  it("keeps shared codex flags and omits app-server-only flags", () => {
    NodeAssert.deepStrictEqual(
      codexExecLaunchArgs('--strict-config --enable foo --listen off --config model="gpt 5"'),
      ["--strict-config", "--enable", "foo", "--config", "model=gpt 5"],
    );
  });

  it("keeps user hooks, apps, and plugins off during text generation", () => {
    const launchArgs =
      "--enable hooks --enable=hooks --enable codex_hooks --enable=codex_hooks --enable apps --enable=apps --enable connectors --enable=connectors --enable plugins --enable=plugins --enable foo --disable hooks";
    NodeAssert.deepStrictEqual(codexExecLaunchArgs(launchArgs), [
      "--enable",
      "foo",
      "--disable",
      "hooks",
    ]);
    NodeAssert.deepStrictEqual(codexMcpListLaunchArgs(launchArgs), [
      "--enable",
      "hooks",
      "--enable=hooks",
      "--enable",
      "codex_hooks",
      "--enable=codex_hooks",
      "--enable",
      "foo",
      "--disable",
      "hooks",
    ]);
  });

  it("does not pair value-taking flags with adjacent flags", () => {
    NodeAssert.deepStrictEqual(codexExecLaunchArgs("--config --strict-config --enable --disable"), [
      "--strict-config",
    ]);
  });
});

describe.each(["", "="])("codex exec and mcp list launch args with -p%swork", (separator) => {
  const launchArgs = `--strict-config --oss --local-provider ollama --profile local -p${separator}work -c${separator}model_provider=ollama --listen off --enable foo`;

  it("keeps the local model provider flags for codex exec", () => {
    NodeAssert.deepStrictEqual(codexExecLaunchArgs(launchArgs), [
      "--strict-config",
      "--oss",
      "--local-provider",
      "ollama",
      "--profile",
      "local",
      "-p=work",
      "-c=model_provider=ollama",
      "--enable",
      "foo",
    ]);
  });

  it("keeps the selected profile and drops exec-only flags for codex mcp list", () => {
    NodeAssert.deepStrictEqual(codexMcpListLaunchArgs(launchArgs), [
      "--profile",
      "local",
      "-p=work",
      "-c=model_provider=ollama",
      "--enable",
      "foo",
    ]);
  });
});

describe("applyCodexCredential", () => {
  const key = [{ name: "OPENAI_API_KEY", value: "sk-openai", sensitive: true }];
  const other = [{ name: "HTTPS_PROXY", value: "http://proxy", sensitive: false }];
  const provider = "t3-openai-key";
  const apply = (
    config: { readonly credential: "apiKey" | "subscription"; readonly launchArgs: string },
    environment: typeof key,
    platform: NodeJS.Platform = "linux",
  ) =>
    applyCodexCredential(config, environment).pipe(
      Effect.provideService(HostProcess.Platform, platform),
    );

  effectIt.effect(
    "bills the account's key through a provider that reads it from the environment",
    () =>
      Effect.gen(function* () {
        const { config, environment } = yield* apply(
          { credential: "apiKey", launchArgs: '-c model=\\"gpt-6\\"' },
          [...key, ...other],
        );
        const args = codexAppServerArgs(resolveCodexLaunchArgs(config.launchArgs, {}));
        NodeAssert.ok(args.includes(`model_provider="${provider}"`));
        NodeAssert.ok(
          args.includes(
            `model_providers.${provider}={name="OpenAI API key",base_url="https://api.openai.com/v1",env_key="OPENAI_API_KEY",wire_api="responses"}`,
          ),
        );
        // The user's own overrides come last, so a provider set there still wins.
        NodeAssert.deepStrictEqual(args.slice(-2), ["-c", 'model="gpt-6"']);
        NodeAssert.deepStrictEqual(environment, [...key, ...other]);
        // Text generation runs `codex exec`, which must bill the same key.
        NodeAssert.ok(
          codexExecLaunchArgs(config.launchArgs).includes(`model_provider="${provider}"`),
        );
      }),
  );

  effectIt.effect("bills a key whose name Windows reads in any case", () =>
    Effect.gen(function* () {
      const windowsKey = [{ ...key[0]!, name: "Openai_Api_Key" }];
      const { config, environment } = yield* apply(
        { credential: "apiKey", launchArgs: "" },
        windowsKey,
        "win32",
      );
      NodeAssert.ok(codexAppServerArgs(config.launchArgs).includes(`model_provider="${provider}"`));
      const processEnv = yield* mergeCodexProcessEnvironment("apiKey", environment, {
        PATH: "/bin",
      }).pipe(Effect.provideService(HostProcess.Platform, "win32"));
      NodeAssert.equal(processEnv.OPENAI_API_KEY, key[0]!.value);
      // Elsewhere the name is another variable, which Codex does not read.
      NodeAssert.equal(
        (yield* apply({ credential: "apiKey", launchArgs: "" }, windowsKey)).config.launchArgs,
        "",
      );
    }),
  );

  effectIt.effect("leaves Codex on its sign-in when no key is set", () =>
    Effect.gen(function* () {
      const config = { credential: "apiKey" as const, launchArgs: "" };
      NodeAssert.deepStrictEqual(yield* apply(config, other), { config, environment: other });
      NodeAssert.deepStrictEqual(
        (yield* apply(config, [{ ...key[0]!, value: " " }])).config,
        config,
      );
    }),
  );

  effectIt.effect("bills the subscription without changing Codex's launch args", () =>
    Effect.gen(function* () {
      const config = { credential: "subscription" as const, launchArgs: "--strict-config" };
      NodeAssert.deepStrictEqual((yield* apply(config, [...key, ...other])).config, config);
    }),
  );

  effectIt.effect("launches a subscription-billed Codex with no API key, not even the host's", () =>
    Effect.gen(function* () {
      const launchEnvironment = (
        credential: "apiKey" | "subscription",
        platform: NodeJS.Platform,
        environment: typeof key,
      ) =>
        mergeCodexProcessEnvironment(credential, environment, {
          OPENAI_API_KEY: "sk-host",
          Openai_Api_Key: "sk-host-mixed",
          PATH: "/bin",
        }).pipe(Effect.provideService(HostProcess.Platform, platform));
      // The host's key is merged in after the account's, and is dropped all the same.
      NodeAssert.deepStrictEqual(yield* launchEnvironment("subscription", "linux", key), {
        Openai_Api_Key: "sk-host-mixed",
        PATH: "/bin",
      });
      // Windows reads either spelling as the key, so neither is left.
      const windowsKey = [{ ...key[0]!, name: "Openai_Api_Key" }];
      NodeAssert.deepStrictEqual(yield* launchEnvironment("subscription", "win32", windowsKey), {
        PATH: "/bin",
      });
      NodeAssert.equal(
        (yield* launchEnvironment("apiKey", "win32", windowsKey)).OPENAI_API_KEY,
        key[0]!.value,
      );
    }),
  );
});
