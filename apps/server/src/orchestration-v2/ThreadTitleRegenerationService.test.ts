import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, describe, it, vi } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  ChatAttachmentId,
  type ChatAttachment,
  EventId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  TextGenerationError,
  ThreadId,
  ThreadFolderId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { ATTACHMENT_ONLY_BOOTSTRAP_PROMPT } from "@t3tools/shared/composerContextReferences";

import * as ThreadFolderService from "../threadFolders/ThreadFolderService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as ThreadTitleIdReconciler from "./ThreadTitleIdReconciler.ts";
import * as ThreadTitleRegeneration from "./ThreadTitleRegenerationService.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";
import { placeholderThreadTitle } from "./placeholderThreadTitle.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as SecureRandom from "effect/crypto/SecureRandom";

const projectId = ProjectId.make("project:title-regeneration");
const otherProjectId = ProjectId.make("project:title-regeneration-other");
const modelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-5.1-codex",
} as const;

const adapter = {
  instanceId: modelSelection.instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("provider execution is disabled in title regeneration tests"),
} as ProviderAdapter.ProviderAdapterV2["Service"];

function makeHarness(
  options: {
    readonly generateTitle?: TextGeneration.TextGeneration["Service"]["generateThreadTitle"];
    readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
  } = {},
) {
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerRegistry = ProviderAdapterRegistry.layerFromAdapters([adapter]);
  const layerOrchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "thread-title-regeneration" },
    layerRegistry,
    { databaseLayer: layerDatabase, runEffectWorker: false },
  );
  const layerServerSettings = ServerSettings.layerTest(options.settings ?? {});
  const layerThreadManagement = ThreadManagement.layer.pipe(
    Layer.provide(layerOrchestrator),
    Layer.provide(layerServerSettings),
    Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(layerDatabase))),
  );
  const layerOutbox = EffectOutbox.layer.pipe(Layer.provide(layerDatabase));
  const applySmartPick = vi.fn(() => Effect.void);
  const candidates = [
    { id: ThreadFolderId.make("folder:reviews"), name: "PR reviews", examples: ["Review PR 12"] },
  ];
  const generateThreadTitle = vi.fn(
    options.generateTitle ?? (() => Effect.succeed({ title: "Generated title" })),
  );
  const layerProjectedProjects = Layer.mock(ProjectStore.ProjectStoreV2)({
    get: (requestedProjectId) =>
      Effect.succeed(
        requestedProjectId === projectId || requestedProjectId === otherProjectId
          ? Option.some({
              projectId: requestedProjectId,
              title: "Project",
              workspaceRoot: "/repo",
              defaultModelSelection: modelSelection,
              defaultThreadEnvMode: null,
              hasCustomTitle: false,
              autoPull: false,
              faviconPath: null,
              projectIcon: null,
              scripts: [],
              trackedFolders: [],
              pinnedAt: null,
              archivedAt: null,
              createdAt: "2026-06-20T00:00:00.000Z",
              updatedAt: "2026-06-20T00:00:00.000Z",
              deletedAt: null,
            })
          : Option.none(),
      ),
  });
  const layerTitleRegeneration = ThreadTitleRegeneration.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ThreadFolderService.ThreadFolderService)({
          smartCandidates: () => Effect.succeed(candidates),
          applySmartPick,
        }),
        layerThreadManagement,
        layerProjectedProjects,
        Layer.mock(TextGeneration.TextGeneration)({ generateThreadTitle }),
        layerServerSettings,
        NodeServices.layer,
      ),
    ),
  );
  const layerTitleIdReconciler = ThreadTitleIdReconciler.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerThreadManagement,
        layerServerSettings,
        ProjectionStore.layer.pipe(
          Layer.provide(NodeCrypto.layerDigest),
          Layer.provide(layerDatabase),
        ),
        SecureRandom.layerWebCrypto,
      ),
    ),
  );
  return {
    layer: Layer.mergeAll(
      layerOrchestrator,
      layerThreadManagement,
      layerTitleRegeneration,
      layerTitleIdReconciler,
      layerOutbox,
      layerDatabase,
    ),
    generateThreadTitle,
    applySmartPick,
    candidates,
  };
}

function createThread(input: {
  readonly command: string;
  readonly thread: string;
  readonly projectId?: ProjectId;
  readonly worktreePath?: string;
}) {
  return Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const threadId = ThreadId.make(input.thread);
    yield* threads.dispatch({
      type: "thread.create",
      commandId: CommandId.make(input.command),
      threadId,
      projectId: input.projectId ?? projectId,
      title: "Seed title",
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: input.worktreePath ?? null,
      createdBy: "user",
      creationSource: "web",
    });
    return threadId;
  });
}

function dispatchUserMessage(input: {
  readonly command: string;
  readonly threadId: ThreadId;
  readonly text: string;
  readonly attachments?: ReadonlyArray<ChatAttachment>;
}) {
  return Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(input.command),
      threadId: input.threadId,
      messageId: MessageId.make(`${input.command}:message`),
      text: input.text,
      attachments: input.attachments ?? [],
      modelSelection,
      dispatchMode: { type: "defer_start" },
      createdBy: "user",
      creationSource: "web",
    });
  });
}

