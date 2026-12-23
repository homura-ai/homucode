import { FetchHttpClient } from "effect/http";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import {
  AUTOREVIEW_BATCH_MESSAGE_PREFIX,
  AUTOREVIEW_FINDINGS_MESSAGE_PREFIX,
  findingsSection,
  renderFindingsMessage,
} from "./autoreviewBatch.ts";
import * as AutoreviewService from "./AutoreviewService.ts";
import { AutoreviewerStopError, stopAutoreviewerWork } from "./stopAutoreviewerWork.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as RuntimeLayer from "./runtimeLayer.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ProviderTurnStartServiceTestkit from "./ProviderTurnStartService.testkit.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";

const layerPlatformTest = Layer.merge(
  Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer),
  Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
    resolveLink: () => Effect.die("unused title link"),
  }),
);

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-orchestration-v2-autoreview-",
});

const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.4",
} satisfies ModelSelection;

const layerVcsDriverRegistryTest = VcsDriverRegistry.layer.pipe(
  Layer.provide(VcsProcess.layer),
  Layer.provide(layerServerConfig),
  Layer.provide(layerPlatformTest),
);

const layerCheckpointStoreTest = CheckpointStore.layer.pipe(
  Layer.provide(layerVcsDriverRegistryTest),
);

const driver = ProviderDriverKind.make("codex");
const orchestrationAdapter = {
  instanceId: modelSelection.instanceId,
  driver,
  getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" }),
  openSession: () => Effect.die("sessions are not used by autoreview tests"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const providerInstance = {
  instanceId: modelSelection.instanceId,
  driverKind: driver,
  continuationIdentity: {
    driverKind: driver,
    continuationKey: "codex:test",
  },
  displayName: "Codex test",
  enabled: true,
  snapshot: { getSnapshot: Effect.succeed({}) } as unknown as ProviderInstance["snapshot"],
  orchestrationAdapter,
  textGeneration: {} as ProviderInstance["textGeneration"],
} satisfies ProviderInstance;

const layerTestProviderInstanceRegistry = Layer.succeed(
  ProviderInstanceRegistry.ProviderInstanceRegistry,
  {
    getInstance: (instanceId) =>
      Effect.succeed(instanceId === providerInstance.instanceId ? providerInstance : undefined),
    listInstances: Effect.succeed([providerInstance]),
    listUnavailable: Effect.succeed([]),
    streamChanges: Stream.empty,
    subscribeChanges: Effect.never,
  },
);

const layerTest = Layer.mergeAll(
  RuntimeLayer.layer,
  RuntimeLayer.layerEventSink,
  ThreadCommandExecutor.layer,
).pipe(
  Layer.provideMerge(RuntimeLayer.layerProjectService),
  Layer.provide(
    Layer.mock(WorkspacePaths.WorkspacePaths)({
      normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot),
    }),
  ),
  Layer.provide(ProviderTurnStartServiceTestkit.layer),
  Layer.provide(
    Layer.succeed(ProjectEnrichmentService.ProjectEnrichmentService, {
      peek: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      request: () => Effect.void,
      readRepositoryIdentity: () => Effect.succeed(null),
      refreshRepositoryIdentity: () => Effect.void,
      getAvailable: () =>
        Effect.succeed({
          repositoryIdentity: null,
          faviconPath: null,
          repositoryIdentityResolved: false,
        }),
      invalidate: () => Effect.void,
      subscribeChanges: Effect.never,
    }),
  ),
  Layer.provide(McpSessionRegistryTestkit.layer),
  Layer.provide(McpProviderSessions.layer),
  Layer.provide(SqlitePersistence.layerMemory),
  Layer.provide(layerCheckpointStoreTest),
  Layer.provide(layerServerConfig),
  Layer.provide(ServerSettings.layerTest()),
  Layer.provide(layerTestProviderInstanceRegistry),
  Layer.provide(ModelManifest.layerTest),
  Layer.provide(layerPlatformTest),
);

const itemBase = (input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly id: string;
  readonly ordinal: number;
  readonly now: DateTime.Utc;
}) => ({
  id: TurnItemId.make(`turn-item:${input.id}`),
  threadId: input.threadId,
  runId: input.runId,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: input.ordinal,
  status: "completed" as const,
  title: null,
  startedAt: input.now,
  completedAt: input.now,
  updatedAt: input.now,
});

const assistantItem = (
  input: Parameters<typeof itemBase>[0] & { readonly text: string },
): OrchestrationV2TurnItem => ({
  ...itemBase(input),
  type: "assistant_message",
  messageId: MessageId.make(`message:${input.id}`),
  text: input.text,
  streaming: false,
});

let eventCounter = 0;
const itemEvent = (item: OrchestrationV2TurnItem): OrchestrationV2DomainEvent => ({
  id: EventId.make(`event:item:${item.id}:${++eventCounter}`),
  type: "turn-item.updated",
  threadId: item.threadId,
  ...(item.runId === null ? {} : { runId: item.runId }),
  providerInstanceId: modelSelection.instanceId,
  occurredAt: item.updatedAt,
  payload: item,
});

/** A thread whose first run is still working, with a request, a reply and an edit. */
const seedReviewedThread = (name: string) =>
  Effect.gen(function* () {
    const projects = yield* ProjectService.ProjectService;
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const projectId = ProjectId.make(`project:${name}`);
    const threadId = ThreadId.make(`thread:${name}`);
    const runId = RunId.make(`run:${name}`);
    const rootNodeId = NodeId.make(`node:${name}`);
    const providerThreadId = ProviderThreadId.make(`provider-thread:${name}`);
    yield* projects.create({
      commandId: CommandId.make(`command:seed-project:${name}`),
      projectId,
      title: "Autoreview",
      workspaceRoot: `/workspace/${name}`,
    });
    yield* orchestrator.dispatch({
      type: "thread.create",
      createdBy: "user",
      creationSource: "web",
      commandId: CommandId.make(`command:seed-create:${name}`),
      threadId,
      projectId,
      title: "Reviewed work",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: null,
    });
    const run: OrchestrationV2Run = {
      id: runId,
      threadId,
      ordinal: 1,
      providerInstanceId: modelSelection.instanceId,
      modelSelection,
      providerThreadId,
      userMessageId: MessageId.make(`message:${name}:request`),
      rootNodeId,
      activeAttemptId: null,
      status: "running",
      requestedAt: now,
      startedAt: now,
      completedAt: null,
      checkpointId: null,
      contextHandoffId: null,
    };
    const base = { threadId, runId, now };
    const items: ReadonlyArray<OrchestrationV2TurnItem> = [
      {
        ...itemBase({ ...base, id: `${name}:request`, ordinal: 1 }),
        type: "user_message",
        messageId: run.userMessageId,
        createdBy: "user",
        creationSource: "web",
        inputIntent: "turn_start",
        text: "Make parse() reject empty input.",
        attachments: [],
      },
      assistantItem({ ...base, id: `${name}:reply`, ordinal: 2, text: "Editing parse.ts now." }),
      {
        ...itemBase({ ...base, id: `${name}:edit`, ordinal: 3 }),
        type: "file_change",
        fileName: "src/parse.ts",
        diffStr: "@@ -1 +1 @@\n-  return value;\n+  if (!value) throw new Error('empty');",
      },
    ];
    yield* eventSink.write({
      commandId: CommandId.make(`command:seed-projection:${name}`),
      events: [
        {
          id: EventId.make(`event:seed-provider-thread:${name}`),
          type: "provider-thread.updated",
          threadId,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver,
            providerInstanceId: modelSelection.instanceId,
            providerSessionId: null,
            appThreadId: threadId,
            ownerNodeId: rootNodeId,
            nativeThreadRef: { driver, nativeId: `native:${name}`, strength: "strong" },
            nativeConversationHeadRef: null,
            status: "active",
            firstRunOrdinal: 1,
            lastRunOrdinal: 1,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        {
          id: EventId.make(`event:seed-run:${name}`),
          type: "run.updated",
          threadId,
          runId,
          nodeId: rootNodeId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: run,
        },
        {
          id: EventId.make(`event:seed-node:${name}`),
          type: "node.updated",
          threadId,
          runId,
          nodeId: rootNodeId,
          occurredAt: now,
          payload: {
            id: rootNodeId,
            threadId,
            runId,
            parentNodeId: null,
            rootNodeId,
            kind: "root_turn",
            status: "running",
            countsForRun: true,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            runtimeRequestId: null,
            checkpointScopeId: null,
            startedAt: now,
            completedAt: null,
          },
        },
        ...items.map(itemEvent),
      ],
    });
    return { threadId, runId, now };
  });

const reviewerModel = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-6.1-sol",
  options: [{ id: "reasoningEffort", value: "xhigh" }],
} satisfies ModelSelection;

const attachReviewer = (
  service: AutoreviewService.AutoreviewService["Service"],
  threadId: ThreadId,
  name: string,
  brief?: string,
  minBatchChars?: number,
  wakeOnUserMessage?: boolean,
) =>
  service.attach({
    ...(minBatchChars === undefined ? {} : { minBatchChars }),
    ...(wakeOnUserMessage === undefined ? {} : { wakeOnUserMessage }),
    commandId: CommandId.make(`command:autoreview-attach:${name}`),
    threadId,
    modelSelection: reviewerModel,
    runtimeMode: "full-access",
    interactionMode: "default",
    ...(brief === undefined ? {} : { brief }),
    createdBy: "agent",
    creationSource: "mcp",
  });

