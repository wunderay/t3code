// oxlint-disable-next-line effecttsgo/node-builtin-import -- Lean self-invoked local IPC client; it reads the sealed pipe as a file, with no auth or store graph.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as Protocol from "../provider/CodexManagedTokenProtocol.ts";

const decodeArguments = Schema.decodeUnknownEffect(
  Schema.Tuple([
    Schema.NonEmptyString,
    Protocol.Request.fields.instanceId,
    Protocol.Request.fields.environmentId,
    Protocol.Request.fields.profileKey,
  ]),
);
const encodeRequest = Schema.encodeSync(Schema.fromJsonString(Protocol.Request));
const decodeResponse = Schema.decodeUnknownEffect(Schema.fromJsonString(Protocol.Response), {
  onExcessProperty: "error",
});

/** Codex's auth.command protocol is a bare token on stdout, never a CLI diagnostic. */
export async function runManagedChatGptTokenCli(args: ReadonlyArray<string>): Promise<void> {
  const program = Effect.gen(function* () {
    const [endpoint, instanceId, environmentId, profileKey] = yield* decodeArguments(
      args.slice(0, 4),
    );
    const sealed = args[4];
    if (sealed !== undefined) {
      const [name = "", key = ""] = sealed.split(":");
      // Read as a file: Node's own pipe client asks to write as well, which the sandbox
      // account may not.
      const frame = yield* Effect.callback<string, Protocol.ProtocolError>((resume) => {
        let bytes = Buffer.alloc(0);
        const stream = NodeFS.createReadStream(Protocol.sealedPipe(name));
        const fail = () => resume(Effect.fail(new Protocol.ProtocolError()));
        stream.on("data", (chunk) => {
          bytes = Buffer.concat([bytes, chunk as Buffer]);
          if (bytes.length > Protocol.SEALED_BYTES) return fail();
          const end = bytes.indexOf(10);
          if (end >= 0) resume(Effect.succeed(bytes.subarray(0, end).toString("utf8")));
        });
        stream.once("error", fail);
        stream.once("end", fail);
        return Effect.sync(() => stream.destroy());
      }).pipe(
        Effect.timeoutOrElse({
          duration: Protocol.COMMAND_TIMEOUT_MS,
          orElse: () => Effect.fail(new Protocol.ProtocolError()),
        }),
      );
      return yield* Effect.try({
        try: () => Protocol.unseal(Buffer.from(key, "hex"), frame),
        catch: () => new Protocol.ProtocolError(),
      }).pipe(Effect.flatMap(decodeResponse));
    }
    const socket = yield* Effect.acquireRelease(
      Effect.sync(() => NodeNet.createConnection(endpoint)),
      (socket) => Effect.sync(() => socket.destroy()),
    );
    socket.on("error", () => {});
    socket.once("connect", () =>
      socket.write(encodeRequest({ version: 1, instanceId, environmentId, profileKey }) + "\n"),
    );
    return yield* Protocol.readFrame(
      socket,
      Protocol.RESPONSE_BYTES,
      Protocol.COMMAND_TIMEOUT_MS,
    ).pipe(Effect.flatMap(decodeResponse));
  }).pipe(Effect.scoped);
  const result = await Effect.runPromiseExit(program);
  if (Exit.isFailure(result)) {
    process.stderr.write(
      "Could not access the managed ChatGPT connection. Reconnect in T3 Code.\n",
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(result.value.token);
}