/** Records a settled source run with one exchange, as a provider turn would. */
function recordRun(input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly ordinal: number;
  readonly user: string;
  readonly assistant: string;
  readonly status?: "completed" | "rolled_back";
}) {
  return Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const now = yield* DateTime.now;
    const providerThreadId = ProviderThreadId.make(`${input.threadId}:provider`);
    const message = (role: "user" | "assistant", text: string) => ({
      id: EventId.make(`${input.runId}:${role}`),
      type: "message.updated" as const,
      threadId: input.threadId,
      runId: input.runId,
      occurredAt: now,
      payload: {
        id: MessageId.make(`${input.runId}:${role}`),
        threadId: input.threadId,
        runId: input.runId,
        nodeId: null,
        role,
        text,
        attachments: [],
        streaming: false,
        createdBy: "user" as const,
        creationSource: "web" as const,
        createdAt: now,
        updatedAt: now,
      },
    });
    yield* eventSink.write({
      events: [
        {
          id: EventId.make(`${input.runId}:created`),
          type: "run.created",
          threadId: input.threadId,
          runId: input.runId,
          occurredAt: now,
          payload: {
            id: input.runId,
            threadId: input.threadId,
            ordinal: input.ordinal,
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            providerThreadId,
            userMessageId: MessageId.make(`${input.runId}:user`),
            rootNodeId: null,
            activeAttemptId: null,
            status: input.status ?? "completed",
            requestedAt: now,
            startedAt: now,
            completedAt: now,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
        {
          id: EventId.make(`${input.runId}:provider-thread`),
          type: "provider-thread.updated",
          threadId: input.threadId,
          occurredAt: now,
          payload: {
            id: providerThreadId,
            driver: adapter.driver,
            providerInstanceId: modelSelection.instanceId,
            providerSessionId: null,
            appThreadId: input.threadId,
            ownerNodeId: null,
            nativeThreadRef: { driver: adapter.driver, nativeId: "native", strength: "strong" },
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: 1,
            lastRunOrdinal: input.ordinal,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          },
        },
        message("user", input.user),
        message("assistant", input.assistant),
      ],
    });
  });
}

function armRegeneration(input: { readonly command: string; readonly threadId: ThreadId }) {
  return Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const requestId = CommandId.make(input.command);
    yield* threads.dispatch({
      type: "thread.metadata.update",
      commandId: requestId,
      threadId: input.threadId,
      regenerateTitle: true,
    });
    return requestId;
  });
}

/** Forks a source thread at its middle run, between a rolled-back run and later work. */
function forkSeededSource(prefix: string, sideChat = false, rollbackPriorRun = true) {
  return Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const sourceThreadId = yield* createThread({
      command: `${prefix}:create`,
      thread: `${prefix}:source`,
    });
    yield* recordRun({
      threadId: sourceThreadId,
      runId: RunId.make(`${prefix}:run:0`),
      ordinal: 1,
      user: "Rolled back attempt",
      assistant: "Discarded.",
      status: rollbackPriorRun ? "rolled_back" : "completed",
    });
    yield* TestClock.adjust(1);
    const forkRunId = RunId.make(`${prefix}:run:1`);
    yield* recordRun({
      threadId: sourceThreadId,
      runId: forkRunId,
      ordinal: 2,
      user: "Move session storage from Redis to Postgres",
      assistant: "Sessions now persist in the Postgres sessions table.",
    });
    yield* recordRun({
      threadId: sourceThreadId,
      runId: RunId.make(`${prefix}:run:2`),
      ordinal: 3,
      user: "Later work the fork never saw",
      assistant: "Done.",
    });
    const forkThreadId = ThreadId.make(`${prefix}:target`);
    yield* threads.dispatch({
      type: "thread.fork",
      commandId: CommandId.make(`${prefix}:fork`),
      sourceThreadId,
      targetThreadId: forkThreadId,
      sourcePoint: { type: "run", runId: forkRunId },
      sideChat,
      createdBy: "user",
      creationSource: "web",
    });
    return { sourceThreadId, forkRunId, forkThreadId };
  });
}

describe("formatThreadTitleContext", () => {
  it("pins the first user message ahead of the retained tail once content stops fitting", () => {
    const context = ThreadTitleRegeneration.formatThreadTitleContext([
      { role: "user", text: `Ancient context that anchors the topic ${"x".repeat(600)}` },
      { role: "assistant", text: "y".repeat(6_000) },
      { role: "user", text: "z".repeat(1_500) },
    ]);
    assert.isTrue(context.message.includes("USER:\nAncient context that anchors the topic"));
    assert.isTrue(context.message.includes("[Earlier content truncated]\n\n"));
    assert.isTrue(context.message.includes("y".repeat(100)));
  });
});

