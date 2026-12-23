import * as ThreadViewers from "./ThreadViewers.ts";
import * as FileSystem from "effect/FileSystem";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  ProjectId,
  OrchestrationV2DomainEventJson,
  PlanId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2PlanArtifact,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProviderUsageAnalytics from "../telemetry/ProviderUsageAnalytics.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";

const layerGit = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ingestor-git-" })),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const layerEmptyInstances = Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
  getInstance: () => Effect.undefined,
});
const layerServerSettings = ServerSettings.layerTest();
const layerTestDatabase = SqlitePersistence.layerMemory;
const layerTestStores = Layer.mergeAll(
  EventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layer)),
).pipe(Layer.provideMerge(layerTestDatabase), Layer.provideMerge(NodeCrypto.layer));
const layerTestEventSink = EventSink.layerFromStores.pipe(
  Layer.provide(
    Layer.mergeAll(layerTestStores, layerTestDatabase, layerServerSettings, ThreadViewers.layer),
  ),
);
const makeLayerTest = <E>(
  ingestorEventSink: Layer.Layer<EventSink.EventSinkV2, E>,
  instances = layerEmptyInstances,
) =>
  Layer.mergeAll(
    instances,
    layerServerSettings,
    layerTestDatabase,
    layerTestStores,
    layerTestEventSink,
    IdAllocator.layer,
    ThreadCommandExecutor.layer,
    NodeCrypto.layer,
    layerGit,
    ProviderEventIngestor.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          instances,
          layerTestStores,
          ingestorEventSink,
          layerServerSettings,
          IdAllocator.layer,
          ThreadCommandExecutor.layer,
          layerGit,
        ),
      ),
    ),
  ).pipe(Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const layer = makeLayerTest(layerTestEventSink);

const makeSharedWorktree = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const directory = yield* fs.makeTempDirectoryScoped({ prefix: "ingestor-worktree-" });
  const repo = `${directory}/repo`;
  const worktreePath = `${directory}/shared`;
  yield* fs.makeDirectory(repo);
  const command = (cwd: string, args: string[]) =>
    git.execute({ operation: "ingestor-test", cwd, args });
  yield* command(repo, ["init", "-b", "main"]);
  yield* command(repo, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.test",
    "commit",
    "--allow-empty",
    "-m",
    "initial",
  ]);
  yield* command(repo, ["worktree", "add", "-b", "t3/abcd1234", worktreePath]);
  return { repo, worktreePath, command };
});

const reportedBy = (runId: RunId) =>
  Effect.gen(function* () {
    const refreshed = yield* Deferred.make<void>();
    const adapter = yield* ProviderAdapter.ProviderAdapterV2.pipe(
      Effect.provide(
        Layer.mock(ProviderAdapter.ProviderAdapterV2)({
          instanceId: ProviderInstanceId.make("cursor-work"),
          driver: ProviderDriverKind.make("cursor"),
        }),
      ),
    );
    const instance: ProviderInstance = {
      instanceId: ProviderInstanceId.make("cursor-work"),
      driverKind: ProviderDriverKind.make("cursor"),
      continuationIdentity: {
        driverKind: ProviderDriverKind.make("cursor"),
        continuationKey: "work",
      },
      enabled: true,
      displayName: undefined,
      orchestrationAdapter: adapter,
      textGeneration: {
        classifyThreadFolder: () => Effect.die("unused"),
        generateBranchName: () => Effect.die("unused"),
        generateCommitMessage: () => Effect.die("unused"),
        generatePrContent: () => Effect.die("unused"),
        generateThreadTitle: () => Effect.die("unused"),
        generateReviewGuide: () => Effect.die("unused"),
        generateTranscriptionPostProcessing: () => Effect.die("unused"),
      },
      snapshot: {
        refreshUsage: Deferred.succeed(refreshed, undefined).pipe(Effect.asVoid),
        getSnapshot: Effect.succeed({
          auth: { status: "authenticated", endpoint: "http://hub.test:8317" },
        } as ServerProvider),
        refresh: Effect.die("unused"),
        resolveMaintenance: () => Effect.die("unused"),
        applyUsageLimits: () => Effect.die("unused"),
        streamChanges: Stream.empty,
      },
    };
    const lookups: ProviderInstanceId[] = [];
    const hubLookups: Array<[string, string, string | null]> = [];
    const instances = Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
      getInstance: (id) =>
        Effect.sync(() => {
          lookups.push(id);
          return id === instance.instanceId ? instance : undefined;
        }),
    });
    yield* Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      yield* eventSink.write({ events: [threadEvent] });
      const input = {
        providerSessionId: yield* idAllocator.allocate.providerSession({
          providerInstanceId: instance.instanceId,
          threadId: threadEvent.threadId,
        }),
        providerInstanceId: instance.instanceId,
        threadId: threadEvent.threadId,
      };
      for (const failureClass of ["validation_error", "usage_limit"] as const) {
        const stored = yield* ingestor.ingestNormalized({
          ...input,
          event: {
            type: "turn.terminal",
            driver: instance.driverKind,
            providerThreadId: idAllocator.derive.providerThread({
              driver: instance.driverKind,
              nativeThreadId: "limited",
            }),
            providerTurnId: idAllocator.derive.providerTurn({
              driver: instance.driverKind,
              nativeTurnId: failureClass,
            }),
            runOrdinal: 1,
            failureItemOrdinal: 1,
            status: "failed",
            failure: makeProviderFailure({
              class: failureClass,
              message: "Provider rejected turn.",
            }),
            threadDisposition: "reusable",
          },
        });
        assert.equal(stored.length, 1);
        if (failureClass === "validation_error") assert.deepEqual(lookups, []);
        else {
          const event = stored[0]?.event;
          assert.equal(
            event?.type === "turn-item.updated" && event.payload.type === "error"
              ? event.payload.failure.resetAt
              : undefined,
            "2026-11-13T18:00:00.000Z",
          );
        }
      }
      assert.deepEqual(lookups, [instance.instanceId, instance.instanceId]);
      assert.deepEqual(hubLookups, [["cursor", "http://hub.test:8317", "gpt-5.4"]]);
      yield* Deferred.await(refreshed);
    }).pipe(
      Effect.provide(makeLayerTest(layerTestEventSink, instances)),
      Effect.provideService(UsageLimitResetFallback, {
        resetAt: (driver, endpoint, model) =>
          Effect.sync(() => {
            hubLookups.push([driver, endpoint, model]);
            return "2026-11-13T18:00:00.000Z";
          }),
      }),
    );
  });

