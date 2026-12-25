import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { carryClaudeSession, claudeSessionHomes } from "./ClaudeSessionCarry.ts";

it.layer(NodeServices.layer)("ClaudeSessionCarry", (it) => {
  const setup = Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fileSystem.makeTempDirectoryScoped();
    const first = path.join(root, ".claude");
    const second = path.join(root, ".claude-second");
    const write = Effect.fnUntraced(function* (home: string, text: string, seconds: number) {
      const project = path.join(home, "projects", "-work-repo");
      yield* fileSystem.makeDirectory(path.join(project, "session", "subagents"), {
        recursive: true,
      });
      yield* fileSystem.writeFileString(path.join(project, "session.jsonl"), text);
      yield* fileSystem.writeFileString(
        path.join(project, "session", "subagents", "agent-a.jsonl"),
        text,
      );
      yield* fileSystem.utimes(path.join(project, "session.jsonl"), seconds, seconds);
    });
    const read = (home: string) =>
      fileSystem.readFileString(path.join(home, "projects", "-work-repo", "session.jsonl"));
    const carry = (home: string) =>
      carryClaudeSession({
        projectsDir: path.join(home, "projects"),
        homes: [first, second],
        sessionId: "session",
      });
    return { fileSystem, path, first, second, write, read, carry };
  });

  it.effect("brings the session another account left, with its subagents", () =>
    Effect.gen(function* () {
      const { fileSystem, path, first, second, write, read, carry } = yield* setup;
      yield* write(first, "first", 1_000);

      expect(yield* carry(second)).toBe(true);
      expect(yield* read(second)).toBe("first");
      expect(
        yield* fileSystem.readFileString(
          path.join(second, "projects", "-work-repo", "session", "subagents", "agent-a.jsonl"),
        ),
      ).toBe("first");
      // The copy is the newest, so it is not carried back.
      expect(yield* carry(first)).toBe(false);
      expect(yield* carry(second)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("returns to an account only what is newer than its own copy", () =>
    Effect.gen(function* () {
      const { first, second, write, read, carry } = yield* setup;
      yield* write(first, "older", 1_000);
      yield* write(second, "newer", 2_000);

      expect(yield* carry(first)).toBe(true);
      expect(yield* read(first)).toBe("newer");
      expect(yield* carry(second)).toBe(false);
      expect(yield* read(second)).toBe("newer");
    }).pipe(Effect.scoped),
  );

  it.effect("leaves a session no account holds", () =>
    Effect.gen(function* () {
      const { carry, second } = yield* setup;
      expect(yield* carry(second)).toBe(false);
    }).pipe(Effect.scoped),
  );

  it.effect("lists the default home and every Claude account's home once", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const claude = ProviderDriverKind.make("claudeAgent");
      const homes = yield* claudeSessionHomes(
        {
          providerInstances: {
            claudeAgent: { driver: claude },
            work: { driver: claude, config: { homePath: "/accounts/work" } },
            personal: {
              driver: claude,
              environment: [
                { name: "CLAUDE_CONFIG_DIR", value: "/accounts/personal", sensitive: false },
              ],
            },
            codex: { driver: ProviderDriverKind.make("codex"), config: { homePath: "/x" } },
          } as never,
        },
        { CLAUDE_CONFIG_DIR: "/accounts/default" },
      );
      expect(homes).toEqual([
        path.resolve("/accounts/default"),
        path.resolve("/accounts/work"),
        path.resolve("/accounts/personal"),
      ]);
    }),
  );
});
