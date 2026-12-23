import * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import { beforeEach, vi } from "vite-plus/test";
import type {
  ElicitationRequest,
  SDKMessage,
  SDKResultMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ClaudeSettings,
  EnvironmentId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2PendingBackgroundTask,
  OrchestrationV2ProviderThread,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ServerSettings from "../../serverSettings.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { type ClaudeModelCatalog } from "../../provider/ClaudeModelCatalog.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ClaudeAdapterV2 from "./ClaudeAdapter.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";

vi.mock("@anthropic-ai/claude-agent-sdk", async (importOriginal) => ({
  ...(await importOriginal<typeof ClaudeSdk>()),
  resolveSettings: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(ClaudeSdk.resolveSettings).mockReset().mockResolvedValue({
    effective: {},
    provenance: {},
    sources: [],
  });
});

const DEFAULT_CLAUDE_SETTINGS = Schema.decodeSync(ClaudeSettings)({});

const CLAUDE_TEST_MODEL_SELECTION = {
  instanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
  model: "claude-sonnet-4-6",
  options: [{ id: "effort", value: "ultrathink" }],
} satisfies ModelSelection;

const CLAUDE_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

function makeClaudeTestAppThread(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly title?: string;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: ProjectId.make(`project-${input.threadId}`),
    title: input.title ?? "Claude attachment test",
    providerInstanceId: ProviderInstanceId.make(ClaudeAdapterV2.CLAUDE_PROVIDER),
    modelSelection: CLAUDE_TEST_MODEL_SELECTION,
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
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
  };
}

function makeClaudeTestTurnInput(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly attemptId: RunAttemptId;
  readonly text: string;
  readonly attachments: ProviderAdapter.ProviderAdapterTurnInput["message"]["attachments"];
  readonly providerTurnOrdinal?: number;
  readonly nativeThreadHasTurns?: boolean;
  readonly title?: string;
  readonly messageCreatedBy?: ProviderAdapter.ProviderAdapterTurnInput["message"]["createdBy"];
  readonly messageCreationSource?: ProviderAdapter.ProviderAdapterTurnInput["message"]["creationSource"];
  readonly modelSelection?: ModelSelection;
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterRuntimePolicy;
}): ProviderAdapter.ProviderAdapterTurnInput {
  return {
    appThread: makeClaudeTestAppThread(input),
    threadId: input.threadId,
    runId: RunId.make(`run-${input.attemptId}`),
    runOrdinal: 1,
    providerTurnOrdinal: input.providerTurnOrdinal ?? 1,
    ...(input.nativeThreadHasTurns === undefined
      ? {}
      : { nativeThreadHasTurns: input.nativeThreadHasTurns }),
    attemptId: input.attemptId,
    rootNodeId: NodeId.make(`node-${input.attemptId}`),
    providerThread: input.providerThread,
    message: {
      createdBy: input.messageCreatedBy ?? "user",
      creationSource: input.messageCreationSource ?? "web",
      messageId: MessageId.make(`message-${input.attemptId}`),
      text: input.text,
      attachments: input.attachments,
    },
    modelSelection: input.modelSelection ?? CLAUDE_TEST_MODEL_SELECTION,
    runtimePolicy: input.runtimePolicy ?? CLAUDE_TEST_RUNTIME_POLICY,
  };
}

