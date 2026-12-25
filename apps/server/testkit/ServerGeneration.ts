/** One generation of the real server. ServerGenerationsRunner.ts loads this file once per generation. */
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NetService from "@t3tools/shared/Net";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2StoredEvent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../src/config.ts";
import * as Duty from "../src/hot/Duty.ts";
import * as FrontDoor from "../src/hot/FrontDoor.ts";
import * as Generation from "../src/hot/Generation.ts";
import * as Handover from "../src/hot/Handover.ts";
import { recordBuilds } from "../src/hot/units.ts";
import * as EventSink from "../src/orchestration-v2/EventSink.ts";
// The server loads it with the first Codex thread; its module state is listed too.
import "../src/orchestration-v2/Adapters/CodexAdapter.ts";
import { OrchestrationEventStore } from "../src/persistence/OrchestrationEventStore.ts";
import { layerServer } from "../src/serverStartup.ts";
import * as ServerOwnership from "../src/serverOwnership.ts";
import { TerminalManager } from "../src/terminal/Manager.ts";

const laterField = ({ event }: OrchestrationV2StoredEvent) =>
  (event.payload as { readonly laterField?: string }).laterField;

const makeLayer = (home: string) => {
  const layerConfig = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.map(ServerConfig.ServerConfig, (config) => ({
      ...config,
      host: "127.0.0.1",
      noBrowser: true,
    })),
  ).pipe(Layer.provide(ServerConfig.layerTest(home, `${home}/t3`)));
  return layerServer.pipe(
    Layer.provideMerge(layerConfig),
    Layer.provideMerge(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer, FetchHttpClient.layer),
    ),
  );
};

/** This generation as a build, and what to do with it once it runs. */
export const load = async (home: string) => {
  const built = recordBuilds();
  const running = Promise.withResolvers<ReturnType<typeof access>>();
  const build = await Effect.runPromise(
    Handover.buildOf(
      makeLayer(home).pipe(
        Layer.tap((context) =>
          Effect.map(Duty.Duty, (duty) =>
            // As it is now: each connection builds services of its own later.
            running.resolve(access(new Map(built), context, duty!)),
          ),
        ),
      ),
    ),
  );
  return { build, memoMap: Layer.makeMemoMapUnsafe(), running: running.promise };
};

const access = (
  built: ReturnType<typeof recordBuilds>,
  context: Context.Context<Layer.Success<ReturnType<typeof makeLayer>>>,
  duty: Duty.DutyRecord,
) => {
  const run = Effect.runPromiseWith(context);
  const { serverRuntimeStatePath } = Context.get(context, ServerConfig.ServerConfig);
  const [eventSink] = [...built.get(EventSink.EventSinkV2.key)!] as [
    EventSink.EventSinkV2["Service"],
  ];
  const [eventStore] = [...built.get(OrchestrationEventStore.key)!] as [
    OrchestrationEventStore["Service"],
  ];
  const [terminals] = [...built.get(TerminalManager.key)!] as [TerminalManager["Service"]];
  const threads = eventSink.stream({ eventType: "thread.created", afterSequence: 0 });
  const { server } = Context.get(context, FrontDoor.FrontDoor);

  return {
    duty,
    built,
    moduleStates: Generation.moduleStates,
    server,
    queryDatabase: () =>
      run(Effect.flatMap(SqlClient.SqlClient, (sql) => sql<{ one: number }>`SELECT 1 AS one`)),
    /** As the text of a reply is recorded while it streams in. */
    commitBatch: () =>
      run(
        Effect.flatMap(SqlClient.SqlClient, (sql) =>
          NodeSqliteClient.withAtomicBatches(sql, (batch) => batch([sql`SELECT 1`])),
        ),
      ),
    /** The tables a database of this generation's own has, read during a transaction in ours. */
    tablesOfOwnDatabase: () =>
      run(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const own = Context.get(
            yield* Layer.build(NodeSqliteClient.layer({ filename: ":memory:" })),
            SqlClient.SqlClient,
          );
          return yield* sql.withTransaction(own`SELECT name FROM sqlite_schema LIMIT 1`);
        }).pipe(Effect.scoped),
      ),
    /** Records a new thread that has a field only newer code knows. */
    createThread: (id: string, field: string) =>
      run(
        Effect.gen(function* () {
          const threadId = ThreadId.make(id);
          const now = yield* DateTime.now;
          const payload: OrchestrationV2AppThread & { readonly laterField: string } = {
            id: threadId,
            laterField: field,
            projectId: ProjectId.make("project"),
            title: id,
            createdBy: "user",
            creationSource: "web",
            providerInstanceId: ProviderInstanceId.make("codex"),
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            activeProviderThreadId: null,
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
            archivedAt: null,
            settledOverride: null,
            settledAt: null,
            lastVisitedAt: null,
            deletedAt: null,
          };
          yield* eventSink.write({
            events: [
              { id: EventId.make(id), type: "thread.created", threadId, occurredAt: now, payload },
            ],
          });
        }),
      ),
    /** That field of a recorded thread, as this generation's code reads it back. */
    readLaterField: (id: string) =>
      run(
        threads.pipe(
          Stream.filter(({ event }) => event.threadId === id),
          Stream.map(laterField),
          Stream.runHead,
          Effect.map(Option.getOrUndefined),
        ),
      ),
    /** Whether the code that recorded a thread's creation put it in a subagent's shell row. */
    isInSubagentRow: (id: string) =>
      run(
        Effect.gen(function* () {
          const { sequence } = yield* threads.pipe(
            Stream.filter(({ event }) => event.threadId === id),
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
          );
          const logged = yield* eventStore.shellChangesAfter(sequence - 1);
          return logged?.changes.some(
            (change) => "subagentSequence" in change && change.subagentSequence === sequence,
          );
        }),
      ),
    /** `readLaterField` for every thread, recorded before or from now on by any generation. */
    watchLaterField: (seen: Array<string | undefined>) =>
      run(
        Stream.runForEach(threads, (stored) =>
          Effect.sync(() => {
            seen.push(laterField(stored));
          }),
        ),
      ),
    openTerminal: (cwd: string) =>
      run(terminals.open({ threadId: "terminals", terminalId: "term-1", cwd })),
    /** The process and label of each terminal, whichever generation started it. */
    terminals: () =>
      run(
        Effect.map(terminals.listMetadata, (list) =>
          list.map(({ pid, status, label }) => ({ pid, status, label })),
        ),
      ),
    /** Whether another server could take this T3 home. */
    homeIsFree: () =>
      run(
        ServerOwnership.holdServerOwnershipLock(serverRuntimeStatePath).pipe(
          Effect.scoped,
          Effect.as(true),
          Effect.catchTags({ ServerAlreadyRunningError: () => Effect.succeed(false) }),
        ),
      ),
  };
};
