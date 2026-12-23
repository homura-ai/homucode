import * as ServerSettings from "../../serverSettings.ts";
import * as CodexAdapterSupport from "./CodexAdapterSupport.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CodexSettings,
  EnvironmentId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as CodexClient from "effect-codex-app-server/client";
import * as CodexReplay from "effect-codex-app-server/replay";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import packageJson from "../../../package.json" with { type: "json" };
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as CodexAdapterV2 from "./CodexAdapter.ts";
import { withCodexReplayChildMetadata } from "./CodexAdapter.testkit.ts";

const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});

const CODEX_TEST_MODEL_SELECTION = {
  instanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
  model: "gpt-5.4",
} satisfies ModelSelection;

const CODEX_TEST_RUNTIME_POLICY = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
  runtimeMode: "full-access",
  interactionMode: "default",
  cwd: "/workspace",
});

const CODEX_TEST_THREAD_TITLE = "Codex continuation test";

function makeCodexTestAppThread(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
}): OrchestrationV2AppThread {
  return {
    createdBy: "user",
    creationSource: "web",
    id: input.threadId,
    projectId: ProjectId.make(`project-${input.threadId}`),
    title: CODEX_TEST_THREAD_TITLE,
    providerInstanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
    modelSelection: CODEX_TEST_MODEL_SELECTION,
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

function makeCodexTestTurnInput(input: {
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly now: DateTime.Utc;
  readonly attemptId: RunAttemptId;
  readonly text: string;
}): ProviderAdapter.ProviderAdapterTurnInput {
  return {
    appThread: makeCodexTestAppThread(input),
    threadId: input.threadId,
    runId: RunId.make(`run-${input.attemptId}`),
    runOrdinal: 1,
    providerTurnOrdinal: 1,
    attemptId: input.attemptId,
    rootNodeId: NodeId.make(`node-${input.attemptId}`),
    providerThread: input.providerThread,
    message: {
      createdBy: "user",
      creationSource: "web",
      messageId: MessageId.make(`message-${input.attemptId}`),
      text: input.text,
      attachments: [],
    },
    modelSelection: CODEX_TEST_MODEL_SELECTION,
    runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
  };
}

function makeCodexReplayTurn(input: {
  readonly id: string;
  readonly status: "inProgress" | "completed" | "interrupted" | "failed";
}): Record<string, unknown> {
  const terminal =
    input.status === "completed" || input.status === "interrupted" || input.status === "failed";
  return {
    id: input.id,
    items: [],
    itemsView: "notLoaded",
    status: input.status,
    error: null,
    startedAt: 1782622440,
    completedAt: terminal ? 1782622450 : null,
    durationMs: null,
  };
}

function codexReplayPreamble(input: {
  readonly nativeThreadId: string;
  readonly nativeTurnId: string;
  readonly prompt: string;
  readonly sentPrompt?: string;
  readonly effort?: string;
  readonly interactionMode?: "plan" | "default";
  readonly turnPolicy?: Pick<
    typeof CodexClient.V2TurnStartParams.Type,
    "approvalPolicy" | "sandboxPolicy" | "additionalContext"
  >;
}): Array<CodexReplay.CodexAppServerReplayEntry> {
  return [
    {
      type: "expect_outbound",
      label: "initialize",
      frame: {
        id: 1,
        method: "initialize",
        params: {
          clientInfo: { name: "T3 Code", title: "T3 Code", version: packageJson.version },
          capabilities: {
            experimentalApi: true,
            optOutNotificationMethods: ["turn/diff/updated"],
            extensions: {
              "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] },
            },
          },
        },
      },
    },
    {
      type: "emit_inbound",
      label: "initialize",
      frame: {
        id: 1,
        result: {
          userAgent: "T3 Code/0.156.1",
          codexHome: "/tmp/codex-home",
          platformFamily: "unix",
          platformOs: "macos",
        },
      },
    },
    { type: "expect_outbound", label: "initialized", frame: { method: "initialized" } },
    {
      type: "expect_outbound",
      label: "thread/start",
      frame: {
        id: 2,
        method: "thread/start",
        params: { config: CodexAdapterV2.CODEX_THREAD_CONFIG },
      },
    },
    {
      type: "emit_inbound",
      label: "thread/start",
      frame: {
        id: 2,
        result: {
          thread: {
            id: input.nativeThreadId,
            sessionId: input.nativeThreadId,
            projectId: null,
            forkedFromId: null,
            preview: "",
            ephemeral: false,
            modelProvider: "openai",
            createdAt: 1782622440,
            updatedAt: 1782622440,
            status: { type: "idle" },
            path: `/tmp/${input.nativeThreadId}.jsonl`,
            cwd: "/workspace",
            cliVersion: "0.144.0",
            source: "vscode",
            threadSource: null,
            agentNickname: null,
            agentRole: null,
            gitInfo: null,
            name: null,
            turns: [],
          },
          model: "gpt-5.4",
          modelProvider: "openai",
          serviceTier: null,
          cwd: "/workspace",
          instructionSources: [],
          approvalPolicy: "on-request",
          approvalsReviewer: "user",
          sandbox: { type: "workspaceWrite", writableRoots: [], networkAccess: false },
          reasoningEffort: "medium",
        },
      },
    },
    {
      type: "expect_outbound",
      label: "turn/start",
      frame: {
        id: 3,
        method: "turn/start",
        params: {
          threadId: input.nativeThreadId,
          input: [{ type: "text", text: input.sentPrompt ?? input.prompt }],
          cwd: "/workspace",
          model: "gpt-5.4",
          approvalPolicy: "never",
          approvalsReviewer: "user",
          sandboxPolicy: { type: "dangerFullAccess" },
          ...input.turnPolicy,
          summary: "auto",
          ...(input.effort === undefined ? {} : { effort: input.effort }),
          collaborationMode: {
            mode: input.interactionMode ?? "default",
            settings: {
              model: "gpt-5.4",
              ...(input.effort === undefined ? {} : { reasoning_effort: input.effort }),
            },
          },
        },
      },
    },
    {
      type: "emit_inbound",
      label: "turn/start",
      frame: {
        id: 3,
        result: { turn: makeCodexReplayTurn({ id: input.nativeTurnId, status: "inProgress" }) },
      },
    },
    {
      type: "emit_inbound",
      label: "turn/started",
      frame: {
        method: "turn/started",
        params: {
          threadId: input.nativeThreadId,
          turn: makeCodexReplayTurn({ id: input.nativeTurnId, status: "inProgress" }),
        },
      },
    },
  ];
}

/**
 * Every turn/start follows a config/read, and a thread's first turn on a connection names it
 * unless the transcript names it itself. A thread start, resume or fork follows a config/read
 * unless it retries a failed request or the transcript reads config itself. Inserts those
 * exchanges and shifts later client ids.
 */
function withConfigReadBeforeTurnStart(
  entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>,
  threadName = CODEX_TEST_THREAD_TITLE,
): Array<CodexReplay.CodexAppServerReplayEntry> {
  const result: Array<CodexReplay.CodexAppServerReplayEntry> = [];
  let offset = 0;
  let clientIds = new Map<number, number>();
  let namedThreads = new Set<unknown>();
  let transcriptReads = 0;
  let previousOutbound: { readonly method: string; readonly id: number } | undefined;
  let failedMethod: string | undefined;
  for (const entry of entries) {
    const frame = entry.type === "runtime_exit" ? undefined : entry.frame;
    if (!Predicate.isObject(frame) || typeof frame.id !== "number") {
      result.push(entry);
      continue;
    }
    if (entry.type === "expect_outbound" && typeof frame.method === "string") {
      const params = Predicate.isObject(frame.params) ? frame.params : {};
      if (frame.method === "initialize") {
        offset = 0;
        clientIds = new Map();
        namedThreads = new Set();
      }
      if (frame.method === "thread/name/set") namedThreads.add(params.threadId);
      const exchanges: Array<readonly [string, unknown, unknown]> = [];
      const isThreadRequest =
        frame.method === "thread/start" ||
        frame.method === "thread/resume" ||
        frame.method === "thread/fork";
      if (frame.method === "config/read") transcriptReads += 1;
      else if (isThreadRequest && transcriptReads > 0) transcriptReads -= 1;
      else if (
        isThreadRequest &&
        failedMethod !== frame.method &&
        previousOutbound?.method !== "thread/unarchive"
      ) {
        exchanges.push([
          "config/read",
          { ...(params.cwd === undefined ? {} : { cwd: params.cwd }), includeLayers: false },
          { config: {}, origins: {} },
        ]);
      }
      if (frame.method === "turn/start") {
        if (!namedThreads.has(params.threadId)) {
          namedThreads.add(params.threadId);
          exchanges.push(["thread/name/set", { threadId: params.threadId, name: threadName }, {}]);
        }
        exchanges.push([
          "config/read",
          { cwd: params.cwd, includeLayers: false },
          { config: {}, origins: {} },
        ]);
      }
      for (const [method, requestParams, response] of exchanges) {
        const id = frame.id + offset;
        result.push(
          {
            type: "expect_outbound",
            label: method,
            frame: { id, method, params: requestParams },
          },
          { type: "emit_inbound", label: method, frame: { id, result: response } },
        );
        offset += 1;
      }
      previousOutbound = { method: frame.method, id: frame.id };
      failedMethod = undefined;
      clientIds.set(frame.id, frame.id + offset);
      result.push(withReplayRequestId(entry, frame.id + offset));
      continue;
    }
    if (entry.type === "emit_inbound" && frame.id === previousOutbound?.id && "error" in frame) {
      failedMethod = previousOutbound.method;
    }
    const mapped = clientIds.get(frame.id);
    result.push(
      entry.type === "emit_inbound" && frame.method === undefined && mapped !== undefined
        ? withReplayRequestId(entry, mapped)
        : entry,
    );
  }
  return result;
}

function withConfigReads(
  transcript: CodexReplay.CodexAppServerReplayTranscript,
  threadName?: string,
): CodexReplay.CodexAppServerReplayTranscript {
  return { ...transcript, entries: withConfigReadBeforeTurnStart(transcript.entries, threadName) };
}

function makeCodexReplayTranscript(input: {
  readonly scenario: string;
  readonly entries: ReadonlyArray<CodexReplay.CodexAppServerReplayEntry>;
}): CodexReplay.CodexAppServerReplayTranscript {
  return {
    provider: "codex",
    protocol: "codex.app-server",
    version: "0.144.0",
    scenario: input.scenario,
    entries: input.entries,
  };
}

function withReplayRequestId(
  entry: CodexReplay.CodexAppServerReplayEntry,
  id: number,
): CodexReplay.CodexAppServerReplayEntry {
  return entry.type !== "runtime_exit" && Predicate.isObject(entry.frame)
    ? { ...entry, frame: { ...entry.frame, id } }
    : entry;
}

describe("CodexAdapterV2 post-settle continuation", () => {
  // The harness notifies after every recorded event or continuation, so a wait
  // re-checks exactly when the state it reads changes. Subscribing before the
  // first check means a change that lands in between is not lost.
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

  const makeCodexReplayHarness = (
    transcript: CodexReplay.CodexAppServerReplayTranscript & { readonly isolatedSession?: boolean },
    onEvent: (event: ProviderAdapter.ProviderAdapterEvent) => Effect.Effect<unknown> = () =>
      Effect.void,
    onRequest: (method: string, params: unknown) => Effect.Effect<void> = () => Effect.void,
    readChildMetadata?: Parameters<typeof withCodexReplayChildMetadata>[2],
    beforeEmitInbound?: CodexReplay.CodexAppServerReplayDriver["beforeEmitInbound"],
    onUsageLimits?: CodexAdapterV2.CodexAdapterOptions["onUsageLimits"],
    promptSuggestions: Effect.Effect<boolean> = Effect.succeed(false),
    localUsageGuardPath?: string,
    onNotification: (method: string) => Effect.Effect<void> = () => Effect.void,
    models?: CodexAdapterV2.CodexAdapterOptions["models"],
  ) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const serverConfig = yield* ProviderReplayHarness.makeReplayServerConfig(
        transcript.scenario,
      ).pipe(Effect.orDie);
      const changes = yield* makeChangeSignal;
      const continuationRequests: Array<ProviderContinuationRequests.ProviderContinuationRequest> =
        [];
      const commandStopWatchers: Array<PortScanner.AgentCommandStopWatcher> = [];
      const driver = yield* CodexReplay.makeReplayDriver(
        withConfigReads(transcript),
        beforeEmitInbound === undefined ? {} : { beforeEmitInbound },
      );
      const clientFactory: CodexAdapterSupport.CodexAppServerClientFactoryShape = {
        open: (openInput) =>
          Layer.build(CodexReplay.layerReplayWithDriver(driver)).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapter.ProviderAdapterOpenSessionError({
                  driver: CodexAdapterSupport.CODEX_DRIVER_KIND,
                  providerSessionId: openInput.providerSessionId,
                  cause,
                }),
            ),
            Effect.flatMap((context) =>
              Effect.service(CodexClient.CodexAppServerClient).pipe(
                Effect.map((client) =>
                  withCodexReplayChildMetadata(client, transcript, readChildMetadata),
                ),
                Effect.map(
                  (client) =>
                    ({
                      ...client,
                      request: (method, params) =>
                        onRequest(method, params).pipe(
                          Effect.andThen(client.request(method, params)),
                        ),
                      handleServerNotification: (method, handler) =>
                        client.handleServerNotification(method, (payload) =>
                          onNotification(method).pipe(Effect.andThen(handler(payload))),
                        ),
                      raw: {
                        ...client.raw,
                        request: (method, params) =>
                          onRequest(method, params).pipe(
                            Effect.andThen(client.raw.request(method, params)),
                          ),
                      },
                    }) satisfies CodexClient.CodexAppServerClient["Service"],
                ),
                Effect.provide(context),
              ),
            ),
          ),
      };
      const adapter = yield* CodexAdapterV2.makeCodexAdapter({
        instanceId: CodexAdapterSupport.CODEX_DEFAULT_INSTANCE_ID,
        settings: DEFAULT_CODEX_SETTINGS,
        environment: {},
        clientFactory,
        ...(onUsageLimits ? { onUsageLimits } : {}),
        ...(localUsageGuardPath === undefined ? {} : { localUsageGuardPath }),
        ...(models ? { models } : {}),
        digest: yield* Digest.Digest,
        fileSystem,
        idAllocator,
        serverConfig,
        continuationRequests: {
          offer: (request) =>
            Effect.sync(() => {
              continuationRequests.push(request);
            }).pipe(Effect.andThen(changes.notify)),
        },
        sampleUsage: { read: () => Effect.die("unused") } as never,
        watchCommandStops: (watcher) =>
          Effect.sync(() => {
            commandStopWatchers.push(watcher);
          }),
      });
      const threadId = ThreadId.make(`thread-${transcript.scenario}`);
      const runtime = yield* adapter.openSession({
        threadId,
        providerSessionId:
          transcript.isolatedSession === true
            ? idAllocator.derive.providerSession({
                providerInstanceId: CODEX_TEST_MODEL_SELECTION.instanceId,
                threadId,
              })
            : ProviderSessionId.make(`provider-session-${transcript.scenario}`),
        modelSelection: CODEX_TEST_MODEL_SELECTION,
        runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
        promptSuggestions,
      });
      const providerThread = yield* runtime.ensureThread({
        threadId,
        modelSelection: CODEX_TEST_MODEL_SELECTION,
        runtimePolicy: CODEX_TEST_RUNTIME_POLICY,
      });
      const events: Array<ProviderAdapter.ProviderAdapterEvent> = [];
      const firstTerminal = yield* Deferred.make<void>();
      yield* runtime.events.pipe(
        Stream.runForEach((event) =>
          Effect.sync(() => {
            events.push(event);
          }).pipe(
            Effect.andThen(
              event.type === "turn.terminal"
                ? Deferred.succeed(firstTerminal, undefined)
                : Effect.void,
            ),
            Effect.andThen(changes.notify),
            Effect.andThen(onEvent(event)),
          ),
        ),
        Effect.forkScoped,
      );
      if (runtime.hasPendingBackgroundWork === undefined) {
        return yield* Effect.die("Codex adapter runtime must expose hasPendingBackgroundWork.");
      }
      const hasPendingBackgroundWork = runtime.hasPendingBackgroundWork;
      const terminalEvents = () =>
        events.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterEvent, { type: "turn.terminal" }> =>
            event.type === "turn.terminal",
        );
      const subagentUpdates = () =>
        events.filter(
          (
            event,
          ): event is Extract<ProviderAdapter.ProviderAdapterEvent, { type: "subagent.updated" }> =>
            event.type === "subagent.updated",
        );
      return {
        runtime,
        providerThread,
        threadId,
        serverConfig,
        events,
        continuationRequests,
        commandStopWatchers,
        terminalEvents,
        subagentUpdates,
        hasPendingBackgroundWork,
        firstTerminal: Deferred.await(firstTerminal),
        until: changes.until,
        awaitTerminal: (count: number) => changes.until(() => terminalEvents().length >= count),
      };
    });

  it.effect("reports an automatic Full access refusal without opening an approval", () =>
    Effect.gen(function* () {
      const nativeThreadId = "full-access-command-thread";
      const nativeTurnId = "full-access-command-turn";
      const prompt = "Clean up the temporary evidence.";
      const refusal =
        "HomuCode automatically refused a command approval because Full access turns do not prompt for approvals.";
      const pending = yield* Queue.unbounded<OrchestrationV2RuntimeRequest>();
      const harness = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({
          scenario: "full-access-command-confirmation",
          entries: [
            ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt }),
            {
              type: "emit_inbound",
              frame: {
                id: 10,
                method: "item/commandExecution/requestApproval",
                params: {
                  kind: "command",
                  threadId: nativeThreadId,
                  turnId: nativeTurnId,
                  itemId: "cleanup",
                  startedAtMs: 1,
                  command: "/bin/bash -lc 'rm -f /tmp/evidence.txt'",
                  availableDecisions: ["accept", "cancel"],
                },
              },
            },
            {
              type: "expect_outbound",
              frame: {
                id: 4,
                method: "thread/inject_items",
                params: {
                  threadId: nativeThreadId,
                  items: [
                    {
                      type: "message",
                      role: "developer",
                      content: [{ type: "input_text", text: refusal }],
                    },
                  ],
                },
              },
            },
            { type: "emit_inbound", frame: { id: 4, result: {} } },
            {
              type: "expect_outbound",
              frame: { id: 10, error: { code: -32000, message: refusal } },
            },
            {
              type: "emit_inbound",
              frame: {
                method: "turn/completed",
                params: {
                  threadId: nativeThreadId,
                  turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                },
              },
            },
          ],
        }),
        (event) =>
          event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending"
            ? Queue.offer(pending, event.runtimeRequest)
            : Effect.void,
      );
      yield* harness.runtime.startTurn(
        makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make("full-access-command-attempt"),
          text: prompt,
        }),
      );
      const request = yield* Effect.raceFirst(
        harness.firstTerminal.pipe(Effect.as(undefined)),
        Queue.take(pending),
      );
      assert.isUndefined(request, "Full access must not open a command approval");
      assert.deepEqual(
        harness.terminalEvents().map((event) => event.status),
        ["completed"],
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer).pipe(
          Layer.provideMerge(ServerSettings.layerTest()),
          Layer.provideMerge(NodeCrypto.layer),
        ),
      ),
    ),
  );

  it.effect("isolates session ownership and waits for the native writer before transfer", () =>
    Effect.gen(function* () {
      const closing = yield* Deferred.make<void>();
      const allowClose = yield* Deferred.make<void>();
      const nativeThreadId = "transferred-thread";
      const harness = yield* makeCodexReplayHarness(
        {
          ...makeCodexReplayTranscript({
            scenario: "isolated-writer-transfer",
            entries: [
              ...codexReplayPreamble({
                nativeThreadId,
                nativeTurnId: "unused-turn",
                prompt: "unused-prompt",
              }).slice(0, 5),
              {
                type: "expect_outbound",
                label: "unsubscribe",
                frame: {
                  id: 3,
                  method: "thread/unsubscribe",
                  params: { threadId: nativeThreadId },
                },
              },
              {
                type: "emit_inbound",
                label: "unsubscribe result",
                frame: { id: 3, result: { status: "unsubscribed" } },
              },
              {
                type: "emit_inbound",
                label: "writer closed",
                frame: { method: "thread/closed", params: { threadId: nativeThreadId } },
              },
            ],
          }),
          isolatedSession: true,
        },
        undefined,
        undefined,
        undefined,
        (entry) =>
          entry.label === "writer closed"
            ? Deferred.succeed(closing, undefined).pipe(Effect.andThen(Deferred.await(allowClose)))
            : Effect.void,
      );
      assert.isFalse(
        harness.runtime.providerSession.capabilities.sessions
          .supportsMultipleProviderThreadsPerSession,
      );
      const transfer = yield* harness.runtime.unloadThread!({
        providerThread: harness.providerThread,
        awaitClosed: true,
      }).pipe(Effect.forkChild);
      yield* Deferred.await(closing);
      assert.isUndefined(transfer.pollUnsafe());
      yield* Deferred.succeed(allowClose, undefined);
      yield* Fiber.join(transfer);
      yield* harness.runtime.unloadThread!({
        providerThread: harness.providerThread,
        awaitClosed: true,
      });
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer).pipe(
          Layer.provideMerge(ServerSettings.layerTest()),
          Layer.provideMerge(NodeCrypto.layer),
        ),
      ),
    ),
  );

  it.effect("checks a transfer after an unchecked idle unsubscribe", () =>
    Effect.gen(function* () {
      const nativeThreadId = "idle-unsubscribed-thread";
      const methods: Array<string> = [];
      const unsubscribe = (id: number): ReadonlyArray<CodexReplay.CodexAppServerReplayEntry> => [
        {
          type: "expect_outbound",
          label: `unsubscribe ${id}`,
          frame: { id, method: "thread/unsubscribe", params: { threadId: nativeThreadId } },
        },
        {
          type: "emit_inbound",
          label: `unsubscribe ${id} result`,
          frame: { id, result: { status: "notSubscribed" } },
        },
      ];
      const harness = yield* makeCodexReplayHarness(
        makeCodexReplayTranscript({
          scenario: "idle-unsubscribe-then-transfer",
          entries: [
            ...codexReplayPreamble({
              nativeThreadId,
              nativeTurnId: "unused-turn",
              prompt: "unused-prompt",
            }).slice(0, 5),
            ...unsubscribe(3),
            ...unsubscribe(4),
            {
              type: "expect_outbound",
              label: "verify writer absent",
              frame: {
                id: 5,
                method: "thread/read",
                params: { threadId: nativeThreadId, includeTurns: false },
              },
            },
            {
              type: "emit_inbound",
              label: "writer absent",
              frame: { id: 5, result: { thread: { status: { type: "notLoaded" } } } },
            },
          ],
        }),
        undefined,
        (method) => Effect.sync(() => methods.push(method)),
      );
      yield* harness.runtime.unloadThread!({ providerThread: harness.providerThread });
      yield* harness.runtime.unloadThread!({
        providerThread: harness.providerThread,
        awaitClosed: true,
      });
      assert.deepStrictEqual(methods.filter((method) => method !== "config/read").slice(-3), [
        "thread/unsubscribe",
        "thread/unsubscribe",
        "thread/read",
      ]);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer).pipe(
          Layer.provideMerge(ServerSettings.layerTest()),
          Layer.provideMerge(NodeCrypto.layer),
        ),
      ),
    ),
  );

  it.effect.each(["notLoaded", "notSubscribed"] as const)(
    "transfers a native writer already absent from the old runtime (%s)",
    (status) =>
      Effect.gen(function* () {
        const nativeThreadId = "already-unloaded-thread";
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario: `already-unloaded-${status}`,
            entries: [
              ...codexReplayPreamble({
                nativeThreadId,
                nativeTurnId: "unused-turn",
                prompt: "unused-prompt",
              }).slice(0, 5),
              {
                type: "expect_outbound",
                label: "unsubscribe",
                frame: {
                  id: 3,
                  method: "thread/unsubscribe",
                  params: { threadId: nativeThreadId },
                },
              },
              {
                type: "emit_inbound",
                label: "unsubscribe result",
                frame: { id: 3, result: { status } },
              },
              ...(status === "notSubscribed"
                ? [
                    {
                      type: "expect_outbound" as const,
                      label: "verify writer absent",
                      frame: {
                        id: 4,
                        method: "thread/read",
                        params: { threadId: nativeThreadId, includeTurns: false },
                      },
                    },
                    {
                      type: "emit_inbound" as const,
                      label: "writer absent",
                      frame: { id: 4, result: { thread: { status: { type: "notLoaded" } } } },
                    },
                  ]
                : []),
            ],
          }),
        );
        yield* harness.runtime.unloadThread!({
          providerThread: harness.providerThread,
          awaitClosed: true,
        });
      }).pipe(
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer).pipe(
            Layer.provideMerge(ServerSettings.layerTest()),
            Layer.provideMerge(NodeCrypto.layer),
          ),
        ),
      ),
  );

  it.effect.each(["codex", "fable", "empty", "malformed"] as const)(
    "correlates native modelNotFound only with observed matching local latch (%s)",
    (category) =>
      Effect.scoped(
        Effect.gen(function* () {
          const nativeThreadId = "native-unlisted-error-info";
          const nativeTurnId = "turn-unlisted-error-info";
          const message = "unknown provider for model gpt-6.1-terra";
          const error = { message, codexErrorInfo: "modelNotFound", additionalDetails: null };
          const usage = {
            totalTokens: 1,
            inputTokens: 1,
            cachedInputTokens: 0,
            outputTokens: 0,
            reasoningOutputTokens: 0,
          };
          const transcript = makeCodexReplayTranscript({
            scenario: "codex-unlisted-error-info",
            entries: [
              ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt: "say hi" }),
              {
                type: "emit_inbound",
                label: "error",
                frame: {
                  method: "error",
                  params: {
                    threadId: nativeThreadId,
                    turnId: nativeTurnId,
                    willRetry: false,
                    error,
                  },
                },
              },
              {
                type: "emit_inbound",
                label: "turn/completed",
                frame: {
                  method: "turn/completed",
                  params: {
                    threadId: nativeThreadId,
                    turn: { ...makeCodexReplayTurn({ id: nativeTurnId, status: "failed" }), error },
                  },
                },
              },
              // Notifications dispatch in order, so this marks turn/completed as handled.
              {
                type: "emit_inbound",
                label: "usage",
                frame: {
                  method: "thread/tokenUsage/updated",
                  params: {
                    threadId: nativeThreadId,
                    turnId: nativeTurnId,
                    tokenUsage: { total: usage, last: usage, modelContextWindow: 200_000 },
                  },
                },
              },
            ],
          });
          const fs = yield* FileSystem.FileSystem;
          const root = yield* fs.makeTempDirectoryScoped({ prefix: "codex-local-guard-" });
          const guardPath = `${root}/hard-stops.json`;
          const at = DateTime.toEpochMillis(yield* DateTime.now) / 1000;
          const raw =
            category === "malformed"
              ? "{"
              : JSON.stringify({
                  latches:
                    category === "empty"
                      ? {}
                      : {
                          test: {
                            category,
                            box: "Preparation: 30-minute rate",
                            reason: "allowance reached",
                            at,
                            end: at - 1,
                          },
                        },
                });
          yield* fs.writeFileString(guardPath, raw);
          const harness = yield* makeCodexReplayHarness(
            transcript,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            Effect.succeed(false),
            guardPath,
          );
          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              text: "say hi",
              attemptId: RunAttemptId.make("attempt-unlisted-error-info"),
            }),
          );
          yield* harness.until(
            () =>
              harness.terminalEvents().length > 0 ||
              harness.events.some(
                (event) =>
                  event.type === "provider_turn.updated" && event.providerTurn.tokenUsage != null,
              ),
          );
          const terminal = harness.terminalEvents()[0];
          assert.equal(terminal?.status, "failed");
          if (terminal?.status !== "failed") return;
          assert.equal(
            terminal.failure.message,
            category === "codex"
              ? "The local Codex category is paused by its usage limit. Retry after the category becomes available."
              : message,
          );
          assert.equal(
            terminal.failure.class,
            category === "codex" ? "usage_limit" : "provider_error",
          );
          assert.equal(
            terminal.failure.code,
            category === "codex" ? "local_category_usage_stop" : "modelNotFound",
          );
          if (category === "codex") assert.equal(terminal.failure.resetAt, null);
          // Adapter never edits the file or invents release from its already-past end.
          assert.equal(yield* fs.readFileString(guardPath), raw);
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer).pipe(
              Layer.provideMerge(ServerSettings.layerTest()),
              Layer.provideMerge(NodeCrypto.layer),
            ),
          ),
        ),
      ),
  );

  it.effect.each(["completed", "interrupted"] as const)(
    "projects native collab wait start and %s for assistance continuity",
    (terminalStatus) =>
      Effect.scoped(
        Effect.gen(function* () {
          const nativeThreadId = "native-assistance-wait-thread";
          const nativeTurnId = "native-assistance-wait-turn";
          const prompt = "Wait for the child.";
          const releaseCompletion = yield* Deferred.make<void>();
          const updates = yield* Queue.unbounded<OrchestrationV2TurnItem>();
          const item = {
            type: "collabAgentToolCall" as const,
            id: "native-assistance-wait",
            tool: "wait" as const,
            senderThreadId: nativeThreadId,
            receiverThreadIds: ["native-assistance-child"],
            agentsStates: {},
          };
          const harness = yield* makeCodexReplayHarness(
            makeCodexReplayTranscript({
              scenario: `assistance-native-collab-wait-${terminalStatus}`,
              entries: [
                ...codexReplayPreamble({ nativeThreadId, nativeTurnId, prompt }),
                {
                  type: "emit_inbound",
                  frame: {
                    method: "item/started",
                    params: {
                      item: { ...item, status: "inProgress" },
                      threadId: nativeThreadId,
                      turnId: nativeTurnId,
                      startedAtMs: 1782622440500,
                    },
                  },
                },
                {
                  type: "emit_inbound",
                  label: "complete-native-wait",
                  frame: {
                    method: "item/completed",
                    params: {
                      item: { ...item, status: terminalStatus },
                      threadId: nativeThreadId,
                      turnId: nativeTurnId,
                      completedAtMs: 1782623040501,
                    },
                  },
                },
              ],
            }),
            (event) =>
              event.type === "turn_item.updated" &&
              event.turnItem.nativeItemRef?.nativeId === item.id
                ? Queue.offer(updates, event.turnItem)
                : Effect.void,
            undefined,
            undefined,
            (entry) =>
              entry.label === "complete-native-wait"
                ? Deferred.await(releaseCompletion)
                : Effect.void,
          );
          yield* harness.runtime.startTurn(
            makeCodexTestTurnInput({
              threadId: harness.threadId,
              providerThread: harness.providerThread,
              now: yield* DateTime.now,
              attemptId: RunAttemptId.make("attempt-assistance-native-wait"),
              text: prompt,
            }),
          );
          const started = yield* Queue.take(updates);
          assert.equal(started.type, "dynamic_tool");
          assert.equal(started.status, "running");
          assert.equal(
            started.type === "dynamic_tool" ? started.toolName : null,
            "codex.wait_agent",
          );
          assert.isNull(started.completedAt);
          yield* TestClock.adjust(600_001);
          yield* Deferred.succeed(releaseCompletion, undefined);
          const completed = yield* Queue.take(updates);
          assert.equal(completed.id, started.id);
          assert.equal(completed.nodeId, started.nodeId);
          assert.equal(completed.runId, started.runId);
          assert.equal(completed.status, terminalStatus);
          assert.isNotNull(completed.completedAt);
          assert.deepEqual(
            harness.events
              .filter((event) => event.type === "node.updated" && event.node.id === started.nodeId)
              .map((event) => (event.type === "node.updated" ? event.node.status : null)),
            ["running", terminalStatus],
          );
        }).pipe(
          Effect.provide(
            Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer).pipe(
              Layer.provideMerge(ServerSettings.layerTest()),
              Layer.provideMerge(NodeCrypto.layer),
            ),
          ),
        ),
      ),
  );

  it.effect.each([
    { runtimeMode: "full-access", turnIdKind: "present", kind: "browser" },
    { runtimeMode: "full-access", turnIdKind: "present", kind: "external" },
    { runtimeMode: "full-access", turnIdKind: "present", kind: "delegate" },
    { runtimeMode: "full-access", turnIdKind: "present", kind: "launch" },
    { runtimeMode: "full-access", turnIdKind: "present", kind: "thread-read" },
    { runtimeMode: "full-access", turnIdKind: "present", kind: "thread-send" },
    { runtimeMode: "full-access", turnIdKind: "present", kind: "third-party-tool" },
    { runtimeMode: "full-access", turnIdKind: "present", kind: "delegate-no-session" },
    { runtimeMode: "full-access", turnIdKind: "present", kind: "t3-user-input" },
    { runtimeMode: "full-access", turnIdKind: "present", kind: "t3-custom-elicitation" },
    { runtimeMode: "full-access", turnIdKind: "present", kind: "t3-tool-form-fields" },
    { runtimeMode: "auto-accept-edits", turnIdKind: "null", kind: "browser" },
    { runtimeMode: "auto-accept-edits", turnIdKind: "present", kind: "thread-send" },
  ] as const)(
    "handles MCP access approvals in $runtimeMode with a $turnIdKind turn id for $kind",
    ({ runtimeMode, turnIdKind, kind }) =>
      Effect.gen(function* () {
        const nativeThreadId = "mcp-approval-thread";
        const nativeTurnId = "mcp-approval-turn";
        const prompt = "Read the dashboard in Chrome.";
        const scenario = `mcp-approval-${turnIdKind}-${kind}`;
        const serverName = {
          browser: "browser",
          external: "deployment",
          delegate: "t3-code-direct",
          launch: "t3-code",
          "thread-read": "t3-code",
          "thread-send": "t3-code",
          "third-party-tool": "deployment",
          "delegate-no-session": "t3-code-direct",
          "t3-user-input": "t3-code",
          "t3-custom-elicitation": "t3-code",
          "t3-tool-form-fields": "t3-code",
        }[kind];
        const toolName = {
          browser: undefined,
          external: undefined,
          delegate: "delegate_task",
          launch: "t3_thread_launch",
          "thread-read": "t3_thread_read",
          "thread-send": "t3_thread_send",
          "third-party-tool": "delegate_task",
          "delegate-no-session": "delegate_task",
          "t3-user-input": "t3_thread_send",
          "t3-custom-elicitation": undefined,
          "t3-tool-form-fields": "t3_thread_send",
        }[kind];
        const message =
          kind === "browser"
            ? "Allow ChatGPT to use Google Chrome?"
            : toolName === undefined
              ? "Confirm this request?"
              : `Allow the ${serverName} MCP server to run tool "${toolName}"?`;
        const refused = [
          "external",
          "third-party-tool",
          "delegate-no-session",
          "t3-user-input",
          "t3-custom-elicitation",
          "t3-tool-form-fields",
        ].includes(kind);
        const hasT3Mcp =
          (toolName !== undefined && kind !== "delegate-no-session") ||
          kind === "t3-custom-elicitation";
        if (hasT3Mcp) {
          yield* (yield* McpProviderSessions.McpProviderSessions).set({
            environmentId: EnvironmentId.make("environment-codex-mcp"),
            threadId: ThreadId.make(`thread-${scenario}`),
            providerSessionId: `provider-session-${scenario}`,
            providerInstanceId: ProviderInstanceId.make("codex"),
            endpoint: "http://127.0.0.1:43123/mcp",
            authorizationHeader: "Bearer secret-codex-token",
            browserToolsAvailable: true,
          });
        }
        const { additionalContext } = yield* CodexAdapterV2.buildCodexTurnStartParams({
          nativeThreadId,
          codexInput: [{ type: "text", text: prompt }],
          runtimePolicy: { ...CODEX_TEST_RUNTIME_POLICY, runtimeMode },
          modelSelection: CODEX_TEST_MODEL_SELECTION,
          hasT3Mcp,
        });
        const pending = yield* Queue.unbounded<OrchestrationV2RuntimeRequest>();
        const harness = yield* makeCodexReplayHarness(
          makeCodexReplayTranscript({
            scenario,
            entries: [
              ...codexReplayPreamble({
                nativeThreadId,
                nativeTurnId,
                prompt,
                turnPolicy: {
                  ...(additionalContext === undefined ? {} : { additionalContext }),
                  ...(runtimeMode === "full-access"
                    ? {}
                    : {
                        approvalPolicy: "on-request",
                        sandboxPolicy: { type: "workspaceWrite" },
                      }),
                },
              }),
              {
                type: "emit_inbound",
                frame: {
                  id: 0,
                  method: "mcpServer/elicitation/request",
                  params: {
                    threadId: nativeThreadId,
                    turnId: turnIdKind === "null" ? null : nativeTurnId,
                    serverName,
                    mode: "form",
                    message,
                    ...(toolName !== undefined
                      ? {
                          _meta: {
                            codex_approval_kind: "mcp_tool_call",
                            tool_name: toolName,
                            ...(kind === "t3-user-input"
                              ? { codex_requires_user_input: true }
                              : {}),
                          },
                        }
                      : {}),
                    requestedSchema:
                      kind !== "browser"
                        ? {
                            type: "object",
                            properties:
                              kind === "t3-tool-form-fields"
                                ? { confirm: { type: "boolean" } }
                                : {},
                          }
                        : {
                            type: "object",
                            properties: { approval: { type: "string", enum: ["once", "always"] } },
                            required: ["approval"],
                          },
                  },
                },
              },
              ...(refused
                ? [
                    {
                      type: "expect_outbound" as const,
                      frame: {
                        id: 4,
                        method: "thread/inject_items",
                        params: {
                          threadId: nativeThreadId,
                          items: [
                            {
                              type: "message",
                              role: "developer",
                              content: [
                                {
                                  type: "input_text",
                                  text: "HomuCode automatically refused an MCP approval request because Full access turns do not prompt for approvals.",
                                },
                              ],
                            },
                          ],
                        },
                      },
                    },
                    { type: "emit_inbound" as const, frame: { id: 4, result: {} } },
                  ]
                : []),
              {
                type: "expect_outbound",
                frame: {
                  id: 0,
                  result: refused
                    ? {
                        action: "cancel",
                        _meta: { codex_approval_cancellation_reason: "non_interactive" },
                      }
                    : { action: "accept", content: kind === "browser" ? { approval: "once" } : {} },
                },
              },
              {
                type: "emit_inbound",
                frame: {
                  method: "turn/completed",
                  params: {
                    threadId: nativeThreadId,
                    turn: makeCodexReplayTurn({ id: nativeTurnId, status: "completed" }),
                  },
                },
              },
            ],
          }),
          (event) =>
            event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending"
              ? Queue.offer(pending, event.runtimeRequest)
              : Effect.void,
        );
        const turnInput = makeCodexTestTurnInput({
          threadId: harness.threadId,
          providerThread: harness.providerThread,
          now: yield* DateTime.now,
          attemptId: RunAttemptId.make(`mcp-approval-${turnIdKind}-attempt`),
          text: prompt,
        });
        yield* harness.runtime.startTurn({
          ...turnInput,
          runtimePolicy: { ...turnInput.runtimePolicy, runtimeMode },
        });
        if (runtimeMode === "full-access") {
          const request = yield* Effect.raceFirst(
            harness.firstTerminal.pipe(Effect.as(undefined)),
            Queue.take(pending),
          );
          assert.isUndefined(request, "Full access must not wait for an MCP approval");
          assert.deepEqual(
            harness.terminalEvents().map((event) => event.status),
            ["completed"],
          );
          return;
        }
        const request = yield* Effect.raceFirst(
          Queue.take(pending),
          harness.firstTerminal.pipe(Effect.andThen(Effect.die("MCP approval was not presented"))),
        );
        assert.equal(request.kind, "mcp-elicitation");
        const approvals = harness.events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "approval_request" &&
          event.turnItem.requestId === request.id
            ? [event.turnItem]
            : [],
        );
        assert.deepEqual(
          approvals.map((approval) => [approval.threadId, approval.appName, approval.prompt]),
          [[harness.threadId, kind === "browser" ? "Google Chrome" : serverName, message]],
        );
        yield* harness.runtime.respondToRuntimeRequest({
          requestId: request.id,
          decision: "accept",
        });
        yield* harness.firstTerminal;
        assert.deepEqual(
          harness.terminalEvents().map((event) => event.status),
          ["completed"],
        );
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(IdAllocator.layer, McpProviderSessions.layer, NodeServices.layer).pipe(
            Layer.provideMerge(ServerSettings.layerTest()),
            Layer.provideMerge(NodeCrypto.layer),
          ),
        ),
      ),
  );
});
