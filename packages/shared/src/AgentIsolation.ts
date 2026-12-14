import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";

/** A provider process started in the thread's sandbox: run exactly this, with only this env. */
export interface AgentIsolationLaunch {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string>>;
  /**
   * The name this machine goes by in the sandbox, for a provider that sends none of this
   * machine's addresses through its proxy: the listed ones and T3 Code's MCP endpoint answer to it.
   */
  readonly thisMachine?: string | undefined;
}

export class AgentIsolationError extends Schema.TaggedError<AgentIsolationError>()(
  "AgentIsolationError",
  { detail: Schema.String },
) {
  override get message(): string {
    return this.detail;
  }
}

export interface AgentIsolationShape {
  /** Session sharing is decided before the provider knows which thread it will open. */
  readonly enabled?: Effect.Effect<boolean>;
  /**
   * The sandboxed launch of a thread's provider process, released when the scope closes;
   * undefined when it runs as it would without thread isolation (the setting is off, or this
   * provider or machine cannot be isolated, which the server reports).
   */
  readonly wrap: (input: {
    readonly provider: string;
    readonly threadId: string;
    readonly command: string;
    readonly args: ReadonlyArray<string>;
    readonly cwd: string;
    readonly env: NodeJS.ProcessEnv;
    /** Files T3 Code gives the provider besides its own folders, such as an extension. */
    readonly readable?: ReadonlyArray<string> | undefined;
    /** The thread's project and attached folders, which it may read. */
    readonly folders?: ReadonlyArray<string> | undefined;
    /** The worktree holding `cwd`, which it may write, when it works in a package inside it. */
    readonly root?: string | undefined;
    /** More `host:port` it reaches, from the owner's settings of the provider. */
    readonly hosts?: ReadonlyArray<string> | undefined;
  }) => Effect.Effect<AgentIsolationLaunch | undefined, AgentIsolationError, Scope.Scope>;
  /**
   * Whether this thread's provider process would start sandboxed now. A provider whose threads
   * share one process asks before it starts a thread a process of its own. Absent: never.
   */
  readonly isolates?: (provider: string, threadId: string) => Effect.Effect<boolean>;
  /**
   * Reports a thread that would, but runs on a process T3 Code did not start: marked as not
   * isolated until the scope closes, or refused, as the owner set.
   */
  readonly unsandboxed?: (input: {
    readonly provider: string;
    readonly threadId: string;
    readonly reason: string;
  }) => Effect.Effect<void, AgentIsolationError, Scope.Scope>;
  /** Where the thread's sandboxed provider reads this file of T3 Code's: the file itself when not sandboxed. */
  readonly share: (
    target: { readonly provider: string; readonly threadId: string },
    file: string,
  ) => Effect.Effect<string>;
}

export const AgentIsolation = Context.Reference<AgentIsolationShape>(
  "@t3tools/shared/AgentIsolation",
  {
    defaultValue: () => ({
      wrap: () => Effect.undefined,
      share: (_target, file) => Effect.succeed(file),
    }),
  },
);

/** The provider and thread an ACP runtime is started for; none for probes and sign-in. */
export const AgentIsolationTarget = Context.Reference<
  | {
      readonly provider: string;
      readonly threadId: string;
      /** The thread's project and attached folders, which it may read. */
      readonly folders?: ReadonlyArray<string> | undefined;
      /** The worktree holding `cwd`, which it may write, when it works in a package inside it. */
      readonly root?: string | undefined;
    }
  | undefined
>("@t3tools/shared/AgentIsolation/Target", { defaultValue: () => undefined });