it.effect("records accepted billed turn usage once without billing the context window", () => {
  const recorded: Array<ProviderUsageAnalytics.ProviderTurnReport> = [];
  const layerAnalytics = Layer.succeed(ProviderUsageAnalytics.ProviderTurnAnalytics, {
    runStarted: () => Effect.void,
    turnCompleted: (report) =>
      Effect.sync(() => {
        recorded.push(report);
      }),
    runSettled: () => Effect.void,
  });
  return Effect.gen(function* () {
    const now = yield* DateTime.now;
    const eventSink = yield* EventSink.EventSinkV2;
    const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
    const [event] = yield* ingestor.normalize({
      providerSessionId: ProviderSessionId.make("provider-session:ingest-plan"),
      providerInstanceId: instanceId,
      threadId,
      runId,
      event: { type: "plan.updated", driver: ProviderDriverKind.make("acp"), plan },
    });
    assert(event?.type === "plan.updated" && event.payload.kind === "todo_list");
    assert.equal(event.payload.runId, originRunId);
    return event.payload.reportedByRunId;
  });

  const createThread = Effect.gen(function* () {
    const now = yield* DateTime.now;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    yield* eventSink.write({
      events: [
        {
          id: yield* idAllocator.allocate.event({ threadId }),
          type: "thread.created",
          threadId,
          occurredAt: now,
          payload: {
            createdBy: "user",
            creationSource: "web",
            id: threadId,
            projectId: ProjectId.make("project:ingest-plan"),
            title: "Plan",
            providerInstanceId: instanceId,
            modelSelection: { instanceId, model: "test" },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            branchPullRequest: null,
            activeOrderKey: null,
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
          },
        },
      ],
    });
  });
});

describe("ProviderEventIngestor plan updates", () => {
  it.effect("records the run that reported each todo list update", () =>
    Effect.gen(function* () {
      yield* createThread;
      assert.equal(yield* reportedBy(laterRunId), laterRunId);
      assert.equal(yield* reportedBy(originRunId), originRunId);
    }).pipe(Effect.provide(layer)),
  );
});

