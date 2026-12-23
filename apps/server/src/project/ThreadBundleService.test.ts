import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ChatAttachmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderThreadId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { CLAUDE_MODEL_SELECTION, CODEX_MODEL_SELECTION } from "../../testkit/fixtures/shared.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import * as ProjectService from "./ProjectService.ts";
import {
  claudeProjectDirName,
  ThreadBundleService,
  layer,
  validateBundleFilePath,
} from "./ThreadBundleService.ts";

const projectId = ProjectId.make("thread-bundle-project");
const sourceThreadId = ThreadId.make("thread-bundle-source");
const sourceRunId = RunId.make("thread-bundle-source-run");
const nativeId = "11111111-2222-4333-8444-555555555555";
const rolloutId = "66666666-7777-4888-9999-aaaaaaaaaaaa";
const parentId = "bbbbbbbb-cccc-4ddd-8eee-ffffffffffff";
const parentRolloutId = "12121212-3434-4565-8787-909090909090";
const attachmentId = "thread-bundle-source-12345678-1234-4234-8234-123456789abc";
const now = DateTime.makeUnsafe("2026-11-30T10:00:00.000Z");
const stores = Layer.mergeAll(
  EventStore.layer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));
const persistence = Layer.mergeAll(
  stores,
  EventSink.layer.pipe(Layer.provide(stores)),
  ProviderSessionRuntime.layer.pipe(Layer.provide(SqlitePersistence.layerMemory)),
  IdAllocator.layer,
);

const base = (id: string, ordinal: number, parentItemId: string | null = null) => ({
  id: TurnItemId.make(id),
  threadId: sourceThreadId,
  runId: sourceRunId,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: parentItemId === null ? null : TurnItemId.make(parentItemId),
  ordinal,
  status: "completed" as const,
  title: null,
  startedAt: now,
  completedAt: now,
  updatedAt: now,
});

const sourceItems: ReadonlyArray<OrchestrationV2TurnItem> = [
  {
    ...base("user", 1),
    type: "user_message",
    createdBy: "user",
    creationSource: "web",
    messageId: MessageId.make("source-user"),
    inputIntent: "turn_start",
    text: "Run the tests",
    attachments: [
      {
        type: "image",
        id: ChatAttachmentId.make(attachmentId),
        name: "shot.png",
        mimeType: "image/png",
        sizeBytes: 3,
      },
    ],
  },
  { ...base("thinking", 2), type: "reasoning", text: "Tests live in apps.", streaming: false },
  {
    ...base("command", 3, "thinking"),
    type: "command_execution",
    input: "vp test run",
    output: "1 passed",
    exitCode: 0,
  },
  {
    ...base("answer", 4),
    type: "assistant_message",
    messageId: MessageId.make("source-answer"),
    text: "They pass.",
    streaming: false,
  },
];

