import type {
  ProviderInstanceEnvironment,
  ResolvedProviderInstanceEnvironment,
} from "@t3tools/contracts/providerInstance";
import type { CodexSettings } from "@t3tools/contracts/settings";
import {
  environmentVariableNameMatcher,
  mergeProviderInstanceEnvironment,
  omitEnvironmentVariable,
} from "@t3tools/provider-core/server/instanceEnvironment";
import { tokenizeCliArgs } from "@t3tools/shared/cliArgs";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";

const T3CODE_CODEX_LAUNCH_ARGS_ENV = "T3CODE_CODEX_LAUNCH_ARGS";

export const resolveCodexLaunchArgs = (
  launchArgs?: string,
  environment: NodeJS.ProcessEnv = process.env,
) => {
  const override = environment[T3CODE_CODEX_LAUNCH_ARGS_ENV];
  const configured = override?.trim() ? override : launchArgs?.trim() ? launchArgs : "";
  if (
    (environment.T3CODE_DISABLE_CODEX_REPORTING ?? environment.T3CODE_DISABLE_OPTIONAL_EGRESS) !==
    "true"
  )
    return configured;
  return [
    configured,
    '-c analytics.enabled=false -c feedback.enabled=false -c otel.exporter=\\"none\\" -c otel.trace_exporter=\\"none\\" -c otel.metrics_exporter=\\"none\\" -c otel.log_user_prompt=false',
  ]
    .join(" ")
    .trim();
};

export const CODEX_API_KEY_VARIABLE = "OPENAI_API_KEY";

// auth.json holds one login, so the account's key reaches Codex through a model provider that
// reads it from the environment, leaving a ChatGPT sign-in in auth.json for "Bill to" to return to.
const API_KEY_PROVIDER_ARGS = [
  'model_provider="t3-openai-key"',
  `model_providers.t3-openai-key={name="OpenAI API key",base_url="https://api.openai.com/v1",env_key="${CODEX_API_KEY_VARIABLE}",wire_api="responses"}`,
]
  .map((value) => `-c ${JSON.stringify(value)}`)
  .join(" ");

/** The launch args that bill the account's "Bill to" choice. */
export const applyCodexCredential = Effect.fn("applyCodexCredential")(function* <
  Config extends Pick<CodexSettings, "credential" | "launchArgs">,
>(config: Config, environment: ResolvedProviderInstanceEnvironment) {
  const unchanged = { config, environment };
  if (config.credential === "subscription") return unchanged;
  // The merge passes a Windows name in any case through as the key, so the provider must follow.
  const isKey = yield* environmentVariableNameMatcher(CODEX_API_KEY_VARIABLE);
  if (!environment.some((variable) => isKey(variable.name) && variable.value.trim())) {
    return unchanged;
  }
  // The user's own launch args come later, so a provider they set there still wins.
  const launchArgs = config.launchArgs
    ? `${API_KEY_PROVIDER_ARGS} ${config.launchArgs}`
    : API_KEY_PROVIDER_ARGS;
  return { config: { ...config, launchArgs }, environment };
});

/** A Codex process's environment; one billed to its sign-in gets no API key, not even the host's. */
export const mergeCodexProcessEnvironment = Effect.fn(function* (
  credential: CodexSettings["credential"],
  environment: ProviderInstanceEnvironment | undefined,
  hostEnvironment: NodeJS.ProcessEnv,
) {
  const merged = yield* mergeProviderInstanceEnvironment(environment, hostEnvironment);
  return credential === "subscription"
    ? yield* omitEnvironmentVariable(merged, CODEX_API_KEY_VARIABLE)
    : merged;
});

const codexLaunchArgv = (launchArgs?: string): ReadonlyArray<string> => tokenizeCliArgs(launchArgs);

export const codexUsesStrictConfig = (launchArgs?: string) =>
  codexLaunchArgv(launchArgs).includes("--strict-config");

export const codexAppServerArgs = (launchArgs?: string, strictConfigVersion?: string | null) => {
  const args = codexLaunchArgv(launchArgs);
  // Strict config rejects this key before Codex 0.154. Leave unknown versions untouched.
  const setUnloadDelay =
    !args.includes("--strict-config") ||
    (strictConfigVersion != null &&
      parseSemver(strictConfigVersion) !== null &&
      compareSemverVersions(strictConfigVersion, "0.154.0") >= 0);
  return ["app-server", ...(setUnloadDelay ? ["-c", "thread_unload_delay_secs=0"] : []), ...args];
};

interface LaunchArgFilter {
  readonly switches: ReadonlySet<string>;
  readonly valueFlags: ReadonlySet<string>;
  readonly inlinePrefixes: ReadonlyArray<string>;
}

const SHARED_VALUE_FLAGS = ["--config", "-c", "--enable", "--disable"];
const SHARED_INLINE_PREFIXES = ["--config=", "-c=", "--enable=", "--disable="];

const MCP_LIST_FILTER: LaunchArgFilter = {
  switches: new Set(),
  valueFlags: new Set([...SHARED_VALUE_FLAGS, "--profile", "-p"]),
  inlinePrefixes: [...SHARED_INLINE_PREFIXES, "--profile=", "-p="],
};

const EXEC_FILTER: LaunchArgFilter = {
  switches: new Set(["--strict-config", "--oss"]),
  valueFlags: new Set([...SHARED_VALUE_FLAGS, "--local-provider", "--profile", "-p"]),
  inlinePrefixes: [...SHARED_INLINE_PREFIXES, "--local-provider=", "--profile=", "-p="],
};

const filterLaunchArgs = (launchArgs: string | undefined, allowed: LaunchArgFilter) => {
  const args = codexLaunchArgv(launchArgs);
  const kept: Array<string> = [];

  for (let index = 0; index < args.length; index++) {
    const rawArg = args[index];
    if (rawArg === undefined) continue;
    const arg = rawArg.replace(/^(-[cp])(?=[^=])/u, "$1=");

    if (allowed.switches.has(arg)) {
      kept.push(arg);
    } else if (allowed.valueFlags.has(arg)) {
      const value = args[index + 1];
      if (value !== undefined && !value.startsWith("-")) {
        kept.push(arg, value);
        index++;
      }
    } else if (allowed.inlinePrefixes.some((prefix) => arg.startsWith(prefix))) {
      kept.push(arg);
    }
  }

  return kept;
};

const MCP_LIST_DISABLED_FEATURES = new Set(["apps", "connectors", "plugins"]);
const EXEC_DISABLED_FEATURES = new Set([...MCP_LIST_DISABLED_FEATURES, "hooks", "codex_hooks"]);

// Codex can apply explicit --enable flags after trailing -c overrides.
const omitFeatureEnables = (args: ReadonlyArray<string>, features: ReadonlySet<string>) =>
  args.filter((arg, index) => {
    if (arg.startsWith("--enable=")) return !features.has(arg.slice("--enable=".length));
    if (arg === "--enable") return !features.has(args[index + 1] ?? "");
    return !(args[index - 1] === "--enable" && features.has(arg));
  });

export const codexExecLaunchArgs = (launchArgs?: string) =>
  omitFeatureEnables(filterLaunchArgs(launchArgs, EXEC_FILTER), EXEC_DISABLED_FEATURES);

export const codexMcpListLaunchArgs = (launchArgs?: string) =>
  omitFeatureEnables(filterLaunchArgs(launchArgs, MCP_LIST_FILTER), MCP_LIST_DISABLED_FEATURES);
