import {
  ThreadActivityInput,
  ThreadActivityResult,
  ThreadAssistInput,
  ThreadAssistResult,
} from "@t3tools/contracts";
import * as SqlClient from "effect/sql/SqlClient";
import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import {
  OrchestratorMcpEnvironmentTarget,
  ScheduledTaskId,
  ScheduledTask,
  OrchestrationSearchThreadsInput,
  OrchestrationThreadSearchMatch,
  OrchestrationV2ThreadForkSourcePoint,
  OrchestrationV2ContextTransfer,
  TrimmedNonEmptyString,
  ModelSelection,
  RuntimeMode,
  ProviderInteractionMode,
  RuntimeRequestId,
  ProviderUserInputAnswers,
  IsoDateTime,
  OrchestratorMcpFailure,
  OrchestratorMcpModelSelection,
  OrchestrationV2DispatchCommandResult,
  ThreadGroup,
  ThreadId,
  RunId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProjectIconOverride,
  MAX_THREAD_FOLDER_MOVE_THREADS,
  ThreadFolder,
  ThreadFolderId,
  ThreadFolderName,
  ThreadFolderRule,
  clampedPositiveInt,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as ThreadFolderService from "../../../threadFolders/ThreadFolderService.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const ThreadIdTool = Tool.make("t3_thread_id", {
  description: "Return the calling agent's T3 Code thread ID. Works in root and delegated threads.",
  success: Schema.Struct({ threadId: ThreadId }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [McpInvocationContext.McpInvocationContext],
})
  .annotate(Tool.Title, "Get your thread ID")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const ThreadOrganizeTool = Tool.make("t3_thread_organize", {
  description:
    "Pin, snooze, settle, archive, mark read or unread, or move a thread to another project or parent. Omit `threadId` for this thread. `snooze` uses `snoozedUntil` when supplied and otherwise never wakes. Settling files the thread immediately; its active turn keeps running. `move_under` makes it a subagent of `parentThreadId` that reports there; `move_to_root` makes it top-level. `move_project` needs `projectId`; it moves descendants and keeps checkout paths and active turns. `reorder_pin` puts a pinned thread above `beforeThreadId`, or last with null. `auto_settle_off` keeps it out of automatic settling. `stop_session` ends the provider session; the next message starts a fresh one. `close_guest_share` ends the guest link.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    action: Schema.Literals([
      "pin",
      "unpin",
      "snooze",
      "unsnooze",
      "settle",
      "unsettle",
      "archive",
      "unarchive",
      "mark_read",
      "mark_unread",
      "move_project",
      "move_under",
      "move_to_root",
      "reorder_pin",
      "auto_settle_on",
      "auto_settle_off",
      "stop_session",
      "close_guest_share",
    ]),
    snoozedUntil: Schema.optional(IsoDateTime),
    parentThreadId: Schema.optional(ThreadId),
    projectId: Schema.optional(ProjectId),
    beforeThreadId: Schema.optional(Schema.NullOr(ThreadId)),
  }),
  success: Schema.Union([
    OrchestrationV2DispatchCommandResult,
    Schema.Struct({ settlesWhenTurnEnds: Schema.Literal(true) }),
  ]),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Organize a thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true);

const commandTool = {
  success: OrchestrationV2DispatchCommandResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
};
// Its own tool, so a machine with Labs → Thread groups off advertises nothing about groups.
const ThreadGroupTool = Tool.make("t3_thread_group", {
  ...commandTool,
  description:
    'Put a thread in a group, or take it out. Omit `threadId` for this thread. `group` needs `group` {id, name, icon?}: threads that share an id form one group across projects and machines. Reuse a group by passing its id, name and icon exactly as `t3_thread_list` shows them, or use a new UUID and a short topic name. For a new group, set `icon` {kind: "lucide", name, color}: the Lucide name that best fits the work (any name on lucide.dev, such as credit-card, flask-conical or rocket) and a color other groups do not use. Changing a group\'s name or icon updates one thread: apply it to every member. To organize loose threads, list with `allProjects` and group only threads that have no group. A thread in another group needs `ungroup` first.',
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    action: Schema.Literals(["group", "ungroup"]),
    group: Schema.optional(ThreadGroup),
  }),
})
  .annotate(Tool.Title, "Group a thread")
  .annotate(Tool.Strict, true)
  .annotate(Tool.Destructive, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileThreadGroupsOff);

