import { assert, it } from "@effect/vitest";
import {
  type ModelSelection,
  ChatAttachmentId,
  MessageId,
  ScheduledTaskId,
  NodeId,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { CodexProviderCapabilities } from "./Adapters/CodexAdapterSupport.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";

const driver = ProviderDriverKind.make("codex");

const providerInstanceId = ProviderInstanceId.make("codex");

const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
} satisfies ModelSelection;

function makeProjection(input: {
  readonly now: DateTime.Utc;
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnId: ProviderTurnId;
  readonly attemptId: RunAttemptId;
}): OrchestrationV2ThreadProjection {
  const runId = RunId.make("run:restart-session");
  const nodeId = NodeId.make("node:restart-session");
  return {
    thread: {
      createdBy: "user",
      creationSource: "web",
      id: input.threadId,
      projectId: ProjectId.make("project:restart-session"),
      title: "Restart session",
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: "/workspace",
      activeProviderThreadId: input.providerThread.id,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: input.threadId,
      },
      forkedFrom: null,
      createdAt: input.now,
      updatedAt: input.now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: [],
    attempts: [
      {
        id: input.attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId: nodeId,
        providerInstanceId,
        providerThreadId: input.providerThread.id,
        providerTurnId: input.providerTurnId,
        reason: "initial",
        status: "superseded",
        startedAt: input.now,
        completedAt: input.now,
      },
    ],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [input.providerThread],
    providerTurns: [
      {
        id: input.providerTurnId,
        providerThreadId: input.providerThread.id,
        nodeId,
        runAttemptId: input.attemptId,
        nativeTurnRef: {
          driver,
          nativeId: "native-turn:restart-session",
          strength: "strong",
        },
        ordinal: 1,
        status: "running",
        startedAt: input.now,
        completedAt: null,
      },
    ],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: input.now,
  };
}

it.effect.each(["human", "agent", "scheduled", "coalesced", "slash"] as const)(
  "steers a %s message with its original send time only in provider text",
  (kind) =>
    Effect.gen(function* () {
      const now = DateTime.makeUnsafe("2026-11-11T12:00:00Z");
      const createdAt = DateTime.makeUnsafe("2026-11-10T22:49:34.987Z");
      const threadId = ThreadId.make("thread:timestamp");
      const runId = RunId.make("run:timestamp");
      const providerThreadId = ProviderThreadId.make("provider-thread:timestamp");
      const providerTurnId = ProviderTurnId.make("provider-turn:timestamp");
      const providerSessionId = ProviderSessionId.make("provider-session:timestamp");
      const attemptId = RunAttemptId.make("attempt:timestamp");
      const providerThread: OrchestrationV2ProviderThread = {
        id: providerThreadId,
        driver,
        providerInstanceId,
        providerSessionId,
        appThreadId: threadId,
        ownerNodeId: null,
        nativeThreadRef: null,
        nativeConversationHeadRef: null,
        status: "active",
        firstRunOrdinal: 1,
        lastRunOrdinal: 1,
        handoffIds: [],
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
      };
      const projection = makeProjection({
        now,
        threadId,
        providerThread,
        providerTurnId,
        attemptId,
      });
      const text =
        kind === "slash"
          ? "/skill task"
          : kind === "coalesced"
            ? "Reviewer A:\nfirst finding\n\nReviewer B:\nsecond finding"
            : "follow up";
      const message: OrchestrationV2ThreadProjection["messages"][number] = {
        id: MessageId.make("message:timestamp"),
        threadId,
        runId,
        nodeId: null,
        role: "user",
        text,
        attachments: [
          {
            id: ChatAttachmentId.make("attachment_timestamp"),
            type: "image",
            name: "image.png",
            mimeType: "image/png",
            sizeBytes: 42,
          },
        ],
        streaming: false,
        createdBy: kind === "human" || kind === "slash" ? "user" : "agent",
        creationSource: "server",
        createdAt,
        updatedAt: now,
        ...(kind === "agent" ? { senderThreadId: ThreadId.make("sender:timestamp") } : {}),
        ...(kind === "scheduled"
          ? { scheduledTaskId: ScheduledTaskId.make("schedule:timestamp") }
          : {}),
      };
      const run: OrchestrationV2ThreadProjection["runs"][number] = {
        id: runId,
        threadId,
        ordinal: 1,
        providerInstanceId,
        modelSelection,
        providerThreadId,
        userMessageId: message.id,
        rootNodeId: null,
        activeAttemptId: attemptId,
        status: "running",
        requestedAt: now,
        startedAt: now,
        completedAt: null,
        checkpointId: null,
        contextHandoffId: null,
      };
      const received: ProviderAdapter.ProviderAdapterSteerInput[] = [];
      const runtime: ProviderAdapter.ProviderAdapterSessionRuntime = {
        instanceId: providerInstanceId,
        driver,
        providerSessionId,
        providerSession: {
          id: providerSessionId,
          driver,
          providerInstanceId,
          status: "running",
          cwd: "/workspace",
          model: modelSelection.model,
          capabilities: CodexProviderCapabilities,
          createdAt: now,
          updatedAt: now,
          lastError: null,
        },
        events: Stream.empty,
        steerTurn: (input) =>
          Effect.sync(() => {
            received.push(input);
          }),
        ensureThread: () => Effect.die("unused"),
        resumeThread: () => Effect.die("unused"),
        startTurn: () => Effect.die("unused"),
        interruptTurn: () => Effect.die("unused"),
        respondToRuntimeRequest: () => Effect.die("unused"),
        readThreadSnapshot: () => Effect.die("unused"),
        rollbackThread: () => Effect.die("unused"),
        forkThread: () => Effect.die("unused"),
      };
      const layer = ProviderTurnControlService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(EventSink.EventSinkV2)({}),
            McpAppModelContext.layerEmpty,
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getProviderControlContext: () =>
                Effect.succeed({
                  providerThread,
                  providerTurn: { ...projection.providerTurns[0]!, status: "running" },
                  attempt: undefined,
                  message,
                  run,
                }),
            }),
            Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
              get: () => Effect.succeedSome(runtime),
            }),
          ),
        ),
      );
      yield* Effect.gen(function* () {
        const control = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
        const target = {
          threadId,
          providerSessionId,
          providerThreadId,
          providerTurnId,
          messageId: message.id,
        };
        yield* control.steer(target);
        yield* control.steer(target);
      }).pipe(Effect.provide(layer));
      const sent = DateTime.toDateUtc(createdAt);
      const timestamp = DateTime.formatIso(
        DateTime.add(createdAt, { minutes: -sent.getTimezoneOffset() }),
      ).slice(0, 19);
      const senderLine =
        kind === "human"
          ? "[T3] Sent from: unknown device. A human sent this message."
          : kind === "agent"
            ? "[T3] Automatic message from the agent in thread sender:timestamp. No human sent this message."
            : kind === "scheduled"
              ? "[T3] Automatic message from a scheduled task. No human sent this message."
              : "[T3] Automatic message from T3 Code. No human sent this message.";
      const expected = kind === "slash" ? text : `${timestamp}: ${text}\n\n${senderLine}`;
      assert.deepEqual(
        received.map((input) => input.message.text),
        [expected, expected],
      );
      assert.strictEqual(received[0]?.message.attachments, message.attachments);
      assert.equal(received[0]?.message.senderThreadId, message.senderThreadId);
      assert.equal(received[0]?.message.scheduledTaskId, message.scheduledTaskId);
      assert.equal(message.text, text);
    }),
);
