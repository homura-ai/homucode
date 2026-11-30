import * as Schema from "effect/Schema";
import {
  IsoDateTime,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";
import { ModelSelection } from "./modelSelection.ts";
import {
  OrchestrationV2ConversationMessage,
  OrchestrationV2LinkOrigin,
  OrchestrationV2TurnItem,
} from "./orchestrationV2.ts";
import { ProviderInstanceId } from "./providerInstance.ts";
import { ProviderInteractionMode, RuntimeMode } from "./providerPolicy.ts";

export const AgentSessionSource = Schema.Literals(["claudeAgent", "codex", "pi"]);
export type AgentSessionSource = typeof AgentSessionSource.Type;

export const AgentSessionImportSource = Schema.Struct({
  provider: AgentSessionSource,
  providerInstanceId: ProviderInstanceId,
  providerSessionId: TrimmedNonEmptyString,
  filePath: TrimmedNonEmptyString,
  size: NonNegativeInt,
  mtimeMs: Schema.NullOr(Schema.Number),
  device: Schema.Number,
  // A decimal string keeps file IDs above 2^53 (common on NTFS) exact. Older
  // records stored a number.
  inode: Schema.NullOr(Schema.Union([Schema.String, Schema.Number])),
  birthtimeMs: Schema.NullOr(Schema.Number),
});
export type AgentSessionImportSource = typeof AgentSessionImportSource.Type;

export const AgentSessionScanInput = Schema.Struct({});
export type AgentSessionScanInput = typeof AgentSessionScanInput.Type;

export const AgentSessionProjectGit = Schema.Struct({
  remoteKey: Schema.NullOr(Schema.String),
  repository: Schema.NullOr(Schema.String),
});
export type AgentSessionProjectGit = typeof AgentSessionProjectGit.Type;

export const AgentSessionProjectCandidate = Schema.Struct({
  path: TrimmedNonEmptyString,
  title: TrimmedNonEmptyString,
  projectId: Schema.optional(ProjectId),
  sources: Schema.Array(AgentSessionSource),
  threadCount: NonNegativeInt,
  lastActiveAt: Schema.NullOr(IsoDateTime),
  alreadyImported: Schema.Boolean,
  git: Schema.optionalKey(Schema.NullOr(AgentSessionProjectGit)),
});
export type AgentSessionProjectCandidate = typeof AgentSessionProjectCandidate.Type;

export const AgentSessionScanResult = Schema.Struct({
  candidates: Schema.Array(AgentSessionProjectCandidate),
  scannedAt: IsoDateTime,
  truncated: Schema.optional(Schema.Boolean),
});
export type AgentSessionScanResult = typeof AgentSessionScanResult.Type;

export const AgentSessionImportInput = Schema.Struct({
  projectId: ProjectId,
  expectedWorkspaceRoot: Schema.optional(TrimmedNonEmptyString),
});
export type AgentSessionImportInput = typeof AgentSessionImportInput.Type;

export class AgentSessionImportProjectNotFoundError extends Schema.TaggedError<AgentSessionImportProjectNotFoundError>()(
  "AgentSessionImportProjectNotFoundError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Project '${this.projectId}' does not exist.`;
  }
}

export class AgentSessionImportProjectChangedError extends Schema.TaggedError<AgentSessionImportProjectChangedError>()(
  "AgentSessionImportProjectChangedError",
  { projectId: ProjectId },
) {
  override get message(): string {
    return `Project '${this.projectId}' changed directories. Scan for projects again before importing history.`;
  }
}

export const AgentSessionImportResult = Schema.Struct({
  importedCount: NonNegativeInt,
  skippedCount: NonNegativeInt,
});
export type AgentSessionImportResult = typeof AgentSessionImportResult.Type;

export class AgentSessionScanError extends Schema.TaggedError<AgentSessionScanError>()(
  "AgentSessionScanError",
  {
    operation: Schema.Literals(["read-settings", "read-projects"]),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Failed to scan agent sessions during ${this.operation}.`;
  }
}

/** A thread's conversation, carried from another environment into one of this one's projects. */
export const ThreadTranscriptImportInput = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  messages: Schema.Array(
    Schema.Struct({
      role: Schema.Literals(["user", "assistant"]),
      text: Schema.String,
      createdAt: IsoDateTime,
    }),
  ),
});
export type ThreadTranscriptImportInput = typeof ThreadTranscriptImportInput.Type;

export const ThreadTranscriptImportResult = Schema.Struct({ threadId: ThreadId });
export type ThreadTranscriptImportResult = typeof ThreadTranscriptImportResult.Type;

export class ThreadTranscriptImportError extends Schema.TaggedError<ThreadTranscriptImportError>()(
  "ThreadTranscriptImportError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return "Failed to import the thread.";
  }
}

/**
 * Where a bundled file lives: a Claude session's project folder or file history, a Codex
 * home, or the server's attachment store. Paths are relative to that root.
 */
export const ThreadBundleFileRoot = Schema.Literals([
  "claude-project",
  "claude-file-history",
  "codex-home",
  "attachments",
]);
export type ThreadBundleFileRoot = typeof ThreadBundleFileRoot.Type;

export const ThreadBundleFile = Schema.Struct({
  root: ThreadBundleFileRoot,
  path: TrimmedNonEmptyString,
  contentBase64: Schema.String,
});
export type ThreadBundleFile = typeof ThreadBundleFile.Type;

/** The provider's own session, so the destination resumes it instead of rebuilding context. */
export const ThreadBundleNativeSession = Schema.Struct({
  driver: Schema.Literals(["claudeAgent", "codex"]),
  nativeThreadId: TrimmedNonEmptyString,
  files: Schema.Array(ThreadBundleFile),
});
export type ThreadBundleNativeSession = typeof ThreadBundleNativeSession.Type;

/** Everything a thread's history holds, carried to a project on this or another environment. */
export const ThreadBundle = Schema.Struct({
  version: Schema.Literal(1),
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  createdAt: IsoDateTime,
  messages: Schema.Array(OrchestrationV2ConversationMessage),
  items: Schema.Array(OrchestrationV2TurnItem),
  attachments: Schema.Array(ThreadBundleFile),
  nativeSession: Schema.NullOr(ThreadBundleNativeSession),
});
export type ThreadBundle = typeof ThreadBundle.Type;

export const ThreadBundleExportInput = Schema.Struct({ threadId: ThreadId });
export type ThreadBundleExportInput = typeof ThreadBundleExportInput.Type;

export const ThreadBundleImportInput = Schema.Struct({
  projectId: ProjectId,
  bundle: ThreadBundle,
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  linkOrigin: Schema.optional(OrchestrationV2LinkOrigin),
});
export type ThreadBundleImportInput = typeof ThreadBundleImportInput.Type;

export const ThreadBundleImportResult = Schema.Struct({
  threadId: ThreadId,
  /** False when the destination rebuilds the agent's context from the history instead. */
  resumesNativeSession: Schema.Boolean,
});
export type ThreadBundleImportResult = typeof ThreadBundleImportResult.Type;

export class ThreadBundleExportError extends Schema.TaggedError<ThreadBundleExportError>()(
  "ThreadBundleExportError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return typeof this.cause === "string"
      ? `Failed to export the thread: ${this.cause}`
      : "Failed to export the thread.";
  }
}

export class ThreadBundleImportError extends Schema.TaggedError<ThreadBundleImportError>()(
  "ThreadBundleImportError",
  { cause: Schema.Defect() },
) {
  override get message(): string {
    return typeof this.cause === "string"
      ? `Failed to import the thread: ${this.cause}`
      : "Failed to import the thread.";
  }
}