const queueEntry = Schema.Struct({
  queuedRunId: RunId,
  text: Schema.String,
  truncated: Schema.Boolean,
});
const QUEUE_READ_ACTIONS = ["list", "read"] as const;
const QueueTool = Tool.make("t3_queue", {
  ...commandTool,
  description:
    "Manage a thread's queued messages. Omit `threadId` for this thread. list: send order, paged by `cursor` and `limit`. read: up to 16,000 chars of one. edit: replace its `text`; attachments stay. cancel. hold: pause one queued message or unsent steer (`queuedRunId`). reorder: before `beforeRunId`, or to the end with null. promote_to_steer: send it now as steering to active `targetRunId`. start: send one now as its own turn. resume: release one held message (`queuedRunId`) or restart the whole paused queue (no `queuedRunId`). Writes fail once the run is no longer queued.",
  parameters: Schema.Struct({
    action: Schema.Literals([
      ...QUEUE_READ_ACTIONS,
      "edit",
      "cancel",
      "hold",
      "reorder",
      "promote_to_steer",
      "start",
      "resume",
    ]),
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    queuedRunId: Schema.optional(RunId),
    text: Schema.optional(Schema.String.check(Schema.isMaxLength(100000))),
    beforeRunId: Schema.optional(Schema.NullOr(RunId)).annotateKey({ advertiseNull: true }),
    targetRunId: Schema.optional(RunId),
    cursor: Schema.optional(NonNegativeInt),
    limit: Schema.optional(clampedPositiveInt(100)),
  }),
  success: Schema.Union([
    Schema.Struct({ items: Schema.Array(queueEntry), nextCursor: Schema.NullOr(NonNegativeInt) }),
    queueEntry,
    OrchestrationV2DispatchCommandResult,
  ]),
}).annotate(Tool.Destructive, true);

const question = Schema.Struct({
  id: Schema.String,
  header: Schema.String,
  question: Schema.String,
  options: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      description: Schema.String,
      value: Schema.optional(Schema.String),
      preview: Schema.optional(Schema.String),
    }),
  ),
  multiSelect: Schema.optional(Schema.Boolean),
  minSelections: Schema.optional(PositiveInt),
  allowCustomAnswer: Schema.optional(Schema.Boolean),
  initialAnswer: Schema.optional(Schema.String),
  required: Schema.optional(Schema.Boolean),
});
const PendingRequestTool = Tool.make("t3_pending_request", {
  ...commandTool,
  description:
    "Pending user questions in a thread. Omit `threadId` for this thread. list: their ids; approvals are not listed. read: one by `requestId`. respond: answer one with `answers`; this cannot approve a permission request. dismiss: close one unanswered.",
  parameters: Schema.Struct({
    action: Schema.Literals(["list", "read", "respond", "dismiss"]),
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    requestId: Schema.optional(RuntimeRequestId),
    answers: Schema.optional(ProviderUserInputAnswers),
  }),
  success: Schema.Union([
    Schema.Struct({ requestIds: Schema.Array(RuntimeRequestId) }),
    Schema.Struct({ requestId: RuntimeRequestId, questions: Schema.Array(question) }),
    OrchestrationV2DispatchCommandResult,
  ]),
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const threadConfiguration = Schema.Struct({
  threadId: ThreadId,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
});
const ThreadConfigureTool = Tool.make("t3_thread_configure", {
  ...commandTool,
  description:
    "Read a thread's provider, model, and modes, or set them: `modelSelection` (values from `orchestrator_capabilities`), `runtimeMode`, `interactionMode`. Omit `threadId` for this thread. Modes broader than yours are refused.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    modelSelection: Schema.optional(OrchestratorMcpModelSelection),
    runtimeMode: Schema.optional(RuntimeMode),
    interactionMode: Schema.optional(ProviderInteractionMode),
  }),
  success: Schema.Union([threadConfiguration, OrchestrationV2DispatchCommandResult]),
  dependencies: [...commandTool.dependencies, ProviderRegistry.ProviderRegistry],
}).annotate(Tool.Destructive, true);

