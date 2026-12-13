// oxlint-disable effecttsgo/node-builtin-import -- Private local IPC framing, shared by server and lean CLI.
import * as NodeCrypto from "node:crypto";
import type * as NodeNet from "node:net";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const Request = Schema.Struct({
  version: Schema.Literal(1),
  instanceId: Schema.NonEmptyString,
  environmentId: Schema.NonEmptyString,
  profileKey: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
});
export const Response = Schema.Struct({ token: Schema.NonEmptyString });
// Selectors are small; tokens can be larger JWTs. Never truncate either frame
// into something that could be accepted.
export const REQUEST_BYTES = 1024;
export const RESPONSE_BYTES = 64 * 1024;
/** A sealed response is base64 of a nonce, a tag and the response. */
export const SEALED_BYTES = 96 * 1024;
/** The pipe a sealed response is read from, by the name the helper is given. */
export const sealedPipe = (name: string) => `\\\\.\\pipe\\t3-token-${name}`;
/**
 * A response only the holder of `key` reads. A Windows account may read another's pipe but
 * not write to it, so a sandboxed thread's helper cannot send a request: its response is
 * written unasked, sealed.
 */
export const seal = (key: Buffer, text: string): string => {
  const nonce = NodeCrypto.randomBytes(12);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce);
  const sealed = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  return Buffer.concat([nonce, cipher.getAuthTag(), sealed]).toString("base64");
};
/** Throws unless `frame` was sealed with `key`. */
export const unseal = (key: Buffer, frame: string): string => {
  const bytes = Buffer.from(frame, "base64");
  const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8");
};
// Idle/incomplete peers and blocked response consumers must not retain sockets.
export const SOCKET_IDLE_MS = 5_000;
// Existing lock retry (40s), OAuth (20s), plus startup/store headroom (20s).
export const COMMAND_TIMEOUT_MS = 80_000;
// 0 disables proactive refresh in Codex, wedging on /v1/responses (400 instead of 401) and /v1/models.
export const TOKEN_REFRESH_INTERVAL_MS = 30_000;
// Renew well ahead of Codex's cache window plus helper timeout and clock skew.
export const TOKEN_RENEWAL_MARGIN_MS = 3 * 60_000;
export class ProtocolError extends Schema.TaggedError<ProtocolError>()(
  "ManagedTokenProtocolError",
  {},
) {
  override get message(): string {
    return "The managed token frame was invalid or incomplete.";
  }
}

export const readFrame = (socket: NodeNet.Socket, maxBytes: number, timeoutMs: number) =>
  Effect.callback<string, ProtocolError>((resume) => {
    let bytes = Buffer.alloc(0);
    const fail = () => resume(Effect.fail(new ProtocolError()));
    const onData = (chunk: Buffer) => {
      if (bytes.length + chunk.length > maxBytes) return fail();
      bytes = Buffer.concat([bytes, chunk]);
      const end = bytes.indexOf(10);
      if (end < 0) return;
      if (end !== bytes.length - 1) return fail();
      resume(Effect.succeed(bytes.subarray(0, end).toString("utf8")));
    };
    socket.on("data", onData);
    socket.once("error", fail);
    socket.once("close", fail);
    socket.once("end", fail);
    return Effect.sync(() => {
      socket.off("data", onData);
      socket.off("error", fail);
      socket.off("close", fail);
      socket.off("end", fail);
    });
  }).pipe(
    Effect.timeoutOrElse({ duration: timeoutMs, orElse: () => Effect.fail(new ProtocolError()) }),
  );

export const writeFrame = (socket: NodeNet.Socket, frame: string, maxBytes: number) =>
  Effect.callback<void, ProtocolError>((resume) => {
    if (socket.destroyed || Buffer.byteLength(frame) + 1 > maxBytes) {
      resume(Effect.fail(new ProtocolError()));
      return;
    }
    const fail = () => resume(Effect.fail(new ProtocolError()));
    socket.once("error", fail);
    socket.once("close", fail);
    socket.end(`${frame}\n`, () => resume(Effect.void));
    return Effect.sync(() => {
      socket.off("error", fail);
      socket.off("close", fail);
    });
  }).pipe(
    Effect.timeoutOrElse({
      duration: SOCKET_IDLE_MS,
      orElse: () => Effect.fail(new ProtocolError()),
    }),
  );
