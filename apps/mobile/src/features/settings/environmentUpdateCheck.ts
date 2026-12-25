import {
  errorDisplayMessage,
  MarkedText,
  messageFromError,
  translatableMessage,
} from "@t3tools/client-runtime/errors";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { type M, msg } from "gt-react-native";

import { serverEnvironment } from "../../state/server";
import {
  findEnvironmentUpdate,
  newerEnvironmentRelease,
  npmReleaseSpec,
} from "./environment-maintenance";

export interface EnvironmentReleaseCheck {
  readonly fromVersion: string;
  readonly targetVersion: string | null;
}

export class EnvironmentUpdateCheckError extends Schema.TaggedError<EnvironmentUpdateCheckError>()(
  "EnvironmentUpdateCheckError",
  {
    message: Schema.String,
    i18nMessage: Schema.optionalKey(MarkedText),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const asError = (cause: unknown) =>
  new EnvironmentUpdateCheckError({
    ...(cause instanceof Error
      ? messageFromError(cause)
      : translatableMessage(msg("Could not check for updates."))),
    cause,
  });

/**
 * GitHub's newest release, raised to the server registry's when that is newer on the same track,
 * as web's fleet target. GitHub must answer within 20 seconds; a registry that fails, hangs or
 * trails it changes nothing.
 */
export function lookUpEnvironmentRelease<E>(
  fromVersion: string,
  github: Effect.Effect<string | null, EnvironmentUpdateCheckError>,
  registry: Effect.Effect<{ readonly version: string } | null, E> | null,
) {
  return Effect.all(
    [
      github.pipe(
        Effect.timeoutOrElse({
          duration: "20 seconds",
          orElse: () =>
            Effect.fail(
              new EnvironmentUpdateCheckError({
                ...translatableMessage(msg("Checking for updates timed out. Try again.")),
              }),
            ),
        }),
      ),
      registry === null
        ? Effect.succeed(null)
        : registry.pipe(
            Effect.map((release) => release?.version ?? null),
            Effect.timeoutOrElse({ duration: "20 seconds", orElse: () => Effect.succeed(null) }),
            Effect.orElseSucceed(() => null),
          ),
    ],
    { concurrency: "unbounded" },
  ).pipe(
    Effect.map(([github, registry]) => newerEnvironmentRelease(fromVersion, github, registry)),
  );
}

/**
 * Looks up the newest T3 Code release for one environment. Not kept alive, so leaving the screen
 * aborts the lookup. The argument reads the server version, which an outdated server reports
 * only through a description request.
 */
export const environmentReleaseCheckAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.fn((readServerVersion: () => Promise<string>, get) =>
    Effect.gen(function* () {
      const fromVersion = yield* Effect.tryPromise({ try: readServerVersion, catch: asError });
      const config = get(serverEnvironment.configValueAtom(environmentId));
      const spec = config ? npmReleaseSpec(fromVersion, config) : null;
      const targetVersion = yield* lookUpEnvironmentRelease(
        fromVersion,
        Effect.tryPromise({
          try: (signal) => findEnvironmentUpdate(fromVersion, signal),
          catch: asError,
        }),
        spec === null
          ? null
          : get.result(serverEnvironment.npmRelease({ environmentId, input: { spec } })),
      );
      return { fromVersion, targetVersion } satisfies EnvironmentReleaseCheck;
    }),
  ).pipe(Atom.withLabel(`mobile:environment-release-check:${environmentId}`)),
);

export function releaseCheckValue(
  result: AsyncResult.AsyncResult<EnvironmentReleaseCheck, Error>,
): EnvironmentReleaseCheck | null {
  return AsyncResult.getOrElse(result, () => null);
}

export function releaseCheckError(
  result: AsyncResult.AsyncResult<EnvironmentReleaseCheck, Error>,
  m: M,
): string | null {
  if (!AsyncResult.isFailure(result) || result.waiting) return null;
  return errorDisplayMessage(Option.getOrNull(AsyncResult.error(result)), m);
}