/** Ends the reviewer's newest run with `review` as its final reply and returns that event. */
const finishReview = (reviewerThreadId: ThreadId, review: string, name: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const run = (yield* orchestrator.getThreadProjection(reviewerThreadId)).runs.toSorted(
      (left, right) => right.ordinal - left.ordinal,
    )[0]!;
    const reply = assistantItem({
      threadId: reviewerThreadId,
      runId: run.id,
      id: `${name}:review`,
      ordinal: 100 + run.ordinal,
      now,
      text: review,
    });
    const ended: OrchestrationV2DomainEvent = {
      id: EventId.make(`event:${name}:review-ended`),
      type: "run.updated",
      threadId: reviewerThreadId,
      runId: run.id,
      providerInstanceId: reviewerModel.instanceId,
      occurredAt: now,
      payload: { ...run, status: "completed", startedAt: now, completedAt: now },
    };
    yield* eventSink.write({ events: [itemEvent(reply), ended] });
    return { run, ended };
  });

const messagesTo = (threadId: ThreadId, prefix: string) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(threadId);
    return projection.messages.filter((message) => message.id.startsWith(prefix));
  });

// A paced batch goes out from its own timer fiber, so a test awaits its persisted message.
const awaitNextBatch = (reviewerThreadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    return yield* orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) =>
          event.type === "message.updated" &&
          event.threadId === reviewerThreadId &&
          event.payload.id.startsWith(AUTOREVIEW_BATCH_MESSAGE_PREFIX),
      ),
      Stream.runHead,
      Effect.forkChild({ startImmediately: true }),
    );
  });

type DispatchCommand = Parameters<Orchestrator.OrchestratorV2["Service"]["dispatch"]>[0];

/** The orchestrator, except that steering always succeeds and is only recorded. */
const steeringPort = (
  orchestrator: Orchestrator.OrchestratorV2["Service"],
  steered: Array<DispatchCommand>,
): AutoreviewService.AutoreviewPort => ({
  dispatch: (command) =>
    command.type === "message.dispatch" && command.dispatchMode.type === "steer_active"
      ? Effect.sync(() => {
          steered.push(command);
          return { sequence: 0, storedEvents: [] };
        })
      : orchestrator.dispatch(command),
  getThreadRecords: orchestrator.getThreadRecords,
  listActiveSubagentThreadIds: orchestrator.listActiveSubagentThreadIds,
});

const queuedFindings = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projection = yield* orchestrator.getThreadProjection(threadId);
    return projection.runs
      .filter((run) => run.userMessageId.startsWith(AUTOREVIEW_FINDINGS_MESSAGE_PREFIX))
      .map((run) => ({
        status: run.status,
        text: projection.messages.find((message) => message.id === run.userMessageId)?.text ?? "",
      }));
  });