const ThreadTransferTool = Tool.make("t3_thread_transfer", {
  ...commandTool,
  description:
    'Fork a thread, or merge context between threads. Omit `threadId` for this thread. fork: a new top-level thread with its context and setup, up to `sourcePoint` (default its latest completed run). To fork from a response, pass `{type:"run", runId}` with that message\'s `runId` and `sourceThreadId` (as `threadId`) from `t3_thread_read` (this thread: `t3_thread_id`). No turn runs yet: `t3_thread_send` the fork its task. merge_back: merge it from `sourcePoint` into a related `targetThreadId` in the same project. status: its context transfers.',
  parameters: Schema.Struct({
    action: Schema.Literals(["fork", "merge_back", "status"]),
    environmentId: OrchestratorMcpEnvironmentTarget,
    threadId: Schema.optional(ThreadId),
    sourcePoint: Schema.optional(OrchestrationV2ThreadForkSourcePoint),
    targetThreadId: Schema.optional(ThreadId),
    title: Schema.optional(TrimmedNonEmptyString),
  }),
  success: Schema.Union([
    Schema.Struct({
      sequence: NonNegativeInt,
      targetThreadId: ThreadId,
      link: Schema.optional(Schema.String),
    }),
    Schema.Struct({
      transfers: Schema.Array(
        Schema.Struct({
          id: OrchestrationV2ContextTransfer.fields.id,
          sourceThreadId: OrchestrationV2ContextTransfer.fields.sourceThreadId,
          targetThreadId: OrchestrationV2ContextTransfer.fields.targetThreadId,
          status: OrchestrationV2ContextTransfer.fields.status,
        }),
      ),
    }),
  ]),
}).annotate(Tool.Destructive, true);

const ThreadSearchTool = Tool.make("t3_thread_search", {
  ...commandTool,
  description:
    "Search active non-subagent threads by title, branch, PR, project, then messages. `projectId`: one project, else yours, else all outside a thread. Not exhaustive.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    ...OrchestrationSearchThreadsInput.fields,
    projectId: Schema.optional(ProjectId),
  }),
  success: Schema.Struct({
    currentThreadId: Schema.optional(Schema.NullOr(ThreadId)),
    matches: Schema.Array(
      Schema.Struct({
        threadId: OrchestrationThreadSearchMatch.fields.threadId,
        projectId: OrchestrationThreadSearchMatch.fields.projectId,
        title: Schema.String,
        link: Schema.optional(Schema.String),
        source: Schema.Literals(["title", "user", "assistant"]),
        snippet: Schema.optional(OrchestrationThreadSearchMatch.fields.snippet),
        messageCreatedAt: Schema.optional(OrchestrationThreadSearchMatch.fields.messageCreatedAt),
      }),
    ),
  }),
  dependencies: [...commandTool.dependencies, ThreadSearch.ThreadSearch],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const ScheduledTaskRunTool = Tool.make("run_scheduled_task_now", {
  ...commandTool,
  description:
    "Run one scheduled task now. Asks the user first below full access. Returns its thread, or null if not started. Success means started, not finished.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    taskId: ScheduledTaskId,
  }),
  success: Schema.Struct({
    taskId: ScheduledTaskId,
    threadId: ScheduledTask.fields.threadId,
    link: Schema.optional(Schema.String),
    lastRunStatus: ScheduledTask.fields.lastRunStatus,
    lastRunQueued: ScheduledTask.fields.lastRunQueued,
    lastRunError: ScheduledTask.fields.lastRunError,
    runCount: NonNegativeInt,
    nextRunAt: ScheduledTask.fields.nextRunAt,
  }),
  dependencies: [...commandTool.dependencies, ScheduledTaskService.ScheduledTaskService],
})
  .annotate(Tool.Destructive, true)
  .annotate(Tool.OpenWorld, true);

