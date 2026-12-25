/** What a new generation must do before it counts as working. Loaded only when one takes over. */
import * as NodeWS from "@effect/platform-node/NodeWS";
import {
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts/environment";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as Socket from "effect/socket/Socket";

import { type DutyRecord, reasonOf } from "./Duty.ts";

class NoAnswerOverSocketError extends Schema.TaggedError<NoAnswerOverSocketError>()(
  "NoAnswerOverSocketError",
  { reason: Schema.String },
) {
  override get message(): string {
    return `apps get no answer over its /ws connection (${this.reason})`;
  }
}

/** Connects to the server as an app does, and has one request answered. */
export const answersApps = Effect.fn("Handover.answersApps")(
  function* ({ frontDoor, signIn }: Pick<DutyRecord, "frontDoor" | "signIn">) {
    const address = frontDoor?.server.address();
    if (address == null || typeof address === "string") return;
    const host = ["0.0.0.0", "::"].includes(address.address)
      ? "127.0.0.1"
      : address.family === "IPv6"
        ? `[${address.address}]`
        : address.address;
    const origin = `${host}:${address.port}`;
    yield* HttpClient.get(`http://${origin}/.well-known/t3/environment`).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.text),
    );
    const token = yield* signIn;
    const layerSocket = RpcClient.layerProtocolSocket().pipe(
      Layer.provide(
        Socket.layerWebSocket(
          `ws://${origin}/ws?${ORCHESTRATION_PROTOCOL_QUERY_PARAM}=${ORCHESTRATION_PROTOCOL_VERSION}`,
          { headers: { authorization: `Bearer ${token}` } },
        ),
      ),
      Layer.provide(NodeWS.layerWebSocketConstructor),
      Layer.provide(RpcSerialization.layerJson),
    );
    yield* RpcClient.make(WsRpcGroup).pipe(
      Effect.flatMap((client) => client[WS_METHODS.serverProbe]({})),
      Effect.provide(layerSocket),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) => new NoAnswerOverSocketError({ reason: reasonOf(cause) }),
      ),
    );
  },
  Effect.scoped,
  Effect.provide(FetchHttpClient.layer),
);
