// Shared with the client settings form; keep schema code browser-safe.
import { TrimmedString } from "@t3tools/contracts/baseSchemas";
import { CustomModelSetting } from "@t3tools/contracts/model";
import {
  makeBinaryPathSetting,
  makeProviderSettingsSchema,
  secretSetting,
} from "@t3tools/contracts/settings";
import { SettingsSecretValue } from "@t3tools/contracts/settingsSecretValue";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const OpenCodeSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(false)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("opencode").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the OpenCode binary.",
        providerSettingsForm: {
          placeholder: "opencode",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    serverUrl: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Server URL",
        description: "Leave blank to let T3 Code spawn the server when needed.",
        providerSettingsForm: {
          placeholder: "http://127.0.0.1:4096",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    serverPassword: SettingsSecretValue.pipe(
      secretSetting,
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Server password",
        description: "Stored separately on the host.",
        providerSettingsForm: {
          control: "password",
          placeholder: "Optional",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    ollamaBinaryPath: makeBinaryPathSetting("ollama").pipe(
      Schema.annotateKey({
        title: "Ollama binary path",
        description:
          "Started when a model served by Ollama on this host is used and Ollama is not running.",
        providerSettingsForm: {
          placeholder: "ollama",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    localServerCommand: TrimmedString.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Local model server command",
        description:
          "Run when a model's server on this host, other than Ollama, does not answer. Leave blank to start nothing.",
        providerSettingsForm: {
          placeholder: "llama-swap -config config.yaml -listen 127.0.0.1:8080",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    localModelIdleMinutes: TrimmedString.check(Schema.isPattern(/^\d*$/)).pipe(
      Schema.withDecodingDefault(Effect.succeed("10")),
      Schema.annotateKey({
        title: "Unload local models after",
        description:
          "Minutes after the last turn before that server unloads its models. 0 never unloads them.",
        providerSettingsForm: {
          placeholder: "10",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: [
      "binaryPath",
      "serverUrl",
      "serverPassword",
      "ollamaBinaryPath",
      "localServerCommand",
      "localModelIdleMinutes",
    ],
  },
);
export type OpenCodeSettings = typeof OpenCodeSettings.Type;
