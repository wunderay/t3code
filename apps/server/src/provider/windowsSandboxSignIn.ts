// oxlint-disable effecttsgo/node-builtin-import -- owns a Windows named pipe and its srt-win broker.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeNet from "node:net";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";

// Windows can spend 40 s loading a profile after its last process exits. Keep one
// restricted process reading an empty pipe until this server exits or closes it.
// It has no provider secrets or grants. Real launches still run through srt-win exec.
export const keepWindowsSandboxSignedIn = (
  program: string,
  systemRoot: string,
  cwd = NodePath.win32.join(systemRoot, "System32"),
) =>
  Effect.callback<void>((resume) => {
    const pipe = `\\\\.\\pipe\\t3code-srt-${NodeCrypto.randomUUID()}`;
    let broker: NodeChildProcess.ChildProcess | undefined;
    let reader: NodeNet.Socket | undefined;
    let stopped = false;
    const server = NodeNet.createServer((socket) => {
      if (reader || stopped) return socket.destroy();
      reader = socket;
      socket.on("error", () => socket.destroy());
      server.close();
    });
    const close = () => {
      stopped = true;
      if (server.listening) server.close();
      reader?.destroy();
    };
    const done = () => {
      if (stopped) return;
      close();
      resume(
        Effect.logWarning("Windows sandbox sign-in ended early. The next launch may be slower.", {
          exitCode: broker?.exitCode,
        }),
      );
    };
    server.on("error", done);
    server.listen(pipe, () => {
      if (stopped) return close();
      const cmd = NodePath.win32.join(systemRoot, "System32", "cmd.exe");
      try {
        // A per-user install grants access to srt-win.exe, not to its directory.
        broker = NodeChildProcess.spawn(
          program,
          ["exec", "--quiet", "--", cmd, "/d", "/q", "/c", `set /p _t3=<${pipe}`],
          { cwd, stdio: "ignore", windowsHide: true },
        );
        broker.on("error", done);
        broker.once("close", done);
      } catch {
        done();
      }
    });
    return Effect.suspend(() => {
      close();
      const child = broker;
      if (!child || child.exitCode !== null || child.signalCode !== null) return Effect.void;
      // A sign-in in flight can finish after its broker dies. Let it finish and find the
      // pipe already gone. Once connected, EOF normally ends the job in milliseconds.
      return Effect.callback<void>((end) => {
        child.once("close", () => end(Effect.void));
      }).pipe(
        Effect.timeoutOrElse({
          duration: reader ? "2 seconds" : "60 seconds",
          orElse: () =>
            Effect.sync(() => {
              child.kill();
            }),
        }),
      );
    });
  });