it.layer(layerTest)("autoreview", (it) => {
  it.effect(
    "human stop cancels only the selected reviewer queue, detaches and prevents later batches",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const service = AutoreviewService.make({
          ...orchestrator,
          stopReviewerWork: (input) => stopAutoreviewerWork(orchestrator, input),
        });
        const { threadId, runId, now } = yield* seedReviewedThread("human-stop");
        const first = yield* attachReviewer(service, threadId, "human-stop:first");
        const second = yield* attachReviewer(service, threadId, "human-stop:second");
        const parentBefore = yield* orchestrator.getThreadProjection(threadId);
        const siblingBefore = yield* orchestrator.getThreadProjection(second.reviewerThreadId);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("command:human-stop:queued"),
          threadId: first.reviewerThreadId,
          messageId: MessageId.make(`${AUTOREVIEW_BATCH_MESSAGE_PREFIX}human-stop`),
          text: "Next review batch",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "server",
        });
        const childBefore = yield* orchestrator.getThreadProjection(first.reviewerThreadId);
        assert.isTrue(childBefore.runs.some((run) => run.status === "queued"));
        yield* service.stop({
          commandId: CommandId.make("command:human-stop"),
          threadId,
          reviewerThreadId: first.reviewerThreadId,
        });
        const childAfter = yield* orchestrator.getThreadProjection(first.reviewerThreadId);
        assert.isFalse(childAfter.runs.some((run) => run.status === "queued"));
        assert.deepEqual(childAfter.messages, childBefore.messages);
        assert.deepEqual(
          yield* orchestrator.getThreadProjection(second.reviewerThreadId),
          siblingBefore,
        );
        const parentAfter = yield* orchestrator.getThreadProjection(threadId);
        assert.deepEqual(
          parentAfter.runs.map((run) => [run.id, run.status]),
          parentBefore.runs.map((run) => [run.id, run.status]),
        );
        assert.deepEqual(parentAfter.messages, parentBefore.messages);
        assert.deepEqual(
          parentAfter.thread.autoreviewers?.map((entry) => entry.threadId),
          [second.reviewerThreadId],
        );
        const item = assistantItem({
          threadId,
          runId,
          now,
          id: "human-stop:later",
          ordinal: 50,
          text: "More work.",
        });
        const eventSink = yield* EventSink.EventSinkV2;
        yield* eventSink.write({ events: [itemEvent(item)] });
        yield* service.handle(itemEvent(item));
        yield* service.catchUp;
        assert.deepEqual(
          (yield* orchestrator.getThreadProjection(first.reviewerThreadId)).runs,
          childAfter.runs,
        );
      }),
  );

  it.effect(
    "human stop records an interrupt for a live reviewer and cancels its delegated queue",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const service = AutoreviewService.make({
          ...orchestrator,
          stopReviewerWork: (input) => stopAutoreviewerWork(orchestrator, input),
        });
        const { threadId, now } = yield* seedReviewedThread("human-stop-live");
        const attached = yield* attachReviewer(service, threadId, "human-stop-live");
        const reviewer = yield* orchestrator.getThreadProjection(attached.reviewerThreadId);
        const firstRun = reviewer.runs[0]!;
        const child = yield* seedReviewedThread("human-stop-delegate");
        const parentTask = (yield* orchestrator.getThreadProjection(threadId)).subagents.find(
          (task) => task.id === attached.taskId,
        )!;
        const taskId = NodeId.make("node:human-stop:delegate");
        // A running reviewer with an app-owned task under it; use production records and commands.
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:human-stop:live"),
              type: "run.updated",
              threadId: reviewer.thread.id,
              runId: firstRun.id,
              occurredAt: now,
              payload: { ...firstRun, status: "running", startedAt: now },
            },
            {
              id: EventId.make("event:human-stop:delegate"),
              type: "subagent.updated",
              threadId: reviewer.thread.id,
              runId: firstRun.id,
              occurredAt: now,
              payload: {
                ...parentTask,
                id: taskId,
                threadId: reviewer.thread.id,
                runId: firstRun.id,
                childThreadId: child.threadId,
                completionDelivery: undefined,
              },
            },
          ],
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("command:human-stop:delegate-queued"),
          threadId: child.threadId,
          messageId: MessageId.make("message:human-stop:delegate-queued"),
          text: "Queued follow-up",
          attachments: [],
          dispatchMode: { type: "queue_after_active" },
          createdBy: "agent",
          creationSource: "mcp",
        });
        const queued = (yield* orchestrator.getThreadProjection(child.threadId)).runs.find(
          (run) => run.status === "queued",
        )!;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("event:human-stop:queue-task"),
              type: "run.updated",
              threadId: child.threadId,
              runId: queued.id,
              occurredAt: now,
              payload: { ...queued, delegatedTaskId: taskId },
            },
          ],
        });
        yield* service.stop({
          commandId: CommandId.make("command:human-stop-live"),
          threadId,
          reviewerThreadId: reviewer.thread.id,
        });
        const stopped = yield* orchestrator.getThreadProjection(reviewer.thread.id);
        assert.isTrue(
          stopped.turnItems.some(
            (item) => item.type === "run_interrupt_request" && item.runId === firstRun.id,
          ),
        );
        const descendant = yield* orchestrator.getThreadProjection(child.threadId);
        assert.notEqual(descendant.runs.find((run) => run.id === queued.id)?.status, "queued");
        assert.isTrue(descendant.turnItems.some((item) => item.type === "run_interrupt_request"));
        assert.isTrue(
          (yield* orchestrator.getThreadProjection(threadId)).thread.autoreviewers?.length === 0,
        );
      }),
  );

  it.effect(
    "failed human cancellation keeps the attachment for retry and rejects a different reviewer",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        let attempts = 0;
        const service = AutoreviewService.make({
          ...orchestrator,
          stopReviewerWork: () =>
            Effect.sync(() => {
              attempts += 1;
            }).pipe(
              Effect.andThen(
                Effect.fail(new AutoreviewerStopError({ message: "provider stop refused" })),
              ),
            ),
        });
        const { threadId } = yield* seedReviewedThread("human-stop-failed");
        const reviewer = yield* attachReviewer(service, threadId, "human-stop-failed");
        const input = {
          commandId: CommandId.make("command:human-stop-failed"),
          threadId,
          reviewerThreadId: reviewer.reviewerThreadId,
        };
        const refused = yield* service
          .stop({ ...input, reviewerThreadId: ThreadId.make("unattached") })
          .pipe(Effect.flip);
        assert.equal(refused.reason, "not_found");
        assert.equal(attempts, 0);
        const failed = yield* service.stop(input).pipe(Effect.flip);
        assert.equal(failed.reason, "failed");
        assert.equal(attempts, 1);
        assert.deepEqual(
          (yield* orchestrator.getThreadProjection(threadId)).thread.autoreviewers?.map(
            (entry) => entry.threadId,
          ),
          [reviewer.reviewerThreadId],
        );
      }),
  );

  it.effect(
    "attaching sends the backlog to a reviewer subagent whose task result is never handed back",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const service = AutoreviewService.make(orchestrator);
        const { threadId } = yield* seedReviewedThread("attach");

        const { reviewerThreadId, taskId } = yield* attachReviewer(
          service,
          threadId,
          "attach",
          "Focus on error handling.",
        );

        const reviewed = yield* orchestrator.getThreadProjection(threadId);
        const editOrdinal = reviewed.turnItems.find(
          (item) => item.id === TurnItemId.make("turn-item:attach:edit"),
        )?.ordinal;
        assert.isDefined(editOrdinal);
        assert.deepStrictEqual(
          reviewed.thread.autoreviewers?.map((reviewer) => ({
            threadId: reviewer.threadId,
            taskId: reviewer.taskId,
            brief: reviewer.brief,
            throughOrdinal: reviewer.throughOrdinal,
          })),
          [
            {
              threadId: reviewerThreadId,
              taskId,
              brief: "Focus on error handling.",
              throughOrdinal: editOrdinal!,
            },
          ],
        );
        const task = reviewed.subagents.find((candidate) => candidate.id === taskId);
        assert.equal(task?.completionDelivery?.state, "disposed");

        const reviewer = yield* orchestrator.getThreadProjection(reviewerThreadId);
        assert.equal(reviewer.thread.lineage.parentThreadId, threadId);
        assert.equal(reviewer.thread.lineage.relationshipToParent, "subagent");
        assert.isUndefined(reviewer.thread.autoreviewers);
        assert.equal(reviewer.thread.modelSelection.model, "gpt-6.1-sol");
        const backlog = reviewer.messages.find((message) => message.role === "user")?.text ?? "";
        assert.include(backlog, "You are an autoreviewer");
        assert.include(backlog, "Review brief: Focus on error handling.");
        assert.include(backlog, "Make parse() reject empty input.");
        assert.include(backlog, "throw new Error('empty')");
      }),
  );

  it.effect("off refuses new reviewers and pauses attached ones until it is on again", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      let on = false;
      const service = AutoreviewService.make({ ...orchestrator, enabled: Effect.sync(() => on) });
      const { threadId, runId } = yield* seedReviewedThread("off");

      const refused = yield* attachReviewer(service, threadId, "off").pipe(Effect.flip);
      assert.equal(refused.reason, "off");
      assert.include(refused.message, "Settings → Threads → Autoreviewers");
      assert.isUndefined((yield* orchestrator.getThreadProjection(threadId)).thread.autoreviewers);

      on = true;
      const { reviewerThreadId } = yield* attachReviewer(service, threadId, "off");
      const lgtm = yield* finishReview(reviewerThreadId, "LGTM", "off-lgtm");
      yield* service.handle(lgtm.ended);

      on = false;
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const more = assistantItem({
        threadId,
        runId,
        id: "off:more",
        ordinal: 4,
        now,
        text: "Done.",
      });
      yield* eventSink.write({ events: [itemEvent(more)] });
      yield* service.handle(itemEvent(more));
      assert.lengthOf(yield* messagesTo(reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX), 0);

      on = true;
      yield* service.handle(itemEvent(more));
      const batches = yield* messagesTo(reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX);
      assert.lengthOf(batches, 1);
      assert.include(batches[0]!.text, "Done.");
    }),
  );

  it.effect(
    "findings go to the live turn without being refused; an LGTM review stays with the reviewer",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const service = AutoreviewService.make(orchestrator);
        const { threadId, runId } = yield* seedReviewedThread("findings");
        const { reviewerThreadId } = yield* attachReviewer(service, threadId, "findings");

        const lgtm = yield* finishReview(reviewerThreadId, "LGTM", "findings-lgtm");
        yield* service.handle(lgtm.ended);
        assert.lengthOf(yield* messagesTo(threadId, AUTOREVIEW_FINDINGS_MESSAGE_PREFIX), 0);

        // A real finding from a later review is delivered into the reviewed thread's live run.
        const eventSink = yield* EventSink.EventSinkV2;
        const now = yield* DateTime.now;
        const more = assistantItem({
          threadId,
          runId,
          id: "findings:more",
          ordinal: 4,
          now,
          text: "Added a test.",
        });
        yield* eventSink.write({ events: [itemEvent(more)] });
        yield* service.handle(itemEvent(more));
        const batches = yield* messagesTo(reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX);
        assert.lengthOf(batches, 1);

        const review = yield* finishReview(
          reviewerThreadId,
          "src/parse.ts:1 treats 0 as empty; check `value === ''`.",
          "findings-real",
        );
        yield* service.handle(review.ended);
        const findings = yield* messagesTo(threadId, AUTOREVIEW_FINDINGS_MESSAGE_PREFIX);
        assert.lengthOf(findings, 1);
        assert.include(findings[0]!.text, "treats 0 as empty");
        assert.equal(findings[0]!.senderThreadId, reviewerThreadId);
        const reviewed = yield* orchestrator.getThreadProjection(threadId);
        // The live run has no running provider turn to steer yet, so the findings wait right
        // behind it instead of being refused, and the run keeps going.
        assert.equal(
          reviewed.runs.find((run) => run.userMessageId === findings[0]!.id)?.status,
          "queued",
        );
        assert.equal(reviewed.runs.find((run) => run.id === runId)?.status, "running");
      }),
  );

  it.effect(
    "activity buffers while the reviewer is busy and goes out as one batch when it is done",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const service = AutoreviewService.make(orchestrator);
        const { threadId, runId, now } = yield* seedReviewedThread("buffer");
        const { reviewerThreadId } = yield* attachReviewer(service, threadId, "buffer");

        const command: OrchestrationV2TurnItem = {
          ...itemBase({ threadId, runId, id: "buffer:test", ordinal: 4, now }),
          type: "command_execution",
          input: "pnpm test parse",
          output: "1 failed",
          exitCode: 1,
        };
        const reply = assistantItem({
          threadId,
          runId,
          id: "buffer:fix",
          ordinal: 5,
          now,
          text: "Fixing the failure.",
        });
        for (const item of [command, reply]) {
          yield* eventSink.write({ events: [itemEvent(item)] });
          yield* service.handle(itemEvent(item));
        }
        // The reviewer is still on its first review, so nothing was sent yet.
        assert.lengthOf(yield* messagesTo(reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX), 0);

        const done = yield* finishReview(reviewerThreadId, "LGTM", "buffer-first");
        yield* service.handle(done.ended);
        const batches = yield* messagesTo(reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX);
        assert.lengthOf(batches, 1);
        assert.include(batches[0]!.text, "pnpm test parse");
        assert.include(batches[0]!.text, "Fixing the failure.");
        assert.notInclude(batches[0]!.text, "Make parse() reject empty input.");
        // A batch is not a follow-up task: its review is delivered by autoreview, not as a result.
        const batchRun = (yield* orchestrator.getThreadProjection(reviewerThreadId)).runs.find(
          (run) => run.userMessageId === batches[0]!.id,
        );
        assert.isDefined(batchRun);
        assert.isUndefined(batchRun?.delegatedTaskId);
        assert.lengthOf((yield* orchestrator.getThreadProjection(threadId)).subagents, 1);
        const reviewed = yield* orchestrator.getThreadProjection(threadId);
        assert.equal(
          reviewed.thread.autoreviewers?.[0]?.throughOrdinal,
          reviewed.turnItems.find((item) => item.id === reply.id)?.ordinal,
        );

        // Nothing new: another event sends nothing.
        yield* service.handle(itemEvent(reply));
        assert.lengthOf(yield* messagesTo(reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX), 1);
      }),
  );

  it.effect("several reviewers each get their own batches, and a removed one gets no more", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const service = AutoreviewService.make(orchestrator);
      const { threadId, runId, now } = yield* seedReviewedThread("several");
      const first = yield* attachReviewer(service, threadId, "several-1");
      const second = yield* attachReviewer(service, threadId, "several-2", "Security only.");
      assert.lengthOf(yield* service.list(threadId), 2);
      // A reviewer made while another is attached does not inherit the reviewed thread's list.
      assert.isUndefined(
        (yield* orchestrator.getThreadProjection(second.reviewerThreadId)).thread.autoreviewers,
      );
      for (const [index, reviewer] of [first, second].entries()) {
        const done = yield* finishReview(reviewer.reviewerThreadId, "LGTM", `several-${index}`);
        yield* service.handle(done.ended);
      }

      const removed = yield* service.detach({
        commandId: CommandId.make("command:several:remove"),
        threadId,
        reviewerThreadId: first.reviewerThreadId,
      });
      assert.deepStrictEqual(removed, [first.reviewerThreadId]);

      const reply = assistantItem({
        threadId,
        runId,
        id: "several:next",
        ordinal: 4,
        now,
        text: "Next step.",
      });
      yield* eventSink.write({ events: [itemEvent(reply)] });
      yield* service.handle(itemEvent(reply));
      assert.lengthOf(
        yield* messagesTo(first.reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX),
        0,
      );
      assert.lengthOf(
        yield* messagesTo(second.reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX),
        1,
      );
      assert.deepStrictEqual(
        (yield* service.list(threadId)).map((reviewer) => reviewer.reviewerThreadId),
        [second.reviewerThreadId],
      );
    }),
  );

  it.effect("catch-up delivers a review whose completion event was missed, once", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const service = AutoreviewService.make(orchestrator);
      const { threadId } = yield* seedReviewedThread("catchup");
      const { reviewerThreadId } = yield* attachReviewer(service, threadId, "catchup");
      // The review finishes while nothing follows events (a restart).
      yield* finishReview(reviewerThreadId, "src/parse.ts:1 misses null.", "catchup-review");
      assert.lengthOf(yield* messagesTo(threadId, AUTOREVIEW_FINDINGS_MESSAGE_PREFIX), 0);

      yield* service.catchUp;
      yield* service.catchUp;
      const findings = yield* messagesTo(threadId, AUTOREVIEW_FINDINGS_MESSAGE_PREFIX);
      assert.lengthOf(findings, 1);
      assert.include(findings[0]!.text, "misses null");
    }),
  );

  it.effect("a missed review is delivered before new activity sends the next batch", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const service = AutoreviewService.make(orchestrator);
      const { threadId, runId, now } = yield* seedReviewedThread("overtaken");
      const { reviewerThreadId } = yield* attachReviewer(service, threadId, "overtaken");
      yield* finishReview(reviewerThreadId, "src/parse.ts:1 misses undefined.", "overtaken-review");

      // New activity arrives before catch-up looks at the reviewer.
      const next = assistantItem({
        threadId,
        runId,
        id: "overtaken:next",
        ordinal: 4,
        now,
        text: "Moving on.",
      });
      yield* eventSink.write({ events: [itemEvent(next)] });
      yield* service.handle(itemEvent(next));
      yield* service.catchUp;

      const findings = yield* messagesTo(threadId, AUTOREVIEW_FINDINGS_MESSAGE_PREFIX);
      assert.lengthOf(findings, 1);
      assert.include(findings[0]!.text, "misses undefined");
      assert.lengthOf(yield* messagesTo(reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX), 1);
    }),
  );

  it.effect("findings after a Stop wait for the next turn instead of restarting the thread", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const steered: Array<DispatchCommand> = [];
      const service = AutoreviewService.make(steeringPort(orchestrator, steered));
      const { threadId, runId, now } = yield* seedReviewedThread("stopped");
      const first = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.id === runId,
      )!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("stopped:first-completed"),
            type: "run.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: { ...first, status: "completed", completedAt: now },
          },
        ],
      });
      const send = (id: string) =>
        orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`stopped:${id}`),
          threadId,
          messageId: MessageId.make(`stopped:${id}`),
          text: "continue work",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
        });
      yield* send("before-stop");
      const { reviewerThreadId } = yield* attachReviewer(service, threadId, "stopped");
      yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("stopped:stop"),
        threadId,
        stopDelegatedTasks: true,
      });
      assert.equal(
        (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1)?.status,
        "interrupted",
      );

      const review = yield* finishReview(
        reviewerThreadId,
        "src/parse.ts:1 misses null.",
        "stopped",
      );
      yield* service.handle(review.ended);
      const runs = (yield* orchestrator.getThreadProjection(threadId)).runs;
      assert.isFalse(
        runs.some((run) => run.userMessageId.startsWith(AUTOREVIEW_FINDINGS_MESSAGE_PREFIX)),
      );
      assert.lengthOf(steered, 0);

      // The user's next turn gets them.
      yield* send("after-stop");
      yield* service.handle(review.ended);
      assert.lengthOf(steered, 1);
      assert.include(steered[0]?.type === "message.dispatch" ? steered[0].text : "", "misses null");
    }),
  );

  it.effect("findings after a Stop on an idle thread wait too", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const steered: Array<DispatchCommand> = [];
      const service = AutoreviewService.make(steeringPort(orchestrator, steered));
      const { threadId, runId, now } = yield* seedReviewedThread("idle-stop");
      const { reviewerThreadId } = yield* attachReviewer(service, threadId, "idle-stop");
      const first = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) => run.id === runId,
      )!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("idle-stop:first-completed"),
            type: "run.updated",
            threadId,
            runId,
            occurredAt: now,
            payload: { ...first, status: "completed", completedAt: now },
          },
        ],
      });
      yield* orchestrator.dispatch({
        type: "thread.stop",
        commandId: CommandId.make("idle-stop:stop"),
        threadId,
        stopDelegatedTasks: true,
      });

      const review = yield* finishReview(
        reviewerThreadId,
        "src/parse.ts:1 misses null.",
        "idle-stop",
      );
      yield* service.handle(review.ended);
      const runs = (yield* orchestrator.getThreadProjection(threadId)).runs;
      assert.deepStrictEqual(
        runs.map((run) => run.status),
        ["completed"],
      );
      // Findings sent after the service looked, as when Stop wins that race, wait held.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("idle-stop:late-findings"),
        threadId,
        messageId: MessageId.make(`${AUTOREVIEW_FINDINGS_MESSAGE_PREFIX}late`),
        text: "Autoreview:\nlate",
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "queue_after_active" },
      });
      const late = (yield* orchestrator.getThreadProjection(threadId)).runs.at(-1);
      assert.equal(late?.status, "queued");
      assert.isTrue(late?.queueHeld);
      // A steer at the finished turn, which would otherwise start a new one, waits held too.
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("idle-stop:late-steer"),
        threadId,
        messageId: MessageId.make(`${AUTOREVIEW_FINDINGS_MESSAGE_PREFIX}late-steer`),
        text: "Autoreview:\nlate",
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "steer_active", targetRunId: runId },
      });
      const afterLate = (yield* orchestrator.getThreadProjection(threadId)).runs;
      assert.deepStrictEqual(
        afterLate.map((run) => [run.status, run.queueHeld === true]),
        [
          ["completed", false],
          ["queued", true],
          ["queued", true],
        ],
      );
      assert.lengthOf(steered, 0);

      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("idle-stop:resume"),
        threadId,
        messageId: MessageId.make("idle-stop:resume"),
        text: "continue work",
        attachments: [],
        createdBy: "user",
        creationSource: "web",
        dispatchMode: { type: "start_immediately" },
      });
      yield* service.handle(review.ended);
      assert.lengthOf(steered, 1);
    }),
  );

  it.effect("findings steer into the reviewed thread's running turn", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const steered: Array<DispatchCommand> = [];
      const service = AutoreviewService.make(steeringPort(orchestrator, steered));
      const { threadId, runId } = yield* seedReviewedThread("steer");
      const { reviewerThreadId } = yield* attachReviewer(service, threadId, "steer");

      const review = yield* finishReview(reviewerThreadId, "src/parse.ts:1 is wrong.", "steer");
      yield* service.handle(review.ended);

      assert.lengthOf(steered, 1);
      const command = steered[0]!;
      assert.equal(command.type, "message.dispatch");
      if (command.type !== "message.dispatch") return;
      assert.deepStrictEqual(command.dispatchMode, { type: "steer_active", targetRunId: runId });
      // Only the reviewer's name line, then its text.
      assert.equal(command.text, "Autoreview:\nsrc/parse.ts:1 is wrong.");
      assert.include(command.text, "src/parse.ts:1 is wrong.");
      assert.lengthOf(yield* queuedFindings(threadId), 0);
    }),
  );

  it.effect(
    "findings queued because a steer was refused are steered in once the turn can take them",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const promoted: Array<DispatchCommand> = [];
        // The orchestrator refuses the steer (no live session); promotion is recorded instead.
        const port: AutoreviewService.AutoreviewPort = {
          ...steeringPort(orchestrator, []),
          dispatch: (command) =>
            command.type === "queued-message.promote-to-steer"
              ? Effect.sync(() => {
                  promoted.push(command);
                  return { sequence: 0, storedEvents: [] };
                })
              : orchestrator.dispatch(command),
        };
        const service = AutoreviewService.make(port);
        const { threadId, runId, now } = yield* seedReviewedThread("promote");
        const { reviewerThreadId } = yield* attachReviewer(service, threadId, "promote");
        const review = yield* finishReview(reviewerThreadId, "promote: a real finding", "promote");
        yield* service.handle(review.ended);
        const queued = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (run) =>
            run.status === "queued" &&
            run.userMessageId.startsWith(AUTOREVIEW_FINDINGS_MESSAGE_PREFIX),
        );
        assert.isDefined(queued);

        const next = assistantItem({
          threadId,
          runId,
          id: "promote:next",
          ordinal: 30,
          now,
          text: "Working.",
        });
        yield* eventSink.write({ events: [itemEvent(next)] });
        yield* service.handle(itemEvent(next));
        const last = promoted.at(-1);
        assert.equal(last?.type, "queued-message.promote-to-steer");
        if (last?.type !== "queued-message.promote-to-steer") return;
        assert.equal(last.queuedRunId, queued!.id);
        assert.equal(last.targetRunId, runId);
      }),
  );

  it.effect.each(["detach", "stop"] as const)(
    "findings that cannot steer share one queued message, and %s drops only its part",
    (operation) =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const service = AutoreviewService.make({
          ...orchestrator,
          stopReviewerWork: (input) => stopAutoreviewerWork(orchestrator, input),
        });
        const name = `pile-${operation}`;
        const { threadId } = yield* seedReviewedThread(name);
        const first = yield* attachReviewer(service, threadId, `${name}-1`);
        const second = yield* attachReviewer(service, threadId, `${name}-2`);

        // The test provider has no live session, so steering is refused and findings queue.
        for (const [index, reviewer] of [first, second].entries()) {
          const review = yield* finishReview(
            reviewer.reviewerThreadId,
            `finding number ${index + 1}`,
            `${name}-${index}`,
          );
          yield* service.handle(review.ended);
        }
        const queued = yield* queuedFindings(threadId);
        assert.lengthOf(queued, 1);
        assert.include(queued[0]!.text, "finding number 1");
        assert.include(queued[0]!.text, "finding number 2");
        // Two reviewers, one message: one name line per finding and nothing else.
        assert.equal(
          queued[0]!.text,
          "Autoreview:\nfinding number 1\n\nAutoreview:\nfinding number 2",
        );

        yield* service[operation]({
          commandId: CommandId.make(`command:${name}:remove-1`),
          threadId,
          reviewerThreadId: first.reviewerThreadId,
        });
        const afterFirst = yield* queuedFindings(threadId);
        assert.equal(afterFirst[0]!.status, "queued");
        assert.notInclude(afterFirst[0]!.text, "finding number 1");
        assert.include(afterFirst[0]!.text, "finding number 2");

        yield* service[operation]({
          commandId: CommandId.make(`command:${name}:remove-2`),
          threadId,
          reviewerThreadId: second.reviewerThreadId,
        });
        assert.notEqual((yield* queuedFindings(threadId))[0]!.status, "queued");
      }),
  );

  it.effect("a reviewer's next batch shows the other reviewers' findings", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const service = AutoreviewService.make(orchestrator);
      const { threadId, runId, now } = yield* seedReviewedThread("shared");
      const _first = yield* attachReviewer(service, threadId, "shared-1");
      const second = yield* attachReviewer(service, threadId, "shared-2");
      const done = yield* finishReview(second.reviewerThreadId, "LGTM", "shared-2");
      yield* service.handle(done.ended);

      // The first reviewer's findings reached the thread, then the agent kept working.
      const findings: OrchestrationV2TurnItem = {
        ...itemBase({ threadId, runId, id: "shared:findings", ordinal: 10, now }),
        type: "user_message",
        messageId: MessageId.make(`${AUTOREVIEW_FINDINGS_MESSAGE_PREFIX}shared`),
        createdBy: "agent",
        creationSource: "server",
        inputIntent: "turn_start",
        text: renderFindingsMessage([
          findingsSection({ reviewerTitle: "Reviewer C: x", review: "parse.ts:1 drops zero" }),
        ]),
        attachments: [],
      };
      const reply = assistantItem({
        threadId,
        runId,
        id: "shared:next",
        ordinal: 11,
        now,
        text: "Fixing zero.",
      });
      for (const item of [findings, reply]) {
        yield* eventSink.write({ events: [itemEvent(item)] });
        yield* service.handle(itemEvent(item));
      }
      const batches = yield* messagesTo(second.reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX);
      assert.lengthOf(batches, 1);
      assert.include(batches[0]!.text, "Reviewer C:\nparse.ts:1 drops zero");
      assert.include(batches[0]!.text, "parse.ts:1 drops zero");
      assert.include(batches[0]!.text, "Fixing zero.");
    }),
  );

  it.effect("a reviewer never sees any of its own steered findings as another's", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const steered: Array<DispatchCommand> = [];
      const service = AutoreviewService.make(steeringPort(orchestrator, steered));
      const { threadId, runId, now } = yield* seedReviewedThread("mine");
      const { reviewerThreadId } = yield* attachReviewer(service, threadId, "mine");
      const write = (item: OrchestrationV2TurnItem) =>
        eventSink
          .write({ events: [itemEvent(item)] })
          .pipe(Effect.andThen(service.handle(itemEvent(item))));
      const step = (id: string, ordinal: number) =>
        write(assistantItem({ threadId, runId, id, ordinal, now, text: `Step ${id}.` }));

      const first = yield* finishReview(reviewerThreadId, "mine: first finding", "mine-1");
      yield* service.handle(first.ended);
      yield* step("mine:a", 20);
      const second = yield* finishReview(reviewerThreadId, "mine: second finding", "mine-2");
      yield* service.handle(second.ended);
      assert.lengthOf(steered, 2);

      // Both steers land in the thread, then the agent goes on.
      for (const [index, command] of steered.entries()) {
        if (command.type !== "message.dispatch") continue;
        yield* write({
          ...itemBase({ threadId, runId, id: `mine:findings-${index}`, ordinal: 21 + index, now }),
          type: "user_message",
          messageId: command.messageId,
          createdBy: "agent",
          creationSource: "server",
          inputIntent: "steer",
          text: command.text,
          attachments: [],
        });
      }
      yield* step("mine:b", 30);
      const batches = yield* messagesTo(reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX);
      const last = batches.at(-1)!;
      assert.include(last.text, "Step mine:b.");
      assert.notInclude(last.text, "first finding");
      assert.notInclude(last.text, "second finding");
      assert.notInclude(last.text, "already raised");
    }),
  );

  it.effect("a steered review is not delivered again when the record lost its place", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const steered: Array<DispatchCommand> = [];
      // A steer lands as a message on the running turn, which keeps its first message.
      const port: AutoreviewService.AutoreviewPort = {
        ...steeringPort(orchestrator, []),
        dispatch: (command) => {
          if (command.type !== "message.dispatch" || command.dispatchMode.type !== "steer_active") {
            return orchestrator.dispatch(command);
          }
          steered.push(command);
          const targetRunId = command.dispatchMode.targetRunId;
          return Effect.gen(function* () {
            const now = yield* DateTime.now;
            const projection = yield* orchestrator.getThreadProjection(command.threadId);
            const run = projection.runs.find((candidate) => candidate.id === targetRunId)!;
            yield* eventSink.write({
              events: [
                {
                  id: EventId.make(`event:steer:${command.messageId}`),
                  type: "message.updated",
                  threadId: command.threadId,
                  runId: run.id,
                  providerInstanceId: run.providerInstanceId,
                  occurredAt: now,
                  payload: {
                    id: command.messageId,
                    threadId: command.threadId,
                    runId: run.id,
                    nodeId: null,
                    role: "user",
                    text: command.text,
                    attachments: [],
                    streaming: false,
                    createdBy: command.createdBy,
                    creationSource: command.creationSource,
                    createdAt: now,
                    updatedAt: now,
                  },
                },
              ],
            });
            return { sequence: 0, storedEvents: [] };
          }).pipe(Effect.orDie);
        },
      };
      const service = AutoreviewService.make(port);
      const { threadId } = yield* seedReviewedThread("steer-guard");
      const { reviewerThreadId } = yield* attachReviewer(service, threadId, "steer-guard");
      const review = yield* finishReview(reviewerThreadId, "steered only once", "steer-guard");
      yield* service.handle(review.ended);
      assert.lengthOf(steered, 1);
      assert.lengthOf(yield* messagesTo(threadId, AUTOREVIEW_FINDINGS_MESSAGE_PREFIX), 1);
      assert.lengthOf(yield* queuedFindings(threadId), 0, "after first");

      const records = (yield* orchestrator.getThreadProjection(threadId)).thread.autoreviewers!;
      yield* orchestrator.dispatch({
        type: "thread.autoreviewers.set",
        commandId: CommandId.make("command:steer-guard:rollback"),
        threadId,
        autoreviewers: records.map(({ lastReviewedRunId: _dropped, ...record }) => record),
      });
      yield* service.handle(review.ended);
      assert.lengthOf(steered, 1);
      assert.lengthOf(yield* queuedFindings(threadId), 0);
    }),
  );

  it.effect("a reviewer whose record missed its appended review still owns it on removal", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const service = AutoreviewService.make(orchestrator);
      const { threadId } = yield* seedReviewedThread("own-recover");
      const first = yield* attachReviewer(service, threadId, "own-recover-1");
      const second = yield* attachReviewer(service, threadId, "own-recover-2");
      const a = yield* finishReview(first.reviewerThreadId, "recover finding A", "own-recover-1");
      yield* service.handle(a.ended);
      const b = yield* finishReview(second.reviewerThreadId, "recover finding B", "own-recover-2");
      yield* service.handle(b.ended);

      // The append was stored, but the second reviewer's record update was not.
      const records = (yield* orchestrator.getThreadProjection(threadId)).thread.autoreviewers!;
      yield* orchestrator.dispatch({
        type: "thread.autoreviewers.set",
        commandId: CommandId.make("command:own-recover:lost"),
        threadId,
        autoreviewers: records.map((record) => {
          if (record.threadId !== second.reviewerThreadId) return record;
          const { lastReviewedRunId: _run, ownSections: _own, ...lost } = record;
          return lost;
        }),
      });
      yield* service.handle(b.ended);
      yield* service.detach({
        commandId: CommandId.make("command:own-recover:remove"),
        threadId,
        reviewerThreadId: second.reviewerThreadId,
      });
      const queued = yield* queuedFindings(threadId);
      assert.lengthOf(queued, 1);
      assert.include(queued[0]!.text, "recover finding A");
      assert.notInclude(queued[0]!.text, "recover finding B");
    }),
  );

  it.effect("removal drops every one of a reviewer's queued findings, however many", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const service = AutoreviewService.make(orchestrator);
      const { threadId, runId, now } = yield* seedReviewedThread("many");
      const { reviewerThreadId } = yield* attachReviewer(service, threadId, "many");
      for (let index = 0; index < 21; index++) {
        const review = yield* finishReview(
          reviewerThreadId,
          `many finding ${index}`,
          `many-${index}`,
        );
        yield* service.handle(review.ended);
        const item = assistantItem({
          threadId,
          runId,
          id: `many:step-${index}`,
          ordinal: 20 + index,
          now,
          text: `Step ${index}.`,
        });
        yield* eventSink.write({ events: [itemEvent(item)] });
        yield* service.handle(itemEvent(item));
      }
      const queued = yield* queuedFindings(threadId);
      assert.lengthOf(queued, 1);
      assert.include(queued[0]!.text, "many finding 0");
      assert.include(queued[0]!.text, "many finding 20");

      yield* service.detach({
        commandId: CommandId.make("command:many:remove"),
        threadId,
        reviewerThreadId,
      });
      assert.notEqual((yield* queuedFindings(threadId))[0]!.status, "queued");
    }),
  );

  it.effect("a review appended to another's queued findings is not appended again", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const service = AutoreviewService.make(orchestrator);
      const { threadId } = yield* seedReviewedThread("append-guard");
      const first = yield* attachReviewer(service, threadId, "append-guard-1");
      const second = yield* attachReviewer(service, threadId, "append-guard-2");
      const a = yield* finishReview(first.reviewerThreadId, "guard finding A", "append-guard-1");
      yield* service.handle(a.ended);
      const b = yield* finishReview(second.reviewerThreadId, "guard finding B", "append-guard-2");
      yield* service.handle(b.ended);

      // The joint message is consumed: its turn runs and ends.
      const eventSink = yield* EventSink.EventSinkV2;
      const now = yield* DateTime.now;
      const joint = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (run) =>
          run.status === "queued" &&
          run.userMessageId.startsWith(AUTOREVIEW_FINDINGS_MESSAGE_PREFIX),
      )!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("event:append-guard:consumed"),
            type: "run.updated",
            threadId,
            runId: joint.id,
            providerInstanceId: joint.providerInstanceId,
            occurredAt: now,
            payload: { ...joint, status: "completed", startedAt: now, completedAt: now },
          },
        ],
      });

      // A rollback rewrites the second reviewer without lastReviewedRunId.
      const records = (yield* orchestrator.getThreadProjection(threadId)).thread.autoreviewers!;
      yield* orchestrator.dispatch({
        type: "thread.autoreviewers.set",
        commandId: CommandId.make("command:append-guard:rollback"),
        threadId,
        autoreviewers: records.map((record) => {
          if (record.threadId !== second.reviewerThreadId) return record;
          const { lastReviewedRunId: _dropped, ...rolledBack } = record;
          return rolledBack;
        }),
      });
      yield* service.handle(b.ended);
      const all = yield* queuedFindings(threadId);
      assert.lengthOf(all, 1);
      assert.equal(all[0]!.text.split("guard finding B").length - 1, 1);
    }),
  );

  it.effect("update changes a reviewer's model and brief and keeps its place", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const service = AutoreviewService.make(orchestrator);
      const { threadId, runId, now } = yield* seedReviewedThread("update");
      const { reviewerThreadId } = yield* attachReviewer(service, threadId, "update", "Everything");
      const done = yield* finishReview(reviewerThreadId, "LGTM", "update");
      yield* service.handle(done.ended);
      const before = (yield* orchestrator.getThreadProjection(threadId)).thread.autoreviewers![0]!;

      yield* service.update({
        commandId: CommandId.make("command:update"),
        threadId,
        reviewerThreadId,
        modelSelection: { ...reviewerModel, model: "gpt-6.1-terra" },
        brief: "Only security",
      });
      const reviewer = yield* orchestrator.getThreadProjection(reviewerThreadId);
      assert.equal(reviewer.thread.modelSelection.model, "gpt-6.1-terra");
      const after = (yield* orchestrator.getThreadProjection(threadId)).thread.autoreviewers![0]!;
      assert.equal(after.brief, "Only security");
      assert.equal(after.throughOrdinal, before.throughOrdinal);
      assert.equal(after.threadId, reviewerThreadId);

      const reply = assistantItem({
        threadId,
        runId,
        id: "update:next",
        ordinal: 12,
        now,
        text: "Next step.",
      });
      yield* eventSink.write({ events: [itemEvent(reply)] });
      yield* service.handle(itemEvent(reply));
      const batches = yield* messagesTo(reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX);
      assert.lengthOf(batches, 1);
      assert.include(batches[0]!.text, "Review brief: Only security");
      assert.include(batches[0]!.text, "Next step.");
      assert.notInclude(batches[0]!.text, "Make parse() reject empty input.");
      const sent = (yield* orchestrator.getThreadProjection(threadId)).thread.autoreviewers![0]!;
      assert.isUndefined(sent.resendInstructions);
    }),
  );

  it.effect(
    "a reviewer with a minimum batch size waits for a large buffer or the end of the turn",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const service = AutoreviewService.make(orchestrator);
        const { threadId, runId, now } = yield* seedReviewedThread("slow");
        const { reviewerThreadId } = yield* attachReviewer(
          service,
          threadId,
          "slow",
          undefined,
          6_000,
        );
        const done = yield* finishReview(reviewerThreadId, "LGTM", "slow");
        yield* service.handle(done.ended);
        const batches = () => messagesTo(reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX);

        const small = assistantItem({
          threadId,
          runId,
          id: "slow:small",
          ordinal: 20,
          now,
          text: "Small step.",
        });
        yield* eventSink.write({ events: [itemEvent(small)] });
        yield* service.handle(itemEvent(small));
        assert.lengthOf(yield* batches(), 0);

        const large = assistantItem({
          threadId,
          runId,
          id: "slow:large",
          ordinal: 21,
          now,
          text: "x".repeat(6_000),
        });
        yield* eventSink.write({ events: [itemEvent(large)] });
        yield* service.handle(itemEvent(large));
        assert.lengthOf(yield* batches(), 1);
        assert.include((yield* batches())[0]!.text, "Small step.");

        // A small remainder still goes out once the reviewed turn ends.
        const second = yield* finishReview(reviewerThreadId, "LGTM", "slow-2");
        yield* service.handle(second.ended);
        const tail = assistantItem({
          threadId,
          runId,
          id: "slow:tail",
          ordinal: 22,
          now,
          text: "Last words.",
        });
        yield* eventSink.write({ events: [itemEvent(tail)] });
        yield* service.handle(itemEvent(tail));
        assert.lengthOf(yield* batches(), 1);
        const run = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (r) => r.id === runId,
        )!;
        const ended: OrchestrationV2DomainEvent = {
          id: EventId.make("event:slow:ended"),
          type: "run.updated",
          threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: { ...run, status: "completed", completedAt: now },
        };
        yield* eventSink.write({ events: [ended] });
        yield* service.handle(ended);
        assert.lengthOf(yield* batches(), 2);
        assert.include((yield* batches())[1]!.text, "Last words.");
      }),
  );

  it.effect(
    "a reviewer's second findings join the queued message without replacing its first",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const service = AutoreviewService.make(orchestrator);
        const { threadId, runId, now } = yield* seedReviewedThread("twice");
        const { reviewerThreadId } = yield* attachReviewer(service, threadId, "twice");
        const first = yield* finishReview(reviewerThreadId, "first finding", "twice-1");
        yield* service.handle(first.ended);
        const more = assistantItem({
          threadId,
          runId,
          id: "twice:more",
          ordinal: 40,
          now,
          text: "More work.",
        });
        yield* eventSink.write({ events: [itemEvent(more)] });
        yield* service.handle(itemEvent(more));
        const second = yield* finishReview(reviewerThreadId, "second finding", "twice-2");
        yield* service.handle(second.ended);
        const queued = (yield* queuedFindings(threadId)).filter((run) => run.status === "queued");
        assert.lengthOf(queued, 1);
        assert.include(queued[0]!.text, "first finding");
        assert.include(queued[0]!.text, "second finding");

        // Removal drops both of its sections.
        yield* service.detach({
          commandId: CommandId.make("command:twice:remove"),
          threadId,
          reviewerThreadId,
        });
        assert.lengthOf(
          (yield* queuedFindings(threadId)).filter((run) => run.status === "queued"),
          0,
        );
      }),
  );

  it.effect("a run typed to the reviewer does not hide the review that finished before it", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const service = AutoreviewService.make(orchestrator);
      const { threadId } = yield* seedReviewedThread("typed");
      const { reviewerThreadId } = yield* attachReviewer(service, threadId, "typed");
      // The review finishes, but its event is missed; then someone messages the reviewer.
      yield* finishReview(reviewerThreadId, "the real finding", "typed-review");
      yield* orchestrator.dispatch({
        type: "message.dispatch",
        commandId: CommandId.make("command:typed:question"),
        threadId: reviewerThreadId,
        messageId: MessageId.make("message:typed:question"),
        text: "Why?",
        attachments: [],
        createdBy: "agent",
        creationSource: "server",
        dispatchMode: { type: "queue_after_active" },
      });
      const answered = yield* finishReview(reviewerThreadId, "Because.", "typed-answer");
      yield* service.handle(answered.ended);
      const queued = yield* queuedFindings(threadId);
      assert.lengthOf(queued, 1);
      assert.include(queued[0]!.text, "the real finding");
      assert.notInclude(queued[0]!.text, "Because.");
    }),
  );

  it.effect(
    "a review already in the thread is not delivered again when the record lost its place",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const steered: Array<DispatchCommand> = [];
        // Steers are recorded and still land in the thread, as a real steer does.
        const port: AutoreviewService.AutoreviewPort = {
          ...steeringPort(orchestrator, []),
          dispatch: (command) =>
            command.type === "message.dispatch" && command.dispatchMode.type === "steer_active"
              ? Effect.sync(() => steered.push(command)).pipe(
                  Effect.andThen(
                    orchestrator.dispatch({
                      ...command,
                      dispatchMode: { type: "queue_after_active" },
                    }),
                  ),
                )
              : orchestrator.dispatch(command),
        };
        const service = AutoreviewService.make(port);
        const { threadId } = yield* seedReviewedThread("guard");
        const { reviewerThreadId } = yield* attachReviewer(service, threadId, "guard");
        const review = yield* finishReview(reviewerThreadId, "only once", "guard");
        yield* service.handle(review.ended);
        assert.lengthOf(steered, 1);

        // A rollback rewrites the reviewer without lastReviewedRunId.
        const record = (yield* orchestrator.getThreadProjection(threadId)).thread
          .autoreviewers![0]!;
        const { lastReviewedRunId: _dropped, ...rolledBack } = record;
        yield* orchestrator.dispatch({
          type: "thread.autoreviewers.set",
          commandId: CommandId.make("command:guard:rollback"),
          threadId,
          autoreviewers: [rolledBack],
        });
        yield* service.handle(review.ended);
        assert.lengthOf(steered, 1);
      }),
  );

  it.effect(
    "an answerer gets a user's message at once; other reviewers wait for agent activity",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const service = AutoreviewService.make(orchestrator);
        const { threadId, runId, now } = yield* seedReviewedThread("answer");
        const answerer = yield* attachReviewer(
          service,
          threadId,
          "answer-1",
          undefined,
          undefined,
          true,
        );
        const reviewer = yield* attachReviewer(service, threadId, "answer-2");
        for (const [index, attached] of [answerer, reviewer].entries()) {
          const done = yield* finishReview(attached.reviewerThreadId, "LGTM", `answer-${index}`);
          yield* service.handle(done.ended);
        }
        const question: OrchestrationV2TurnItem = {
          ...itemBase({ threadId, runId, id: "answer:question", ordinal: 50, now }),
          type: "user_message",
          messageId: MessageId.make("message:answer:question"),
          createdBy: "user",
          creationSource: "mobile",
          inputIntent: "turn_start",
          text: "Is the mock at 22:15?",
          attachments: [],
        };
        yield* eventSink.write({ events: [itemEvent(question)] });
        yield* service.handle(itemEvent(question));
        const toAnswerer = yield* messagesTo(
          answerer.reviewerThreadId,
          AUTOREVIEW_BATCH_MESSAGE_PREFIX,
        );
        assert.lengthOf(toAnswerer, 1);
        assert.include(toAnswerer[0]!.text, "Is the mock at 22:15?");
        assert.lengthOf(
          yield* messagesTo(reviewer.reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX),
          0,
        );
      }),
  );

  it.effect("list reports each reviewer's title, model and settings", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const service = AutoreviewService.make(orchestrator);
      const { threadId } = yield* seedReviewedThread("listed");
      const { reviewerThreadId } = yield* attachReviewer(
        service,
        threadId,
        "listed",
        "a brief",
        5_000,
        true,
      );
      const [status] = yield* service.list(threadId);
      assert.equal(status?.reviewerThreadId, reviewerThreadId);
      assert.isString(status?.title);
      assert.equal(status?.model, "gpt-6.1-sol reasoningEffort=xhigh");
      assert.equal(status?.minBatchChars, 5_000);
      assert.isTrue(status?.wakeOnUserMessage);
      assert.equal(status?.brief, "a brief");
    }),
  );

  it.effect(
    "a reviewer with wakeOnToolCall gets each finished tool call while the agent works",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const service = AutoreviewService.make(orchestrator);
        const { threadId, runId, now } = yield* seedReviewedThread("paced");
        const attach = (name: string, wakeOnToolCall: boolean) =>
          service.attach({
            commandId: CommandId.make(`command:autoreview-attach:${name}`),
            threadId,
            modelSelection: reviewerModel,
            runtimeMode: "full-access",
            interactionMode: "default",
            minBatchChars: 10_000,
            wakeOnToolCall,
            createdBy: "agent",
            creationSource: "mcp",
          });
        const paced = yield* attach("paced", true);
        const slow = yield* attach("paced-slow", false);
        for (const reviewer of [paced, slow]) {
          const done = yield* finishReview(
            reviewer.reviewerThreadId,
            "LGTM",
            reviewer.reviewerThreadId,
          );
          yield* service.handle(done.ended);
        }
        const tool: OrchestrationV2TurnItem = {
          ...itemBase({ threadId, runId, id: "paced:tool", ordinal: 21, now }),
          type: "dynamic_tool",
          toolName: "t3_thread_send",
          input: { threadId: "thread:other", message: "do the debugging" },
          output: { delivery: "started" },
        };
        const running: OrchestrationV2TurnItem = {
          ...itemBase({ threadId, runId, id: "paced:long", ordinal: 20, now }),
          status: "running",
          completedAt: null,
          type: "command_execution",
          input: "pnpm run dist:desktop:linux",
        };
        // A long command is under way when another tool call finishes.
        for (const item of [running, tool]) {
          yield* eventSink.write({ events: [itemEvent(item)] });
          yield* service.handle(itemEvent(item));
        }
        const pacedBatches = yield* messagesTo(
          paced.reviewerThreadId,
          AUTOREVIEW_BATCH_MESSAGE_PREFIX,
        );
        assert.lengthOf(pacedBatches, 1);
        assert.include(pacedBatches[0]!.text, "### Tool t3_thread_send");
        assert.include(pacedBatches[0]!.text, "do the debugging");
        assert.include(pacedBatches[0]!.text, "### Running now");
        assert.include(pacedBatches[0]!.text, "pnpm run dist:desktop:linux");
        // Without the option, the minimum batch size still holds it back.
        assert.lengthOf(
          yield* messagesTo(slow.reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX),
          0,
        );
        const [status] = (yield* service.list(threadId)).filter(
          (entry) => entry.reviewerThreadId === paced.reviewerThreadId,
        );
        assert.isTrue(status?.wakeOnToolCall);
      }),
  );

  it.effect(
    "minWakeIntervalSeconds paces batches, turn ends included, and sends held ones later",
    () =>
      Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const service = AutoreviewService.make(orchestrator);
        const { threadId, runId, now } = yield* seedReviewedThread("interval-paced");
        const { reviewerThreadId } = yield* service.attach({
          commandId: CommandId.make("command:autoreview-attach:interval-paced"),
          threadId,
          modelSelection: reviewerModel,
          runtimeMode: "full-access",
          interactionMode: "default",
          minWakeIntervalSeconds: 600,
          createdBy: "agent",
          creationSource: "mcp",
        });
        const batches = () => messagesTo(reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX);
        const step = (id: string, ordinal: number) =>
          Effect.gen(function* () {
            const item = assistantItem({ threadId, runId, id, ordinal, now, text: `Step ${id}.` });
            yield* eventSink.write({ events: [itemEvent(item)] });
            yield* service.handle(itemEvent(item));
          });
        // The backlog sent at attach counts as the last batch.
        const first = yield* finishReview(reviewerThreadId, "LGTM", "interval-paced-1");
        yield* service.handle(first.ended);
        yield* step("interval-paced:a", 20);
        yield* step("interval-paced:b", 21);
        assert.lengthOf(yield* batches(), 0);

        const run = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
          (r) => r.id === runId,
        )!;
        const ended: OrchestrationV2DomainEvent = {
          id: EventId.make("event:interval-paced:ended"),
          type: "run.updated",
          threadId,
          runId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: { ...run, status: "completed", completedAt: now },
        };
        yield* eventSink.write({ events: [ended] });
        yield* service.handle(ended);
        // A short turn ending inside the interval does not wake the reviewer early.
        assert.lengthOf(yield* batches(), 0);
        const sent = yield* awaitNextBatch(reviewerThreadId);
        yield* TestClock.adjust("10 minutes");
        yield* Fiber.join(sent);
        assert.lengthOf(yield* batches(), 1);
        assert.include((yield* batches())[0]!.text, "Step interval-paced:a.");
        assert.include((yield* batches())[0]!.text, "Step interval-paced:b.");
      }),
  );

  it.effect("a reviewer with a short interval does not wait for another's longer one", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const service = AutoreviewService.make(orchestrator);
      const { threadId, runId, now } = yield* seedReviewedThread("mixed");
      const attach = (name: string, minWakeIntervalSeconds: number) =>
        service.attach({
          commandId: CommandId.make(`command:autoreview-attach:${name}`),
          threadId,
          modelSelection: reviewerModel,
          runtimeMode: "full-access",
          interactionMode: "default",
          minWakeIntervalSeconds,
          createdBy: "agent",
          creationSource: "mcp",
        });
      const slow = yield* attach("mixed-slow", 600);
      const fast = yield* attach("mixed-fast", 60);
      for (const reviewer of [slow, fast]) {
        const done = yield* finishReview(
          reviewer.reviewerThreadId,
          "LGTM",
          reviewer.reviewerThreadId,
        );
        yield* service.handle(done.ended);
      }
      const item = assistantItem({
        threadId,
        runId,
        id: "mixed:last",
        ordinal: 20,
        now,
        text: "Last.",
      });
      yield* eventSink.write({ events: [itemEvent(item)] });
      yield* service.handle(itemEvent(item));
      const batches = (reviewerThreadId: ThreadId) =>
        messagesTo(reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX);
      assert.lengthOf(yield* batches(fast.reviewerThreadId), 0);

      const fastSent = yield* awaitNextBatch(fast.reviewerThreadId);
      yield* TestClock.adjust("61 seconds");
      yield* Fiber.join(fastSent);
      assert.lengthOf(yield* batches(fast.reviewerThreadId), 1);
      assert.lengthOf(yield* batches(slow.reviewerThreadId), 0);
      const slowSent = yield* awaitNextBatch(slow.reviewerThreadId);
      yield* TestClock.adjust("10 minutes");
      yield* Fiber.join(slowSent);
      assert.lengthOf(yield* batches(slow.reviewerThreadId), 1);
    }),
  );

  it.effect("the running list does not count toward a reviewer's minimum batch size", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const service = AutoreviewService.make(orchestrator);
      const { threadId, runId, now } = yield* seedReviewedThread("min-running");
      const { reviewerThreadId } = yield* attachReviewer(
        service,
        threadId,
        "min-running",
        undefined,
        300,
      );
      const done = yield* finishReview(reviewerThreadId, "LGTM", "min-running");
      yield* service.handle(done.ended);
      const running: OrchestrationV2TurnItem = {
        ...itemBase({ threadId, runId, id: "min-running:tool", ordinal: 20, now }),
        status: "running",
        completedAt: null,
        type: "dynamic_tool",
        toolName: "t3_thread_wait",
        input: { note: "x".repeat(400) },
      };
      const tiny = assistantItem({
        threadId,
        runId,
        id: "min-running:next",
        ordinal: 21,
        now,
        text: "Next.",
      });
      for (const item of [running, tiny]) {
        yield* eventSink.write({ events: [itemEvent(item)] });
        yield* service.handle(itemEvent(item));
      }
      assert.lengthOf(yield* messagesTo(reviewerThreadId, AUTOREVIEW_BATCH_MESSAGE_PREFIX), 0);
    }),
  );

  it.effect("refuses to attach to a thread that is not working", () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const eventSink = yield* EventSink.EventSinkV2;
      const service = AutoreviewService.make(orchestrator);
      const { threadId, runId, now } = yield* seedReviewedThread("idle");
      const run = (yield* orchestrator.getThreadProjection(threadId)).runs.find(
        (r) => r.id === runId,
      )!;
      yield* eventSink.write({
        events: [
          {
            id: EventId.make("event:idle:ended"),
            type: "run.updated",
            threadId,
            runId,
            providerInstanceId: modelSelection.instanceId,
            occurredAt: now,
            payload: { ...run, status: "completed", completedAt: now },
          },
        ],
      });
      const error = yield* Effect.flip(attachReviewer(service, threadId, "idle"));
      assert.equal(error.reason, "not_active");
    }),
  );
});