describe("ThreadTitleRegenerationService", () => {
  it.effect("keeps a title set before the first message unless it is a placeholder", () =>
    Effect.gen(function* () {
      const seed = "work on this and pr to dev";
      const harness = makeHarness();
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        // An MCP launch names the thread, or leaves a placeholder, and sends no message.
        for (const [key, title, titleRenamed, compactFirst, expectedTitle, generates] of [
          [
            "preset",
            "[API] #4821 - retry webhook deliveries after a timeout",
            false,
            false,
            undefined,
            false,
          ],
          ["placeholder", placeholderThreadTitle("Parent", 0), false, false, seed, true],
          ["named like a placeholder", "Release thread 2", true, false, undefined, false],
          ["named, then compacted", "Release notes", true, true, undefined, false],
          ["draft titled by its /compact", "/compact", false, true, seed, true],
        ] as const) {
          const threadId = ThreadId.make(`thread:title:${key}`);
          yield* threads.dispatch({
            type: "thread.create",
            commandId: CommandId.make(`command:title:${key}:create`),
            threadId,
            projectId,
            title,
            ...(titleRenamed ? { titleRenamed } : {}),
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "agent",
            creationSource: "mcp",
          });
          if (compactFirst) {
            yield* threads.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make(`command:title:${key}:compact`),
              threadId,
              messageId: MessageId.make(`command:title:${key}:compact:message`),
              text: "/compact",
              titleSeed: "/compact",
              attachments: [],
              modelSelection,
              dispatchMode: { type: "defer_start" },
              createdBy: "user",
              creationSource: "web",
            });
          }
          const requestId = CommandId.make(`command:title:${key}:message`);
          yield* threads.dispatch({
            type: "message.dispatch",
            commandId: requestId,
            threadId,
            messageId: MessageId.make(`command:title:${key}:message:message`),
            text: seed,
            titleSeed: seed,
            attachments: [],
            modelSelection,
            dispatchMode: { type: "defer_start" },
            createdBy: "user",
            creationSource: "web",
          });

          const settled = yield* threads.getThreadProjection(threadId);
          assert.equal(settled.thread.title, expectedTitle ?? title, key);
          assert.equal(
            (yield* outbox.listByCommandId(requestId)).some(
              (effect) => effect.request.type === "thread-title.generate",
            ),
            generates,
            key,
          );
        }
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("keeps a fork's own rename when its first message arrives", () =>
    Effect.gen(function* () {
      const seed = "Try SQLite instead";
      const harness = makeHarness();
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const prefix = "thread:title:renamed-fork";
        const { sourceThreadId, forkRunId, forkThreadId } = yield* forkSeededSource(prefix);
        const rename = (key: string, threadId: ThreadId, title: string) =>
          threads.dispatch({
            type: "thread.metadata.update",
            commandId: CommandId.make(`${prefix}:${key}:rename`),
            threadId,
            title,
          });
        const fork = (key: string) =>
          Effect.gen(function* () {
            const targetThreadId = ThreadId.make(`${prefix}:${key}`);
            yield* threads.dispatch({
              type: "thread.fork",
              commandId: CommandId.make(`${prefix}:${key}:fork`),
              sourceThreadId,
              targetThreadId,
              sourcePoint: { type: "run", runId: forkRunId },
              createdBy: "user",
              creationSource: "web",
            });
            return targetThreadId;
          });
        yield* rename("renamed", forkThreadId, "Storage migration notes");
        yield* rename("source", sourceThreadId, "Renamed source");
        const forkOfRenamedSource = yield* fork("fork-of-renamed-source");
        const regenerated = yield* fork("regenerated");
        yield* rename("regenerated", regenerated, "Scratch name");
        yield* titleRegeneration.execute({
          threadId: regenerated,
          requestId: yield* armRegeneration({
            command: `${prefix}:regenerated:regenerate`,
            threadId: regenerated,
          }),
          kind: { type: "regenerate" },
        });

        for (const [key, threadId, expectedTitle, generates] of [
          ["renamed", forkThreadId, "Storage migration notes", false],
          ["fork of a renamed source", forkOfRenamedSource, seed, true],
          ["renamed, then regenerated", regenerated, seed, true],
        ] as const) {
          const requestId = CommandId.make(`${prefix}:${key}:message`);
          yield* threads.dispatch({
            type: "message.dispatch",
            commandId: requestId,
            threadId,
            messageId: MessageId.make(`${prefix}:${key}:message:message`),
            text: seed,
            titleSeed: seed,
            attachments: [],
            modelSelection,
            dispatchMode: { type: "defer_start" },
            createdBy: "user",
            creationSource: "web",
          });

          const settled = yield* threads.getThreadProjection(threadId);
          assert.equal(settled.thread.title, expectedTitle, key);
          assert.equal(
            (yield* outbox.listByCommandId(requestId)).some(
              (effect) => effect.request.type === "thread-title.generate",
            ),
            generates,
            key,
          );
        }
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect(
    "titles an image-only first message without sending bootstrap text to the title model",
    () =>
      Effect.gen(function* () {
        for (const prefix of ["", "Ultrathink:\n"]) {
          const harness = makeHarness();
          yield* Effect.gen(function* () {
            const threads = yield* ThreadManagement.ThreadManagementService;
            const service = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
            const threadId = yield* createThread({
              command: "image:create",
              thread: "image:thread",
            });
            const text = prefix + ATTACHMENT_ONLY_BOOTSTRAP_PROMPT;
            const attachments = [
              {
                type: "image" as const,
                id: ChatAttachmentId.make("diagram"),
                name: "diagram.png",
                mimeType: "image/png",
                sizeBytes: 10,
              },
            ];
            yield* dispatchUserMessage({ command: "image:message", threadId, text, attachments });
            const requestId = yield* armRegeneration({ command: "image:title", threadId });
            const messageId = MessageId.make("image:message:message");
            yield* service.execute({ threadId, requestId, kind: { type: "initial", messageId } });
            const call = harness.generateThreadTitle.mock.calls[0]?.[0];
            assert.equal(call?.message, "");
            assert.deepEqual(call?.attachments, attachments);
            const projection = yield* threads.getThreadProjection(threadId);
            assert.equal(projection.messages[0]?.text, text);
            assert.equal(projection.thread.title, "Generated title");
          }).pipe(Effect.provide(harness.layer));
        }
      }),
  );

  it.effect("arms and clears the regeneration marker through metadata commands", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const outbox = yield* EffectOutbox.EffectOutboxV2;
        const threadId = yield* createThread({
          command: "command:title:arm:create",
          thread: "thread:title:arm",
        });

        const firstRequest = yield* armRegeneration({ command: "command:title:arm:1", threadId });
        const armed = yield* threads.getThreadProjection(threadId);
        assert.equal(armed.thread.titleRegeneration?.requestId, firstRequest);
        assert.deepEqual(
          (yield* outbox.listByCommandId(firstRequest)).map((effect) => effect.request),
          [{ type: "thread-title.generate", kind: { type: "regenerate" } }],
        );

        yield* threads.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("command:title:arm:abandon"),
          threadId,
          regenerateTitle: false,
        });
        const abandoned = yield* threads.getThreadProjection(threadId);
        assert.isNotOk(abandoned.thread.titleRegeneration);

        yield* armRegeneration({ command: "command:title:arm:2", threadId });
        yield* threads.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("command:title:arm:rename"),
          threadId,
          title: "Manual title",
        });
        const renamed = yield* threads.getThreadProjection(threadId);
        assert.equal(renamed.thread.title, "Manual title");
        assert.isNotOk(renamed.thread.titleRegeneration);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("skips execution when the marker was superseded by a newer request", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const threadId = yield* createThread({
          command: "command:title:stale:create",
          thread: "thread:title:stale",
        });
        const staleRequest = yield* armRegeneration({ command: "command:title:stale:1", threadId });
        const currentRequest = yield* armRegeneration({
          command: "command:title:stale:2",
          threadId,
        });

        yield* titleRegeneration.execute({
          threadId,
          requestId: staleRequest,
          kind: { type: "regenerate" },
        });

        assert.equal(harness.generateThreadTitle.mock.calls.length, 0);
        const projection = yield* threads.getThreadProjection(threadId);
        assert.equal(projection.thread.title, "Seed title");
        assert.equal(projection.thread.titleRegeneration?.requestId, currentRequest);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("lands the regenerated title from the conversation digest", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        generateTitle: () => Effect.succeed({ title: "Fresh title", folderId: "folder:reviews" }),
      });
      const fs = yield* FileSystem.FileSystem;
      const existingWorktree = yield* fs.makeTempDirectoryScoped({ prefix: "title-worktree-" });
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const cases = [
          { name: "removed", worktreePath: "/repo-worktrees/removed-by-cleanup", cwd: "/repo" },
          { name: "existing", worktreePath: existingWorktree, cwd: existingWorktree },
        ];
        for (const [index, testCase] of cases.entries()) {
          const threadId = yield* createThread({
            command: `command:title:landing:${testCase.name}:create`,
            thread: `thread:title:landing:${testCase.name}`,
            worktreePath: testCase.worktreePath,
          });
          yield* dispatchUserMessage({
            command: `command:title:landing:${testCase.name}:message`,
            threadId,
            text: "Investigate the flaky login test",
          });
          const requestId = yield* armRegeneration({
            command: `command:title:landing:${testCase.name}:1`,
            threadId,
          });

          yield* titleRegeneration.execute({ threadId, requestId, kind: { type: "regenerate" } });

          const call = harness.generateThreadTitle.mock.calls[index]?.[0];
          assert.deepStrictEqual(call?.folders, harness.candidates);
          assert.deepStrictEqual(harness.applySmartPick.mock.calls[index], [
            threadId,
            "folder:reviews",
          ]);
          assert.equal(call?.previousTitle, "Seed title");
          assert.equal(call?.projectName, "Project");
          assert.equal(call?.projectTitle, "Project");
          assert.equal(call?.cwd, testCase.cwd);
          assert.include(call?.message, "USER:\nInvestigate the flaky login test");
          const projection = yield* threads.getThreadProjection(threadId);
          assert.equal(projection.thread.title, "Fresh title");
          assert.isNotOk(projection.thread.titleRegeneration);
          assert.deepInclude(projection.thread.lastTitleRegeneration, {
            requestId,
            status: "renamed",
          });
        }
      }).pipe(Effect.provide(harness.layer));
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("keeps title IDs unique across projects", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        generateTitle: () => Effect.succeed({ title: "Fix login bug" }),
        settings: { threadTitleIdPrefix: true, threadTitleIncludeProjectName: false },
      });
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const reconciler = yield* ThreadTitleIdReconciler.ThreadTitleIdReconciler;
        const threadId = (name: string) => ThreadId.make(`thread:title:id:${name}`);
        // The event reactor is not running in this harness; reconcile as it would after each event.
        const shown = Effect.fn(function* (name: string) {
          yield* reconciler.reconcile(threadId(name));
          const { thread } = yield* threads.getThreadProjection(threadId(name));
          return `${thread.titleId ?? "-"} ${thread.title}`;
        });
        const regenerate = Effect.fn(function* (name: string, round: number) {
          const requestId = yield* armRegeneration({
            command: `command:title:id:${name}:${round}`,
            threadId: threadId(name),
          });
          yield* titleRegeneration.execute({
            threadId: threadId(name),
            requestId,
            kind: { type: "regenerate" },
          });
          return yield* shown(name);
        });
        const setSettled = Effect.fn(function* (name: string, settled: boolean) {
          const commandId = CommandId.make(
            `command:title:id:${name}:${settled ? "settle" : "unsettle"}`,
          );
          if (settled) {
            yield* threads.dispatch({
              type: "thread.settle",
              commandId,
              threadId: threadId(name),
            });
          } else {
            yield* threads.dispatch({
              type: "thread.unsettle",
              commandId,
              threadId: threadId(name),
              reason: "user",
            });
          }
          return yield* shown(name);
        });
        for (const name of ["first", "second", "third", "fourth", "fifth"]) {
          yield* createThread({
            command: `command:title:id:${name}:create`,
            thread: `thread:title:id:${name}`,
            projectId:
              name === "first" || name === "third" || name === "fifth" ? otherProjectId : projectId,
          });
          yield* dispatchUserMessage({
            command: `command:title:id:${name}:message`,
            threadId: threadId(name),
            text: "The login button does nothing",
          });
        }

        assert.equal(yield* regenerate("first", 1), "F Fix login bug");
        yield* threads.dispatch({
          type: "thread.snooze",
          commandId: CommandId.make("command:title:id:first:snooze"),
          threadId: threadId("first"),
          snoozedUntil: DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours: 1 })),
        });
        assert.equal(yield* regenerate("second", 1), "F1 Fix login bug");
        assert.equal(yield* regenerate("first", 2), "F Fix login bug");
        const last = harness.generateThreadTitle.mock.calls.at(-1)?.[0];
        assert.equal(last?.previousTitle, "Fix login bug");
        assert.isUndefined(last?.projectName);
        assert.isUndefined(last?.projectTitle);
        assert.isUndefined(last?.folderContext?.projectName);

        assert.equal(yield* setSettled("second", true), "F1a Fix login bug");
        assert.equal(yield* regenerate("third", 1), "F1 Fix login bug");
        // F1 was taken while "second" was settled, so it comes back with the lowest free ID.
        assert.equal(yield* setSettled("second", false), "F2 Fix login bug");

        // A rename to another letter gets a fresh ID, and the ID alone keeps updatedAt.
        yield* threads.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("command:title:id:third:rename"),
          threadId: threadId("third"),
          title: "Cache tuning",
        });
        const before = (yield* threads.getThreadProjection(threadId("third"))).thread.updatedAt;
        assert.equal(yield* shown("third"), "C Cache tuning");
        const after = (yield* threads.getThreadProjection(threadId("third"))).thread.updatedAt;
        assert.equal(DateTime.toEpochMillis(after), DateTime.toEpochMillis(before));

        // Reconciles run one at a time, so concurrent ones never share an ID.
        yield* Effect.all([regenerate("fourth", 1), regenerate("fifth", 1)], {
          concurrency: "unbounded",
        });
        const ids = yield* Effect.forEach(["fourth", "fifth"], (name) =>
          threads.getThreadProjection(threadId(name)).pipe(Effect.map((p) => p.thread.titleId)),
        );
        assert.sameMembers(ids, ["F1", "F3"]);

        // An explicit write requesting another thread's ID gets reassigned too.
        yield* threads.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("command:title:id:fifth:duplicate"),
          threadId: threadId("fifth"),
          titleId: ids[0] ?? null,
        });
        const fifth = (yield* threads.getThreadProjection(threadId("fifth"))).thread;
        assert.equal(fifth.titleId, ids[1]);

        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO orchestration_v2_projection_threads (
            thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
            created_at, updated_at, payload_json
          )
          SELECT 'thread:title:id:unreadable', project_id, title, default_provider,
            runtime_mode, interaction_mode, created_at, updated_at, '{'
          FROM orchestration_v2_projection_threads WHERE thread_id = ${fifth.id}
        `;

        // Older builds could have persisted the same ID in two projects.
        const eventSink = yield* EventSink.EventSinkV2;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("legacy:duplicate-title-id"),
              type: "thread.metadata-updated",
              threadId: fifth.id,
              occurredAt: yield* DateTime.now,
              payload: { ...fifth, titleId: ids[0] ?? null },
            },
          ],
        });
        yield* reconciler.reconcileAll();
        const repaired = yield* Effect.forEach(["fourth", "fifth"], (name) =>
          threads.getThreadProjection(threadId(name)).pipe(Effect.map((p) => p.thread.titleId)),
        );
        assert.sameMembers(repaired, ["F1", "F3"]);

        // Archiving drops the ID, so unarchiving later cannot bring back a duplicate.
        yield* threads.dispatch({
          type: "thread.archive",
          commandId: CommandId.make("command:title:id:fourth:archive"),
          threadId: threadId("fourth"),
        });
        const archived = yield* threads.getThreadProjection(threadId("fourth"));
        assert.isNull(archived.thread.titleId ?? null);

        // Two commands for different threads can request the same free ID concurrently.
        const concurrentIds = ["first", "second"] as const;
        yield* Effect.forEach(
          concurrentIds,
          (name) =>
            threads.dispatch({
              type: "thread.metadata.update",
              commandId: CommandId.make(`command:title:id:${name}:concurrent-write`),
              threadId: threadId(name),
              titleId: "F99",
            }),
          { concurrency: "unbounded" },
        );
        const assigned = yield* Effect.forEach(concurrentIds, (name) =>
          threads.getThreadProjection(threadId(name)).pipe(Effect.map((p) => p.thread.titleId)),
        );
        assert.include(assigned, "F99");
        assert.equal(new Set(assigned).size, 2);

        yield* threads.dispatch({
          type: "thread.unarchive",
          commandId: CommandId.make("command:title:id:fourth:unarchive"),
          threadId: threadId("fourth"),
        });
        yield* threads.dispatch({
          type: "thread.metadata.update",
          commandId: CommandId.make("command:title:id:fourth:placeholder-write"),
          threadId: threadId("fourth"),
          title: "New thread",
          titleId: "F99",
        });
        const placeholder = (yield* threads.getThreadProjection(threadId("fourth"))).thread;
        assert.match(placeholder.titleId ?? "", /^F\d*$/);
        assert.notInclude(assigned, placeholder.titleId);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("drops the folder pick of a request replaced or cancelled while the model ran", () =>
    Effect.gen(function* () {
      for (const interruption of ["replaced", "cancelled"] as const) {
        let interrupt: Effect.Effect<void> = Effect.void;
        const harness = makeHarness({
          generateTitle: () =>
            interrupt.pipe(Effect.as({ title: "Fresh title", folderId: "folder:reviews" })),
        });
        yield* Effect.gen(function* () {
          const threads = yield* ThreadManagement.ThreadManagementService;
          const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
          const threadId = yield* createThread({
            command: `command:title:${interruption}:create`,
            thread: `thread:title:${interruption}`,
          });
          yield* dispatchUserMessage({
            command: `command:title:${interruption}:message`,
            threadId,
            text: "Investigate the flaky login test",
          });
          const requestId = yield* armRegeneration({
            command: `command:title:${interruption}:1`,
            threadId,
          });
          const context = yield* Effect.context<ThreadManagement.ThreadManagementService>();
          const next = CommandId.make(`command:title:${interruption}:2`);
          interrupt = threads
            .dispatch({
              type: "thread.metadata.update",
              commandId: next,
              threadId,
              regenerateTitle: interruption === "replaced",
            })
            .pipe(Effect.provide(context), Effect.orDie, Effect.asVoid);

          yield* titleRegeneration.execute({ threadId, requestId, kind: { type: "regenerate" } });

          assert.equal(harness.generateThreadTitle.mock.calls.length, 1);
          assert.deepStrictEqual(harness.applySmartPick.mock.calls, []);
        }).pipe(Effect.provide(harness.layer));
      }
    }),
  );

  it.effect.each([
    { name: "its first message", followUp: true },
    { name: "no message of its own yet", followUp: false },
  ])("titles a fork with $name from the source history up to the fork point", ({ followUp }) =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const { forkThreadId } = yield* forkSeededSource("thread:title:fork");
        const requestId = CommandId.make("command:title:fork:request");
        const messageId = MessageId.make("command:title:fork:request:message");
        if (followUp) {
          yield* threads.dispatch({
            type: "message.dispatch",
            commandId: requestId,
            threadId: forkThreadId,
            messageId,
            text: "Try SQLite instead",
            titleSeed: "Try SQLite instead",
            attachments: [],
            modelSelection,
            dispatchMode: { type: "defer_start" },
            createdBy: "user",
            creationSource: "web",
          });
        } else {
          yield* armRegeneration({ command: requestId, threadId: forkThreadId });
        }

        yield* titleRegeneration.execute({
          threadId: forkThreadId,
          requestId,
          kind: followUp ? { type: "initial", messageId } : { type: "regenerate" },
        });

        const call = harness.generateThreadTitle.mock.calls[0]?.[0];
        assert.equal(call?.message, followUp ? "Try SQLite instead" : "");
        assert.equal(call?.forkSource?.title, "Seed title");
        assert.include(call?.forkSource?.history, "Move session storage from Redis to Postgres");
        assert.include(call?.forkSource?.history, "Sessions now persist in the Postgres");
        assert.notInclude(call?.forkSource?.history, "Later work the fork never saw");
        assert.notInclude(call?.forkSource?.history, "Rolled back attempt");
        const fork = yield* threads.getThreadRecords(forkThreadId, []);
        assert.equal(fork.thread.title, "Generated title");
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect.each(["plain", "deleted source"] as const)(
    "refuses to title an empty thread with %s history",
    (history) =>
      Effect.gen(function* () {
        const harness = makeHarness();
        yield* Effect.gen(function* () {
          const threads = yield* ThreadManagement.ThreadManagementService;
          const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
          const { forkThreadId } = yield* forkSeededSource("thread:title:empty");
          const { thread } = yield* threads.getThreadProjection(forkThreadId);
          const eventSink = yield* EventSink.EventSinkV2;
          yield* eventSink.write({
            events: [
              {
                id: EventId.make("empty:lineage"),
                type: "thread.metadata-updated",
                threadId: forkThreadId,
                occurredAt: yield* DateTime.now,
                payload: {
                  ...thread,
                  forkedFrom:
                    history === "plain"
                      ? null
                      : {
                          type: "run",
                          threadId: ThreadId.make("absent"),
                          runId: RunId.make("absent"),
                        },
                },
              },
            ],
          });
          const requestId = yield* armRegeneration({
            command: "empty:request",
            threadId: forkThreadId,
          });
          yield* titleRegeneration.execute({
            threadId: forkThreadId,
            requestId,
            kind: { type: "regenerate" },
          });
          assert.equal(harness.generateThreadTitle.mock.calls.length, 0);
          const fork = yield* threads.getThreadRecords(forkThreadId, []);
          assert.deepInclude(fork.thread.lastTitleRegeneration, {
            requestId,
            status: "failed",
            message: "This thread has no messages to title yet.",
          });
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect("keeps the fork point when the source rolls it back after forking", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const { sourceThreadId, forkRunId, forkThreadId } = yield* forkSeededSource(
          "thread:title:rollback",
          false,
          false,
        );
        yield* TestClock.adjust(1);
        const source = yield* threads.getThreadRecords(sourceThreadId, ["runs"]);
        const run = source.runs.find((run) => run.id === forkRunId);
        assert.isDefined(run);
        const now = yield* DateTime.now;
        const eventSink = yield* EventSink.EventSinkV2;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("source:rollback"),
              type: "run.updated",
              threadId: sourceThreadId,
              runId: run.id,
              occurredAt: now,
              payload: { ...run, status: "rolled_back", completedAt: now },
            },
          ],
        });
        const requestId = yield* armRegeneration({
          command: "rollback:request",
          threadId: forkThreadId,
        });
        yield* titleRegeneration.execute({
          threadId: forkThreadId,
          requestId,
          kind: { type: "regenerate" },
        });
        const call = harness.generateThreadTitle.mock.calls[0]?.[0];
        assert.include(call?.forkSource?.history, "Move session storage from Redis to Postgres");
        assert.include(call?.forkSource?.history, "Rolled back attempt");
        assert.notInclude(call?.forkSource?.history, "Later work the fork never saw");
        const fork = yield* threads.getThreadRecords(forkThreadId, []);
        assert.equal(fork.thread.title, "Generated title");
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("does not inherit imported history when the fork point is missing", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const { sourceThreadId, forkThreadId } = yield* forkSeededSource("thread:title:invalid");
        yield* dispatchUserMessage({
          command: "imported:message",
          threadId: sourceThreadId,
          text: "Imported history",
        });
        const source = yield* threads.getThreadRecords(sourceThreadId, []);
        const fork = yield* threads.getThreadRecords(forkThreadId, []);
        const eventSink = yield* EventSink.EventSinkV2;
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("source:imported"),
              type: "thread.metadata-updated",
              threadId: sourceThreadId,
              occurredAt: yield* DateTime.now,
              payload: { ...source.thread, historyOrigin: "v1_import" },
            },
            {
              id: EventId.make("fork:missing-run"),
              type: "thread.metadata-updated",
              threadId: forkThreadId,
              occurredAt: yield* DateTime.now,
              payload: {
                ...fork.thread,
                forkedFrom: {
                  type: "run",
                  threadId: sourceThreadId,
                  runId: RunId.make("absent:run"),
                },
              },
            },
          ],
        });
        const requestId = yield* armRegeneration({
          command: "invalid:request",
          threadId: forkThreadId,
        });
        yield* titleRegeneration.execute({
          threadId: forkThreadId,
          requestId,
          kind: { type: "regenerate" },
        });
        assert.equal(harness.generateThreadTitle.mock.calls.length, 0);
        const updated = yield* threads.getThreadRecords(forkThreadId, []);
        assert.deepInclude(updated.thread.lastTitleRegeneration, {
          requestId,
          status: "failed",
          message: "This thread has no messages to title yet.",
        });
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("inherits a side chat's own exchange without its parent's history", () =>
    Effect.gen(function* () {
      const harness = makeHarness();
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const { forkThreadId: sideChatId } = yield* forkSeededSource(
          "thread:title:side-ancestor",
          true,
        );
        const runId = RunId.make("side:run");
        yield* recordRun({
          threadId: sideChatId,
          runId,
          ordinal: 1,
          user: "Side topic",
          assistant: "Side answer",
        });
        const threadId = ThreadId.make("side:fork");
        yield* threads.dispatch({
          type: "thread.fork",
          commandId: CommandId.make("side:fork"),
          sourceThreadId: sideChatId,
          targetThreadId: threadId,
          sourcePoint: { type: "run", runId },
          title: "Side fork",
          createdBy: "user",
          creationSource: "web",
        });
        const requestId = yield* armRegeneration({ command: "side:request", threadId });
        yield* titleRegeneration.execute({ threadId, requestId, kind: { type: "regenerate" } });
        const call = harness.generateThreadTitle.mock.calls[0]?.[0];
        assert.equal(call?.forkSource?.title, "Seed title fork");
        assert.include(call?.forkSource?.history, "Side topic");
        assert.include(call?.forkSource?.history, "Side answer");
        assert.notInclude(call?.forkSource?.history, "Move session storage");
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("clears the marker and keeps the title when generation fails", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        generateTitle: () =>
          Effect.fail(
            new TextGenerationError({
              operation: "generateThreadTitle",
              detail:
                "Codex CLI command failed: OpenAI Codex\nuser\nConversation text\nmodel unavailable\n",
            }),
          ),
      });
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const threadId = yield* createThread({
          command: "command:title:failure:create",
          thread: "thread:title:failure",
        });
        yield* dispatchUserMessage({
          command: "command:title:failure:message",
          threadId,
          text: "Some conversation",
        });
        const requestId = yield* armRegeneration({ command: "command:title:failure:1", threadId });

        yield* titleRegeneration.execute({ threadId, requestId, kind: { type: "regenerate" } });

        assert.equal(harness.generateThreadTitle.mock.calls.length, 1);
        const projection = yield* threads.getThreadProjection(threadId);
        assert.equal(projection.thread.title, "Seed title");
        assert.isNotOk(projection.thread.titleRegeneration);
        assert.deepInclude(projection.thread.lastTitleRegeneration, {
          requestId,
          status: "failed",
          message: "model unavailable",
        });
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("does not retry an initial title after the provider refuses with 403", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        generateTitle: () =>
          Effect.fail(
            new TextGenerationError({
              operation: "generateThreadTitle",
              detail:
                "Codex CLI command failed: OpenAI Codex\nERROR: Reconnecting... 5/5\nERROR: unexpected status 403 Forbidden: model: gpt-6-luna\n",
            }),
          ),
      });
      yield* Effect.gen(function* () {
        const service = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const threadId = yield* createThread({
          command: "command:title:forbidden:create",
          thread: "thread:title:forbidden",
        });
        yield* dispatchUserMessage({
          command: "command:title:forbidden:message",
          threadId,
          text: "Fix the flaky login test",
        });
        const requestId = yield* armRegeneration({ command: "command:title:forbidden", threadId });
        const messageId = MessageId.make("command:title:forbidden:message:message");

        const fiber = yield* Effect.forkChild(
          service.execute({ threadId, requestId, kind: { type: "initial", messageId } }),
        );
        yield* TestClock.adjust("1 minute");
        yield* Fiber.join(fiber);

        assert.equal(harness.generateThreadTitle.mock.calls.length, 1);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("retries an initial title after a transient failure", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        generateTitle: () =>
          Effect.fail(
            new TextGenerationError({
              operation: "generateThreadTitle",
              detail: "Codex CLI request timed out.",
            }),
          ),
      });
      yield* Effect.gen(function* () {
        const service = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const threadId = yield* createThread({
          command: "command:title:timeout:create",
          thread: "thread:title:timeout",
        });
        yield* dispatchUserMessage({
          command: "command:title:timeout:message",
          threadId,
          text: "Fix the flaky login test",
        });
        const requestId = yield* armRegeneration({ command: "command:title:timeout", threadId });
        const messageId = MessageId.make("command:title:timeout:message:message");

        const fiber = yield* Effect.forkChild(
          service.execute({ threadId, requestId, kind: { type: "initial", messageId } }),
        );
        yield* TestClock.adjust("1 minute");
        yield* Fiber.join(fiber);

        assert.equal(harness.generateThreadTitle.mock.calls.length, 3);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("cuts a long failure message without splitting an emoji", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        generateTitle: () =>
          Effect.fail(
            new TextGenerationError({
              operation: "generateThreadTitle",
              detail: `${"a".repeat(298)}🚀 and the rest of the error`,
            }),
          ),
      });
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const threadId = yield* createThread({
          command: "command:title:long-failure:create",
          thread: "thread:title:long-failure",
        });
        yield* dispatchUserMessage({
          command: "command:title:long-failure:message",
          threadId,
          text: "Some conversation",
        });
        const requestId = yield* armRegeneration({
          command: "command:title:long-failure:1",
          threadId,
        });

        yield* titleRegeneration.execute({ threadId, requestId, kind: { type: "regenerate" } });

        const projection = yield* threads.getThreadProjection(threadId);
        assert.equal(projection.thread.lastTitleRegeneration?.message, `${"a".repeat(298)}…`);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("records an unchanged outcome when the model keeps the current title", () =>
    Effect.gen(function* () {
      const harness = makeHarness({
        generateTitle: () => Effect.succeed({ title: "Seed title" }),
      });
      yield* Effect.gen(function* () {
        const threads = yield* ThreadManagement.ThreadManagementService;
        const titleRegeneration = yield* ThreadTitleRegeneration.ThreadTitleRegenerationService;
        const threadId = yield* createThread({
          command: "command:title:unchanged:create",
          thread: "thread:title:unchanged",
        });
        yield* dispatchUserMessage({
          command: "command:title:unchanged:message",
          threadId,
          text: "Some conversation",
        });
        const requestId = yield* armRegeneration({
          command: "command:title:unchanged:1",
          threadId,
        });

        yield* titleRegeneration.execute({ threadId, requestId, kind: { type: "regenerate" } });

        const projection = yield* threads.getThreadProjection(threadId);
        assert.deepInclude(projection.thread.lastTitleRegeneration, {
          requestId,
          status: "unchanged",
        });
      }).pipe(Effect.provide(harness.layer));
    }),
  );
});
