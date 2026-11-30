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
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2TurnItem,
  ThreadBundle,
  type ThreadBundleExportInput,
  type ThreadBundleFile,
  type ThreadBundleImportInput,
  type ThreadBundleImportResult,
  type ThreadBundleNativeSession,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import {
  createAttachmentId,
  parseAttachmentFileExtension,
  resolveAttachmentPathById,
} from "../attachmentStore.ts";
import { resolveAttachmentRelativePath } from "../attachmentPaths.ts";
import * as ServerConfig from "../config.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentSessionScanner from "./AgentSessionScanner.ts";
import * as ProjectService from "./ProjectService.ts";

const IMPORT_EVENT_PREFIX = "thread-bundle-import:v1";
/** Under the 100 MiB WebSocket message limit, with room for the request around it. */
const THREAD_BUNDLE_MAX_ENCODED_BYTES = 90 * 1024 * 1024;
// Claude Code shortens longer project folder names with a hash this server cannot reproduce.
const CLAUDE_PROJECT_DIR_MAX_CHARS = 200;
const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UUID_PATTERN = new RegExp(`^${UUID}$`, "i");
const UUID_GLOBAL = new RegExp(UUID, "gi");
// Any attachment id the history mentions: chat files, answers, tool pages and recordings.
const ATTACHMENT_ID_GLOBAL = new RegExp(
  `(?<![A-Za-z0-9_-])[a-z0-9_]+(?:-[a-z0-9_]+)*?-${UUID}(?:-[a-z0-9]{1,10})?(?![A-Za-z0-9_-])`,
  "gi",
);
const CODEX_ROLLOUT_IDS = new RegExp(
  `^rollout-.*-(${UUID})(?:_(${UUID}))?\\.jsonl(?:\\.zst)?$`,
  "i",
);
// A rollout's first line is its session_meta; never buffer more than this to find it.
const CODEX_META_MAX_BYTES = 4 * 1024 * 1024;
// Rollouts of the session itself or of a fork parent it inherits from.
const CODEX_ROLLOUT_NAME = new RegExp(`^rollout-[^/]*-${UUID}(?:_${UUID})?\\.jsonl$`, "i");
const codexRolloutName = (nativeId: string) =>
  new RegExp(`(?:^|/)rollout-[^/]*-${nativeId}(?:_${UUID})?\\.jsonl$`, "i");
const HistoryText = Schema.fromJsonString(
  Schema.toCodecJson(
    Schema.Struct({ items: ThreadBundle.fields.items, messages: ThreadBundle.fields.messages }),
  ),
);
const encodeHistory = Schema.encodeEffect(HistoryText);
const decodeSessionMetaLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal("session_meta"),
      payload: Schema.optional(
        Schema.Struct({
          history_base: Schema.optional(
            Schema.Struct({ thread_id: Schema.optional(Schema.String) }),
          ),
        }),
      ),
    }),
  ),
);
const decodeHistory = Schema.decodeEffect(HistoryText);
const isExportError = Schema.is(ThreadBundleExportError);
const isImportError = Schema.is(ThreadBundleImportError);
const isProjectNotFound = Schema.is(AgentSessionImportProjectNotFoundError);
// Mid-turn native sessions are still being written; a copy then rebuilds context from the items.
const BUSY_RUN_STATUSES = new Set(["preparing", "queued", "starting", "running"]);
const SETTLED_ITEM_STATUSES = new Set(["idle", "completed", "failed", "cancelled", "interrupted"]);

export const claudeProjectDirName = (cwd: string) => cwd.replace(/[^a-zA-Z0-9]/g, "-");

/** Rejects paths that could leave their root; peers send these. */
export function validateBundleFilePath(
  file: Pick<ThreadBundleFile, "root" | "path">,
  nativeThreadId: string | null,
): string | null {
  if (nativeThreadId !== null && !UUID_PATTERN.test(nativeThreadId)) {
    return `Invalid native session id: ${nativeThreadId}`;
  }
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
        segments.length === 5 &&
        segments[0] === "sessions" &&
        segments.slice(1, 4).every((segment) => /^\d{2,4}$/.test(segment)) &&
        CODEX_ROLLOUT_NAME.test(segments[4]!)
        ? null
        : `Codex session file outside its session: ${path}`;
  }
}

/** Swaps session ids for fresh ones of the same length, in place, so binary files survive. */
function replaceSessionIds(bytes: Uint8Array, ids: ReadonlyMap<string, string>): Uint8Array {
  const buffer = Buffer.from(bytes);
  for (const [from, to] of ids) {
    const fromBytes = Buffer.from(from, "utf8");
    const toBytes = Buffer.from(to, "utf8");
    let index = buffer.indexOf(fromBytes);
    while (index !== -1) {
      toBytes.copy(buffer, index);
      index = buffer.indexOf(fromBytes, index + fromBytes.length);
    }
  }
  return buffer;
}

