// oxlint-disable effecttsgo/node-builtin-import -- drives the raw Node HTTP server below Effect's.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import * as NodeStreamConsumers from "node:stream/consumers";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Scope from "effect/Scope";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as FrontDoor from "./FrontDoor.ts";

const setup = async () => {
  const real = NodeHttp.createServer();
  const frontDoor = FrontDoor.make(real);
  /** A generation answering with its name; `/held` waits for the test. */
  const enter = async (name: string) => {
    const door = frontDoor.open();
    const held = Promise.withResolvers<NodeHttp.ServerResponse>();
    const onRequest = (request: NodeHttp.IncomingMessage, response: NodeHttp.ServerResponse) => {
      if (request.url === "/held") held.resolve(response);
      else response.end(name);
    };
    door.on("request", onRequest);
    await new Promise<void>((resolve) => door.listen({ port: 0, host: "127.0.0.1" }, resolve));
    const close = () => new Promise<void>((resolve) => door.close(() => resolve()));
    return { door, onRequest, held: held.promise, close };
  };
  const first = await enter("first");
  const { port } = real.address() as NodeNet.AddressInfo;
  const get = async (path = "/") => {
    const response = await new Promise<NodeHttp.IncomingMessage>((resolve, reject) => {
      NodeHttp.get({ host: "127.0.0.1", port, path, agent: false }, resolve).on("error", reject);
    });
    return NodeStreamConsumers.text(response);
  };
  return {
    frontDoor,
    enter,
    first,
    get,
    async [Symbol.asyncDispose]() {
      if (!real.listening) return;
      await new Promise((resolve) => {
        real.close(resolve);
        real.closeAllConnections();
      });
    },
  };
};

it("moves new requests to the newest door while the old one finishes its own", async () => {
  await using server = await setup();
  const heldByFirst = server.get("/held");
  const response = await server.first.held;

  const second = await server.enter("second");
  expect(second.door.address()).toEqual(server.first.door.address());
  expect(await server.get()).toBe("first");
  server.frontDoor.useNewest();
  server.frontDoor.useNewest();
  expect(await server.get()).toBe("second");

  let firstClosed = false;
  // Twice, as NodeHttpServer does when requests outlive its grace period.
  void server.first.close();
  const closing = server.first.close().then(() => (firstClosed = true));
  expect(await server.get()).toBe("second");
  expect(firstClosed).toBe(false);
  response.end("held by first");
  expect(await heldByFirst).toBe("held by first");
  await closing;

  expect(await server.get()).toBe("second");
  await second.close();
  expect(second.door.listening).toBe(false);
});

it("gives the port back to the older door when the current one closes", async () => {
  await using server = await setup();
  const second = await server.enter("second");
  server.frontDoor.useNewest();
  await second.close();
  expect(await server.get()).toBe("first");
});

it("never gives requests to a door that was not used yet", async () => {
  await using server = await setup();
  const second = await server.enter("second");
  server.frontDoor.useNewest();
  const starting = await server.enter("starting");
  await second.close();
  expect(await server.get()).toBe("first");
  // T3 Code is stopping: nobody answers any more.
  await server.first.close();
  expect(starting.door.listening).toBe(false);
});

it("goes back to an older door, and says when a door has answered everything", async () => {
  await using server = await setup();
  const first = server.frontDoor.current()!;
  const heldByFirst = server.get("/held");
  const response = await server.first.held;
  await server.enter("second");
  server.frontDoor.useNewest();
  const second = server.frontDoor.current()!;
  expect([first.isAnswered(), second.isAnswered()]).toEqual([false, true]);

  // An event stream that a client reads for as long as it is open.
  response.setHeader("content-type", "text/event-stream; charset=utf-8");
  expect(first.isAnswered()).toBe(true);
  response.end("held by first");
  expect(await heldByFirst).toBe("held by first");

  first.use();
  expect(await server.get()).toBe("first");
  await server.first.close();
  first.use();
  expect(await server.get()).toBe("second");
});

it("stops sending requests to a listener that a door removed", async () => {
  await using server = await setup();
  const { door, onRequest } = server.first;
  door.off("request", onRequest);
  door.off("request", onRequest);
  door.on("request", (_request, response) => void response.end("replaced"));
  expect(await server.get()).toBe("replaced");
});

it.live("closes a generation's WebSockets with that generation, not at the switch", () =>
  Effect.gen(function* () {
    const frontDoor = FrontDoor.make(NodeHttp.createServer());
    const serve = Effect.fnUntraced(function* (name: string) {
      const app = Effect.gen(function* () {
        const socket = yield* (yield* HttpServerRequest.HttpServerRequest).upgrade;
        const { pull } = yield* socket.reader;
        const { write } = yield* socket.writer;
        return yield* Effect.forever(Effect.andThen(pull, write(name)));
      }).pipe(Effect.interruptible, Effect.scoped);
      const scope = yield* Scope.make();
      yield* HttpServer.serve(app).pipe(
        Layer.provide(NodeHttpServer.layer(frontDoor.open, { port: 0, host: "127.0.0.1" })),
        Layer.buildWithScope(scope),
      );
      return Scope.close(scope, Exit.void);
    });
    const connect = async () => {
      const { port } = frontDoor.server.address() as NodeNet.AddressInfo;
      const socket = new WebSocket(`ws://127.0.0.1:${port}`);
      await new Promise((resolve) => socket.addEventListener("open", resolve, { once: true }));
      const closed = new Promise<number>((resolve) =>
        socket.addEventListener("close", ({ code }) => resolve(code), { once: true }),
      );
      const ask = () =>
        new Promise((resolve) => {
          socket.addEventListener("message", ({ data }) => resolve(data), { once: true });
          socket.send("who?");
        });
      return { ask: Effect.promise(ask), closed: Effect.promise(() => closed) };
    };

    const closeFirst = yield* serve("first");
    const old = yield* Effect.promise(() => connect());
    const oldDoor = frontDoor.current()!;
    const closeSecond = yield* serve("second");
    frontDoor.useNewest();
    const fresh = yield* Effect.promise(() => connect());
    expect(oldDoor.isAnswered()).toBe(true);
    expect([yield* old.ask, yield* fresh.ask]).toEqual(["first", "second"]);

    yield* closeFirst;
    expect(yield* old.closed).toBe(1001);
    expect(yield* fresh.ask).toBe("second");
    yield* closeSecond;
    expect(yield* fresh.closed).toBe(1001);
    expect(frontDoor.server.listening).toBe(false);
  }),
);
