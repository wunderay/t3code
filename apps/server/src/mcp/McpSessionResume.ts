import * as Effect from "effect/Effect";
import * as Semaphore from "effect/Semaphore";
import * as Headers from "effect/http/Headers";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { kept } from "../hot/Generation.ts";

const SESSION_HEADER = "mcp-session-id";
// As many as Effect's own server remembers.
const MAX_SESSIONS = 10_000;
// An agent's own is under 1 KB. A longer one is not kept, so padding cannot fill the memory; its
// session ends with its generation.
const MAX_INITIALIZE_LENGTH = 8_192;

const remember = (sessions: Map<string, string>, id: string, value: string) => {
  sessions.delete(id);
  sessions.set(id, value);
  if (sessions.size > MAX_SESSIONS) sessions.delete(sessions.keys().next().value!);
};

/**
 * Effect's MCP server remembers sessions inside itself, so an agent's session from another server
 * generation would get a 404, which not every agent recovers from. This one repeats the agent's
 * `initialize` for itself instead, and the agent goes on under the id it has.
 */
export const make = Effect.gen(function* () {
  /** The `initialize` body behind each session id an agent holds. */
  const initializes = yield* kept(
    "mcp sessions",
    1,
    Effect.sync(() => new Map<string, string>()),
  );
  /** What each of those sessions is called in this generation. */
  const local = new Map<string, string>();
  const lock = yield* Semaphore.make(1);

  // Untraced: runs inside every MCP request's HTTP server span.
  return Effect.fnUntraced(function* <E, R>(
    request: HttpServerRequest.HttpServerRequest,
    serve: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
  ) {
    const id = request.headers[SESSION_HEADER];
    if (id === undefined) {
      const body = yield* Effect.orElseSucceed(request.text, () => "");
      const served = yield* serve;
      // The new session's id is added to the response by another such handler, registered above.
      yield* HttpEffect.appendPreResponseHandler((_, response) =>
        Effect.sync(() => {
          const created = response.headers[SESSION_HEADER];
          if (created !== undefined) {
            if (body.length <= MAX_INITIALIZE_LENGTH) remember(initializes, created, body);
            remember(local, created, created);
          }
          return response;
        }),
      );
      return served;
    }
    if (request.method === "DELETE") {
      const initialized = initializes.delete(id);
      if (initialized && !local.has(id)) return HttpServerResponse.empty({ status: 204 });
    } else if (!local.has(id)) {
      yield* Effect.suspend(() => {
        const body = initializes.get(id);
        if (body === undefined || local.has(id)) return Effect.void;
        const initialize = HttpServerRequest.fromWeb(
          new Request(new URL(request.url, "http://localhost"), {
            method: "POST",
            headers: Headers.remove(request.headers, SESSION_HEADER),
            body,
          }),
        );
        return HttpEffect.toHandled(serve, (_, response) =>
          Effect.sync(() => {
            const created = response.headers[SESSION_HEADER];
            if (created !== undefined) remember(local, id, created);
          }),
        ).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, initialize));
      }).pipe(lock.withPermit);
    }
    const here = local.get(id);
    if (request.method === "DELETE") local.delete(id);
    if (here === undefined || here === id) return yield* serve;
    return yield* Effect.provideService(
      serve,
      HttpServerRequest.HttpServerRequest,
      request.modify({ headers: Headers.set(request.headers, SESSION_HEADER, here) }),
    );
  });
});