const ThreadFolderTool = Tool.make("t3_thread_folder", {
  description:
    'Sidebar folders for threads (not directories); "a folder of my X threads" means one, so find them with t3_thread_search or t3_thread_list. Actions: list, create (name), update/delete (folderId), reorder (folderId before beforeFolderId; null=end), move (threadIds default this thread, folderId null=unassign), apply_rule (folderId: add related unsettled threads now). create/update: icon (Lucide name + color; create picks one from the name), rule, autoFile (true to auto-file new threads); null clears icon/rule. Rules: group by branch = one folder per branch, branches:[branch]; {smart:true} files by folder name meaning; worktree X = {worktrees:[X]}; smart, branches, and worktrees combine as any-of.',
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: Schema.Literals([
      "list",
      "create",
      "update",
      "delete",
      "move",
      "reorder",
      "apply_rule",
    ]),
    folderId: Schema.optional(Schema.NullOr(ThreadFolderId)).annotateKey({ advertiseNull: true }),
    beforeFolderId: Schema.optional(Schema.NullOr(ThreadFolderId)),
    rule: Schema.optional(Schema.NullOr(ThreadFolderRule)),
    autoFile: Schema.optional(Schema.Boolean),
    name: Schema.optional(ThreadFolderName),
    icon: Schema.optional(Schema.NullOr(ProjectIconOverride)),
    threadIds: Schema.optional(
      Schema.Array(ThreadId).check(Schema.isMaxLength(MAX_THREAD_FOLDER_MOVE_THREADS)),
    ),
  }),
  success: Schema.Struct({
    folderId: Schema.optional(ThreadFolderId),
    folders: Schema.Array(ThreadFolder),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [...commandTool.dependencies, ThreadFolderService.ThreadFolderService],
})
  .annotate(Tool.Title, "Organize sidebar folders")
  .annotate(Tool.Destructive, true);
const ThreadActivityTool = Tool.make("t3_thread_activity", {
  ...commandTool,
  parameters: ThreadActivityInput,
  success: ThreadActivityResult,
  description:
    "Local authenticated project activity list. Metadata only; includes subagents and verified continuous working time.",
  dependencies: [
    ...commandTool.dependencies,
    SqlClient.SqlClient,
    OrchestratorMcpService.OrchestratorMcpService,
  ],
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);
const ThreadAssistTool = Tool.make("t3_thread_assist", {
  ...commandTool,
  parameters: ThreadAssistInput,
  success: ThreadAssistResult,
  description:
    "Local authenticated MAIN automation control. Start or replay the single native making-faster child for this exact eligible run.",
  dependencies: [
    ...commandTool.dependencies,
    SqlClient.SqlClient,
    OrchestratorMcpService.OrchestratorMcpService,
  ],
}).annotate(Tool.Destructive, true);

export const AssistanceToolkit = Toolkit.make(ThreadActivityTool, ThreadAssistTool);
const SubmitOutputTool = Tool.make("t3_submit_output", {
  ...commandTool,
  description:
    "Return this turn's result as data, when the message asked for one. `json`: JSON text matching the schema it gave. A rejection says what did not fit; fix it and call again.",
  // Stored on the run, which every client of the thread holds.
  parameters: Schema.Struct({ json: Schema.String.check(Schema.isMaxLength(200000)) }),
  success: Schema.Struct({ runId: RunId }),
})
  // It writes only the caller's own run, so a read-only or plan-mode agent can still answer.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const ThreadToolkit = Toolkit.make(
  ThreadIdTool,
  ScheduledTaskRunTool,
  ThreadSearchTool,
  ThreadConfigureTool,
  ThreadTransferTool,
  ThreadOrganizeTool,
  ThreadFolderTool,
  ThreadGroupTool,
  PendingRequestTool,
  QueueTool,
  SubmitOutputTool,
);
