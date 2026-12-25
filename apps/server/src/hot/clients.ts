/**
 * An app's WebSocket when another generation takes over: closing it makes the app connect again,
 * to that generation. The app gets the answers it waits for first, so that a push or a commit is
 * not cut off.
 */
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as RpcSchema from "effect/rpc/RpcSchema";
import type * as RpcServer from "effect/rpc/RpcServer";
import * as Socket from "effect/socket/Socket";

import { Duty } from "./Duty.ts";

/** The streams that end by themselves. The others follow something, and go on after a reconnect. */
const STREAMED_ACTIONS: ReadonlySet<string> = new Set([
  WS_METHODS.chatGptHandoffSubscribe,
  WS_METHODS.cloudInstallRelayClient,
  WS_METHODS.gitRunStackedAction,
  WS_METHODS.serverUpdateServerWithProgress,
]);
const endsByItself = (tag: string) => {
  const rpc = WsRpcGroup.requests.get(tag);
  return (
    STREAMED_ACTIONS.has(tag) || (rpc !== undefined && !RpcSchema.isStreamSchema(rpc.successSchema))
  );
};

// The close code "going away".
const GOING_AWAY = 1001;

/** For one connection: `protocol` sees its requests, and `socket` is closed after the last. */
export const make = Effect.gen(function* () {
  const duty = yield* Duty;
  const waiting = new Map<string, () => void>();
  const dismissed = yield* Deferred.make<Duration.Input>();
  const answered = yield* Deferred.make<void>();
  const leaveIfAnswered = () => {
    if (waiting.size === 0 && Deferred.isDoneUnsafe(dismissed)) {
      Deferred.doneUnsafe(answered, Exit.void);
    }
  };
  if (duty !== undefined) {
    const dismiss = (patience: Duration.Input) => {
      Deferred.doneUnsafe(dismissed, Exit.succeed(patience));
      leaveIfAnswered();
    };
    yield* Effect.acquireRelease(
      Effect.sync(() => duty.clients.add(dismiss)),
      () =>
        Effect.sync(() => {
          duty.clients.delete(dismiss);
          for (const release of waiting.values()) release();
        }),
    );
  }

  return {
    protocol: (protocol: RpcServer.Protocol["Service"]): RpcServer.Protocol["Service"] =>
      duty === undefined
        ? protocol
        : {
            ...protocol,
            run: (write) =>
              protocol.run((clientId, message) => {
                if (message._tag === "Request" && endsByItself(message.tag)) {
                  // Its generation stays open for it too.
                  waiting.set(String(message.id), duty.activity.tracker.enqueue());
                }
                return write(clientId, message);
              }),
            send: (clientId, response, transferables) => {
              const sent = protocol.send(clientId, response, transferables);
              return response._tag !== "Exit"
                ? sent
                : Effect.ensuring(
                    sent,
                    Effect.sync(() => {
                      const id = String(response.requestId);
                      waiting.get(id)?.();
                      waiting.delete(id);
                      leaveIfAnswered();
                    }),
                  );
            },
          },
    socket: (socket: Socket.Socket): Socket.Socket =>
      Socket.make({
        reader: socket.reader,
        writer: Effect.tap(socket.writer, (writer) =>
          Deferred.await(dismissed).pipe(
            Effect.flatMap((patience) => Effect.timeoutOption(Deferred.await(answered), patience)),
            Effect.andThen(writer.write(new Socket.CloseEvent(GOING_AWAY))),
            Effect.ignore,
            Effect.forkScoped,
          ),
        ),
      }),
  };
});