const makeService = Effect.fn(function* (input: {
  readonly driver: "claudeAgent" | "codex";
  readonly home: { current: string };
  readonly workspace: string;
  readonly runStatus: string;
}) {
  const modelSelection = input.driver === "codex" ? CODEX_MODEL_SELECTION : CLAUDE_MODEL_SELECTION;
  const providerThreadId = ProviderThreadId.make("source-provider-thread");
  const projection = {
    thread: {
      id: sourceThreadId,
      title: "Source thread",
      modelSelection,
      createdAt: now,
      activeProviderThreadId: providerThreadId,
    },
    runs: [{ id: sourceRunId, status: input.runStatus }],
    messages: [],
    providerThreads: [
      {
        id: providerThreadId,
        driver: ProviderDriverKind.make(input.driver),
        providerInstanceId: modelSelection.instanceId,
        nativeThreadRef: { driver: input.driver, nativeId, strength: "strong" },
      },
    ],
    visibleTurnItems: sourceItems.map((item, position) => ({
      position,
      visibility: "local",
      sourceThreadId,
      sourceItemId: item.id,
      item,
    })),
    updatedAt: now,
  } as unknown as OrchestrationV2ThreadProjection;
  const context = yield* Layer.build(
    layer.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          Layer.succeed(EventSink.EventSinkV2, yield* EventSink.EventSinkV2),
          Layer.succeed(IdAllocator.IdAllocatorV2, yield* IdAllocator.IdAllocatorV2),
          Layer.succeed(
            ProviderSessionRuntime.ProviderSessionRuntimeRepository,
            yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository,
          ),
          ServerSettings.layerTest(),
          SecureRandom.layerWebCrypto,
          ServerConfig.layerTest(input.workspace, { prefix: "t3-bundle-config-" }),
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadSnapshot: () =>
              Effect.succeed({ schemaVersion: 1, snapshotSequence: 1, projection }),
          }),
          Layer.mock(AgentSessionScanner.AgentSessionScanner)({
            sessionHome: () =>
              Effect.sync(() => ({ driver: input.driver, homePath: input.home.current })),
          }),
          Layer.mock(ProjectService.ProjectService)({
            getById: () =>
              Effect.succeedSome({
                id: projectId,
                title: "Project",
                workspaceRoot: input.workspace,
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-11-30T10:00:00.000Z",
                updatedAt: "2026-11-30T10:00:00.000Z",
                deletedAt: null,
              }),
          }),
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
            list: () => Effect.succeed([modelSelection.instanceId]),
          }),
        ),
      ),
    ),
  );
  return {
    service: Context.get(context, ThreadBundleService),
    attachmentsDir: Context.get(context, ServerConfig.ServerConfig).attachmentsDir,
  };
});

