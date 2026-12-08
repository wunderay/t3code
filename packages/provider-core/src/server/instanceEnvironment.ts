import type { ProviderInstanceEnvironment } from "@t3tools/contracts";
import { stripAppImageRuntimeEnv } from "@t3tools/shared/appImageRuntimeEnv";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { expandHomeVariable } from "./pathExpansion.ts";

export const mergeProviderInstanceEnvironment = Effect.fn(function* (
  environment: ProviderInstanceEnvironment | undefined,
  baseEnv: NodeJS.ProcessEnv = process.env,
) {
  // Commands the agent runs inherit this env; the AppImage mount's libraries would shadow the system's.
  const hostEnv = stripAppImageRuntimeEnv(baseEnv);
  if (!environment || environment.length === 0) {
    return hostEnv;
  }

  const home = yield* HostProcess.HomeDirectory;
  const windows = (yield* HostProcess.Platform) === "win32";
  const next: NodeJS.ProcessEnv = { ...hostEnv };
  for (const variable of environment) {
    // An unresolved secret reference carries no value; the registry resolves it for the provider.
    if (typeof variable.value !== "string") continue;
    // Windows reads names without regard to case, and a child gets the first spelling in sort
    // order. Upper case sorts first, so the configured value wins even where a spawn merges the
    // parent environment back in.
    const name = windows ? variable.name.toUpperCase() : variable.name;
    if (windows) {
      for (const inherited of Object.keys(next)) {
        if (inherited.toUpperCase() === name) delete next[inherited];
      }
    }
    next[name] = expandHomeVariable(name, variable.value, home);
  }
  return next;
});

/** Whether a variable name means `name` to the host: regardless of case on Windows. */
export const environmentVariableNameMatcher = Effect.fn(function* (name: string) {
  const windows = (yield* HostProcess.Platform) === "win32";
  return (key: string) => (windows ? key.toUpperCase() === name.toUpperCase() : key === name);
});

/** `environment` without `name`, matched as the host matches names. */
export const omitEnvironmentVariable = Effect.fn(function* (
  environment: NodeJS.ProcessEnv,
  name: string,
) {
  const matches = yield* environmentVariableNameMatcher(name);
  return Object.fromEntries(
    Object.entries(environment).filter(([key]) => !matches(key)),
  ) as NodeJS.ProcessEnv;
});
