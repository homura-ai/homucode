import {
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  DEFAULT_RUNTIME_MODE,
  isRuntimeModeAbove,
  AgentSessionImportProjectNotFoundError,
  EventId,
  MessageId,
  ProviderDriverKind,
  type ProviderInstanceId,
  ThreadBundleExportError,
  ThreadBundleImportError,
  TurnItemId,
  type ChatAttachment,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2TurnItem,
  type ThreadBundle,
  type ThreadBundleExportInput,
  type ThreadBundleFile,
  type ThreadBundleImportInput,
  type ThreadBundleImportResult,
  type ThreadBundleNativeSession,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import {
  htmlRenderFromToolItem,
  mcpAppFromToolItem,
  previewRecordingIdFromToolItem,
} from "@t3tools/shared/toolOutput";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { resolveAttachmentPath, resolveAttachmentPathById } from "../attachmentStore.ts";
import {
  normalizeAttachmentRelativePath,
  resolveAttachmentRelativePath,
} from "../attachmentPaths.ts";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import * as ProjectService from "./ProjectService.ts";

const IMPORT_EVENT_PREFIX = "thread-bundle-import:v1";
/** Above this the bundle drops the native session and attachments; the history items still move. */
const THREAD_BUNDLE_MAX_FILE_BYTES = 200 * 1024 * 1024;
// Claude Code shortens longer project folder names with a hash this server cannot reproduce.
const CLAUDE_PROJECT_DIR_MAX_CHARS = 200;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isExportError = Schema.is(ThreadBundleExportError);
const isImportError = Schema.is(ThreadBundleImportError);
const isProjectNotFound = Schema.is(AgentSessionImportProjectNotFoundError);
const BUSY_RUN_STATUSES = new Set(["preparing", "queued", "starting", "running"]);
const SETTLED_ITEM_STATUSES = new Set(["idle", "completed", "failed", "cancelled", "interrupted"]);

export const claudeProjectDirName = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

/** Rejects paths that could leave their root; peers send these. */
export function validateBundleFilePath(
  file: Pick<ThreadBundleFile, "root" | "path">,
  nativeThreadId: string | null,
): string | null {
  const { path } = file;
  const segments = path.split("/");
  if (
    path.startsWith("/") ||
    path.includes("\\") ||
    path.includes("\0") ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..")
  ) {
    return `Unsafe bundle file path: ${path}`;
  }
  switch (file.root) {
    case "attachments":
      return segments.length === 1 ? null : `Unsafe attachment path: ${path}`;
    case "claude-project":
      return nativeThreadId !== null &&
        (path === `${nativeThreadId}.jsonl` || segments[0] === nativeThreadId)
        ? null
        : `Claude session file outside its session: ${path}`;
    case "claude-file-history":
      return nativeThreadId !== null && segments[0] === nativeThreadId && segments.length > 1
        ? null
        : `Claude file history outside its session: ${path}`;
    case "codex-home":
      return nativeThreadId !== null &&
        segments[0] === "sessions" &&
        segments.length > 1 &&
        /^rollout-.*\.jsonl$/.test(segments.at(-1)!) &&
        segments.at(-1)!.endsWith(`-${nativeThreadId}.jsonl`)
        ? null
        : `Codex session file outside its session: ${path}`;
  }
}

/** Swaps one native session id for another of the same length, in place. */
function replaceSessionId(bytes: Uint8Array, from: string, to: string): Uint8Array {
  const fromBytes = Buffer.from(from, "utf8");
  const toBytes = Buffer.from(to, "utf8");
  if (fromBytes.length !== toBytes.length) throw new Error("Session ids differ in length");
  const buffer = Buffer.from(bytes);
  let index = buffer.indexOf(fromBytes);
  while (index !== -1) {
    toBytes.copy(buffer, index);
    index = buffer.indexOf(fromBytes, index + fromBytes.length);
  }
  return buffer;
}

function itemAttachmentIds(item: OrchestrationV2TurnItem): {
  readonly chat: ReadonlyArray<ChatAttachment>;
  readonly ids: ReadonlyArray<string>;
} {
  const chat =
    item.type === "user_message" || item.type === "assistant_message"
      ? (item.attachments ?? [])
      : [];
  const tool = "toolName" in item ? (item as { toolName: string | null; output?: unknown }) : null;
  const id =
    tool === null
      ? undefined
      : (htmlRenderFromToolItem(tool)?.attachmentId ??
        mcpAppFromToolItem(tool)?.attachmentId ??
        previewRecordingIdFromToolItem(tool));
  return { chat, ids: id === undefined ? [] : [id] };
}

function messageFromItem(
  item: Extract<OrchestrationV2TurnItem, { type: "user_message" | "assistant_message" }>,
): OrchestrationV2ConversationMessage {
  const at = item.startedAt ?? item.updatedAt;
  return {
    createdBy: item.type === "user_message" ? item.createdBy : "agent",
    creationSource: item.type === "user_message" ? item.creationSource : "server",
    id: item.messageId,
    threadId: item.threadId,
    runId: item.runId,
    nodeId: item.nodeId,
    role: item.type === "user_message" ? "user" : "assistant",
    text: item.text,
    attachments: item.attachments ?? [],
    streaming: false,
    createdAt: at,
    updatedAt: item.updatedAt,
  };
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const scanner = yield* AgentSessionScanner.AgentSessionScanner;
  const projects = yield* ProjectService.ProjectService;
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const runtimes = yield* ProviderSessionRuntime.ProviderSessionRuntimeRepository;
  const registry = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const random = yield* SecureRandom.SecureRandom;
  const ceiling = settingsService.managedPolicy?.limits?.maxRuntimeMode;

  const readFile = (root: ThreadBundleFile["root"], relativePath: string, filePath: string) =>
    fileSystem.readFile(filePath).pipe(
      Effect.map((bytes): ThreadBundleFile => ({
        root,
        path: relativePath,
        contentBase64: Buffer.from(bytes).toString("base64"),
      })),
    );

  /** Every file under `directory`, as paths relative to `base`. */
  const listFiles = Effect.fnUntraced(function* (base: string, directory: string) {
    const exists = yield* fileSystem.exists(directory).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return [];
    const entries = yield* fileSystem.readDirectory(directory, { recursive: true });
    const files: Array<string> = [];
    for (const entry of entries) {
      const full = path.join(directory, entry);
      const info = yield* Effect.option(fileSystem.stat(full));
      if (Option.isSome(info) && info.value.type === "File") {
        files.push(path.relative(base, full).split(path.sep).join("/"));
      }
    }
    return files;
  });

  const exportClaudeSession = Effect.fnUntraced(function* (homePath: string, nativeId: string) {
    const projectsDir = path.join(homePath, "projects");
    let best: { readonly dir: string; readonly mtime: number } | undefined;
    for (const project of yield* fileSystem
      .readDirectory(projectsDir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))) {
      const dir = path.join(projectsDir, project);
      const info = yield* Effect.option(fileSystem.stat(path.join(dir, `${nativeId}.jsonl`)));
      if (Option.isNone(info) || info.value.type !== "File") continue;
      const mtime = Option.match(info.value.mtime, {
        onNone: () => 0,
        onSome: (date) => date.getTime(),
      });
      if (best === undefined || mtime > best.mtime) best = { dir, mtime };
    }
    if (best === undefined) return null;
    const projectDir = best.dir;
    const files: Array<ThreadBundleFile> = [
      yield* readFile(
        "claude-project",
        `${nativeId}.jsonl`,
        path.join(projectDir, `${nativeId}.jsonl`),
      ),
    ];
    for (const relative of yield* listFiles(projectDir, path.join(projectDir, nativeId))) {
      files.push(yield* readFile("claude-project", relative, path.join(projectDir, relative)));
    }
    const historyDir = path.join(homePath, "file-history");
    for (const relative of yield* listFiles(historyDir, path.join(historyDir, nativeId))) {
      files.push(yield* readFile("claude-file-history", relative, path.join(historyDir, relative)));
    }
    return files;
  });

  const exportCodexSession = Effect.fnUntraced(function* (homePath: string, nativeId: string) {
    const sessionsDir = path.join(homePath, "sessions");
    const entries = yield* fileSystem
      .readDirectory(sessionsDir, { recursive: true })
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    const entry = entries.find((candidate) => candidate.endsWith(`-${nativeId}.jsonl`));
    if (entry === undefined) return null;
    const relative = path.join("sessions", entry).split(path.sep).join("/");
    return [yield* readFile("codex-home", relative, path.join(homePath, relative))];
  });

  const exportThread = Effect.fn("ThreadBundleService.exportThread")(
    function* (input: ThreadBundleExportInput) {
      const { projection } = yield* threadManagement.getThreadSnapshot(input.threadId);
      if (projection.runs.some((run) => BUSY_RUN_STATUSES.has(run.status))) {
        return yield* new ThreadBundleExportError({
          cause: "The thread has a running or queued turn. Wait for it to finish or stop it.",
        });
      }
      const items = projection.visibleTurnItems.map(({ item }) => {
        const { deferredWork: _deferredWork, ...rest } = item;
        return rest as OrchestrationV2TurnItem;
      });
      const messagesById = new Map(projection.messages.map((message) => [message.id, message]));
      const messages = items.flatMap((item) =>
        item.type === "user_message" || item.type === "assistant_message"
          ? [messagesById.get(item.messageId) ?? messageFromItem(item)]
          : [],
      );

      let budget = THREAD_BUNDLE_MAX_FILE_BYTES;
      const omitted: Array<string> = [];
      const take = (files: ReadonlyArray<ThreadBundleFile>, what: string) => {
        const bytes = files.reduce((total, file) => total + file.contentBase64.length * 0.75, 0);
        if (bytes > budget) {
          omitted.push(what);
          return false;
        }
        budget -= bytes;
        return true;
      };

      const providerThread = projection.providerThreads.find(
        (candidate) => candidate.id === projection.thread.activeProviderThreadId,
      );
      const nativeRef = providerThread?.nativeThreadRef;
      const sourceNativeId = nativeRef?.strength === "strong" ? nativeRef.nativeId : null;
      let nativeSession: ThreadBundleNativeSession | null = null;
      if (
        providerThread !== undefined &&
        sourceNativeId != null &&
        (providerThread.driver === "claudeAgent" || providerThread.driver === "codex")
      ) {
        const home = yield* scanner.sessionHome(providerThread.providerInstanceId);
        const files =
          home === null
            ? null
            : home.driver === "claudeAgent"
              ? yield* exportClaudeSession(home.homePath, sourceNativeId)
              : yield* exportCodexSession(home.homePath, sourceNativeId);
        if (home !== null && files !== null && take(files, "the agent's native session")) {
          nativeSession = { driver: home.driver, nativeThreadId: sourceNativeId, files };
        }
      }

      const attachments: Array<ThreadBundleFile> = [];
      const seen = new Set<string>();
      for (const item of items) {
        const { chat, ids } = itemAttachmentIds(item);
        const paths = [
          ...chat.map((attachment) =>
            resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment }),
          ),
          ...ids.map((attachmentId) =>
            resolveAttachmentPathById({ attachmentsDir: config.attachmentsDir, attachmentId }),
          ),
        ];
        for (const filePath of paths) {
          if (filePath === null || seen.has(filePath)) continue;
          seen.add(filePath);
          const file = yield* Effect.option(
            readFile("attachments", path.basename(filePath), filePath),
          );
          if (Option.isSome(file) && take([file.value], "some attachments")) {
            attachments.push(file.value);
          }
        }
      }

      const notice: ReadonlyArray<OrchestrationV2TurnItem> =
        omitted.length === 0
          ? []
          : [
              {
                id: TurnItemId.make(`${IMPORT_EVENT_PREFIX}:omitted:${input.threadId}`),
                threadId: input.threadId,
                runId: null,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 0,
                status: "completed",
                title: null,
                startedAt: projection.updatedAt,
                completedAt: projection.updatedAt,
                updatedAt: projection.updatedAt,
                type: "system_notice",
                message: `The move left out ${[...new Set(omitted)].join(" and ")}, which together exceeded ${THREAD_BUNDLE_MAX_FILE_BYTES / 1024 / 1024} MB. The original thread still has them.`,
              },
            ];
      return {
        version: 1,
        title: projection.thread.title,
        modelSelection: projection.thread.modelSelection,
        createdAt: DateTime.formatIso(projection.thread.createdAt),
        messages,
        items: [...notice, ...items],
        attachments,
        nativeSession,
      } satisfies ThreadBundle;
    },
    Effect.mapError((cause) =>
      isExportError(cause) ? cause : new ThreadBundleExportError({ cause }),
    ),
  );

  const firstAvailableModel = Effect.fnUntraced(function* (
    instances: ReadonlyArray<ProviderInstanceId>,
  ) {
    for (const instanceId of instances) {
      if (registry.getMetadata === undefined) break;
      const metadata = yield* Effect.option(registry.getMetadata(instanceId));
      const model =
        Option.isSome(metadata) && metadata.value.enabled
          ? DEFAULT_MODEL_BY_PROVIDER[metadata.value.driver]
          : undefined;
      if (model !== undefined) return { instanceId, model } satisfies ModelSelection;
    }
    return yield* new ThreadBundleImportError({
      cause: "No provider on this environment can run the thread.",
    });
  });

  /** Writes the session under fresh ids; returns the new native id, or null if it cannot be resumed here. */
  const installNativeSession = Effect.fnUntraced(function* (
    session: ThreadBundleNativeSession,
    instanceId: ProviderInstanceId,
    cwd: string,
  ) {
    const home = yield* scanner.sessionHome(instanceId);
    if (home === null || home.driver !== session.driver) return null;
    if (!UUID_PATTERN.test(session.nativeThreadId)) return null;
    // Codex ids are time-ordered like the ones it makes itself.
    const nativeId = session.driver === "codex" ? yield* random.uuidV7() : yield* random.uuidV4();
    const rename = (relative: string) => relative.replaceAll(session.nativeThreadId, nativeId);
    let projectDir: string | null = null;
    if (session.driver === "claudeAgent") {
      const realCwd = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
      const name = claudeProjectDirName(realCwd);
      if (name.length > CLAUDE_PROJECT_DIR_MAX_CHARS) return null;
      projectDir = path.join(home.homePath, "projects", name);
    }
    for (const file of session.files) {
      const target =
        file.root === "claude-project" && projectDir !== null
          ? path.join(projectDir, rename(file.path))
          : file.root === "claude-file-history"
            ? path.join(home.homePath, "file-history", rename(file.path))
            : file.root === "codex-home"
              ? path.join(home.homePath, rename(file.path))
              : null;
      if (target === null) continue;
      yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
      yield* fileSystem.writeFile(
        target,
        replaceSessionId(
          Buffer.from(file.contentBase64, "base64"),
          session.nativeThreadId,
          nativeId,
        ),
      );
    }
    return nativeId;
  });

  const importThread = Effect.fn("ThreadBundleService.importThread")(
    function* (input: ThreadBundleImportInput) {
      const { bundle } = input;
      const nativeThreadId = bundle.nativeSession?.nativeThreadId ?? null;
      const files = [
        ...bundle.attachments.map((file) => ({ file, attachment: true })),
        ...(bundle.nativeSession?.files ?? []).map((file) => ({ file, attachment: false })),
      ];
      for (const { file, attachment } of files) {
        const problem =
          attachment !== (file.root === "attachments")
            ? `Bundle file in the wrong place: ${file.path}`
            : validateBundleFilePath(file, nativeThreadId);
        if (problem !== null) return yield* new ThreadBundleImportError({ cause: problem });
      }
      const project = yield* projects.getById(input.projectId).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(
                new AgentSessionImportProjectNotFoundError({ projectId: input.projectId }),
              ),
            onSome: Effect.succeed,
          }),
        ),
      );
      const settings = yield* settingsService.getSettings;
      const projectSettings = resolveProjectSettings(settings, project.id, project).settings;
      const requestedMode =
        input.runtimeMode ??
        (ceiling === undefined ? DEFAULT_RUNTIME_MODE : projectSettings.defaultRuntimeMode);
      const runtimeMode =
        ceiling !== undefined && isRuntimeModeAbove(requestedMode, ceiling)
          ? ceiling
          : requestedMode;
      const instances = yield* registry.list();
      const modelSelection = instances.includes(bundle.modelSelection.instanceId)
        ? bundle.modelSelection
        : (projectSettings.defaultModelSelection ?? (yield* firstAvailableModel(instances)));

      const threadId = yield* idAllocator.allocate.thread({ projectId: input.projectId });
      const now = yield* DateTime.now;
      const cwd = project.workspaceRoot;

      for (const file of bundle.attachments) {
        const target = resolveAttachmentRelativePath({
          attachmentsDir: config.attachmentsDir,
          relativePath: normalizeAttachmentRelativePath(file.path) ?? "",
        });
        if (target === null) continue;
        // Attachment ids are unique; one already here is the same file.
        if (yield* fileSystem.exists(target)) continue;
        yield* fileSystem.makeDirectory(path.dirname(target), { recursive: true });
        yield* fileSystem.writeFile(target, Buffer.from(file.contentBase64, "base64"));
      }

      const newNativeId =
        bundle.nativeSession === null
          ? null
          : yield* installNativeSession(bundle.nativeSession, modelSelection.instanceId, cwd);
      const driver =
        bundle.nativeSession === null ? null : ProviderDriverKind.make(bundle.nativeSession.driver);
      const providerThread: OrchestrationV2ProviderThread | null =
        newNativeId === null || driver === null
          ? null
          : {
              id: idAllocator.derive.providerThread({
                driver,
                providerInstanceId: modelSelection.instanceId,
                nativeThreadId: newNativeId,
              }),
              driver,
              providerInstanceId: modelSelection.instanceId,
              providerSessionId: null,
              appThreadId: threadId,
              ownerNodeId: null,
              nativeThreadRef: { driver, nativeId: newNativeId, strength: "strong" },
              nativeConversationHeadRef: null,
              status: "idle",
              firstRunOrdinal: null,
              lastRunOrdinal: null,
              handoffIds: [],
              forkedFrom: null,
              pendingBackgroundTasks: [],
              createdAt: now,
              updatedAt: now,
            };

      const createdAt = DateTime.makeUnsafe(bundle.createdAt);
      const appThread: OrchestrationV2AppThread = {
        createdBy: "user",
        creationSource: "server",
        id: threadId,
        projectId: input.projectId,
        title: bundle.title,
        providerInstanceId: modelSelection.instanceId,
        modelSelection,
        runtimeMode,
        interactionMode: input.interactionMode ?? DEFAULT_PROVIDER_INTERACTION_MODE,
        branch: null,
        worktreePath: null,
        linkedPullRequest: null,
        branchPullRequest: null,
        activeProviderThreadId: providerThread?.id ?? null,
        // Run-less history: the native session already holds it, or the first turn hands it over.
        historyOrigin: "v1_import",
        ...(input.linkOrigin === undefined ? {} : { linkOrigin: input.linkOrigin }),
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        forkedFrom: null,
        createdAt,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        unsettledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        pinnedAt: null,
        pinOrderKey: null,
        activeOrderKey: null,
        lastVisitedAt: now,
        deletedAt: null,
      };

      const itemIds = new Map(
        bundle.items.map((item, index) => [
          item.id,
          TurnItemId.make(
            `${IMPORT_EVENT_PREFIX}:item:${threadId}:${String(index).padStart(6, "0")}`,
          ),
        ]),
      );
      const messagesById = new Map(bundle.messages.map((message) => [message.id, message]));
      const events: Array<OrchestrationV2DomainEvent> = [
        {
          id: EventId.make(`${IMPORT_EVENT_PREFIX}:thread:${threadId}:created`),
          type: "thread.created",
          threadId,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: appThread,
        },
      ];
      bundle.items.forEach((source, index) => {
        // Checkpoints are refs in the source checkout; there is nothing here to restore.
        if (source.type === "checkpoint") return;
        const id = itemIds.get(source.id)!;
        const settled = SETTLED_ITEM_STATUSES.has(source.status);
        const common = {
          id,
          threadId,
          runId: null,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId:
            source.parentItemId === null ? null : (itemIds.get(source.parentItemId) ?? null),
          ordinal: index + 1,
          status: settled ? source.status : ("interrupted" as const),
          completedAt: settled ? source.completedAt : source.updatedAt,
        };
        const at = source.startedAt ?? source.updatedAt;
        if (source.type === "user_message" || source.type === "assistant_message") {
          const messageId = MessageId.make(`${threadId}:${String(index).padStart(6, "0")}`);
          const message = messagesById.get(source.messageId) ?? messageFromItem(source);
          events.push({
            id: EventId.make(`${IMPORT_EVENT_PREFIX}:message:${threadId}:${index}`),
            type: "message.updated",
            threadId,
            occurredAt: at,
            payload: {
              ...message,
              id: messageId,
              threadId,
              runId: null,
              nodeId: null,
              streaming: false,
            },
          });
          events.push({
            id: EventId.make(id),
            type: "turn-item.updated",
            threadId,
            occurredAt: at,
            payload:
              source.type === "user_message"
                ? { ...source, ...common, messageId }
                : { ...source, ...common, messageId, streaming: false },
          });
          return;
        }
        events.push({
          id: EventId.make(id),
          type: "turn-item.updated",
          threadId,
          occurredAt: at,
          payload: { ...source, ...common } as OrchestrationV2TurnItem,
        });
      });
      if (providerThread !== null && driver !== null) {
        events.push({
          id: EventId.make(`${IMPORT_EVENT_PREFIX}:provider-thread:${providerThread.id}`),
          type: "provider-thread.updated",
          threadId,
          driver,
          providerInstanceId: modelSelection.instanceId,
          occurredAt: now,
          payload: providerThread,
        });
      }
      yield* eventSink.write({ events });
      if (providerThread !== null && driver !== null && newNativeId !== null) {
        yield* runtimes.upsert({
          threadId,
          providerName: driver,
          providerInstanceId: modelSelection.instanceId,
          adapterKey: driver,
          runtimeMode,
          status: "stopped",
          lastSeenAt: DateTime.formatIso(now),
          resumeCursor:
            driver === "claudeAgent"
              ? { threadId, resume: newNativeId }
              : { threadId: newNativeId },
          runtimePayload: { cwd },
        });
      }
      return {
        threadId,
        resumesNativeSession: providerThread !== null,
      } satisfies ThreadBundleImportResult;
    },
    Effect.mapError((cause) =>
      isImportError(cause) || isProjectNotFound(cause)
        ? cause
        : new ThreadBundleImportError({ cause }),
    ),
  );

  return { exportThread, importThread };
});

export class ThreadBundleService extends Context.Service<
  ThreadBundleService,
  {
    readonly exportThread: (
      input: ThreadBundleExportInput,
    ) => Effect.Effect<ThreadBundle, ThreadBundleExportError>;
    readonly importThread: (
      input: ThreadBundleImportInput,
    ) => Effect.Effect<
      ThreadBundleImportResult,
      ThreadBundleImportError | AgentSessionImportProjectNotFoundError
    >;
  }
>()("t3/project/ThreadBundleService") {}

export const layer = Layer.effect(ThreadBundleService, make);