describe("ProviderEventIngestor progress writes", () => {
  it.effect(
    "stores tool nodes, command items and messages exactly as the JSON event codec encodes them",
    () =>
      Effect.gen(function* () {
        yield* createThread;
        const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
        const eventStore = yield* EventStore.EventStoreV2;
        const sql = yield* SqlClient.SqlClient;
        const driver = ProviderDriverKind.make("acp");
        const startedAt = DateTime.makeUnsafe("2026-03-01T10:00:00.123Z");
        const nativeItemRef = { driver, nativeId: "  call-1  ", strength: "strong" as const };
        const node: OrchestrationV2ExecutionNode = {
          id: NodeId.make("node:ingest-tool"),
          threadId,
          runId: null,
          parentNodeId: null,
          rootNodeId: NodeId.make("node:ingest-root"),
          kind: "tool_call",
          status: "running",
          countsForRun: true,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt,
          completedAt: null,
        };
        const item: OrchestrationV2TurnItem = {
          type: "command_execution",
          id: TurnItemId.make("item:ingest-tool"),
          threadId,
          runId: null,
          nodeId: node.id,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef,
          parentItemId: null,
          ordinal: 1,
          status: "waiting",
          title: "Which option?",
          startedAt: now,
          completedAt: null,
          updatedAt: now,
          type: "user_input_request",
          requestId: request.id,
          questions: [],
        };
        const seedEvents: Array<OrchestrationV2DomainEvent> = [threadEvent];
        for (const payload of [
          { type: "runtime-request.updated" as const, payload: request },
          { type: "node.updated" as const, payload: node },
          { type: "turn-item.updated" as const, payload: item },
        ])
          seedEvents.push({
            id: yield* idAllocator.allocate.event({ threadId }),
            threadId,
            occurredAt: now,
            ...payload,
          });
        yield* eventSink.write({ events: seedEvents });
        const normalized = yield* Deferred.make<void>();
        const releaseTerminalWrite = yield* Deferred.make<void>();
        const gatedSink = EventSink.EventSinkV2.of({
          ...eventSink,
          write: (input) =>
            Deferred.succeed(normalized, undefined).pipe(
              Effect.andThen(Deferred.await(releaseTerminalWrite)),
              Effect.andThen(eventSink.write(input)),
            ),
        });
        const gatedIngestor = yield* ProviderEventIngestor.ProviderEventIngestorV2.pipe(
          Effect.provide(Layer.fresh(ProviderEventIngestor.layer)),
          Effect.provideService(EventSink.EventSinkV2, gatedSink),
        );
        const terminal = yield* gatedIngestor
          .ingestNormalized({
            providerSessionId,
            providerInstanceId: modelSelection.instanceId,
            threadId,
            event: {
              type: "provider_turn.updated",
              driver: CODEX_DRIVER,
              providerTurn: {
                id: providerTurnId,
                providerThreadId,
                nodeId,
                runAttemptId: null,
                nativeTurnRef: null,
                ordinal: 1,
                status: "completed",
                startedAt: now,
                completedAt: now,
              },
            },
          })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(normalized);
        const answers = { decision: "Use the existing workspace" };
        const responseEvents: Array<OrchestrationV2DomainEvent> = [];
        for (const payload of [
          {
            type: "runtime-request.updated" as const,
            payload: { ...request, status: "resolved" as const, answers, resolvedAt: now },
          },
          {
            type: "node.updated" as const,
            payload: { ...node, status: "completed" as const, completedAt: now },
          },
          {
            type: "turn-item.updated" as const,
            payload: { ...item, status: "completed" as const, completedAt: now },
          },
        ])
          responseEvents.push({
            id: yield* idAllocator.allocate.event({ threadId }),
            threadId,
            occurredAt: now,
            ...payload,
          });
        yield* eventSink.write({ events: responseEvents });
        yield* Deferred.succeed(releaseTerminalWrite, undefined);
        const committedTerminal = yield* Fiber.join(terminal);
        assert.deepEqual(
          committedTerminal.map((stored) => stored.event.type),
          ["provider-turn.updated"],
        );
        const projection = yield* projections.getThreadProjection(threadId);
        const answered = projection.runtimeRequests.find((entry) => entry.id === request.id)!;
        assert.equal(answered.status, "resolved");
        assert.deepEqual(answered.answers, answers);
        assert.equal(projection.nodes.find((entry) => entry.id === nodeId)!.status, "completed");
        assert.equal(
          projection.turnItems.find((entry) => entry.id === item.id)!.status,
          "completed",
        );
        const history = yield* eventStore.read({ threadId }).pipe(Stream.runCollect);
        assert.isFalse(
          history.some(
            (stored) =>
              stored.event.type === "runtime-request.updated" &&
              stored.event.payload.status === "cancelled",
          ),
        );
      }).pipe(Effect.provide(layer)),
  );

  it.effect("persists a failed provider terminal as one expected error item", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const retryStartedAt = DateTime.makeUnsafe(DateTime.toEpochMillis(now) - 5_000);
      const eventSink = yield* EventSink.EventSinkV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
      });
      const providerThreadId = idAllocator.derive.providerThread({
        driver: CODEX_DRIVER,
        nativeThreadId: "native-thread-failed",
      });
      const providerTurnId = idAllocator.derive.providerTurn({
        driver: CODEX_DRIVER,
        nativeTurnId: "native-turn-failed",
      });

      yield* eventSink.write({ events: [threadEvent] });
      const stored = yield* ingestor.ingestNormalized({
        providerSessionId,
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
        event: {
          type: "turn.terminal",
          driver: CODEX_DRIVER,
          providerThreadId,
          providerTurnId,
          runOrdinal: 1,
          failureItemOrdinal: 102,
          status: "failed",
          failure: makeProviderFailure({
            message: "Invalid reasoning effort.",
            code: "invalid_request",
            class: "validation_error",
          }),
          retry: {
            attempt: 3,
            maxAttempts: 3,
            retryDelayMs: 2_000,
          },
          retryStartedAt,
          threadDisposition: "reusable",
        },
      });

      const projection = yield* projectionStore.getThreadProjection(threadEvent.threadId);
      const errorItems = projection.visibleTurnItems.filter(
        (candidate) => candidate.item.type === "error",
      );

      assert.equal(stored.length, 1);
      assert.equal(stored[0]?.event.type, "turn-item.updated");
      assert.equal(errorItems.length, 1);
      const errorItem = errorItems[0]?.item;
      assert.equal(errorItem?.type, "error");
      if (errorItem?.type !== "error") return;
      assert.equal(errorItem.failure.message, "Invalid reasoning effort.");
      assert.equal(errorItem.failure.code, "invalid_request");
      assert.deepEqual(errorItem.retry, {
        attempt: 3,
        maxAttempts: 3,
        retryDelayMs: 2_000,
      });
      const errorStartedAt = errorItem.startedAt;
      assert.ok(errorStartedAt);
      assert.equal(DateTime.toEpochMillis(errorStartedAt), DateTime.toEpochMillis(retryStartedAt));
      assert.equal(errorItem.providerThreadId, providerThreadId);
      assert.equal(errorItem.providerTurnId, providerTurnId);
    }),
  );

  it.effect("stores tool image bytes only where a tool-output-image asset serves them", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const eventStore = yield* EventStore.EventStoreV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
      });
      const readBase64 = Buffer.alloc(30_000, 7).toString("base64");
      const screenshotBase64 = Buffer.alloc(20_000, 9).toString("base64");
      const toolItem = (
        id: string,
        ordinal: number,
        toolName: string,
        output: unknown,
      ): OrchestrationV2TurnItem => ({
        id: TurnItemId.make(id),
        threadId: threadEvent.threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: toolName,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "dynamic_tool",
        toolName,
        input: {},
        output,
      });
      const read = toolItem("turn-item:read-image", 1, "Read", {
        type: "image",
        file: { base64: readBase64, type: "image/png", originalSize: 30_000 },
      });
      const screenshot = toolItem("turn-item:screenshot", 2, "mcp__t3-code__device_screenshot", {
        content: [
          {
            type: "image",
            source: { type: "base64", media_type: "image/png", data: screenshotBase64 },
          },
        ],
      });

      yield* eventSink.write({ events: [threadEvent] });
      for (const turnItem of [read, screenshot]) {
        yield* ingestor.ingestNormalized({
          providerSessionId,
          providerInstanceId: modelSelection.instanceId,
          threadId: threadEvent.threadId,
          event: { type: "turn_item.updated", driver: CODEX_DRIVER, turnItem },
        });
      }

      const storedEvents = yield* eventStore
        .read({ threadId: threadEvent.threadId, eventType: "turn-item.updated" })
        .pipe(Stream.runCollect);
      const storedJson = JSON.stringify(Array.from(storedEvents, (stored) => stored.event));
      const projectedRead = yield* projectionStore.getTurnItem({
        threadId: threadEvent.threadId,
        itemId: read.id,
      });
      const projectedScreenshot = yield* projectionStore.getTurnItem({
        threadId: threadEvent.threadId,
        itemId: screenshot.id,
      });

      assert.equal(storedJson.includes(readBase64), false);
      assert.equal(storedJson.includes(screenshotBase64), true);
      assert.deepEqual(projectedRead?.type === "dynamic_tool" ? projectedRead.output : null, {
        type: "image",
        file: { type: "image/png", originalSize: 30_000, sizeBytes: 30_000 },
      });
      assert.deepEqual(
        toolOutputImages(
          projectedScreenshot?.type === "dynamic_tool" ? projectedScreenshot.output : null,
        ),
        [{ mimeType: "image/png", data: screenshotBase64 }],
      );
    }),
  );

  it.effect.each([false, true])("orders a pending steer when read (%s)", (atPromptStart) =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
      });
      const runId = RunId.make("run:steer-read");
      const messageId = MessageId.make("message:steer-read");
      const steer: OrchestrationV2TurnItem = {
        id: idAllocator.derive.userTurnItem({ messageId }),
        threadId: threadEvent.threadId,
        runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 1,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "user_message",
        createdBy: "user",
        creationSource: "web",
        messageId,
        inputIntent: "steer",
        text: "Steer behind a command",
        attachments: [],
      };
      yield* eventSink.write({ events: [threadEvent] });
      const ingest = (event: ProviderAdapter.ProviderAdapterV2Event) =>
        ingestor.ingestNormalized({
          providerSessionId,
          providerInstanceId: modelSelection.instanceId,
          threadId: threadEvent.threadId,
          event,
        });
      const projected = projectionStore.getTurnItem({
        threadId: threadEvent.threadId,
        itemId: steer.id,
      });
      const steerUpdated = (status: "pending" | "completed") =>
        ingest({
          type: "steer.updated",
          driver: CODEX_DRIVER,
          threadId: threadEvent.threadId,
          runId,
          messageId,
          status,
          ...(atPromptStart && status === "completed" ? { atPromptStart: true } : {}),
        });

      yield* ingest({ type: "turn_item.updated", driver: CODEX_DRIVER, turnItem: steer });
      yield* steerUpdated("pending");
      assert.deepInclude(yield* projected, { status: "pending", completedAt: null });
      const firstPosition = (yield* projected)!.ordinal;
      const answer: OrchestrationV2TurnItem = {
        id: TurnItemId.make("turn-item:answer-before-steer"),
        threadId: steer.threadId,
        runId,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal: 0,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "assistant_message",
        messageId: MessageId.make("message:answer-before-steer"),
        text: "Answer to the original prompt.",
        streaming: false,
        phase: "final_answer",
      };
      yield* ingest({ type: "turn_item.updated", driver: CODEX_DRIVER, turnItem: answer });
      const answerPosition = (yield* projectionStore.getTurnItem({
        threadId: steer.threadId,
        itemId: answer.id,
      }))!.ordinal;
      assert.isAbove(answerPosition, firstPosition);
      yield* steerUpdated("completed");
      const readSteer = yield* projected;
      assert.equal(readSteer?.status, "completed");
      assert.equal(readSteer?.ordinal, atPromptStart ? answerPosition + 1 : firstPosition);
      yield* steerUpdated("completed");
      assert.equal((yield* projected)?.ordinal, readSteer?.ordinal);
    }),
  );

  it.effect("stores a bounded copy of a large file-change diff in both SQLite tables", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const threadEvent = yield* threadCreatedEvent(now);
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: threadEvent.threadId,
      });
      const largeDiff = `@@ -0,0 +1 @@\n${"+generated line\n".repeat(150_000)}`;
      const fileChange = (
        id: string,
        ordinal: number,
        diffStr: string,
      ): OrchestrationV2TurnItem => ({
        id: TurnItemId.make(id),
        threadId: threadEvent.threadId,
        runId: null,
        nodeId: null,
        providerThreadId: null,
        providerTurnId: null,
        nativeItemRef: null,
        parentItemId: null,
        ordinal,
        status: "completed",
        title: null,
        startedAt: now,
        completedAt: now,
        updatedAt: now,
        type: "file_change",
        fileName: "src/generated.ts",
        diffStr,
      });
      const large = fileChange("turn-item:large-diff", 1, largeDiff);
      const small = fileChange("turn-item:small-diff", 2, "@@ -1 +1 @@\n-old\n+new\n");

      yield* eventSink.write({ events: [threadEvent] });
      for (const turnItem of [large, small]) {
        yield* ingestor.ingestNormalized({
          providerSessionId,
          providerInstanceId: modelSelection.instanceId,
          threadId: threadEvent.threadId,
          event: { type: "turn_item.updated", driver: CODEX_DRIVER, turnItem },
        });
      }

      const sql = yield* SqlClient.SqlClient;
      const storedBytes = yield* sql<{ readonly events: number; readonly projection: number }>`
        SELECT
          (SELECT SUM(LENGTH(payload_json)) FROM orchestration_events
            WHERE stream_id = ${threadEvent.threadId} AND event_type = 'turn-item.updated') AS events,
          (SELECT SUM(LENGTH(payload_json)) FROM orchestration_v2_projection_turn_items
            WHERE thread_id = ${threadEvent.threadId}) AS projection
      `;
      const projectedLarge = yield* projectionStore.getTurnItem({
        threadId: threadEvent.threadId,
        itemId: large.id,
      });
      const projectedSmall = yield* projectionStore.getTurnItem({
        threadId: threadEvent.threadId,
        itemId: small.id,
      });

      assert.isAbove(largeDiff.length, 2_000_000);
      assert.isBelow(storedBytes[0]!.events, 100_000);
      assert.isBelow(storedBytes[0]!.projection, 100_000);
      assert.isTrue(projectedLarge?.type === "file_change");
      if (projectedLarge?.type !== "file_change") return;
      assert.equal(projectedLarge.fileName, "src/generated.ts");
      assert.isBelow(projectedLarge.diffStr?.length ?? 0, 40_000);
      assert.isTrue(largeDiff.startsWith(projectedLarge.diffStr?.split("\n…")[0] ?? "-"));
      assert.deepEqual(projectedSmall, small);
    }),
  );

  it.effect("native child creation follows its parent's current project and pinned workspace", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const ids = yield* IdAllocator.IdAllocatorV2;
      const sink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const rootEvent = yield* threadCreatedEvent(now);
      if (rootEvent.type !== "thread.created") throw new Error("Expected thread fixture");
      const parent = { ...rootEvent.payload, workspaceRoot: "/original-checkout" };
      yield* sink.write({ events: [{ ...rootEvent, payload: parent }] });
      const childId = ids.derive.threadFromProviderThread({
        driver: CODEX_DRIVER,
        nativeThreadId: "after-project-move",
      });
      yield* ingestor.ingestNormalized({
        providerSessionId: yield* ids.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId: parent.id,
        }),
        providerInstanceId: modelSelection.instanceId,
        threadId: parent.id,
        event: {
          type: "app_thread.created",
          driver: CODEX_DRIVER,
          appThread: {
            ...rootEvent.payload,
            id: childId,
            projectId: ProjectId.make("stale-before-move"),
            lineage: {
              parentThreadId: parent.id,
              rootThreadId: parent.id,
              relationshipToParent: "subagent",
            },
          },
        },
      });
      const child = yield* projections.getThread(childId);
      assert.equal(child.projectId, parent.projectId);
      assert.equal(child.workspaceRoot, parent.workspaceRoot);
      assert.equal(child.worktreePath, rootEvent.payload.worktreePath);
    }),
  );

  it.effect("routes provider-owned child artifacts to their child app thread", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const rootEvent = yield* threadCreatedEvent(now);
      if (rootEvent.type !== "thread.created") {
        throw new Error("Expected a thread.created fixture event");
      }
      const childThreadId = idAllocator.derive.threadFromProviderThread({
        driver: CODEX_DRIVER,
        nativeThreadId: "native-subagent-thread",
      });
      const childRootNodeId = NodeId.make("node:subagent-root");
      const childThread: OrchestrationV2AppThread = {
        ...rootEvent.payload,
        id: childThreadId,
        title: "inspect package",
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: rootEvent.threadId,
          relationshipToParent: "subagent",
          rootThreadId: rootEvent.threadId,
        },
        forkedFrom: {
          type: "node",
          nodeId: NodeId.make("node:parent-subagent"),
        },
      };
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: rootEvent.threadId,
      });

      const failedSpans: Array<string> = [];
      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          const end = span.end.bind(span);
          span.end = (time, exit) => {
            end(time, exit);
            if (Exit.isFailure(exit)) failedSpans.push(span.name);
          };
          return span;
        },
      });
      const threadEvents = yield* ingestor
        .normalize({
          providerSessionId,
          providerInstanceId: modelSelection.instanceId,
          threadId: rootEvent.threadId,
          event: {
            type: "app_thread.created",
            driver: CODEX_DRIVER,
            appThread: childThread,
          },
        })
        .pipe(Effect.withTracer(tracer));
      // A new child's existence check expects a miss; a failed span there reads as an error in Tempo.
      assert.deepEqual(failedSpans, []);
      const messageEvents = yield* ingestor.normalize({
        providerSessionId,
        providerInstanceId: modelSelection.instanceId,
        threadId: rootEvent.threadId,
        event: {
          type: "message.updated",
          driver: CODEX_DRIVER,
          message: {
            createdBy: "agent",
            creationSource: "provider",
            id: MessageId.make("message:subagent-response"),
            threadId: childThreadId,
            runId: null,
            nodeId: childRootNodeId,
            role: "assistant",
            text: "Subagent result",
            attachments: [],
            streaming: false,
            createdAt: now,
            updatedAt: now,
          },
        },
      });

      assert.equal(threadEvents[0]?.type, "thread.created");
      assert.equal(threadEvents[0]?.threadId, childThreadId);
      assert.equal(messageEvents[0]?.type, "message.updated");
      assert.equal(messageEvents[0]?.threadId, childThreadId);
    }),
  );

  it.effect.each([
    { parentMoved: false, failure: null, temporaryBranch: "t3/abcd1234" },
    { parentMoved: true, failure: null, temporaryBranch: "t3/abcd1234" },
    { parentMoved: false, failure: "write", temporaryBranch: "t3/abcd1234" },
    { parentMoved: false, failure: "git", temporaryBranch: "t3/abcd1234" },
    { parentMoved: false, failure: null, temporaryBranch: "my-prefix/abcd1234" },
  ])(
    "rechecks a pending native child's branch after the rename scan: %j",
    ({ parentMoved, failure, temporaryBranch }) =>
      Effect.gen(function* () {
        const { worktreePath, command } = yield* makeSharedWorktree;
        if (temporaryBranch !== "t3/abcd1234")
          yield* command(worktreePath, ["branch", "-m", temporaryBranch]);
        const git = yield* GitVcsDriver.GitVcsDriver;
        const now = yield* DateTime.now;
        const eventSink = yield* EventSink.EventSinkV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const ids = yield* IdAllocator.IdAllocatorV2;
        const rootEvent = yield* threadCreatedEvent(now);
        if (rootEvent.type !== "thread.created") throw new Error("Expected thread fixture");
        const parent = {
          ...rootEvent.payload,
          branch: temporaryBranch,
          worktreePath,
        };
        yield* eventSink.write({ events: [{ ...rootEvent, payload: parent }] });
        const childId = ids.derive.threadFromProviderThread({
          driver: CODEX_DRIVER,
          nativeThreadId: `child-created-during-rename:${parentMoved}:${failure}:${temporaryBranch}`,
        });
        const beforeCommit = yield* Deferred.make<
          void,
          ProviderEventIngestor.ProviderEventIngestorV2Error
        >();
        const allowCommit = yield* Deferred.make<void>();
        let correctionWrites = 0;
        const gatedSink = EventSink.EventSinkV2.of({
          ...eventSink,
          write: (input) => {
            if (
              input.events.some(
                (event) => event.type === "thread.metadata-updated" && event.threadId === childId,
              )
            ) {
              correctionWrites++;
              if (failure === "write" && correctionWrites === 1)
                return Effect.fail(new EventSink.EventSinkWriteError({ eventCount: 1 }));
            }
            return input.events.some(
              (event) => event.type === "thread.created" && event.threadId === childId,
            )
              ? Deferred.succeed(beforeCommit, undefined).pipe(
                  Effect.andThen(Deferred.await(allowCommit)),
                  Effect.andThen(eventSink.write(input)),
                )
              : eventSink.write(input);
          },
        });
        const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2.pipe(
          Effect.provide(Layer.fresh(ProviderEventIngestor.layer)),
          Effect.provideService(EventSink.EventSinkV2, gatedSink),
          Effect.provideService(GitVcsDriver.GitVcsDriver, {
            ...git,
            resolveBranchName: (cwd, refName) =>
              failure === "git"
                ? Effect.fail(
                    new GitCommandError({
                      operation: "ingestor-test",
                      cwd,
                      command: "rev-parse",
                      detail: "Read failed",
                    }),
                  )
                : git.resolveBranchName(cwd, refName),
          }),
        );
        const providerSessionId = yield* ids.allocate.providerSession({
          providerInstanceId: modelSelection.instanceId,
          threadId: parent.id,
        });
        const creationInput = {
          providerSessionId,
          providerInstanceId: modelSelection.instanceId,
          threadId: parent.id,
          event: {
            type: "app_thread.created",
            driver: CODEX_DRIVER,
            appThread: {
              ...parent,
              id: childId,
              lineage: {
                parentThreadId: parent.id,
                rootThreadId: parent.id,
                relationshipToParent: "subagent",
              },
            },
          },
        } satisfies ProviderEventIngestor.ProviderEventIngestInput;
        const creation = yield* ingestor.ingestNormalized(creationInput).pipe(
          Effect.tapCause((cause) => Deferred.failCause(beforeCommit, cause)),
          Effect.forkScoped,
        );
        yield* Deferred.await(beforeCommit);
        yield* command(worktreePath, ["branch", "-m", "generated-branch"]);
        yield* eventSink.write({
          events: [
            {
              ...rootEvent,
              id: yield* ids.allocate.event({ threadId: parent.id }),
              type: "thread.metadata-updated",
              payload: {
                ...parent,
                branch: parentMoved ? "user/checkout" : "generated-branch",
                worktreePath: parentMoved ? `${worktreePath}-moved` : worktreePath,
              },
            },
          ],
        });
        const snapshot = yield* projections.getShellSnapshot();
        assert.isFalse(
          [...snapshot.threads, ...snapshot.archivedThreads].some(
            (thread) =>
              thread.worktreePath === parent.worktreePath && thread.branch === parent.branch,
          ),
        );
        yield* Deferred.succeed(allowCommit, undefined);
        const stored = yield* Fiber.join(creation);
        assert.equal(stored[0]?.event.type, "thread.created");
        const child = yield* projections.getThread(childId);
        assert.equal(child.branch, failure === null ? "generated-branch" : parent.branch);
        assert.equal(child.worktreePath, parent.worktreePath);
        assert.equal(correctionWrites, failure === "git" ? 0 : 1);
        assert.deepEqual(yield* ingestor.ingestNormalized(creationInput), []);
      }),
  );

  // regression: #20079 the renamed-branch correction must not rewrite a child that needs none
  it.effect.each(["explicit", "detached"])(
    "preserves a native child's branch when the checkout needs no correction: %s",
    (scenario) =>
      Effect.gen(function* () {
        const { worktreePath, command } = yield* makeSharedWorktree;
        const git = yield* GitVcsDriver.GitVcsDriver;
        const branch = scenario === "explicit" ? "child-feature" : "t3/abcd1234";
        if (scenario === "explicit") yield* command(worktreePath, ["branch", "-m", branch]);
        if (scenario === "detached") yield* command(worktreePath, ["checkout", "--detach"]);
        const now = yield* DateTime.now;
        const sink = yield* EventSink.EventSinkV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const ids = yield* IdAllocator.IdAllocatorV2;
        const root = yield* threadCreatedEvent(now);
        if (root.type !== "thread.created") throw new Error("Expected thread fixture");
        yield* sink.write({
          events: [
            { ...root, payload: { ...root.payload, branch: "parent-feature", worktreePath } },
          ],
        });
        const childId = ids.derive.threadFromProviderThread({
          driver: CODEX_DRIVER,
          nativeThreadId: `no-correction:${scenario}`,
        });
        let gitReads = 0;
        const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2.pipe(
          Effect.provide(Layer.fresh(ProviderEventIngestor.layer)),
          Effect.provideService(GitVcsDriver.GitVcsDriver, {
            ...git,
            resolveBranchName: (cwd, refName) => {
              gitReads++;
              return git.resolveBranchName(cwd, refName);
            },
          }),
        );
        const stored = yield* ingestor.ingestNormalized({
          providerSessionId: yield* ids.allocate.providerSession({
            providerInstanceId: modelSelection.instanceId,
            threadId: root.threadId,
          }),
          providerInstanceId: modelSelection.instanceId,
          threadId: root.threadId,
          event: {
            type: "app_thread.created",
            driver: CODEX_DRIVER,
            appThread: {
              ...root.payload,
              id: childId,
              branch,
              worktreePath,
              lineage: {
                parentThreadId: root.threadId,
                rootThreadId: root.threadId,
                relationshipToParent: "subagent",
              },
            },
          },
        });
        assert.equal((yield* projections.getThread(childId)).branch, branch);
        assert.equal(stored.length, 1);
        assert.equal(gitReads, 1);
      }),
  );

  it.effect("inherits device pins only for new native subagents when enabled", () =>
    Effect.gen(function* () {
      const parentCreatedAt = yield* DateTime.now;
      const now = DateTime.add(parentCreatedAt, { seconds: 1 });
      const sink = yield* EventSink.EventSinkV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const settings = yield* ServerSettings.ServerSettingsService;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const ids = yield* IdAllocator.IdAllocatorV2;
      const root = yield* threadCreatedEvent(parentCreatedAt);
      if (root.type !== "thread.created") throw new Error("Expected thread fixture");
      const phone = { pinnedAt: DateTime.formatIso(parentCreatedAt), orderKey: "a0" };
      yield* sink.write({
        events: [
          {
            ...root,
            payload: {
              ...root.payload,
              pinnedAt: parentCreatedAt,
              legacyPin: null,
              devicePins: { phone },
            },
          },
        ],
      });
      const providerSessionId = yield* ids.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: root.threadId,
      });
      const ingest = (suffix: string, title = suffix) => {
        const id = ThreadId.make(`thread:pin-inheritance:${suffix}`);
        return ingestor
          .ingestNormalized({
            providerSessionId,
            providerInstanceId: modelSelection.instanceId,
            threadId: root.threadId,
            event: {
              type: "app_thread.created",
              driver: CODEX_DRIVER,
              appThread: {
                ...root.payload,
                id,
                title,
                createdAt: now,
                updatedAt: now,
                pinnedAt: null,
                legacyPin: null,
                devicePins: {},
                lineage: {
                  parentThreadId: root.threadId,
                  rootThreadId: root.threadId,
                  relationshipToParent: "subagent",
                },
              },
            },
          })
          .pipe(Effect.andThen(projections.getThread(id)));
      };
      const initial = yield* ingest("off");
      assert.isNull(initial.pinnedAt);
      assert.deepEqual(initial.devicePins, {});

      yield* Effect.acquireRelease(
        settings.updateSettings({ subagentsInheritParentPin: true }),
        () => settings.updateSettings({ subagentsInheritParentPin: false }).pipe(Effect.orDie),
      );
      const inherited = yield* ingest("on");
      assert.deepEqual(inherited.pinnedAt, now);
      assert.isNull(inherited.legacyPin);
      assert.deepEqual(inherited.devicePins, {
        phone: { pinnedAt: DateTime.formatIso(now), orderKey: null },
      });
      assert.isNull((yield* ingest("off", "Updated title")).pinnedAt);
    }),
  );

  it.effect("updates provider child metadata without recreating its saved thread", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const rootEvent = yield* threadCreatedEvent(now);
      if (rootEvent.type !== "thread.created") throw new Error("Expected thread fixture");
      const childThreadId = idAllocator.derive.threadFromProviderThread({
        driver: CODEX_DRIVER,
        nativeThreadId: "workflow-member-metadata",
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: rootEvent.threadId,
      });
      const offered = {
        ...rootEvent.payload,
        id: childThreadId,
        title: "Inspect checkout",
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: rootEvent.threadId,
          relationshipToParent: "subagent" as const,
          rootThreadId: rootEvent.threadId,
        },
      };
      const ingest = (appThread: OrchestrationV2AppThread) =>
        ingestor.ingestNormalized({
          providerSessionId,
          providerInstanceId: modelSelection.instanceId,
          threadId: rootEvent.threadId,
          event: { type: "app_thread.created", driver: CODEX_DRIVER, appThread },
        });
      yield* eventSink.write({ events: [rootEvent] });
      const created = yield* Effect.all([ingest(offered), ingest(offered)], {
        concurrency: "unbounded",
      });
      assert.deepEqual(
        created.flat().map((stored) => stored.event.type),
        ["thread.created"],
      );
      const saved = {
        ...offered,
        archivedAt: now,
        deletedAt: now,
        activeProviderThreadId: rootEvent.payload.activeProviderThreadId,
        branch: "user/checkout",
      };
      yield* eventSink.write({
        events: [
          {
            ...rootEvent,
            id: yield* idAllocator.allocate.event({ threadId: childThreadId }),
            threadId: childThreadId,
            type: "thread.deleted",
            payload: saved,
          },
        ],
      });
      for (const metadata of [
        { title: "Review checkout", modelSelection },
        { title: "Review checkout", modelSelection: { ...modelSelection, model: "gpt-6.1-sol" } },
      ]) {
        const updated = yield* ingest({ ...offered, ...metadata });
        assert.deepEqual(
          updated.map((stored) => stored.event.type),
          ["thread.metadata-updated"],
        );
        const thread = yield* projectionStore.getThread(childThreadId);
        assert.deepEqual(thread, { ...saved, ...metadata, updatedAt: thread.updatedAt });
      }
      assert.deepEqual(
        yield* ingest({
          ...offered,
          title: "Review checkout",
          modelSelection: { ...modelSelection, model: "gpt-6.1-sol" },
        }),
        [],
      );
    }),
  );

  it.effect("applies an agent's mode change without undoing newer thread settings", () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const eventSink = yield* EventSink.EventSinkV2;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const rootEvent = yield* threadCreatedEvent(now);
      if (rootEvent.type !== "thread.created") throw new Error("Expected thread fixture");
      // Saved mid-turn: a newer model and effort the reporting turn never saw.
      const saved = {
        ...modelSelection,
        model: "gpt-6.1-sol",
        options: [
          { id: "effort", value: "high" },
          { id: "mode", value: "plan" },
        ],
      };
      yield* eventSink.write({
        events: [{ ...rootEvent, payload: { ...rootEvent.payload, modelSelection: saved } }],
      });
      const providerSessionId = yield* idAllocator.allocate.providerSession({
        providerInstanceId: modelSelection.instanceId,
        threadId: rootEvent.threadId,
      });
      const ingest = (instanceId: ProviderInstanceId, from: string) =>
        ingestor.ingestNormalized({
          providerSessionId,
          providerInstanceId: modelSelection.instanceId,
          threadId: rootEvent.threadId,
          event: {
            type: "thread_model_selection.updated",
            driver: CODEX_DRIVER,
            threadId: rootEvent.threadId,
            instanceId,
            changes: [{ id: "mode", from, to: "default" }],
          },
        });
      assert.deepEqual(
        (yield* ingest(modelSelection.instanceId, "plan")).map((stored) => stored.event.type),
        ["thread.model-selection-updated"],
      );
      assert.deepEqual((yield* projectionStore.getThread(rootEvent.threadId)).modelSelection, {
        ...saved,
        options: [
          { id: "effort", value: "high" },
          { id: "mode", value: "default" },
        ],
      });
      assert.deepEqual(yield* ingest(modelSelection.instanceId, "plan"), []);
      assert.deepEqual(yield* ingest(ProviderInstanceId.make("other-instance"), "default"), []);
    }),
  );

  it.effect(
    "recovers a missing Claude child once and preserves saved metadata on later recovery",
    () =>
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const eventSink = yield* EventSink.EventSinkV2;
        const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
        const ingestor = yield* ProviderEventIngestor.ProviderEventIngestorV2;
        const idAllocator = yield* IdAllocator.IdAllocatorV2;
        const rootEvent = yield* threadCreatedEvent(now);
        if (rootEvent.type !== "thread.created") throw new Error("Expected thread fixture");
        const driver = ProviderDriverKind.make("claude");
        const providerInstanceId = ProviderInstanceId.make("claude");
        const childThreadId = idAllocator.derive.threadFromProviderThread({
          driver,
          nativeThreadId: "recovered-claude-child",
        });
        const providerSessionId = yield* idAllocator.allocate.providerSession({
          providerInstanceId,
          threadId: rootEvent.threadId,
        });
        const recovered: OrchestrationV2AppThread = {
          ...rootEvent.payload,
          id: childThreadId,
          title: "Recovered subagent",
          providerInstanceId,
          modelSelection: { instanceId: providerInstanceId, model: "claude-sonnet-4-6" },
          activeProviderThreadId: null,
          createdBy: "agent",
          creationSource: "provider",
          id: MessageId.make("message:ingest-tool"),
          threadId,
          runId: null,
          nodeId: node.id,
          role: "assistant",
          text: "  partial  ",
          attachments: [],
          streaming: true,
          createdAt: startedAt,
          updatedAt: startedAt,
        };
        // Its notification source encodes to a legacy shape, so it cannot be stringified as decoded.
        const notice: OrchestrationV2ConversationMessage = {
          ...message,
          id: MessageId.make("message:ingest-notice"),
          notification: { source: { kind: "subagent" }, outcome: "completed", summary: "Done" },
        };
        const extraNode = { ...node, extra: "dropped" };
        const ingest = (event: ProviderEventIngestor.ProviderEventIngestInput["event"]) =>
          ingestor.ingestNormalized({
            providerSessionId: ProviderSessionId.make("provider-session:ingest-tool"),
            providerInstanceId: instanceId,
            threadId,
            event,
          });
        const stored = [
          ...(yield* ingest({ type: "node.updated", driver, node: extraNode })),
          ...(yield* ingest({ type: "turn_item.updated", driver, turnItem: item })),
          ...(yield* ingest({ type: "message.updated", driver, message })),
          ...(yield* ingest({ type: "message.updated", driver, message: notice })),
        ];
        assert.deepEqual(yield* ingest({ type: "node.updated", driver, node: extraNode }), []);
        assert.equal(stored.length, 4);
        const encode = Schema.encodeEffect(OrchestrationV2DomainEventJson);
        for (const { event, sequence } of stored) {
          const [row] = yield* sql<{
            readonly event_type: string;
            readonly occurred_at: string;
            readonly payload_json: string;
          }>`SELECT event_type, occurred_at, payload_json FROM orchestration_events WHERE sequence = ${sequence}`;
          const encoded = yield* encode(event);
          assert.deepEqual(row, {
            event_type: encoded.type,
            occurred_at: encoded.occurredAt,
            payload_json: JSON.stringify(encoded.payload),
          });
        }
        const replayed = yield* eventStore
          .read({ threadId, afterSequence: stored[0]!.sequence - 1 })
          .pipe(Stream.runCollect);
        assert.deepEqual(replayed, stored);
      }).pipe(Effect.provide(layer)),
  );
});