it.effect(
  "human autoreviewer stop suppresses real human follow-up wakes through async settlement",
  () => {
    const offered: Array<ProviderContinuationRequests.ProviderContinuationRequest> = [];
    return Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const sink = yield* EventSink.EventSinkV2;
      const service = AutoreviewService.make({
        ...orchestrator,
        stopReviewerWork: (input) =>
          stopAutoreviewerWork(
            {
              ...orchestrator,
              dispatch: (command) =>
                command.type === "thread.stop" && command.threadId === input.reviewer.threadId
                  ? orchestrator.getThreadRecords(input.threadId, ["subagents"]).pipe(
                      Effect.tap(({ subagents }) =>
                        Effect.sync(() => {
                          assert.isTrue(
                            subagents
                              .filter(
                                (task) =>
                                  task.origin === "app_owned" &&
                                  task.childThreadId === input.reviewer.threadId,
                              )
                              .every((task) => task.completionDelivery?.state === "disposed"),
                          );
                        }),
                      ),
                      Effect.andThen(() => orchestrator.dispatch(command)),
                    )
                  : orchestrator.dispatch(command),
            },
            input,
          ),
      });
      const { threadId, now } = yield* seedReviewedThread("human-stop-followup");
      const selected = yield* attachReviewer(service, threadId, "human-stop-followup:selected");
      const sibling = yield* attachReviewer(service, threadId, "human-stop-followup:sibling");
      const settledTask = (afterSequence: number, taskId: NodeId) =>
        sink
          .stream({
            afterSequence,
            eventType: "subagent.updated",
          })
          .pipe(
            Stream.filter(
              (stored) =>
                stored.event.type === "subagent.updated" &&
                stored.event.payload.id === taskId &&
                stored.event.payload.result !== null,
            ),
            Stream.take(1),
            Stream.runHead,
          );
      // Finish the originals through the actual asynchronous terminal reactor: follow-up
      // intake only creates a new task once the original task has its durable result.
      for (const [name, reviewer] of [
        ["selected", selected],
        ["sibling", sibling],
      ] as const) {
        const afterSequence = yield* sink.latestSequence();
        yield* finishReview(
          reviewer.reviewerThreadId,
          `Original ${name} result.`,
          `human-stop-followup:${name}`,
        );
        const settled = yield* settledTask(afterSequence, reviewer.taskId);
        assert.equal(settled._tag, "Some");
      }
      const humanFollowup = Effect.fn("test.humanReviewerFollowup")(function* (
        reviewerThreadId: ThreadId,
        name: string,
      ) {
        const messageId = MessageId.make(`message:human-stop-followup:${name}`);
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`command:human-stop-followup:${name}`),
          threadId: reviewerThreadId,
          messageId,
          text: `Human follow-up for ${name}.`,
          attachments: [],
          createdBy: "user",
          creationSource: "web",
          dispatchMode: { type: "start_immediately" },
        });
        const projection = yield* orchestrator.getThreadProjection(reviewerThreadId);
        const run = projection.runs.find((candidate) => candidate.userMessageId === messageId)!;
        assert.isDefined(run.delegatedTaskId);
        return run;
      });
      const followup = yield* humanFollowup(selected.reviewerThreadId, "selected");
      const siblingFollowup = yield* humanFollowup(sibling.reviewerThreadId, "sibling");
      const before = yield* orchestrator.getThreadProjection(threadId);
      const original = before.subagents.find((task) => task.id === selected.taskId)!;
      const pending = before.subagents.find((task) => task.id === followup.delegatedTaskId)!;
      const siblingTask = before.subagents.find(
        (task) => task.id === siblingFollowup.delegatedTaskId,
      )!;
      assert.equal(pending.createdBy, "user");
      assert.equal(pending.completionWake, "always");
      assert.equal(pending.completionDelivery?.state, "pending");
      assert.equal(siblingTask.completionDelivery?.state, "pending");
      const afterSequence = yield* sink.latestSequence();
      yield* service.stop({
        commandId: CommandId.make("command:human-stop-followup:stop"),
        threadId,
        reviewerThreadId: selected.reviewerThreadId,
      });
      // Complete the provider's interruption asynchronously after the attachment is gone.
      const stoppedChild = yield* orchestrator.getThreadProjection(selected.reviewerThreadId);
      const stoppingRun = stoppedChild.runs.find((run) => run.id === followup.id)!;
      yield* sink.write({
        events: [
          {
            id: EventId.make("event:human-stop-followup:terminal"),
            type: "run.updated",
            threadId: selected.reviewerThreadId,
            runId: followup.id,
            occurredAt: now,
            payload: { ...stoppingRun, status: "interrupted", completedAt: now },
          },
        ],
      });
      assert.equal((yield* settledTask(afterSequence, pending.id))._tag, "Some");
      // Recovery takes the same parent lock, so any terminal reaction has finished its
      // post-commit delivery offer before these assertions; there is no sleep or polling.
      yield* orchestrator.recoverDelegatedTasks;
      const after = yield* orchestrator.getThreadProjection(threadId);
      const completedFollowup = after.subagents.find((task) => task.id === pending.id)!;
      assert.isNotNull(completedFollowup.result);
      assert.equal(completedFollowup.completionDelivery?.state, "disposed");
      assert.equal(
        after.subagents.find((task) => task.id === selected.taskId)?.result,
        original.result,
      );
      assert.deepEqual(
        after.subagents.find((task) => task.id === siblingTask.id),
        siblingTask,
      );
      assert.deepEqual(
        after.thread.autoreviewers?.map((entry) => entry.threadId),
        [sibling.reviewerThreadId],
      );
      assert.deepEqual(after.messages, before.messages);
      assert.deepEqual(
        after.runs.map((run) => [run.id, run.status, run.delegatedCompletion]),
        before.runs.map((run) => [run.id, run.status, run.delegatedCompletion]),
      );
      assert.lengthOf(offered, 0);
    }).pipe(
      Effect.provide(
        layerTest.pipe(
          Layer.provide(
            Layer.succeed(ProviderContinuationRequests.ProviderContinuationRequests, {
              offer: (request) =>
                Effect.sync(() => {
                  offered.push(request);
                }),
              take: Effect.never,
            }),
          ),
        ),
      ),
    );
  },
);