it.effect("moves every history item and the Claude session, which the copy resumes", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sourceHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bundle-src-" });
    const targetHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bundle-dst-" });
    const workspace = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bundle-ws-" });
    const sourceProject = path.join(sourceHome, "projects", "-source-checkout");
    yield* fileSystem.makeDirectory(path.join(sourceProject, nativeId, "subagents"), {
      recursive: true,
    });
    yield* fileSystem.writeFileString(
      path.join(sourceProject, `${nativeId}.jsonl`),
      `{"sessionId":"${nativeId}","type":"user"}\n`,
    );
    yield* fileSystem.writeFileString(
      path.join(sourceProject, nativeId, "subagents", "agent-a.jsonl"),
      `{"sessionId":"${nativeId}"}\n`,
    );
    yield* fileSystem.makeDirectory(path.join(sourceHome, "file-history", nativeId), {
      recursive: true,
    });
    yield* fileSystem.writeFileString(
      path.join(sourceHome, "file-history", nativeId, "abc@v1"),
      "before",
    );

    const home = { current: sourceHome };
    const { service, attachmentsDir } = yield* makeService({
      driver: "claudeAgent",
      home,
      workspace,
      runStatus: "completed",
    });
    yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
    yield* fileSystem.writeFileString(path.join(attachmentsDir, `${attachmentId}.png`), "png");
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;

    const bundle = yield* service.exportThread({ threadId: sourceThreadId });
    expect(bundle.items.map((item) => item.type)).toEqual([
      "user_message",
      "reasoning",
      "command_execution",
      "assistant_message",
    ]);
    expect(bundle.attachments.map((file) => file.path)).toEqual([`${attachmentId}.png`]);
    expect(
      bundle.nativeSession?.files.map(({ root, path }) => `${root}:${path}`).toSorted(),
    ).toEqual([
      `claude-file-history:${nativeId}/abc@v1`,
      `claude-project:${nativeId}.jsonl`,
      `claude-project:${nativeId}/subagents/agent-a.jsonl`,
    ]);

    home.current = targetHome;
    const first = yield* service.importThread({ projectId, bundle });
    const second = yield* service.importThread({ projectId, bundle });
    expect(first.resumesNativeSession).toBe(true);

    const records = yield* projections.getThreadRecords(first.threadId, [
      "turnItems",
      "messages",
      "providerThreads",
    ]);
    expect(records.thread.historyOrigin).toBe("v1_import");
    expect(records.turnItems.map((item) => ({ type: item.type, runId: item.runId }))).toEqual([
      { type: "user_message", runId: null },
      { type: "reasoning", runId: null },
      { type: "command_execution", runId: null },
      { type: "assistant_message", runId: null },
    ]);
    const [user, thinking, command] = records.turnItems;
    expect(command?.parentItemId).toBe(thinking?.id);
    expect(records.messages.map(({ role, text }) => ({ role, text }))).toEqual([
      { role: "user", text: "Run the tests" },
      { role: "assistant", text: "They pass." },
    ]);

    // The copy owns its attachment, so deleting the source's file keeps it.
    const copiedAttachment = user?.type === "user_message" ? user.attachments[0]?.id : undefined;
    expect(copiedAttachment).toBeDefined();
    expect(copiedAttachment).not.toBe(attachmentId);
    expect(
      yield* fileSystem.readFileString(path.join(attachmentsDir, `${copiedAttachment}.png`)),
    ).toBe("png");

    // Each copy gets its own native session, so two copies here never share one.
    const newId = records.providerThreads[0]?.nativeThreadRef?.nativeId;
    const secondRecords = yield* projections.getThreadRecords(second.threadId, ["providerThreads"]);
    expect(newId).toBeDefined();
    expect(newId).not.toBe(nativeId);
    expect(secondRecords.providerThreads[0]?.nativeThreadRef?.nativeId).not.toBe(newId);
    expect(records.thread.activeProviderThreadId).toBe(records.providerThreads[0]?.id);

    const targetProject = path.join(
      targetHome,
      "projects",
      claudeProjectDirName(yield* fileSystem.realPath(workspace)),
    );
    expect(yield* fileSystem.readFileString(path.join(targetProject, `${newId}.jsonl`))).toBe(
      `{"sessionId":"${newId}","type":"user"}\n`,
    );
    expect(
      yield* fileSystem.readFileString(
        path.join(targetProject, `${newId}`, "subagents", "agent-a.jsonl"),
      ),
    ).toBe(`{"sessionId":"${newId}"}\n`);
    expect(
      yield* fileSystem.readFileString(path.join(targetHome, "file-history", `${newId}`, "abc@v1")),
    ).toBe("before");
    const runtime = yield* runtimes.getByThreadId({ threadId: first.threadId });
    expect(runtime._tag === "Some" ? runtime.value.resumeCursor : null).toEqual({
      threadId: first.threadId,
      resume: newId,
    });
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(persistence, NodeServices.layer).pipe(
        Layer.provideMerge(NodeCrypto.layerSecureRandom),
      ),
    ),
  ),
);

