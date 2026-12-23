// oxlint-disable effecttsgo/node-builtin-import -- wraps the raw Node HTTP server below Effect's.
import type * as NodeHttp from "node:http";
import * as NodeStream from "node:stream";

import * as Context from "effect/Context";

type Listener = (...args: Array<unknown>) => void;

/** One server generation's side of the shared listener. */
export interface Door {
  /** Sends new requests here, unless this door closed. */
  readonly use: () => void;
  /** Whether nothing waits for an answer. Sockets and event streams do not count: they never end. */
  readonly isAnswered: () => boolean;
  readonly listeners: Array<{
    readonly event: string;
    readonly listener: Listener;
    readonly attached: Listener;
  }>;
}

/** One listening HTTP server that several server generations take turns answering. */
export class FrontDoor extends Context.Service<
  FrontDoor,
  {
    readonly server: NodeHttp.Server;
    /**
     * A view of `server` for one generation's NodeHttpServer. Its listeners receive requests only
     * while it is the current door; the first door opened is current at once. Closing the
     * current door gives requests back to the one before it, and closes `server` when there is none:
     * a door that was never current may not serve its routes yet.
     */
    readonly open: () => NodeHttp.Server;
    /** Sends new requests to the newest door. Call it once that generation serves its routes. */
    readonly useNewest: () => void;
    readonly current: () => Door | undefined;
  }
>()("t3/hot/FrontDoor") {}

const isEventStream = (contentType: unknown) => String(contentType).startsWith("text/event-stream");

export const make = (server: NodeHttp.Server): FrontDoor["Service"] => {
  const doors: Array<Door> = [];
  /** The open doors that have been current, the last one used last. */
  const used = new Set<Door>();
  let current: Door | undefined;

  // Synchronous, so no request arrives while neither door listens.
  const switchTo = (door: Door) => {
    for (const { event, attached } of current?.listeners ?? []) server.off(event, attached);
    current = door;
    used.delete(door);
    used.add(door);
    for (const { event, attached } of door.listeners) server.on(event, attached);
  };

  const open = () => {
    // Responses and upgraded sockets this door still answers.
    const inFlight = new Map<
      NodeHttp.ServerResponse | NodeStream.Duplex,
      NodeHttp.IncomingMessage
    >();
    const door: Door = {
      listeners: [],
      use: () => {
        if (doors.includes(door) && current !== door) switchTo(door);
      },
      isAnswered: () =>
        !inFlight
          .entries()
          .some(
            ([target, request]) =>
              "getHeader" in target &&
              !(request.method === "GET" && isEventStream(target.getHeader("content-type"))),
          ),
    };
    doors.push(door);
    if (current === undefined) switchTo(door);

    let onDrained: (() => void) | undefined;
    const track = (request: unknown, target: unknown) => {
      if (!(target instanceof NodeStream.Stream) || inFlight.has(target as NodeStream.Duplex))
        return;
      inFlight.set(target as NodeStream.Duplex, request as NodeHttp.IncomingMessage);
      target.once("close", () => {
        inFlight.delete(target as NodeStream.Duplex);
        if (inFlight.size === 0) onDrained?.();
      });
    };

    const view = {
      on: (event: string, listener: Listener) => {
        const attached: Listener = (...args) => {
          track(args[0], args[1]);
          listener(...args);
        };
        door.listeners.push({ event, listener, attached });
        if (current === door) server.on(event, attached);
      },
      off: (event: string, listener: Listener) => {
        const index = door.listeners.findIndex(
          (entry) => entry.event === event && entry.listener === listener,
        );
        const [entry] = index === -1 ? [] : door.listeners.splice(index, 1);
        if (entry !== undefined) server.off(event, entry.attached);
      },
      listen: (options: NodeHttp.ServerOptions, onListening: () => void) => {
        if (server.listening) onListening();
        else server.listen(options, onListening);
      },
      close: (onClosed: (error?: Error) => void) => {
        // NodeHttpServer closes a second time when its grace period ends before the last request.
        const index = doors.indexOf(door);
        if (index !== -1) doors.splice(index, 1);
        used.delete(door);
        const before = [...used].at(-1);
        if (before === undefined) return void server.close(onClosed);
        if (current === door) switchTo(before);
        if (inFlight.size === 0) onClosed();
        else onDrained = onClosed;
      },
    };

    return new Proxy(server, {
      get: (target, key) => {
        if (Object.hasOwn(view, key)) return Reflect.get(view, key);
        const value: unknown = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  };

  return { server, open, useNewest: () => doors.at(-1)?.use(), current: () => current };
};
