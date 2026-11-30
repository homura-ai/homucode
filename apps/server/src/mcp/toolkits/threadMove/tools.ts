import {
  EnvironmentId,
  OrchestratorMcpFailure,
  ProjectId,
  ThreadBundleImportResult,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadEnvironmentMover from "../../../peer/ThreadEnvironmentMover.ts";
import * as ThreadBundleService from "../../../project/ThreadBundleService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ThreadMoveTool = Tool.make("t3_thread_move", {
  description:
    "Move or copy a thread, this one by default, into a project on a linked environment (another machine), with its full history and native session. `toEnvironmentId` from t3_environment_links; `projectId` from t3_project_list with that `environmentId`. move archives the source once the copy exists (unarchive it to undo); copy keeps it. A thread with a running turn, such as this one, moves when that turn ends: end your turn, and `continuationPrompt` starts the next turn there. Same machine: t3_thread_organize `move_project`.",
  parameters: Schema.Struct({
    action: Schema.optional(Schema.Literals(["move", "copy"])),
    threadId: Schema.optional(ThreadId),
    toEnvironmentId: EnvironmentId,
    projectId: ProjectId,
    continuationPrompt: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120_000))),
  }),
  success: Schema.Union([
    Schema.Struct({
      status: Schema.Literals(["moved", "copied"]),
      threadId: ThreadId,
      link: Schema.String,
      resumesNativeSession: Schema.Boolean,
      sourceArchived: Schema.Boolean,
      continuationError: Schema.optional(Schema.String),
    }),
    Schema.Struct({ status: Schema.Literal("after_turn"), note: Schema.String }),
  ]),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadEnvironmentMover.ThreadEnvironmentMover,
  ],
})
  .annotate(Tool.Title, "Move a thread to another environment")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileLinksOff);

const ThreadBundleImportTool = Tool.make(ThreadEnvironmentMover.BUNDLE_IMPORT_TOOL, {
  description:
    "Create a thread in `projectId` from a thread bundle another environment exported. Called by a linked environment's t3_thread_move.",
  parameters: Schema.Struct({
    projectId: ProjectId,
    // Decoded by the handler: the bundle schema would bloat every peer's tool list.
    bundle: Schema.Unknown,
  }),
  success: ThreadBundleImportResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ThreadBundleService.ThreadBundleService,
  ],
})
  .annotate(Tool.Title, "Import a thread bundle")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.onlyForLinkedClients);

export const ThreadMoveToolkit = Toolkit.make(ThreadMoveTool, ThreadBundleImportTool);