it.effect("carries every rollout of a rewound Codex thread, and no session mid-turn", () =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const sourceHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bundle-src-" });
    const targetHome = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bundle-dst-" });
    const workspace = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-bundle-ws-" });
    const day = path.join(sourceHome, "sessions", "2026", "11", "30");
    yield* fileSystem.makeDirectory(day, { recursive: true });
    // A fork of the parent's rewound rollout, later rewound itself.
    const parentOriginal = `rollout-2026-11-30T08-00-00-${parentId}.jsonl`;
    const parent = `rollout-2026-11-30T09-00-00-${parentId}_${parentRolloutId}.jsonl`;
    const original = `rollout-2026-11-30T10-00-00-${nativeId}.jsonl`;
    const rewound = `rollout-2026-11-30T11-00-00-${nativeId}_${rolloutId}.jsonl`;
    const meta = (id: string, baseId: string | null) =>
      JSON.stringify({
        type: "session_meta",
        payload: { id, ...(baseId === null ? {} : { history_base: { thread_id: baseId } }) },
      });
    yield* fileSystem.writeFileString(path.join(day, parentOriginal), `${meta(parentId, null)}\n`);
    yield* fileSystem.writeFileString(path.join(day, parent), `${meta(parentId, parentId)}\n`);
    yield* fileSystem.writeFileString(
      path.join(day, original),
      `${meta(nativeId, parentRolloutId)}\n`,
    );
    yield* fileSystem.writeFileString(
      path.join(day, rewound),
      `${meta(nativeId, nativeId)}\n{"rollout":"${rolloutId}"}\n`,
    );

    const home = { current: sourceHome };
    const idle = yield* makeService({ driver: "codex", home, workspace, runStatus: "completed" });
    const bundle = yield* idle.service.exportThread({ threadId: sourceThreadId });
    expect(bundle.nativeSession?.files.map((file) => file.path).toSorted()).toEqual([
      `sessions/2026/11/30/${parentOriginal}`,
      `sessions/2026/11/30/${parent}`,
      `sessions/2026/11/30/${original}`,
      `sessions/2026/11/30/${rewound}`,
    ]);

    home.current = targetHome;
    const imported = yield* idle.service.importThread({ projectId, bundle });
    expect(imported.resumesNativeSession).toBe(true);
    const targetDay = path.join(targetHome, "sessions", "2026", "11", "30");
    const copied = (yield* fileSystem.readDirectory(targetDay)).toSorted();
    expect(copied).toHaveLength(4);
    const contents = yield* Effect.forEach(copied, (name) =>
      fileSystem.readFileString(path.join(targetDay, name)),
    );
    // Every id in the chain is fresh, consistently in names and contents.
    const everything = contents.join("") + copied.join("");
    expect(everything).not.toContain(nativeId);
    expect(everything).not.toContain(rolloutId);
    expect(everything).not.toContain(parentId);
    expect(everything).not.toContain(parentRolloutId);

    home.current = sourceHome;
    const running = yield* makeService({ driver: "codex", home, workspace, runStatus: "running" });
    const midTurn = yield* running.service.exportThread({ threadId: sourceThreadId });
    expect(midTurn.nativeSession).toBeNull();
    expect(midTurn.items).toHaveLength(sourceItems.length);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.merge(persistence, NodeServices.layer).pipe(
        Layer.provideMerge(NodeCrypto.layerSecureRandom),
      ),
    ),
  ),
);

it("keeps bundled files inside their session", () => {
  const cases: ReadonlyArray<[Parameters<typeof validateBundleFilePath>[0], boolean]> = [
    [{ root: "claude-project", path: `${nativeId}.jsonl` }, true],
    [{ root: "claude-project", path: `${nativeId}/subagents/agent-a.jsonl` }, true],
    [{ root: "claude-project", path: "other.jsonl" }, false],
    [{ root: "claude-project", path: `${nativeId}/../../escape` }, false],
    [{ root: "claude-file-history", path: `${nativeId}/abc@v1` }, true],
    [{ root: "claude-file-history", path: nativeId }, false],
    [
      {
        root: "codex-home",
        path: `sessions/2026/11/30/rollout-2026-11-30T10-00-00-${nativeId}.jsonl`,
      },
      true,
    ],
    [
      {
        root: "codex-home",
        path: `sessions/2026/11/30/rollout-2026-11-30T10-00-00-${nativeId}_${rolloutId}.jsonl`,
      },
      true,
    ],
    [{ root: "codex-home", path: "config.toml" }, false],
    [{ root: "codex-home", path: `sessions/a/b/c/rollout-x-${nativeId}.jsonl` }, false],
    [{ root: "codex-home", path: `/etc/rollout-${nativeId}.jsonl` }, false],
    [{ root: "attachments", path: "thread-1234.png" }, true],
    [{ root: "attachments", path: "nested/thread-1234.png" }, false],
    [{ root: "attachments", path: "..\\escape" }, false],
  ];
  for (const [file, valid] of cases) {
    expect(validateBundleFilePath(file, nativeId) === null, file.path).toBe(valid);
  }
});