const replaceAll = (text: string, ids: ReadonlyMap<string, string>) =>
  [...ids].reduce((result, [from, to]) => result.replaceAll(from, to), text);

const attachmentIdOfFile = (fileName: string) => {
  const dot = fileName.indexOf(".");
  return dot === -1 ? fileName : fileName.slice(0, dot);
};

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

  interface SourceFile {
    readonly root: ThreadBundleFile["root"];
    readonly path: string;
    readonly filePath: string;
  }

  const fileSize = (filePath: string) =>
    fileSystem.stat(filePath).pipe(
      Effect.map((info) => (info.type === "File" ? Number(info.size) : null)),
      Effect.orElseSucceed(() => null),
    );

  /** Reads exactly `size` bytes; null when the file is gone or changed size since its stat. */
  const readFile = (file: SourceFile, size: number) =>
    fileSystem.stream(file.filePath, { bytesToRead: size + 1 }).pipe(
      Stream.runCollect,
      Effect.map((chunks): ThreadBundleFile | null => {
        const bytes = Buffer.concat(Array.from(chunks));
        return bytes.length !== size
          ? null
          : { root: file.root, path: file.path, contentBase64: bytes.toString("base64") };
      }),
      Effect.orElseSucceed(() => null),
    );

  /** Every file under `directory`, as paths relative to `base`. */
  const listFiles = Effect.fnUntraced(function* (base: string, directory: string) {
    const exists = yield* fileSystem.exists(directory).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return [];
    const entries = yield* fileSystem.readDirectory(directory, { recursive: true });
    const files: Array<string> = [];
    for (const entry of entries) {
      const full = path.join(directory, entry);
      if ((yield* fileSize(full)) !== null) {
        files.push(path.relative(base, full).split(path.sep).join("/"));
      }
    }
    return files;
  });

  const claudeSessionFiles = Effect.fnUntraced(function* (homePath: string, nativeId: string) {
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
    const historyDir = path.join(homePath, "file-history");
    return [
      ...[
        `${nativeId}.jsonl`,
        ...(yield* listFiles(projectDir, path.join(projectDir, nativeId))),
      ].map((relative): SourceFile => ({
        root: "claude-project",
        path: relative,
        filePath: path.join(projectDir, relative),
      })),
      ...(yield* listFiles(historyDir, path.join(historyDir, nativeId))).map(
        (relative): SourceFile => ({
          root: "claude-file-history",
          path: relative,
          filePath: path.join(historyDir, relative),
        }),
      ),
    ];
  });

  /** The rollout this one inherits from; `null` for none, undefined when it cannot be read. */
  const codexHistoryBaseId = (filePath: string) =>
    fileSystem.stream(filePath, { bytesToRead: CODEX_META_MAX_BYTES }).pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runHead,
      Effect.map((line) =>
        Option.flatMap(line, decodeSessionMetaLine).pipe(
          Option.match({
            onNone: () => undefined,
            onSome: (record) => {
              const base = record.payload?.history_base;
              if (base === undefined) return null;
              return base.thread_id !== undefined && UUID_PATTERN.test(base.thread_id)
                ? base.thread_id
                : undefined;
            },
          }),
        ),
      ),
      Effect.orElseSucceed(() => undefined),
    );

  // A rewound thread continues in `<id>_<rollout>` files, and a fork inherits its parent's rollout
  // through `history_base`; every rollout in that chain comes along, or the session does not.
  const codexSessionFiles = Effect.fnUntraced(function* (homePath: string, nativeId: string) {
    const sessionsDir = path.join(homePath, "sessions");
    const entries = (yield* fileSystem
      .readDirectory(sessionsDir, { recursive: true })
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).map((entry) =>
      entry.split(path.sep).join("/"),
    );
    // Codex names a rollout by its rollout id when it has one, else by its thread id.
    const rollouts = entries.flatMap((entry) => {
      const match = CODEX_ROLLOUT_IDS.exec(path.basename(entry));
      return match === null
        ? []
        : [
            {
              entry,
              threadId: match[1]!.toLowerCase(),
              key: (match[2] ?? match[1]!).toLowerCase(),
            },
          ];
    });
    const files: Array<SourceFile> = [];
    const pending = [nativeId];
    const visited = new Set<string>();
    for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
      const key = id.toLowerCase();
      if (visited.has(key) || !UUID_PATTERN.test(id)) continue;
      visited.add(key);
      // The thread's own rollouts, rewinds included; a base names the one rollout it inherits.
      const matches = rollouts
        .filter((rollout) => (id === nativeId ? rollout.threadId : rollout.key) === key)
        .map((rollout) => rollout.entry);
      // Compressed rollouts cannot have their ids rewritten.
      if (matches.length === 0 || matches.some((entry) => entry.endsWith(".zst"))) return null;
      for (const entry of matches) {
        const filePath = path.join(sessionsDir, entry);
        files.push({ root: "codex-home", path: `sessions/${entry}`, filePath });
        const baseId = yield* codexHistoryBaseId(filePath);
        // Unverifiable ancestry could leave inherited history behind.
        if (baseId === undefined) return null;
        if (baseId !== null) pending.push(baseId);
      }
    }
    return files;
  });

  const exportThread = Effect.fn("ThreadBundleService.exportThread")(
    function* (input: ThreadBundleExportInput) {
      const { projection, snapshotSequence } = yield* threadManagement.getThreadSnapshot(
        input.threadId,
      );
      const busy = projection.runs.some((run) => BUSY_RUN_STATUSES.has(run.status));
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

      const historyText = yield* encodeHistory({ items, messages });
      let budget = THREAD_BUNDLE_MAX_ENCODED_BYTES - Buffer.byteLength(historyText, "utf8");
      if (budget < 0) {
        return yield* new ThreadBundleExportError({
          cause: "The thread's history is too large to move in one piece.",
        });
      }
      const omitted: Array<string> = [];
      // Sizes are checked before reading, so a session too large to send is never loaded.
      // The caller charges `bytes` to the budget once it keeps the files.
      const take = Effect.fnUntraced(function* (files: ReadonlyArray<SourceFile>, what: string) {
        const sizes: Array<number> = [];
        let bytes = 0;
        for (const file of files) {
          const size = yield* fileSize(file.filePath);
          if (size === null) return null;
          sizes.push(size);
          bytes += Math.ceil(size / 3) * 4 + file.path.length + 64;
        }
        if (bytes > budget) {
          omitted.push(what);
          return null;
        }
        const read: Array<ThreadBundleFile> = [];
        for (const [index, file] of files.entries()) {
          const content = yield* readFile(file, sizes[index]!);
          if (content === null) return null;
          read.push(content);
        }
        return { files: read, bytes };
      });

      const providerThread = projection.providerThreads.find(
        (candidate) => candidate.id === projection.thread.activeProviderThreadId,
      );
      const nativeRef = providerThread?.nativeThreadRef;
      const sourceNativeId = nativeRef?.strength === "strong" ? nativeRef.nativeId : null;
      let nativeSession: ThreadBundleNativeSession | null = null;
      if (
        !busy &&
        providerThread !== undefined &&
        sourceNativeId != null &&
        (providerThread.driver === "claudeAgent" || providerThread.driver === "codex")
      ) {
        const home = yield* scanner.sessionHome(providerThread.providerInstanceId);
        const sources =
          home === null
            ? null
            : home.driver === "claudeAgent"
              ? yield* claudeSessionFiles(home.homePath, sourceNativeId)
              : yield* codexSessionFiles(home.homePath, sourceNativeId);
        const taken =
          home === null || sources === null
            ? null
            : yield* take(sources, "the agent's native session");
        // A turn that started while the files were read leaves them ahead of the items.
        const after = yield* threadManagement.getThreadSnapshot(input.threadId);
        if (home !== null && taken !== null && after.snapshotSequence === snapshotSequence) {
          nativeSession = {
            driver: home.driver,
            nativeThreadId: sourceNativeId,
            files: taken.files,
          };
          budget -= taken.bytes;
        }
      }

      const attachments: Array<ThreadBundleFile> = [];
      for (const attachmentId of new Set(historyText.match(ATTACHMENT_ID_GLOBAL) ?? [])) {
        const filePath = resolveAttachmentPathById({
          attachmentsDir: config.attachmentsDir,
          attachmentId,
        });
        if (filePath === null) continue;
        const taken = yield* take(
          [{ root: "attachments", path: path.basename(filePath), filePath }],
          "some attachments",
        );
        if (taken !== null) {
          attachments.push(...taken.files);
          budget -= taken.bytes;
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
                message: `The move left out ${[...new Set(omitted)].join(" and ")}, which did not fit in one transfer. The original thread still has them.`,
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

  /** The real path of `target`, resolving symlinks in the part of it that exists. */
  const resolveExisting = Effect.fnUntraced(function* (target: string) {
    const missing: Array<string> = [];
    let current = path.resolve(target);
    while (!(yield* fileSystem.exists(current).pipe(Effect.orElseSucceed(() => false)))) {
      const parent = path.dirname(current);
      if (parent === current) break;
      missing.unshift(path.basename(current));
      current = parent;
    }
    return path.join(yield* fileSystem.realPath(current), ...missing);
  });

  /** Creates a new file, refusing directories a symlink has moved outside `root`. */
  const writeInside = Effect.fnUntraced(function* (
    root: string,
    target: string,
    bytes: Uint8Array,
  ) {
    const realRoot = yield* resolveExisting(root);
    const realParent = yield* resolveExisting(path.dirname(target));
    if (realParent !== realRoot && !realParent.startsWith(`${realRoot}${path.sep}`)) {
      return yield* new ThreadBundleImportError({
        cause: `Bundle file escapes its folder: ${target}`,
      });
    }
    yield* fileSystem.makeDirectory(realParent, { recursive: true });
    yield* fileSystem.writeFile(path.join(realParent, path.basename(target)), bytes, {
      flag: "wx",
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
    // Codex ids are time-ordered like the ones it makes itself; its rollouts carry their own ids.
    const oldIds = new Set([
      session.nativeThreadId,
      ...(session.driver === "codex"
        ? session.files.flatMap((file) => path.basename(file.path).match(UUID_GLOBAL) ?? [])
        : []),
    ]);
    const ids = new Map<string, string>();
    for (const oldId of oldIds) {
      ids.set(oldId, session.driver === "codex" ? yield* random.uuidV7() : yield* random.uuidV4());
    }
    const nativeId = ids.get(session.nativeThreadId)!;
    const rename = (relative: string) => replaceAll(relative, ids);
    let projectDir: string | null = null;
    if (session.driver === "claudeAgent") {
      const realCwd = yield* fileSystem.realPath(cwd).pipe(Effect.orElseSucceed(() => cwd));
      const name = claudeProjectDirName(realCwd);
      if (name.length > CLAUDE_PROJECT_DIR_MAX_CHARS) return null;
      projectDir = path.join(home.homePath, "projects", name);
    }
    for (const file of session.files) {
      const root =
        file.root === "claude-project"
          ? projectDir
          : file.root === "claude-file-history"
            ? path.join(home.homePath, "file-history")
            : file.root === "codex-home"
              ? home.homePath
              : null;
      if (root === null) continue;
      yield* writeInside(
        root,
        path.join(root, rename(file.path)),
        replaceSessionIds(Buffer.from(file.contentBase64, "base64"), ids),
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
      const session = bundle.nativeSession;
      if (session !== null && !UUID_PATTERN.test(session.nativeThreadId)) {
        return yield* new ThreadBundleImportError({ cause: "Invalid native session id." });
      }
      if (
        session !== null &&
        !session.files.some((file) =>
          session.driver === "claudeAgent"
            ? file.root === "claude-project" && file.path === `${session.nativeThreadId}.jsonl`
            : file.root === "codex-home" &&
              codexRolloutName(session.nativeThreadId).test(file.path),
        )
      ) {
        return yield* new ThreadBundleImportError({
          cause: "The bundle's session has no transcript.",
        });
      }
      const wrongRoot = session?.files.find((file) =>
        session.driver === "claudeAgent" ? file.root === "codex-home" : file.root !== "codex-home",
      );
      if (wrongRoot !== undefined) {
        return yield* new ThreadBundleImportError({
          cause: `Bundle file in the wrong place: ${wrongRoot.path}`,
        });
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

      // Imported files get this thread's ids, so deleting either thread keeps the other's.
      const encodedHistory = yield* encodeHistory({
        items: bundle.items,
        messages: bundle.messages,
      });
      const attachmentIds = new Map<string, string>();
      for (const file of bundle.attachments) {
        const oldId = attachmentIdOfFile(file.path);
        if (!encodedHistory.includes(oldId) || attachmentIds.has(oldId)) continue;
        const newId = createAttachmentId(
          threadId,
          parseAttachmentFileExtension(oldId) ?? undefined,
        );
        const target =
          newId === null
            ? null
            : resolveAttachmentRelativePath({
                attachmentsDir: config.attachmentsDir,
                relativePath: `${newId}${file.path.slice(oldId.length)}`,
              });
        if (newId === null || target === null) continue;
        yield* writeInside(
          config.attachmentsDir,
          target,
          Buffer.from(file.contentBase64, "base64"),
        );
        attachmentIds.set(oldId, newId);
      }
      const history =
        attachmentIds.size === 0
          ? { items: bundle.items, messages: bundle.messages }
          : yield* decodeHistory(replaceAll(encodedHistory, attachmentIds));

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
        history.items.map((item, index) => [
          item.id,
          TurnItemId.make(
            `${IMPORT_EVENT_PREFIX}:item:${threadId}:${String(index).padStart(6, "0")}`,
          ),
        ]),
      );
      const messagesById = new Map(history.messages.map((message) => [message.id, message]));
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
      history.items.forEach((source, index) => {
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