describe("ClaudeAdapterV2 background wake turns", () => {
  const WAKE_NATIVE_SESSION = "native-thread-claude-wake";
  const WAKE_TASK_ID = "bdqirlcyw";
  const WAKE_TOOL_USE_ID = "toolu_01Rs6JNNf5SqHRxpq5DeJHrW";
  const WAKE_TASK_DESCRIPTION = "Background sleep test";
  const WAKE_SUMMARY = 'Background command "Background sleep test" completed (exit code 0)';
  const WAKE_ASSISTANT_TEXT = "WAKE_DONE";
  const WAKE_RESULT_TEXT = "WAKE_DONE";

  function claudeSdkFrame(frame: unknown): SDKMessage {
    if (
      typeof frame !== "object" ||
      frame === null ||
      typeof Reflect.get(frame, "type") !== "string"
    ) {
      throw new Error("Frame is not a Claude Agent SDK message.");
    }
    return frame as SDKMessage;
  }

  const wakeTaskStarted = claudeSdkFrame({
    type: "system",
    subtype: "task_started",
    task_id: WAKE_TASK_ID,
    tool_use_id: WAKE_TOOL_USE_ID,
    description: WAKE_TASK_DESCRIPTION,
    is_backgrounded: true,
    task_type: "local_bash",
    uuid: "00000000-0000-4000-8000-000000000101",
    session_id: WAKE_NATIVE_SESSION,
  });
  const makeAssistantTextFrame = (input: {
    readonly uuid: string;
    readonly text: string;
    readonly model?: string;
  }) =>
    claudeSdkFrame({
      type: "assistant",
      message: {
        model: input.model ?? "claude-sonnet-4-6",
        id: `msg_${input.uuid}`,
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: input.text }],
        stop_reason: null,
        stop_sequence: null,
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_creation_input_tokens: 0,
          cache_read_input_tokens: 0,
        },
      },
      parent_tool_use_id: null,
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
    });

  const makeResultFrame = (input: {
    readonly uuid: string;
    readonly result: string;
    readonly numTurns?: number;
    readonly origin?: { readonly kind: "task-notification" };
    readonly subtype?: string;
    readonly isError?: boolean;
    readonly errors?: ReadonlyArray<string>;
    readonly apiErrorStatus?: number;
    // null omits the field, as the CLI does on a zero-turn result.
    readonly terminalReason?: SDKResultMessage["terminal_reason"] | null;
    readonly usage?: {
      readonly input_tokens: number;
      readonly output_tokens: number;
      readonly cache_creation_input_tokens: number;
      readonly cache_read_input_tokens: number;
    };
    readonly modelUsage?: SDKResultMessage["modelUsage"];
  }) =>
    claudeSdkFrame({
      type: "result",
      subtype: input.subtype ?? "success",
      duration_ms: 10,
      duration_api_ms: 10,
      is_error: input.isError ?? false,
      num_turns: input.numTurns ?? 1,
      result: input.result,
      stop_reason: "end_turn",
      total_cost_usd: 0,
      usage: input.usage ?? {
        input_tokens: 1,
        output_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      modelUsage: input.modelUsage ?? {},
      permission_denials: [],
      uuid: input.uuid,
      session_id: WAKE_NATIVE_SESSION,
      ...(input.origin === undefined ? {} : { origin: input.origin }),
      ...(input.errors === undefined ? {} : { errors: input.errors }),
      ...(input.apiErrorStatus === undefined ? {} : { api_error_status: input.apiErrorStatus }),
      ...(input.terminalReason === null
        ? {}
        : { terminal_reason: input.terminalReason ?? "completed" }),
    });
  const turnOneResult = makeResultFrame({
    uuid: "00000000-0000-4000-8000-000000000102",
    result: "Kicked off the build in the background.",
  });
  const wakeNotification = claudeSdkFrame({
    type: "system",
    subtype: "task_notification",
    task_id: WAKE_TASK_ID,
    tool_use_id: WAKE_TOOL_USE_ID,
    status: "completed",
    output_file: `/tmp/claude-replay/tasks/${WAKE_TASK_ID}.output`,
    summary: WAKE_SUMMARY,
    uuid: "00000000-0000-4000-8000-000000000103",
    session_id: WAKE_NATIVE_SESSION,
  });
  const wakeAssistant = makeAssistantTextFrame({
    uuid: "00000000-0000-4000-8000-000000000107",
    text: WAKE_ASSISTANT_TEXT,
  });

  const wakeResult = makeResultFrame({
    uuid: "00000000-0000-4000-8000-000000000104",
    result: WAKE_RESULT_TEXT,
    origin: { kind: "task-notification" },
  });

  // Harnesses notify after every recorded event, continuation, or prompt, so a
  // wait re-checks exactly when the state it reads changes. Subscribing before
  // the first check means a change that lands in between is not lost.
  const makeChangeSignal = Effect.gen(function* () {
    const changes = yield* PubSub.unbounded<void>();
    const until = (predicate: () => boolean): Effect.Effect<void> =>
      Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* PubSub.subscribe(changes);
          while (!predicate()) yield* PubSub.take(subscription);
        }),
      );
    return { notify: PubSub.publish(changes, undefined), until };
  });

  const makeWakeHarnessWithOptions = (options?: {
    readonly close?: (sdkMessages: Queue.Queue<SDKMessage>) => Effect.Effect<void>;
    readonly interrupt?: Effect.Effect<void, ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError>;
    readonly sendNow?: NonNullable<ClaudeAdapterV2.ClaudeAgentSdkQuerySession["sendNow"]>;
    readonly setPermissionMode?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["setPermissionMode"];
    readonly setModel?: (
      model: string,
      offerAndWait: (message: SDKMessage) => Effect.Effect<void>,
    ) => Effect.Effect<void>;
    readonly renameSession?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["renameSession"];
    readonly applyFlagSettings?: ClaudeAdapterV2.ClaudeAgentSdkQuerySession["applyFlagSettings"];
    readonly stopTask?: (
      taskId: string,
    ) => Effect.Effect<void, ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError>;
    readonly backgroundTasks?: (
      toolUseId: string,
    ) => Effect.Effect<boolean, ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError>;
    readonly mcp?: Pick<
      ClaudeAdapterV2.ClaudeAgentSdkQuerySession,
      "mcpServerStatus" | "readMcpResource" | "callMcpTool"
    > &
      Partial<Pick<ClaudeAdapterV2.ClaudeAgentSdkQuerySession, "listPermissionRules">>;
    readonly environment?: NodeJS.ProcessEnv;
    readonly onSessionInit?: (cwd: string) => Effect.Effect<void>;
    readonly subagentLaunchToolUseId?: string;
    readonly subagentModel?: string;
    readonly nativeSessionId?: string;
    readonly settings?: ClaudeSettings;
    readonly modelCatalog?: Effect.Effect<ClaudeModelCatalog>;
    readonly freshQueueOnReopen?: boolean;
    readonly forkSession?: ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerShape["forkSession"];
    readonly allocateSessionId?: Effect.Effect<string>;
    readonly offer?: (message: SDKUserMessage) => Effect.Effect<void>;
    readonly promptSuggestions?: boolean;
    readonly routeModelCatalog?: ClaudeAdapterV2.ClaudeAdapterOptions["routeModelCatalog"];
  }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-claude-v2-wake-",
      });
      const sdkMessages = yield* Queue.unbounded<SDKMessage>();
      const processQueues: Array<Queue.Queue<SDKMessage>> = [];
      const processedMessages = new WeakMap<SDKMessage, Deferred.Deferred<void>>();
      const offerAndWait = Effect.fnUntraced(function* (
        message: SDKMessage,
        offered?: Deferred.Deferred<void>,
      ) {
        const processed = yield* Deferred.make<void>();
        processedMessages.set(message, processed);
        yield* Queue.offer(processQueues.at(-1) ?? sdkMessages, message);
        if (offered !== undefined) yield* Deferred.succeed(offered, undefined);
        yield* Deferred.await(processed);
      });
      const changes = yield* makeChangeSignal;
      const offeredMessages: Array<SDKUserMessage> = [];
      const permissionModeChanges: Array<string> = [];
      const renameCalls: Array<string> = [];
      const liveSelectionChanges: Array<unknown> = [];
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      const continuationReceipts =
        yield* Queue.unbounded<ProviderContinuationRequests.ProviderContinuationRequest>();
      const terminalReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterEvent, { type: "turn.terminal" }>
        >();
      const subagentReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterEvent, { type: "subagent.updated" }>
        >();
      const systemNoticeReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterEvent, { type: "turn_item.updated" }>
        >();
      const runtimeRequestReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterEvent, { type: "runtime_request.updated" }>
        >();
      const planReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterEvent, { type: "plan.updated" }>
        >();
      const providerThreadReceipts =
        yield* Queue.unbounded<
          Extract<ProviderAdapter.ProviderAdapterEvent, { type: "provider_thread.updated" }>
        >();
      let openedOptions: ClaudeAdapterV2.ClaudeAgentSdkQueryOptions | undefined;
      const adapter = yield* ClaudeAdapterV2.makeClaudeAdapter({
        instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: options?.settings ?? DEFAULT_CLAUDE_SETTINGS,
        ...(options?.modelCatalog === undefined ? {} : { modelCatalog: options.modelCatalog }),
        environment: options?.environment ?? {},
        attachmentsDir,
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator,
        ...(options?.onSessionInit ? { onSessionInit: options.onSessionInit } : {}),
        ...(options?.routeModelCatalog ? { routeModelCatalog: options.routeModelCatalog } : {}),
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }).pipe(
              Effect.andThen(Queue.offer(continuationReceipts, request)),
              Effect.andThen(changes.notify),
            ),
        },
        queryRunner: {
          allocateSessionId:
            options?.allocateSessionId ??
            Effect.succeed(options?.nativeSessionId ?? WAKE_NATIVE_SESSION),
          open: (input) =>
            Effect.gen(function* () {
              openedOptions = input.options;
              const processMessages =
                options?.freshQueueOnReopen === true && processQueues.length > 0
                  ? yield* Queue.unbounded<SDKMessage>()
                  : sdkMessages;
              const messages = Stream.fromQueue(processMessages).pipe(
                Stream.flatMap((message) =>
                  Stream.make(message).pipe(
                    Stream.concat(
                      Stream.fromEffect(
                        Effect.suspend(() => {
                          const processed = processedMessages.get(message);
                          return processed === undefined
                            ? Effect.void
                            : Deferred.succeed(processed, undefined);
                        }),
                      ).pipe(Stream.drain),
                    ),
                  ),
                ),
              );
              if (options?.freshQueueOnReopen === true && processQueues.length > 0) {
                processQueues.push(processMessages);
                return {
                  messages,
                  offer: (message: SDKUserMessage) =>
                    Effect.sync(() => {
                      offeredMessages.push(message);
                    }).pipe(Effect.andThen(changes.notify)),
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  setPermissionMode: (mode) =>
                    Effect.sync(() => {
                      permissionModeChanges.push(mode);
                    }).pipe(
                      Effect.andThen(() => options?.setPermissionMode?.(mode) ?? Effect.void),
                    ),
                  renameSession: (title) =>
                    Effect.sync(() => {
                      renameCalls.push(title);
                    }).pipe(Effect.andThen(() => options?.renameSession?.(title) ?? Effect.void)),
                  backgroundTasks: options?.backgroundTasks ?? (() => Effect.succeed(false)),
                  mcpServerStatus: options?.mcp?.mcpServerStatus ?? Effect.succeed([]),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  stopTask: options?.stopTask ?? (() => Effect.void),
                  interrupt: Effect.void,
                  close: Queue.shutdown(processMessages),
                };
              }
              processQueues.push(sdkMessages);
              return {
                messages,
                offer: (message) =>
                  Effect.sync(() => {
                    offeredMessages.push(message);
                  }).pipe(
                    Effect.andThen(changes.notify),
                    Effect.andThen(options?.offer?.(message) ?? Effect.void),
                  ),
                setModel: (model) =>
                  Effect.sync(() => {
                    liveSelectionChanges.push({ model });
                  }).pipe(
                    Effect.andThen(() => options?.setModel?.(model, offerAndWait) ?? Effect.void),
                  ),
                applyFlagSettings: (settings) =>
                  Effect.sync(() => {
                    liveSelectionChanges.push(settings);
                  }).pipe(
                    Effect.andThen(() => options?.applyFlagSettings?.(settings) ?? Effect.void),
                  ),
                setPermissionMode: (mode) =>
                  Effect.sync(() => {
                    permissionModeChanges.push(mode);
                  }).pipe(Effect.andThen(() => options?.setPermissionMode?.(mode) ?? Effect.void)),
                renameSession: (title) =>
                  Effect.sync(() => {
                    renameCalls.push(title);
                  }).pipe(Effect.andThen(() => options?.renameSession?.(title) ?? Effect.void)),
                backgroundTasks: options?.backgroundTasks ?? (() => Effect.succeed(false)),
                mcpServerStatus: options?.mcp?.mcpServerStatus ?? Effect.succeed([]),
                readMcpResource:
                  options?.mcp?.readMcpResource ??
                  (() => Effect.die("unexpected MCP resource read")),
                callMcpTool:
                  options?.mcp?.callMcpTool ?? (() => Effect.die("unexpected MCP tool call")),
                mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                listPermissionRules: options?.mcp?.listPermissionRules ?? Effect.succeed([]),
                stopTask: options?.stopTask ?? (() => Effect.void),
                interrupt: options?.interrupt ?? Effect.void,
                ...(options?.sendNow === undefined ? {} : { sendNow: options.sendNow }),
                close: options?.close?.(sdkMessages) ?? Effect.void,
              };
            }),
          forkSession: options?.forkSession ?? (() => Effect.die("unused forkSession")),
          subagentLaunchToolUseId: () => Effect.succeed(options?.subagentLaunchToolUseId ?? null),
          subagentModel: () => Effect.succeed(options?.subagentModel ?? null),
          assertComplete: Effect.void,
        },
      });
      const threadId = ThreadId.make("thread-claude-wake");
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId: ProviderSessionId.make("provider-session-claude-wake"),
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
        promptSuggestions: Effect.succeed(options?.promptSuggestions === true),
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CLAUDE_TEST_MODEL_SELECTION,
        runtimePolicy: CLAUDE_TEST_RUNTIME_POLICY,
      });
      const events: Array<ProviderAdapter.ProviderAdapterEvent> = [];
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            events.push(event);
            if (event.type === "subagent.updated") {
              yield* Queue.offer(subagentReceipts, event);
            }
            if (event.type === "turn.terminal") {
              yield* Queue.offer(terminalReceipts, event);
            }
            if (event.type === "runtime_request.updated") {
              yield* Queue.offer(runtimeRequestReceipts, event);
            }
            if (event.type === "plan.updated") {
              yield* Queue.offer(planReceipts, event);
            }
            if (event.type === "provider_thread.updated") {
              yield* Queue.offer(providerThreadReceipts, event);
            }
            if (event.type === "turn_item.updated" && event.turnItem.type === "system_notice") {
              yield* Queue.offer(systemNoticeReceipts, event);
            }
            yield* changes.notify;
          }),
        ),
        Effect.forkScoped,
      );
      if (runtime.hasPendingBackgroundWork === undefined) {
        throw new Error("Claude adapter runtime must expose hasPendingBackgroundWork.");
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const terminalEvents = () =>
        events.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterEvent, { type: "turn.terminal" }> =>
            event.type === "turn.terminal",
        );
      return {
        adapter,
        attachmentsDir,
        runtime,
        providerThread,
        threadId,
        sdkMessages,
        processQueues,
        offerAndWait,
        offeredMessages,
        promptUuid: (index: number) => {
          const uuid = offeredMessages[index]?.uuid;
          if (uuid === undefined) throw new Error(`No prompt offered at index ${index}.`);
          return uuid;
        },
        permissionModeChanges,
        renameCalls,
        liveSelectionChanges,
        continuationRequests,
        continuationReceipts,
        events,
        terminalReceipts,
        subagentReceipts,
        systemNoticeReceipts,
        runtimeRequestReceipts,
        planReceipts,
        providerThreadReceipts,
        getOpenedOptions: () => openedOptions,
        terminalEvents,
        hasPendingBackgroundWork,
        until: changes.until,
        awaitTerminal: (count: number) => changes.until(() => terminalEvents().length >= count),
        awaitContinuation: (count: number) =>
          changes.until(() => continuationRequests.length >= count),
      };
    });
  const makeWakeHarness = makeWakeHarnessWithOptions();

  it.effect.each([false, true])(
    "resumes the same session in a fresh process with a continuation prompt when needed, buffered: %s",
    (buffered) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarnessWithOptions({
          freshQueueOnReopen: true,
          close: (queue) => Queue.shutdown(queue),
        });
        const input = makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: DateTime.makeUnsafe(0),
          attemptId: RunAttemptId.make("native-resume"),
          text: "Initial task",
          attachments: [],
          providerTurnOrdinal: 1,
        });
        yield* harness.runtime.startTurn(input);
        yield* harness.offerAndWait(turnOneResult);
        yield* Queue.take(harness.terminalReceipts);
        if (buffered) {
          yield* harness.offerAndWait(wakeAssistant);
          yield* harness.offerAndWait(wakeResult);
        }
        const { message, ...turn } = input;
        yield* harness.runtime.resumeTurn!({
          ...turn,
          providerTurnOrdinal: 2,
          messageId: message.messageId,
        });
        assert.equal(harness.processQueues.length, 2);
        assert.equal(
          harness.getOpenedOptions()?.resume,
          harness.providerThread.nativeThreadRef?.nativeId,
        );
        if (buffered) {
          assert.equal(harness.offeredMessages.length, 1);
        } else {
          assert.equal(
            harness.offeredMessages.at(-1)?.message.content,
            "Continue from where you left off.",
          );
          yield* harness.offerAndWait(turnOneResult);
        }
        yield* Queue.take(harness.terminalReceipts);
        assert.equal(harness.terminalEvents().length, 2);
        if (buffered) {
          assert.isTrue(
            harness.events.some(
              (event) =>
                event.type === "turn_item.updated" &&
                event.turnItem.type === "assistant_message" &&
                event.turnItem.text === WAKE_ASSISTANT_TEXT,
            ),
          );
        }
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer).pipe(
            Layer.provideMerge(NodeCrypto.layer),
          ),
        ),
      ),
  );

  it.effect("offers Send now for a steer into a turn resumed in a fresh process", () =>
    Effect.gen(function* () {
      const harness = yield* makeWakeHarnessWithOptions({
        freshQueueOnReopen: true,
        close: (queue) => Queue.shutdown(queue),
      });
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const input = makeClaudeTestTurnInput({
        threadId: harness.threadId,
        providerThread: harness.providerThread,
        now: DateTime.makeUnsafe(0),
        attemptId: RunAttemptId.make("resumed-steer-1"),
        text: "Initial task",
        attachments: [],
        providerTurnOrdinal: 1,
      });
      yield* harness.runtime.startTurn(input);
      yield* harness.offerAndWait(turnOneResult);
      yield* Queue.take(harness.terminalReceipts);
      const { message, ...turn } = input;
      const resumedAttemptId = RunAttemptId.make("resumed-steer-2");
      yield* harness.runtime.resumeTurn!({
        ...turn,
        attemptId: resumedAttemptId,
        providerTurnOrdinal: 2,
        messageId: message.messageId,
      });
      const resumePrompt = harness.offeredMessages.at(-1);
      assert.equal(resumePrompt?.message.content, "Continue from where you left off.");
      yield* harness.offerAndWait(
        claudeSdkFrame({
          type: "assistant",
          uuid: "00000000-0000-4000-8000-000000015801",
          session_id: WAKE_NATIVE_SESSION,
          parent_tool_use_id: null,
          user_message_uuids: [resumePrompt?.uuid],
          message: {
            id: "msg_resumed_steer_bash",
            type: "message",
            role: "assistant",
            model: "claude-sonnet-4-6",
            content: [
              {
                type: "tool_use",
                id: "toolu-resumed-steer-bash",
                name: "Bash",
                input: { command: "sleep 60" },
              },
            ],
          },
        }),
      );
      yield* harness.runtime.steerTurn({
        threadId: harness.threadId,
        runId: input.runId,
        providerThread: harness.providerThread,
        providerTurnId: idAllocator.derive.providerTurn({
          driver: ClaudeAdapterV2.CLAUDE_PROVIDER,
          nativeTurnId: `turn:${resumedAttemptId}`,
        }),
        message: {
          createdBy: "user",
          creationSource: "web",
          messageId: MessageId.make("resumed-steer"),
          text: "Stop and do this instead.",
          attachments: [],
        },
      });
      const isPendingSteer = (event: (typeof harness.events)[number]) =>
        event.type === "steer.updated" &&
        event.messageId === MessageId.make("resumed-steer") &&
        event.status === "pending";
      yield* harness.until(() => harness.events.some(isPendingSteer));
      const pending = harness.events.find(isPendingSteer);
      assert.isTrue(pending?.type === "steer.updated" && pending.canSendNow === true);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer).pipe(
          Layer.provideMerge(NodeCrypto.layer),
        ),
      ),
    ),
  );

  describe("Claude settings restrictions", () => {
    it.effect("denies restricted Full access tools and follows policy across turns", () =>
      Effect.gen(function* () {
        const resolveSettings = vi
          .mocked(ClaudeSdk.resolveSettings)
          .mockImplementation(async (options) => ({
            effective:
              options?.cwd === "/unrestricted"
                ? {}
                : {
                    permissions: {
                      disableBypassPermissionsMode: "disable",
                      ...(options?.cwd === "/restricted-worktree"
                        ? { disableAutoMode: "disable" as const }
                        : {}),
                    },
                  },
            provenance: {},
            sources: [],
          }));
        const harness = yield* makeWakeHarnessWithOptions({
          close: Queue.shutdown,
          freshQueueOnReopen: true,
          setPermissionMode: (mode) =>
            mode === "bypassPermissions"
              ? Effect.fail(
                  new ClaudeAdapterV2.ClaudeAgentSdkQueryRunnerError({
                    method: "setPermissionMode",
                    cause: new Error(
                      "Cannot set permission mode to bypassPermissions because it is disabled by settings or configuration",
                    ),
                  }),
                )
              : Effect.void,
        });
        const now = yield* DateTime.now;
        let ordinal = 0;
        const start = (cwd: string, runtimeMode: "full-access" | "auto" = "full-access") =>
          harness.runtime.startTurn(
            makeClaudeTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now,
              attemptId: RunAttemptId.make(`attempt-policy-${++ordinal}`),
              providerTurnOrdinal: ordinal,
              text: "Run git status.",
              attachments: [],
              runtimePolicy: ProviderAdapter.ProviderAdapterRuntimePolicy.make({
                runtimeMode,
                interactionMode: "default",
                cwd,
              }),
            }),
          );
        const finish = Effect.gen(function* () {
          yield* harness.offerAndWait(
            makeResultFrame({ uuid: `policy-result-${ordinal}`, result: "Done." }),
          );
          yield* Queue.take(harness.terminalReceipts);
        });
        const notices = () =>
          harness.events.filter(
            (event) =>
              event.type === "turn_item.updated" && event.turnItem.type === "system_notice",
          );

        yield* start("/restricted-worktree", "auto");
        assert.equal(harness.getOpenedOptions()?.permissionMode, "auto");
        yield* finish;
        assert.equal(notices().length, 0);
        assert.equal(resolveSettings.mock.calls.length, 0);

        const assertDeniedWithoutRequest = Effect.fnUntraced(function* (
          toolUseID: string,
          decisionReason?: string,
        ) {
          const decision = yield* Effect.promise(() =>
            harness.getOpenedOptions()!.canUseTool!(
              "Bash",
              { command: "git status" },
              {
                signal: new AbortController().signal,
                toolUseID,
                requestId: `request-${toolUseID}`,
                ...(decisionReason === undefined ? {} : { decisionReason }),
              },
            ),
          ).pipe(Effect.forkScoped);
          const first = yield* Effect.raceFirst(
            Queue.take(harness.runtimeRequestReceipts).pipe(
              Effect.as({ type: "request" } as const),
            ),
            Fiber.join(decision).pipe(
              Effect.map((result) => ({ type: "decision", result }) as const),
            ),
          );
          assert.equal(first.type, "decision", `${toolUseID} must not prompt in Full access`);
          if (first.type === "decision") {
            assert.equal(first.result?.behavior, "deny");
            if (first.result?.behavior === "deny") {
              assert.include(first.result.message, "HomuCode automatically refused");
            }
          }
        });

        yield* start("/restricted");
        const openedOptions = harness.getOpenedOptions()!;
        const hook = openedOptions.hooks?.PermissionRequest?.[0]?.hooks[0];
        assert.isFunction(hook);
        const hookResult = yield* Effect.promise(() =>
          hook!(
            {
              hook_event_name: "PermissionRequest",
              session_id: WAKE_NATIVE_SESSION,
              transcript_path: "/tmp/claude.jsonl",
              cwd: "/restricted",
              tool_name: "Bash",
              tool_input: { command: "git status" },
            },
            "policy-command",
            { signal: new AbortController().signal },
          ),
        );
        assert.deepInclude(hookResult, {
          hookSpecificOutput: {
            hookEventName: "PermissionRequest",
            decision: {
              behavior: "deny",
              message:
                "HomuCode automatically refused this tool because Claude Code requires approval and Full access turns do not prompt for approvals.",
            },
          },
        });
        yield* assertDeniedWithoutRequest("policy-command");
        assert.equal(openedOptions.permissionMode, "auto");
        assert.isUndefined(openedOptions.allowDangerouslySkipPermissions);

        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "status",
            status: null,
            permissionMode: "plan",
            uuid: "policy-enter-plan",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* finish;
        assert.equal(notices().length, 1);
        yield* start("/restricted");
        assert.strictEqual(harness.getOpenedOptions(), openedOptions);
        assert.deepEqual(harness.permissionModeChanges, ["auto"]);
        assert.equal(resolveSettings.mock.calls.length, 1);
        yield* finish;

        yield* start("/restricted-worktree");
        assert.equal(harness.getOpenedOptions()?.permissionMode, "default");
        assert.isUndefined(harness.getOpenedOptions()?.allowDangerouslySkipPermissions);
        assert.equal(resolveSettings.mock.calls.length, 2);
        yield* finish;

        yield* start("/unrestricted");
        assert.equal(harness.getOpenedOptions()?.permissionMode, "bypassPermissions");
        assert.equal(harness.getOpenedOptions()?.allowDangerouslySkipPermissions, true);
        // Handle forwarded requests before queued init/status frames arrive.
        for (const { phase, frame } of [
          {
            phase: "init",
            frame: claudeSdkFrame({
              type: "system",
              subtype: "init",
              permissionMode: "bypassPermissions",
              uuid: "policy-cli-init",
              session_id: WAKE_NATIVE_SESSION,
            }),
          },
          {
            phase: "status",
            frame: claudeSdkFrame({
              type: "system",
              subtype: "status",
              status: null,
              permissionMode: "default",
              uuid: "policy-cli-downgrade",
              session_id: WAKE_NATIVE_SESSION,
            }),
          },
        ]) {
          yield* assertDeniedWithoutRequest(`forwarded-before-${phase}`);
          yield* harness.offerAndWait(frame);
        }
        yield* assertDeniedWithoutRequest(
          "safety-check-after-downgrade",
          "Dangerous rm operation not ruled out — the shell may read this command differently than it was parsed",
        );
        yield* finish;
        const unrestrictedOptions = harness.getOpenedOptions();
        yield* start("/unrestricted");
        assert.strictEqual(harness.getOpenedOptions(), unrestrictedOptions);
        assert.deepEqual(
          harness.permissionModeChanges,
          ["auto"],
          "A CLI policy downgrade must not be restored to bypass on the next turn",
        );
        assert.equal(resolveSettings.mock.calls.length, 3);
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "status",
            status: null,
            permissionMode: "plan",
            uuid: "policy-restricted-enter-plan",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* finish;
        assert.equal(notices().length, 1);

        for (const phase of ["restore", "reuse"]) {
          const started = yield* start("/unrestricted").pipe(Effect.exit);
          assert.isTrue(
            Exit.isSuccess(started),
            `A rejected bypass restore must not fail the ${phase} turn`,
          );
          assert.strictEqual(harness.getOpenedOptions(), unrestrictedOptions);
          assert.deepEqual(harness.permissionModeChanges, ["auto", "bypassPermissions", "default"]);
          assert.equal(harness.offeredMessages.length, ordinal);
          yield* assertDeniedWithoutRequest(`forwarded-after-plan-${phase}`);
          yield* finish;
          assert.equal(harness.terminalEvents().at(-1)?.status, "completed");
        }
        assert.equal(notices().length, 1);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer).pipe(
            Layer.provideMerge(NodeCrypto.layer),
          ),
        ),
      ),
    );
  });

  describe("MCP elicitations", () => {
    const testLayer = Layer.mergeAll(
      IdAllocator.layer,
      McpProviderSessions.layer,
      NodeServices.layer,
    );
    const approvalOnly: ElicitationRequest = {
      serverName: "deploys",
      message: "Deploy web to production?",
      mode: "form",
      requestedSchema: { type: "object", properties: {} },
      title: "Deploy",
    };

    const startElicitationTurn = Effect.fnUntraced(function* (
      options?: Parameters<typeof makeWakeHarnessWithOptions>[0],
      runtimeMode: "approval-required" | "full-access" = "approval-required",
    ) {
      const harness = yield* makeWakeHarnessWithOptions(options);
      yield* harness.runtime.startTurn(
        makeClaudeTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("attempt-claude-elicitation"),
          text: "Deploy web.",
          attachments: [],
          runtimePolicy: { ...CLAUDE_TEST_RUNTIME_POLICY, runtimeMode },
        }),
      );
      const onElicitation = harness.getOpenedOptions()?.onElicitation;
      if (onElicitation === undefined) throw new Error("The Claude query has no onElicitation.");
      const runtimeRequests = () =>
        harness.events.flatMap((event) =>
          event.type === "runtime_request.updated" ? [event.runtimeRequest] : [],
        );
      let requestNumber = 0;
      const elicit = (request: ElicitationRequest, signal = new AbortController().signal) =>
        Effect.promise(() =>
          onElicitation(request, { signal, requestId: `sdk-${requestNumber++}` }),
        ).pipe(Effect.forkScoped);
      const awaitCard = Effect.fnUntraced(function* (count: number) {
        const event = yield* Queue.take(harness.runtimeRequestReceipts);
        assert.equal(runtimeRequests().length, count);
        return event.runtimeRequest;
      });
      return { harness, elicit, awaitCard, runtimeRequests };
    });

    it.effect("cancels an MCP approval in Full access without opening a card", () =>
      Effect.gen(function* () {
        const { harness, elicit } = yield* startElicitationTurn(undefined, "full-access");
        const answer = yield* elicit({
          ...approvalOnly,
          requestedSchema: {
            type: "object",
            properties: { confirm: { type: "boolean" } },
            required: ["confirm"],
          },
        });
        const result = yield* Effect.raceFirst(
          Fiber.join(answer),
          Queue.take(harness.runtimeRequestReceipts).pipe(Effect.as(undefined)),
        );
        assert.deepEqual(result, { action: "cancel" });
        const input = {
          hook_event_name: "PostToolUseFailure" as const,
          session_id: WAKE_NATIVE_SESSION,
          transcript_path: "/tmp/claude.jsonl",
          cwd: "/workspace",
          tool_name: "mcp__deploys__deploy",
          tool_input: {},
          tool_use_id: "deploy-tool",
          error: "Approval cancelled.",
          mcp_server: { name: "deploys", source: "project" },
        };
        const hook = harness.getOpenedOptions()?.hooks?.PostToolUseFailure?.[0]?.hooks[0];
        assert.isFunction(hook);
        const giveContext = (name: string) =>
          Effect.promise(() =>
            hook!({ ...input, mcp_server: { ...input.mcp_server, name } }, input.tool_use_id, {
              signal: new AbortController().signal,
            }),
          );
        assert.deepEqual(yield* giveContext("other"), {});
        assert.deepEqual(yield* giveContext("deploys"), {
          hookSpecificOutput: {
            hookEventName: "PostToolUseFailure",
            additionalContext:
              "HomuCode automatically cancelled an approval request from this MCP server because Full access turns do not prompt for approvals.",
          },
        });
        assert.deepEqual(yield* giveContext("deploys"), {});
      }).pipe(Effect.scoped, Effect.provide(testLayer.pipe(Layer.provideMerge(NodeCrypto.layer)))),
    );
  });

  it.effect(
    "keeps a process running a background shell when the thread moves to another project",
    () =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const inProject = (folder: string) =>
          ProviderAdapter.ProviderAdapterRuntimePolicy.make({
            ...CLAUDE_TEST_RUNTIME_POLICY,
            workspace: {
              folders: [{ name: folder, path: `/repos/${folder}`, isGitRepository: true }],
              extraRoots: [`/repos/${folder}`],
            },
          });
        const turn = (
          ordinal: number,
          runtimePolicy: ProviderAdapter.ProviderAdapterRuntimePolicy,
        ) =>
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make(`attempt-moved-project-background:${ordinal}`),
            text: `Request ${ordinal}`,
            attachments: [],
            providerTurnOrdinal: ordinal,
            runtimePolicy,
          });
        yield* harness.runtime.startTurn(turn(1, inProject("api")));
        const originalOptions = harness.getOpenedOptions();
        yield* harness.offerAndWait(wakeTaskStarted);
        yield* harness.offerAndWait(turnOneResult);
        yield* Queue.take(harness.terminalReceipts);
        assert.isTrue(yield* harness.hasPendingBackgroundWork);

        yield* harness.runtime.startTurn(turn(2, inProject("web")));

        assert.strictEqual(harness.getOpenedOptions(), originalOptions);
        assert.lengthOf(harness.offeredMessages, 2);
        assert.isTrue(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer).pipe(
            Layer.provideMerge(NodeCrypto.layer),
          ),
        ),
      ),
  );

  const providerThreadRosterEvents = (
    events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
  ) =>
    events.filter(
      (
        event,
      ): event is Extract<
        ProviderAdapter.ProviderAdapterEvent,
        { type: "provider_thread.updated" }
      > => event.type === "provider_thread.updated",
    );

  it.effect.each([false, true])(
    "uses task_started as an incremental roster fallback, keeps its tool call, and clears internal work on empty snapshot (hold commands: %s)",
    (holdCommands) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const emptyRoster = claudeSdkFrame({
          type: "system",
          subtype: "background_tasks_changed",
          tasks: [],
          uuid: "00000000-0000-4000-8000-000000000202",
          session_id: WAKE_NATIVE_SESSION,
        });

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-roster-fallback"),
            text: "Run the build in the background.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_background_command",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: WAKE_TOOL_USE_ID,
                  name: "Bash",
                  input: {
                    command: "python3 audit.py > audit.log 2>&1",
                    run_in_background: true,
                  },
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "background-command-launch",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(harness.sdkMessages, wakeTaskStarted);
        // Claude moves a long foreground command to the background mid-turn.
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_foreground_command",
              type: "message",
              role: "assistant",
              content: [
                {
                  type: "tool_use",
                  id: "toolu_moved_build",
                  name: "Bash",
                  input: { command: "vp run build" },
                },
              ],
            },
            parent_tool_use_id: null,
            uuid: "foreground-command-launch",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: "moved-build",
            tool_use_id: "toolu_moved_build",
            description: "vp run build",
            is_backgrounded: false,
            task_type: "local_bash",
            uuid: "00000000-0000-4000-8000-000000000205",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "background_tasks_changed",
            tasks: [
              { task_id: WAKE_TASK_ID, task_type: "local_bash", description: "Audit" },
              { task_id: "moved-build", task_type: "local_bash", description: "vp run build" },
            ],
            uuid: "00000000-0000-4000-8000-000000000206",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        // A sleep is a timer the agent ends its turn on, so a restart must wake it.
        const sleeps = [
          ["timer", "sleep 1740; date", true],
          ["computed_timer", "sleep $((29 * 60)); date", true],
          ["quoted_timer", 'sleep "60" && date', true],
          ["single_quoted_timer", "sleep '60'; date", true],
          ["quoted_computed_timer", 'sleep "$((29 * 60))"; date', true],
          ["expanded_timer", 'sleep "${DELAY:-60}"; date', true],
          ["unit_timer", 'sleep 5m && echo "Time to check the build"', true],
          ["fractional_timer", "sleep .5m; date", true],
          ["single_quoted_fractional_timer", "sleep '.5m'; date", true],
          ["quoted_note_timer", 'sleep 60 && echo "Timer finished; check build"', true],
          ["multi_duration_timer", "sleep 1m 30s && printf done", true],
          ["multi_duration_server", "sleep 1m 30s && npm run dev", false],
          ["endless_sleep", "sleep infinity", false],
          ["delayed_server", "sleep 5 && npm run dev", false],
          ["substituted_server", 'sleep 60; echo "$(npm run dev)"', false],
        ] as const;
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "assistant",
            message: {
              model: "claude-sonnet-4-6",
              id: "msg_background_timer",
              type: "message",
              role: "assistant",
              content: sleeps.map(([taskId, command]) => ({
                type: "tool_use",
                id: `toolu_${taskId}`,
                name: "Bash",
                input: { command, run_in_background: true },
              })),
            },
            parent_tool_use_id: null,
            uuid: "background-timer-launch",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        for (const [index, [taskId]] of sleeps.entries()) {
          yield* Queue.offer(
            harness.sdkMessages,
            claudeSdkFrame({
              type: "system",
              subtype: "task_started",
              task_id: taskId,
              tool_use_id: `toolu_${taskId}`,
              description: "Wait before the next check",
              is_backgrounded: true,
              task_type: "local_bash",
              uuid: `00000000-0000-4000-8000-00000000021${index}`,
              session_id: WAKE_NATIVE_SESSION,
            }),
          );
        }
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* harness.awaitTerminal(1);

        const afterStart = providerThreadRosterEvents(harness.events).filter(
          (event) => (event.providerThread.pendingBackgroundTasks?.length ?? 0) > 0,
        );
        assert.isAtLeast(afterStart.length, 1);
        const started = (afterStart.at(-1)?.providerThread.pendingBackgroundTasks ?? [])[0];
        assert.equal(started?.taskId, WAKE_TASK_ID);
        assert.equal(started?.awaited === true, holdCommands);
        assert.equal(started?.nativeItemId, WAKE_TOOL_USE_ID);
        assert.deepEqual(
          (afterStart.at(-1)?.providerThread.pendingBackgroundTasks ?? []).map((task) => [
            task.taskId,
            task.awaited === true,
          ]),
          // Holding background commands holds every one; otherwise only timers are held.
          [
            [WAKE_TASK_ID, holdCommands],
            ["moved-build", holdCommands],
            ...sleeps.map(([taskId, , awaited]) => [taskId, holdCommands || awaited]),
          ],
        );

        const command = harness.events.find(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.type === "command_execution" &&
            event.turnItem.nativeItemRef?.nativeId === WAKE_TOOL_USE_ID,
        );
        assert.equal(command?.type, "turn_item.updated");
        if (command?.type !== "turn_item.updated") return;
        const details = {
          command: "python3 audit.py > audit.log 2>&1",
          itemId: command.turnItem.id,
        };
        assert.deepInclude(afterStart.at(-1)?.providerThread.pendingBackgroundTasks?.[0], details);
        const movedCommand = harness.events.find(
          (event) =>
            event.type === "turn_item.updated" &&
            event.turnItem.nativeItemRef?.nativeId === "toolu_moved_build",
        );
        assert.equal(movedCommand?.type, "turn_item.updated");
        if (movedCommand?.type !== "turn_item.updated") return;
        assert.deepInclude(afterStart.at(-1)?.providerThread.pendingBackgroundTasks?.[1], {
          taskId: "moved-build",
          command: "vp run build",
          itemId: movedCommand.turnItem.id,
        });
        yield* harness.offerAndWait(
          claudeSdkFrame({
            type: "system",
            subtype: "background_tasks_changed",
            tasks: [{ task_id: WAKE_TASK_ID, task_type: "local_bash", description: "Audit" }],
            uuid: "background-command-snapshot",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        assert.deepInclude(
          providerThreadRosterEvents(harness.events).at(-1)?.providerThread
            .pendingBackgroundTasks?.[0],
          details,
        );

        // A foreground command that later moves to the background keeps its tool call too.
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "task_started",
            task_id: "moved-shell",
            tool_use_id: "toolu_moved_shell",
            description: "Foreground build",
            is_backgrounded: false,
            task_type: "local_bash",
            uuid: "00000000-0000-4000-8000-000000000204",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({
            type: "system",
            subtype: "background_tasks_changed",
            tasks: [
              {
                task_id: "subagent-shell",
                task_type: "local_bash",
                description: "sleep 150",
                parent_task_id: "agent-1",
              },
              {
                task_id: WAKE_TASK_ID,
                task_type: "local_bash",
                description: WAKE_TASK_DESCRIPTION,
              },
              {
                task_id: "moved-shell",
                task_type: "local_bash",
                description: "Foreground build",
              },
            ],
            uuid: "00000000-0000-4000-8000-000000000203",
            session_id: WAKE_NATIVE_SESSION,
          }),
        );
        yield* harness.until(() =>
          providerThreadRosterEvents(harness.events).some(
            (event) =>
              event.providerThread.pendingBackgroundTasks?.[0]?.parentTaskId === "agent-1" &&
              event.providerThread.pendingBackgroundTasks[1]?.nativeItemId === WAKE_TOOL_USE_ID &&
              event.providerThread.pendingBackgroundTasks[2]?.nativeItemId === "toolu_moved_shell",
          ),
        );

        yield* harness.offerAndWait(emptyRoster);
        assert.include(
          (
            providerThreadRosterEvents(harness.events).at(-1)?.providerThread
              .pendingBackgroundTasks ?? []
          ).map((task) => task.taskId),
          WAKE_TASK_ID,
        );
        assert.isFalse(yield* harness.hasPendingBackgroundWork);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            ServerSettings.layerTest({ claudeHoldBackgroundCommands: holdCommands }),
            IdAllocator.layer,
            McpProviderSessions.layer,
            NodeServices.layer,
          ).pipe(Layer.provideMerge(NodeCrypto.layer)),
        ),
      ),
  );

  it.effect.each([false, true])(
    "holds background commands only when enabled (%s), except ones the agent releases",
    (holdCommands) =>
      Effect.gen(function* () {
        const harness = yield* makeWakeHarness;
        const now = yield* DateTime.now;
        const awaitBackgroundTasks = harness.runtime.awaitBackgroundTasks;
        if (awaitBackgroundTasks === undefined) {
          throw new Error("Claude adapter runtime must expose awaitBackgroundTasks.");
        }
        const roster = (tasks: ReadonlyArray<string>, uuid: string) =>
          claudeSdkFrame({
            type: "system",
            subtype: "background_tasks_changed",
            tasks: tasks.map((taskId) => ({
              task_id: taskId,
              task_type: "local_bash",
              description: taskId,
            })),
            uuid,
            session_id: WAKE_NATIVE_SESSION,
          });
        const nextRoster = Effect.fn("nextRoster")(function* (
          matches: (tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>) => boolean,
        ) {
          while (true) {
            const { providerThread } = yield* Queue.take(harness.providerThreadReceipts);
            const tasks = providerThread.pendingBackgroundTasks ?? [];
            if (matches(tasks)) return tasks;
          }
        });
        const marks = (tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>) =>
          tasks.map((task) => [task.taskId, task.awaited === true]);

        yield* harness.runtime.startTurn(
          makeClaudeTestTurnInput({
            threadId: harness.threadId,
            providerThread: harness.providerThread,
            now,
            attemptId: RunAttemptId.make("attempt-claude-awaited-roster"),
            text: "Run the tests in the background and the dev server.",
            attachments: [],
          }),
        );
        yield* Queue.offer(
          harness.sdkMessages,
          roster([WAKE_TASK_ID, "dev-server"], "00000000-0000-4000-8000-000000000301"),
        );
        assert.deepStrictEqual(marks(yield* nextRoster((tasks) => tasks.length === 2)), [
          [WAKE_TASK_ID, holdCommands],
          ["dev-server", holdCommands],
        ]);

        const released = yield* awaitBackgroundTasks({
          providerThread: harness.providerThread,
          taskIds: ["dev-server", "already-finished"],
          awaited: false,
        });
        assert.deepStrictEqual(released.matched, ["dev-server"]);
        assert.deepStrictEqual(
          marks(yield* nextRoster((tasks) => tasks.some((task) => task.awaited !== true))),
          [
            [WAKE_TASK_ID, holdCommands],
            ["dev-server", false],
          ],
        );
        // A replacing level rebuilds every entry; the release must survive it.
        yield* Queue.offer(
          harness.sdkMessages,
          roster(["dev-server", WAKE_TASK_ID], "00000000-0000-4000-8000-000000000302"),
        );
        assert.deepStrictEqual(
          marks(yield* nextRoster((tasks) => tasks[0]?.taskId === "dev-server")),
          [
            ["dev-server", false],
            [WAKE_TASK_ID, holdCommands],
          ],
        );

        // A reused task id follows the setting for new commands.
        yield* Queue.offer(
          harness.sdkMessages,
          claudeSdkFrame({ ...wakeNotification, uuid: "00000000-0000-4000-8000-000000000303" }),
        );
        yield* nextRoster((tasks) => tasks.length === 1);
        yield* Queue.offer(
          harness.sdkMessages,
          roster(["dev-server", WAKE_TASK_ID], "00000000-0000-4000-8000-000000000304"),
        );
        assert.deepStrictEqual(marks(yield* nextRoster((tasks) => tasks.length === 2)), [
          ["dev-server", false],
          [WAKE_TASK_ID, holdCommands],
        ]);

        yield* awaitBackgroundTasks({
          providerThread: harness.providerThread,
          taskIds: ["dev-server", WAKE_TASK_ID],
          awaited: true,
        });
        assert.deepStrictEqual(
          marks(yield* nextRoster((tasks) => tasks.every((task) => task.awaited === true))),
          [
            ["dev-server", true],
            [WAKE_TASK_ID, true],
          ],
        );
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* settings.updateSettings({ claudeHoldBackgroundCommands: !holdCommands });
        yield* Queue.offer(
          harness.sdkMessages,
          roster(
            ["dev-server", WAKE_TASK_ID, "next-command"],
            "00000000-0000-4000-8000-000000000305",
          ),
        );
        assert.deepStrictEqual(marks(yield* nextRoster((tasks) => tasks.length === 3)), [
          ["dev-server", true],
          [WAKE_TASK_ID, true],
          ["next-command", !holdCommands],
        ]);
        yield* Queue.offer(harness.sdkMessages, turnOneResult);
        yield* Queue.take(harness.terminalReceipts);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            ServerSettings.layerTest({ claudeHoldBackgroundCommands: holdCommands }),
            IdAllocator.layer,
            McpProviderSessions.layer,
            NodeServices.layer,
          ).pipe(Layer.provideMerge(NodeCrypto.layer)),
        ),
      ),
  );

  it.effect("reopens Claude with fresh subagent guidance after the setting changes", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const processQueues: Array<Queue.Queue<SDKMessage>> = [];
        const appends: Array<string> = [];
        let closes = 0;
        const terminals = yield* Queue.unbounded<void>();
        const adapter = yield* ClaudeAdapterV2.makeClaudeAdapter({
          instanceId: ClaudeAdapterV2.CLAUDE_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CLAUDE_SETTINGS,
          environment: {},
          attachmentsDir: yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-claude-subagent-guidance-",
          }),
          fileSystem,
          path: yield* Path.Path,
          random: yield* SecureRandom.SecureRandom,
          idAllocator: yield* IdAllocator.IdAllocatorV2,
          continuationRequests: { offer: () => Effect.void },
          queryRunner: {
            allocateSessionId: Effect.succeed(WAKE_NATIVE_SESSION),
            open: (input) =>
              Effect.gen(function* () {
                appends.push(
                  (input.options.systemPrompt as { readonly append?: string }).append ?? "",
                );
                const sdkMessages = yield* Queue.unbounded<SDKMessage>();
                processQueues.push(sdkMessages);
                return {
                  messages: Stream.fromQueue(sdkMessages),
                  offer: () => Effect.void,
                  setModel: () => Effect.void,
                  applyFlagSettings: () => Effect.void,
                  setPermissionMode: () => Effect.void,
                  renameSession: () => Effect.void,
                  backgroundTasks: () => Effect.succeed(false),
                  mcpServerStatus: Effect.succeed([
                    { name: "t3-code", status: "connected", tools: [] },
                  ] as never),
                  readMcpResource: () => Effect.die("unexpected MCP resource read"),
                  callMcpTool: () => Effect.die("unexpected MCP tool call"),
                  mcpAuthenticate: () => Effect.die("unexpected MCP sign-in"),
                  mcpSubmitOAuthCallbackUrl: () => Effect.die("unexpected MCP sign-in"),
                  reconnectMcpServer: () => Effect.die("unexpected MCP reconnect"),
                  listPermissionRules: Effect.die("unexpected permission rules read"),
                  stopTask: () => Effect.void,
                  interrupt: Effect.void,
                  close: Effect.sync(() => {
                    closes += 1;
                  }).pipe(Effect.andThen(Queue.shutdown(sdkMessages))),
                };
              }),
            forkSession: () => Effect.die("unused forkSession"),
            subagentLaunchToolUseId: () => Effect.succeed(null),
            subagentModel: () => Effect.succeed(null),
            assertComplete: Effect.void,
          },
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/workspace",
        });
        const threadId = ThreadId.make("thread-claude-subagent-guidance");
        const sessions = yield* McpProviderSessions.McpProviderSessions;
        const session = {
          environmentId: EnvironmentId.make("environment-claude-subagent-guidance"),
          threadId,
          providerSessionId: "mcp-session-claude-subagent-guidance",
          providerInstanceId: ProviderInstanceId.make("claudeAgent"),
          endpoint: "http://127.0.0.1:43123/mcp",
          authorizationHeader: "Bearer secret-claude-token",
          browserToolsAvailable: false,
          preferNativeSubagents: true,
        };
        yield* sessions.set(session);
        const runtime = yield* adapter.openSession({
          threadId,
          providerSessionId: ProviderSessionId.make("provider-session-claude-subagent-guidance"),
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy,
        });
        const providerThread = yield* runtime.ensureThread({
          threadId,
          modelSelection: CLAUDE_TEST_MODEL_SELECTION,
          runtimePolicy,
        });
        yield* runtime.events.pipe(
          Stream.runForEach((event) =>
            event.type === "turn.terminal" ? Queue.offer(terminals, undefined) : Effect.void,
          ),
          Effect.forkScoped,
        );
        const now = yield* DateTime.now;
        const turn = (ordinal: number) =>
          Effect.gen(function* () {
            yield* runtime.startTurn(
              makeClaudeTestTurnInput({
                threadId,
                providerThread:
                  ordinal === 1 ? providerThread : { ...providerThread, status: "active" },
                now,
                attemptId: RunAttemptId.make(`attempt-claude-subagent-guidance-${ordinal}`),
                text: `Turn ${ordinal}`,
                attachments: [],
                providerTurnOrdinal: ordinal,
                runtimePolicy,
              }),
            );
            yield* Queue.offer(
              processQueues.at(-1)!,
              makeResultFrame({
                uuid: `00000000-0000-4000-8000-00000000b0${ordinal}0`,
                result: "done",
              }),
            );
            yield* Queue.take(terminals);
          });

        yield* turn(1);
        yield* turn(2);
        assert.lengthOf(appends, 1);
        yield* sessions.set({ ...session, preferNativeSubagents: false });
        yield* turn(3);

        assert.lengthOf(appends, 2);
        assert.equal(closes, 1);
        assert.include(appends[0]!, "use your native tool");
        assert.include(appends[1]!, "use `delegate_task` for every subagent");
        assert.notInclude(appends[1]!, "use your native tool");
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer),
        ),
      ),
    ).pipe(Effect.provide(NodeCrypto.layerSecureRandom)),
  );
});
