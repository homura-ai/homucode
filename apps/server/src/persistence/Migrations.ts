import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";
import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
  formatDatabaseMigrationProgress,
} from "@t3tools/shared/databaseMigrationLog";
import {
  reconciledV2PreviewHistory,
  reconcileV2PreviewMigration,
} from "./reconcileV2PreviewMigration.ts";

const migrationEntries = [
  [1, "OrchestrationEvents", () => import("./Migrations/001_OrchestrationEvents.ts")],
  [
    2,
    "OrchestrationCommandReceipts",
    () => import("./Migrations/002_OrchestrationCommandReceipts.ts"),
  ],
  [3, "CheckpointDiffBlobs", () => import("./Migrations/003_CheckpointDiffBlobs.ts")],
  [4, "ProviderSessionRuntime", () => import("./Migrations/004_ProviderSessionRuntime.ts")],
  [5, "Projections", () => import("./Migrations/005_Projections.ts")],
  [
    6,
    "ProjectionThreadSessionRuntimeModeColumns",
    () => import("./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts"),
  ],
  [
    7,
    "ProjectionThreadMessageAttachments",
    () => import("./Migrations/007_ProjectionThreadMessageAttachments.ts"),
  ],
  [
    8,
    "ProjectionThreadActivitySequence",
    () => import("./Migrations/008_ProjectionThreadActivitySequence.ts"),
  ],
  [9, "ProviderSessionRuntimeMode", () => import("./Migrations/009_ProviderSessionRuntimeMode.ts")],
  [
    10,
    "ProjectionThreadsRuntimeMode",
    () => import("./Migrations/010_ProjectionThreadsRuntimeMode.ts"),
  ],
  [
    11,
    "OrchestrationThreadCreatedRuntimeMode",
    () => import("./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts"),
  ],
  [
    12,
    "ProjectionThreadsInteractionMode",
    () => import("./Migrations/012_ProjectionThreadsInteractionMode.ts"),
  ],
  [
    13,
    "ProjectionThreadProposedPlans",
    () => import("./Migrations/013_ProjectionThreadProposedPlans.ts"),
  ],
  [
    14,
    "ProjectionThreadProposedPlanImplementation",
    () => import("./Migrations/014_ProjectionThreadProposedPlanImplementation.ts"),
  ],
  [
    15,
    "ProjectionTurnsSourceProposedPlan",
    () => import("./Migrations/015_ProjectionTurnsSourceProposedPlan.ts"),
  ],
  [
    16,
    "CanonicalizeModelSelections",
    () => import("./Migrations/016_CanonicalizeModelSelections.ts"),
  ],
  [
    17,
    "ProjectionThreadsArchivedAt",
    () => import("./Migrations/017_ProjectionThreadsArchivedAt.ts"),
  ],
  [
    18,
    "ProjectionThreadsArchivedAtIndex",
    () => import("./Migrations/018_ProjectionThreadsArchivedAtIndex.ts"),
  ],
  [
    19,
    "ProjectionSnapshotLookupIndexes",
    () => import("./Migrations/019_ProjectionSnapshotLookupIndexes.ts"),
  ],
  [20, "AuthAccessManagement", () => import("./Migrations/020_AuthAccessManagement.ts")],
  [21, "AuthSessionClientMetadata", () => import("./Migrations/021_AuthSessionClientMetadata.ts")],
  [
    22,
    "AuthSessionLastConnectedAt",
    () => import("./Migrations/022_AuthSessionLastConnectedAt.ts"),
  ],
  [
    23,
    "ProjectionThreadShellSummary",
    () => import("./Migrations/023_ProjectionThreadShellSummary.ts"),
  ],
  [
    24,
    "BackfillProjectionThreadShellSummary",
    () => import("./Migrations/024_BackfillProjectionThreadShellSummary.ts"),
  ],
  [
    25,
    "CleanupInvalidProjectionPendingApprovals",
    () => import("./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts"),
  ],
  [
    26,
    "CanonicalizeModelSelectionOptions",
    () => import("./Migrations/026_CanonicalizeModelSelectionOptions.ts"),
  ],
  [
    27,
    "ProviderSessionRuntimeInstanceId",
    () => import("./Migrations/027_ProviderSessionRuntimeInstanceId.ts"),
  ],
  [
    28,
    "ProjectionThreadSessionInstanceId",
    () => import("./Migrations/028_ProjectionThreadSessionInstanceId.ts"),
  ],
  [
    29,
    "ProjectionThreadDetailOrderingIndexes",
    () => import("./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts"),
  ],
  [
    30,
    "ProjectionThreadShellArchiveIndexes",
    () => import("./Migrations/030_ProjectionThreadShellArchiveIndexes.ts"),
  ],
  [31, "AuthAuthorizationScopes", () => import("./Migrations/031_AuthAuthorizationScopes.ts")],
  [
    32,
    "AuthPairingProofKeyThumbprint",
    () => import("./Migrations/032_AuthPairingProofKeyThumbprint.ts"),
  ],
  [33, "ProjectionThreadsSettled", () => import("./Migrations/033_ProjectionThreadsSettled.ts")],
  [34, "ProjectionThreadsSnoozed", () => import("./Migrations/034_ProjectionThreadsSnoozed.ts")],
  [
    35,
    "ProjectionThreadTitleRegeneration",
    () => import("./Migrations/035_ProjectionThreadTitleRegeneration.ts"),
  ],
  [36, "ProjectionThreadsPinned", () => import("./Migrations/036_ProjectionThreadsPinned.ts")],
  [
    37,
    "ProjectionTurnsKeysetIndex",
    () => import("./Migrations/037_ProjectionTurnsKeysetIndex.ts"),
  ],
  [
    38,
    "ProjectionThreadsPinOrderKey",
    () => import("./Migrations/038_ProjectionThreadsPinOrderKey.ts"),
  ],
  [
    39,
    "ProjectionProjectsDefaultThreadEnvMode",
    () => import("./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts"),
  ],
  [
    40,
    "ProjectionProjectFaviconPath",
    () => import("./Migrations/040_ProjectionProjectFaviconPath.ts"),
  ],
  [
    41,
    "AuthSessionClientConnection",
    () => import("./Migrations/041_AuthSessionClientConnection.ts"),
  ],
  [
    42,
    "ProjectionThreadLinkedPullRequest",
    () => import("./Migrations/042_ProjectionThreadLinkedPullRequest.ts"),
  ],
  [
    43,
    "ProjectionThreadsUnsettledAt",
    () => import("./Migrations/043_ProjectionThreadsUnsettledAt.ts"),
  ],
  [
    44,
    "ClearAutomaticProjectModelDefaults",
    () => import("./Migrations/044_ClearAutomaticProjectModelDefaults.ts"),
  ],
  [
    45,
    "ProjectionProjectsAutoPull",
    () => import("./Migrations/045_ProjectionProjectsAutoPull.ts"),
  ],
  [
    46,
    "RepairAutomaticSettlementTimestamps",
    () => import("./Migrations/046_RepairAutomaticSettlementTimestamps.ts"),
  ],
  [47, "ProjectionProjectIcon", () => import("./Migrations/047_ProjectionProjectIcon.ts")],
  [
    48,
    "ProjectionThreadBranchPullRequest",
    () => import("./Migrations/048_ProjectionThreadBranchPullRequest.ts"),
  ],
  [
    49,
    "ProjectionThreadsActiveOrderKey",
    () => import("./Migrations/049_ProjectionThreadsActiveOrderKey.ts"),
  ],
  [
    50,
    "ProjectionThreadPullRequests",
    () => import("./Migrations/050_ProjectionThreadPullRequests.ts"),
  ],
  [
    51,
    "ProjectionThreadMessageContext",
    () => import("./Migrations/051_ProjectionThreadMessageContext.ts"),
  ],
  [
    52,
    "ProjectionThreadTitleState",
    () => import("./Migrations/052_ProjectionThreadTitleState.ts"),
  ],
  [53, "PullRequestFilesViewed", () => import("./Migrations/053_PullRequestFilesViewed.ts")],
  [
    54,
    "ProjectionThreadsAutoSettleDisabledAt",
    () => import("./Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts"),
  ],
  // Preserve this migration's schema. Future V2 schema changes need new migrations.
  [55, "OrchestrationV2", () => import("./Migrations/055_OrchestrationV2.ts")],
  [
    56,
    "RemoveRedundantProjectionIndexes",
    () => import("./Migrations/056_RemoveRedundantProjectionIndexes.ts"),
  ],
  [57, "ScheduledTaskWebhooks", () => import("./Migrations/057_ScheduledTaskWebhooks.ts")],
  [58, "WebhookRelayDeliveries", () => import("./Migrations/058_WebhookRelayDeliveries.ts")],
  [59, "McpAppModelContext", () => import("./Migrations/059_McpAppModelContext.ts")],
  [
    60,
    "ThreadSnapshotWindowIndexes",
    () => import("./Migrations/060_ThreadSnapshotWindowIndexes.ts"),
  ],
  [61, "PullRequestReviewGuides", () => import("./Migrations/061_PullRequestReviewGuides.ts")],
  [62, "ThreadFailureLookupIndex", () => import("./Migrations/062_ThreadFailureLookupIndex.ts")],
  [63, "DropUnusedV1Projections", () => import("./Migrations/063_DropUnusedV1Projections.ts")],
  [
    64,
    "CanonicalizeThreadPullRequestLinks",
    () => import("./Migrations/064_CanonicalizeThreadPullRequestLinks.ts"),
  ],
  [65, "CodexUsageNativeTurnIndex", () => import("./Migrations/065_CodexUsageNativeTurnIndex.ts")],
  [
    66,
    "RepairClientSettlementTimestamps",
    () => import("./Migrations/066_RepairClientSettlementTimestamps.ts"),
  ],
  [67, "WebhookDedupe", () => import("./Migrations/067_WebhookDedupe.ts")],
  [68, "ShellStopRequestIndex", () => import("./Migrations/068_ShellStopRequestIndex.ts")],
  [69, "ThreadMessageSearch", () => import("./Migrations/069_ThreadMessageSearch.ts")],
  [70, "PeerLinks", () => import("./Migrations/070_PeerLinks.ts")],
  [71, "PeerLinkFence", () => import("./Migrations/071_PeerLinkFence.ts")],
  [72, "WaitingLinkRequestIndex", () => import("./Migrations/072_WaitingLinkRequestIndex.ts")],
  [73, "ActiveTurnItemIndexes", () => import("./Migrations/073_ActiveTurnItemIndexes.ts")],
  [
    74,
    "ExcludeAttachmentPlaceholdersFromSearch",
    () => import("./Migrations/074_ExcludeAttachmentPlaceholdersFromSearch.ts"),
  ],
  [75, "SubagentDeliveryState", () => import("./Migrations/075_SubagentDeliveryState.ts")],
  [
    76,
    "ProjectionProjectsPinArchive",
    () => import("./Migrations/076_ProjectionProjectsPinArchive.ts"),
  ],
  [
    77,
    "RepairBooleanSettledOverride",
    () => import("./Migrations/077_RepairBooleanSettledOverride.ts"),
  ],
  [
    78,
    "DropOrchestrationEventCorrelationIndex",
    () => import("./Migrations/078_DropOrchestrationEventCorrelationIndex.ts"),
  ],
  [79, "DelegatedRecoveryIndexes", () => import("./Migrations/079_DelegatedRecoveryIndexes.ts")],
  [80, "ScheduledTaskThreadMode", () => import("./Migrations/080_ScheduledTaskThreadMode.ts")],
  [
    81,
    "ProjectionMessageSearchText",
    () => import("./Migrations/081_ProjectionMessageSearchText.ts"),
  ],
  [82, "TurnItemConversationIndex", () => import("./Migrations/082_TurnItemConversationIndex.ts")],
  [83, "CommandReadIndexes", () => import("./Migrations/083_CommandReadIndexes.ts")],
  [84, "LastExecutedRunIndex", () => import("./Migrations/084_LastExecutedRunIndex.ts")],
  [85, "TurnItemCounts", () => import("./Migrations/085_TurnItemCounts.ts")],
  [86, "QueuedTurnInputIndex", () => import("./Migrations/086_QueuedTurnInputIndex.ts")],
  [
    87,
    "ProjectionProjectsCustomTitle",
    () => import("./Migrations/087_ProjectionProjectsCustomTitle.ts"),
  ],
  [88, "TurnItemTypeStatusIndex", () => import("./Migrations/088_TurnItemTypeStatusIndex.ts")],
  [89, "ShellThreadReadIndexes", () => import("./Migrations/089_ShellThreadReadIndexes.ts")],
  [90, "AuthConnectDevices", () => import("./Migrations/090_AuthConnectDevices.ts")],
  [91, "AuthConnectDeniedRequests", () => import("./Migrations/091_AuthConnectDeniedRequests.ts")],
  [
    92,
    "QueuedTurnInputIndexJsonValid",
    () => import("./Migrations/092_QueuedTurnInputIndexJsonValid.ts"),
  ],
  [93, "ProviderTurnAttemptIndex", () => import("./Migrations/093_ProviderTurnAttemptIndex.ts")],
  [
    94,
    "TurnItemMessageOrdinalIndex",
    () => import("./Migrations/094_TurnItemMessageOrdinalIndex.ts"),
  ],
  [95, "TurnItemInlineWorkOutput", () => import("./Migrations/095_TurnItemInlineWorkOutput.ts")],
  [96, "ThreadCompletionOutbox", () => import("./Migrations/096_ThreadCompletionOutbox.ts")],
  [97, "WorkAssistanceContinuity", () => import("./Migrations/097_WorkAssistanceContinuity.ts")],
  [98, "ProjectRouterNotices", () => import("./Migrations/098_ProjectRouterNotices.ts")],
  [99, "ThreadFolders", () => import("./Migrations/099_ThreadFolders.ts")],
  [100, "ThreadFolderRules", () => import("./Migrations/100_ThreadFolderRules.ts")],
  [101, "ThreadTitleIdIndex", () => import("./Migrations/101_ThreadTitleIdIndex.ts")],
  [
    102,
    "RepairStaleTitleRegeneration",
    () => import("./Migrations/102_RepairStaleTitleRegeneration.ts"),
  ],
  [103, "IssueTrackerBindings", () => import("./Migrations/103_IssueTrackerBindings.ts")],
  [104, "ActiveShellIndexIndexes", () => import("./Migrations/104_ActiveShellIndexIndexes.ts")],
  [105, "BackgroundRecoveryIndexes", () => import("./Migrations/105_BackgroundRecoveryIndexes.ts")],
  [106, "TurnStartReadIndexes", () => import("./Migrations/106_TurnStartReadIndexes.ts")],
  [107, "DelegatedTaskReadIndexes", () => import("./Migrations/107_DelegatedTaskReadIndexes.ts")],
  [108, "ThreadItemCounts", () => import("./Migrations/108_ThreadItemCounts.ts")],
  [
    109,
    "IssueTrackerAdditionalScopes",
    () => import("./Migrations/109_IssueTrackerAdditionalScopes.ts"),
  ],
  [
    110,
    "ProjectionProjectsTrackedFolders",
    () => import("./Migrations/110_ProjectionProjectsTrackedFolders.ts"),
  ],
  [111, "TaskFolders", () => import("./Migrations/111_TaskFolders.ts")],
  [112, "WorktreePathKeyIndex", () => import("./Migrations/112_WorktreePathKeyIndex.ts")],
  [113, "DeferredSlashCommandIndex", () => import("./Migrations/113_DeferredSlashCommandIndex.ts")],
  [114, "AgentFeedback", () => import("./Migrations/114_AgentFeedback.ts")],
  [115, "IssueTrackerAccounts", () => import("./Migrations/115_IssueTrackerAccounts.ts")],
  [116, "Workflows", () => import("./Migrations/116_Workflows.ts")],
  [117, "SupersededRunAttemptIndex", () => import("./Migrations/117_SupersededRunAttemptIndex.ts")],
  [118, "LayoutCommandApprovals", () => import("./Migrations/118_LayoutCommandApprovals.ts")],
  [119, "WorkflowSkippedRuns", () => import("./Migrations/119_WorkflowSkippedRuns.ts")],
  [120, "WorkflowRunIndexes", () => import("./Migrations/120_WorkflowRunIndexes.ts")],
  [121, "WorkflowRunTags", () => import("./Migrations/121_WorkflowRunTags.ts")],
  [122, "ForkHistoryMembership", () => import("./Migrations/122_ForkHistoryMembership.ts")],
  [123, "WorkflowMailSender", () => import("./Migrations/123_WorkflowMailSender.ts")],
  [124, "WorkflowPools", () => import("./Migrations/124_WorkflowPools.ts")],
  [125, "WorkflowRunSubject", () => import("./Migrations/125_WorkflowRunSubject.ts")],
  [
    126,
    "PeerLinkReachabilityErrors",
    () => import("./Migrations/126_PeerLinkReachabilityErrors.ts"),
  ],
  [127, "AgentFeedbackErrorCode", () => import("./Migrations/127_AgentFeedbackErrorCode.ts")],
  [128, "WorkflowOpenedRunReceipts", () => import("./Migrations/128_WorkflowOpenedRunReceipts.ts")],
  [129, "WorkflowRunTagIndex", () => import("./Migrations/129_WorkflowRunTagIndex.ts")],
  [130, "PullRequestThreadIndex", () => import("./Migrations/130_PullRequestThreadIndex.ts")],
  [
    131,
    "WorkflowRunReferenceLookup",
    () => import("./Migrations/131_WorkflowRunReferenceLookup.ts"),
  ],
  [
    132,
    "ScheduledTaskPendingOutcome",
    () => import("./Migrations/132_ScheduledTaskPendingOutcome.ts"),
  ],
  [133, "ScheduledRunPromptIndex", () => import("./Migrations/133_ScheduledRunPromptIndex.ts")],
  [
    134,
    "RunRestartContinuationIndex",
    () => import("./Migrations/134_RunRestartContinuationIndex.ts"),
  ],
  [135, "PendingSettleScripts", () => import("./Migrations/135_PendingSettleScripts.ts")],
  [136, "CleanMessageSearchIndex", () => import("./Migrations/136_CleanMessageSearchIndex.ts")],
  [137, "WorkflowRunResultPreviews", () => import("./Migrations/137_WorkflowRunResultPreviews.ts")],
  [
    138,
    "DropCommandReceiptSequenceIndex",
    () => import("./Migrations/138_DropCommandReceiptSequenceIndex.ts"),
  ],
  [
    139,
    "StripStoredToolOutputImageBytes",
    () => import("./Migrations/139_StripStoredToolOutputImageBytes.ts"),
  ],
  [
    140,
    "RefreshLinkLabelSearchText",
    () => import("./Migrations/140_RefreshLinkLabelSearchText.ts"),
  ],
  [141, "ScheduledTaskGateScript", () => import("./Migrations/141_ScheduledTaskGateScript.ts")],
  [
    142,
    "DropUnusedNodeAndTurnItemIndexes",
    () => import("./Migrations/142_DropUnusedNodeAndTurnItemIndexes.ts"),
  ],
  [143, "EffectClaimIndex", () => import("./Migrations/143_EffectClaimIndex.ts")],
  [
    144,
    "ActiveShellIndexDelegatedFrom",
    () => import("./Migrations/144_ActiveShellIndexDelegatedFrom.ts"),
  ],
  [
    145,
    "TurnItemFoldPlanningIndexes",
    () => import("./Migrations/145_TurnItemFoldPlanningIndexes.ts"),
  ],
  [146, "LimitRecoveryWakeIndex", () => import("./Migrations/146_LimitRecoveryWakeIndex.ts")],
  [147, "PendingHandoffIndex", () => import("./Migrations/147_PendingHandoffIndex.ts")],
  [148, "ThreadWorktreeLookupIndex", () => import("./Migrations/148_ThreadWorktreeLookupIndex.ts")],
  [149, "IssueThreadIndex", () => import("./Migrations/149_IssueThreadIndex.ts")],
  [150, "ScheduledTaskSendMode", () => import("./Migrations/150_ScheduledTaskSendMode.ts")],
  [
    151,
    "SubagentResultTransferIndex",
    () => import("./Migrations/151_SubagentResultTransferIndex.ts"),
  ],
  [152, "EffectOutboxPruneIndex", () => import("./Migrations/152_EffectOutboxPruneIndex.ts")],
  [153, "WorkflowStepThreadIndex", () => import("./Migrations/153_WorkflowStepThreadIndex.ts")],
  [154, "HomeWidgets", () => import("./Migrations/154_HomeWidgets.ts")],
  [
    155,
    "HomeWidgetInlineWorkOutput",
    () => import("./Migrations/155_HomeWidgetInlineWorkOutput.ts"),
  ],
  [156, "ActiveThreadGroupIndex", () => import("./Migrations/156_ActiveThreadGroupIndex.ts")],
  [157, "WebhookTaskDueIndex", () => import("./Migrations/157_WebhookTaskDueIndex.ts")],
  [158, "GuestShareLookupIndex", () => import("./Migrations/158_GuestShareLookupIndex.ts")],
  [159, "RunUpdatedEventIndex", () => import("./Migrations/159_RunUpdatedEventIndex.ts")],
  [
    160,
    "WorkflowRunsByWorkflowIndex",
    () => import("./Migrations/160_WorkflowRunsByWorkflowIndex.ts"),
  ],
  [161, "WorkflowExpiryIndexes", () => import("./Migrations/161_WorkflowExpiryIndexes.ts")],
  [162, "WorkflowRunningStepIndex", () => import("./Migrations/162_WorkflowRunningStepIndex.ts")],
  [163, "FreshContextRunIndex", () => import("./Migrations/163_FreshContextRunIndex.ts")],
  [
    164,
    "WorkflowRunsParentWaitIndex",
    () => import("./Migrations/164_WorkflowRunsParentWaitIndex.ts"),
  ],
  [165, "LiveRunForkIndex", () => import("./Migrations/165_LiveRunForkIndex.ts")],
  [
    166,
    "ProjectSettledThreadsIndex",
    () => import("./Migrations/166_ProjectSettledThreadsIndex.ts"),
  ],
  [
    167,
    "TimelineHistoryReadIndexes",
    () => import("./Migrations/167_TimelineHistoryReadIndexes.ts"),
  ],
  [
    168,
    "LegacyCommandReceiptsIndex",
    () => import("./Migrations/168_LegacyCommandReceiptsIndex.ts"),
  ],
  [169, "ThreadMessageCjkSearch", () => import("./Migrations/169_ThreadMessageCjkSearch.ts")],
  [
    170,
    "ProviderThreadNativeIdIndex",
    () => import("./Migrations/170_ProviderThreadNativeIdIndex.ts"),
  ],
  [171, "ProviderTurnUsageIndex", () => import("./Migrations/171_ProviderTurnUsageIndex.ts")],
  [
    172,
    "PendingMergeBackTransferIndex",
    () => import("./Migrations/172_PendingMergeBackTransferIndex.ts"),
  ],
  [173, "RemoteDelegatedTaskIndex", () => import("./Migrations/173_RemoteDelegatedTaskIndex.ts")],
  [174, "TurnPlanningIndexes", () => import("./Migrations/174_TurnPlanningIndexes.ts")],
  [175, "LiveWindowReadIndexes", () => import("./Migrations/175_LiveWindowReadIndexes.ts")],
  [176, "TaskFolderBaseBranch", () => import("./Migrations/176_TaskFolderBaseBranch.ts")],
  [
    177,
    "DeletedThreadWorktreeIndex",
    () => import("./Migrations/177_DeletedThreadWorktreeIndex.ts"),
  ],
  [
    178,
    "PullRequestWatchCandidateIndex",
    () => import("./Migrations/178_PullRequestWatchCandidateIndex.ts"),
  ],
  [179, "RemoteResultIndex", () => import("./Migrations/179_RemoteResultIndex.ts")],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

// Startup screens warn before steps that scan or rewrite every turn item, event, or message.
const LONG_MIGRATION_IDS: ReadonlySet<number> = new Set([
  60, 62, 64, 66, 68, 69, 72, 73, 81, 82, 85, 86, 88, 92, 94, 95, 105, 136, 139, 140, 145, 155, 159,
  167, 169, 171, 174,
]);

// The newest migration that can outlast the fixed 30-minute deadline of older service launchers on
// a large database. Under one, a remote update refuses a large database with it pending. Move this
// to a newer migration that rebuilds indexes over every turn item, event, or message.
export const LATEST_DEADLINE_BREAKING_MIGRATION_ID = 145;

// Node accounts for the process's cgroup limit. Leave room for the WAL and other allocations.
export const migrationPrefetchBytes = (availableBytes: number) => Math.floor(availableBytes * 0.75);

// SQLite skips overflow pages during index builds, defeating filesystem read-ahead.
// Closing another descriptor here would drop SQLite's POSIX locks. Only a child opens the file.
const migrationPrefetch = Effect.fn("migrationPrefetch")(
  function* () {
    const platform = yield* HostProcess.Platform;
    if (platform !== "darwin" && platform !== "linux") return;
    const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
    if (Option.isNone(spawner)) return;
    const sql = yield* SqlClient.SqlClient;
    const [db] = yield* sql<{ file: string; bytes: number }>`
      SELECT file, page_count * page_size AS bytes
      FROM pragma_database_list, pragma_page_count, pragma_page_size
      WHERE name = 'main'
    `;
    const MiB = 1024 * 1024;
    if (!db?.file || db.bytes < 128 * MiB) return;
    const readCommand = (skip: number, count: number) =>
      ChildProcess.make(
        "/bin/dd",
        [`if=${db.file}`, "of=/dev/null", `bs=${MiB}`, `skip=${skip}`, `count=${count}`],
        {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          ...(platform === "linux" ? { forceKillAfter: "2 seconds" } : {}),
        },
      );

    if (platform === "darwin") {
      const totalMemory = yield* HostProcess.TotalMemoryBytes;
      yield* spawner.value.spawn(readCommand(0, Math.floor(totalMemory() / 2 / MiB)));
      return;
    }

    const available = yield* HostProcess.AvailableMemoryBytes;
    const count = Math.min(
      Math.ceil(db.bytes / (4 * MiB)),
      Math.floor(migrationPrefetchBytes(available()) / (4 * MiB)),
    );
    if (count < 1) return;
    // exitCode scopes each child to its read so a failure stops the other readers before migrations run.
    const read = Effect.fn("Migrations.readRange")(function* (skip: number) {
      const code = yield* spawner.value.exitCode(readCommand(skip, count));
      if (code !== 0) return yield* Effect.fail(code);
    });
    return Effect.forEach([0, count, 2 * count, 3 * count], read, {
      concurrency: "unbounded",
      discard: true,
    }).pipe(Effect.ignore);
  },
  Effect.catch(() => Effect.undefined),
);

const makeMigrationLoader = (throughId?: number): Migrator.Loader<never> =>
  Effect.succeed(
    migrationEntries
      .filter(([id]) => throughId === undefined || id <= throughId)
      .map(([id, name, load]) => [id, name, Effect.promise(load)] as const),
  );

const FIRST_V2_MIGRATION_ID = 55;
const manifestNames = new Map<number, string>(migrationManifest);
export const BUILD_MIGRATION_HEAD = Math.max(...migrationManifest.map(([id]) => id));
type MigrationRow = { readonly id: number; readonly name: string };

// A track switch is safe only when this build knows the recorded V2 history. Older
// databases can have site-local migrations before V2, so those remain warnings.
export function checkMigrationHistory(recorded: ReadonlyArray<MigrationRow>, throughId?: number) {
  const unknown = recorded.findLast(
    ({ id }) =>
      id >= FIRST_V2_MIGRATION_ID &&
      (throughId === undefined || id <= throughId) &&
      !manifestNames.has(id),
  );
  if (unknown) {
    return {
      reason: `This T3 Code build does not support database migration ${unknown.id}_${unknown.name}. Its latest migration is ${BUILD_MIGRATION_HEAD}. Start the build that wrote the database or update to a release that includes this migration.`,
    };
  }

  // Preview ids move before the migrator skips everything up to the highest recorded id.
  const partial = throughId !== undefined && throughId < FIRST_V2_MIGRATION_ID;
  const homuHistory = partial ? recorded : reconciledHomuMigrationHistory(recorded);
  const history = partial ? recorded : reconciledV2PreviewHistory(homuHistory);
  if (history === null) {
    return {
      reason:
        "Cannot upgrade V2 preview with unexpected later migrations. Start the build that wrote this database.",
    };
  }
  const latest = history.at(-1)?.id ?? 0;
  const names = new Map(history.map(({ id, name }) => [id, name]));
  for (const [id, name] of migrationManifest) {
    if (id < FIRST_V2_MIGRATION_ID || id > latest || (throughId !== undefined && id > throughId))
      continue;
    const actual = names.get(id);
    if (actual !== name) {
      return {
        reason: `This database's migration history would skip ${id}_${name} (recorded: ${actual ?? "nothing"}). Start the build that wrote it, or report this migration history so an upgrade path can be added.`,
      };
    }
  }
  return {
    history,
    latest,
    preview: history !== homuHistory,
    reconcileHomu: homuHistory !== recorded,
  };
}

export const checkMigrations = Effect.fn("checkMigrations")(function* (throughId?: number) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return { latest: 0, preview: false, reconcileHomu: false };
  const recorded = yield* sql<MigrationRow>`
    SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  const result = checkMigrationHistory(recorded, throughId);
  if (result.reason !== undefined) {
    return yield* new Migrator.MigrationError({ kind: "BadState", message: result.reason });
  }
  const divergent = result.history.flatMap(({ id, name }) => {
    const expected = manifestNames.get(id);
    return expected === name ? [] : [`${id}:${name} (this build: ${expected ?? "unknown"})`];
  });
  if (divergent.length > 0) {
    yield* Effect.logWarning(
      "Database migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
    ).pipe(Effect.annotateLogs({ divergent }));
  }
  return { latest: result.latest, preview: result.preview, reconcileHomu: result.reconcileHomu };
});

export const isDatabaseBusy = (cause: unknown) =>
  SqlError.isSqlError(cause) && cause.reason._tag === "LockTimeoutError";

// Closing a writer can checkpoint a WAL left by a crashed server, even without a single write.
export const checkDatabaseFile = Effect.fn("checkDatabaseFile")(function* (
  filename: string,
  options?: {
    readonly writerWorker?: boolean;
    readonly sqliteClientLayer?: typeof NodeSqliteClient.layer;
  },
) {
  const clientLayer = options?.sqliteClientLayer ?? NodeSqliteClient.layer;
  yield* checkMigrations().pipe(
    Effect.provide(
      clientLayer({
        ...(options?.writerWorker === undefined ? {} : { writerWorker: options.writerWorker }),
        filename,
        readonly: true,
      }),
    ),
  );
});

function skippedV2Migrations(
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
  throughId?: number,
): string[] {
  const latestRecordedId = Math.max(0, ...recorded.map((row) => row.id));
  const recordedNames = new Map(recorded.map((row) => [row.id, row.name]));
  return migrationManifest.flatMap(([id, name]) => {
    if (
      id < FIRST_V2_MIGRATION_ID ||
      id > latestRecordedId ||
      (throughId !== undefined && id > throughId)
    )
      return [];
    const recordedName = recordedNames.get(id);
    return recordedName === name ? [] : [`${id}_${name} (recorded: ${recordedName ?? "nothing"})`];
  });
}

const LEGACY_HOMU_MIGRATIONS = new Map<number, string>([
  [82, "ThreadCompletionOutbox"],
  [83, "WorkAssistanceContinuity"],
  [84, "ProjectRouterNotices"],
  [85, "ThreadFolders"],
  [86, "ThreadFolderRules"],
]);

const UPSTREAM_V0111_TAIL = [
  "RepairStaleTitleRegeneration",
  "IssueTrackerBindings",
  "ActiveShellIndexIndexes",
  "BackgroundRecoveryIndexes",
  "TurnStartReadIndexes",
  "DelegatedTaskReadIndexes",
  "ThreadItemCounts",
] as const;

const UPSTREAM_TAIL = migrationManifest.filter(([id]) => id >= 102).map(([, name]) => name);

// HomuCode's own 96-101 come before upstream's tail, which it runs from 102.
const HOMU_TAIL_OFFSET = 6;

// Older Homu builds recorded their own migrations at 82-86; drop those rows so they rerun as 96-100.
// Upstream recorded its tail from 96: the v0.1.11 part reruns, and a longer tail moves to its
// HomuCode ids because later entries are not safe to rerun. Rows missing here are run by the reconcile.
export function reconciledHomuMigrationHistory(
  recorded: ReadonlyArray<{ readonly id: number; readonly name: string }>,
): ReadonlyArray<{ readonly id: number; readonly name: string }> {
  const upstreamRepair = recorded.some(
    ({ id, name }) => id === 96 && name === "RepairStaleTitleRegeneration",
  );
  if (upstreamRepair) {
    const common = recorded.filter(({ id }) => id <= 95);
    const tail = recorded.filter(({ id }) => id > 95).toSorted((a, b) => a.id - b.id);
    // The shared history and contiguous upstream tail must match before replaying the moved entries.
    if (
      !common.some(({ id }) => id === 95) ||
      skippedV2Migrations(common).length > 0 ||
      !tail.every(({ id, name }, index) => id === 96 + index && name === UPSTREAM_TAIL[index])
    ) {
      return recorded;
    }
    if (tail.length <= UPSTREAM_V0111_TAIL.length) return common;
    return [
      ...common,
      ...migrationManifest
        .filter(([id]) => id > 95 && id <= 95 + HOMU_TAIL_OFFSET)
        .map(([id, name]) => ({ id, name })),
      ...tail.map(({ id, name }) => ({ id: id + HOMU_TAIL_OFFSET, name })),
    ];
  }
  const kept = recorded.filter(({ id, name }) => LEGACY_HOMU_MIGRATIONS.get(id) !== name);
  if (
    recorded.length - kept.length !== LEGACY_HOMU_MIGRATIONS.size ||
    !kept.some(({ id }) => id === 80) ||
    kept.some(({ id }) => id > 81) ||
    skippedV2Migrations(kept).length > 0
  )
    return recorded;
  return kept;
}

const reconcileHomuMigrationHistory = Effect.fn("reconcileHomuMigrationHistory")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables =
    yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'`;
  const executed: Array<readonly [id: number, name: string]> = [];
  if (tables.length === 0) return executed;
  const history = sql<{
    readonly id: number;
    readonly name: string;
  }>`SELECT migration_id AS id, name FROM effect_sql_migrations`;
  const rows = yield* history;
  if (reconciledHomuMigrationHistory(rows) === rows) return executed;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const current = yield* history;
      const reconciled = reconciledHomuMigrationHistory(current);
      if (reconciled === current) return;
      // Highest first, so a row never moves onto one that has not moved yet.
      for (const row of current.toSorted((a, b) => b.id - a.id)) {
        if (reconciled.includes(row)) continue;
        const moved = reconciled.find(
          (target) => target.name === row.name && !current.includes(target),
        );
        yield* moved === undefined
          ? sql`DELETE FROM effect_sql_migrations WHERE migration_id = ${row.id} AND name = ${row.name}`
          : sql`UPDATE effect_sql_migrations SET migration_id = ${moved.id} WHERE migration_id = ${row.id} AND name = ${row.name}`;
      }
      // The migrator only runs ids above the highest recorded, so entries left below it run here.
      for (const { id, name } of reconciled) {
        if (current.some((row) => row.name === name)) continue;
        const entry = migrationEntries.find(([entryId]) => entryId === id);
        if (entry === undefined || entry[1] !== name) {
          return yield* new Migrator.MigrationError({
            kind: "BadState",
            message: `Cannot reconcile migration ${id}_${name}: this build has no such migration.`,
          });
        }
        yield* Effect.mapError(
          (yield* Effect.promise(entry[2])).default,
          (cause) =>
            new Migrator.MigrationError({
              cause,
              kind: "Failed",
              message: `Migration "${id}_${name}" failed`,
            }),
        );
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name) VALUES (${id}, ${name})`;
        executed.push([id, name]);
      }
    }),
  );
  return executed;
});

const run = Migrator.make({});

export interface RunMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

export const runMigrations = Effect.fn("runMigrations")(function* ({
  toMigrationInclusive,
}: RunMigrationsOptions = {}) {
  const progress = yield* Effect.serviceOption(DatabaseMigrationProgress.DatabaseMigrationProgress);
  const {
    latest: latestRecordedId,
    preview,
    reconcileHomu,
  } = yield* checkMigrations(toMigrationInclusive);
  // The desktop waits past its readiness budget until the finished line follows this one.
  if (
    reconcileHomu ||
    preview ||
    latestRecordedId < (toMigrationInclusive ?? BUILD_MIGRATION_HEAD)
  ) {
    yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  }
  const reconciledMigrations = reconcileHomu ? yield* reconcileHomuMigrationHistory() : [];
  const previewMigrations = preview ? yield* reconcileV2PreviewMigration() : [];
  const pending = migrationEntries.filter(
    ([id]) =>
      id > latestRecordedId && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
  );
  // One transaction per migration: an index build on a large database can take minutes, and a
  // restart then resumes after the last finished migration instead of rolling all of them back.
  const executedMigrations: Array<readonly [id: number, name: string]> = [
    ...reconciledMigrations,
    ...previewMigrations,
  ];
  yield* Effect.gen(function* () {
    const prefetch =
      latestRecordedId > 0 && pending.some(([id]) => id === 145 || id === 155 || id === 159)
        ? yield* migrationPrefetch()
        : undefined;
    for (const [index, [id, name]] of pending.entries()) {
      const step = {
        current: index + 1,
        total: pending.length,
        ...(LONG_MIGRATION_IDS.has(id) || (index === 0 && prefetch) ? { long: true } : {}),
      };
      if (Option.isSome(progress)) {
        yield* Ref.set(progress.value.current, step);
      }
      if (latestRecordedId > 0) {
        yield* Effect.log(formatDatabaseMigrationProgress(step)).pipe(
          Effect.annotateLogs({
            migration: `${id}_${name}`,
            progress: `${index + 1} of ${pending.length}`,
          }),
        );
      }
      if (index === 0 && prefetch) yield* prefetch;
      executedMigrations.push(...(yield* run({ loader: makeMigrationLoader(id) })));
    }
  }).pipe(
    Effect.scoped,
    Effect.ensuring(Option.isSome(progress) ? Ref.set(progress.value.current, null) : Effect.void),
  );
  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);
  yield* migrations.length === 0
    ? Effect.logDebug("Database schema is current")
    : Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(Effect.annotateLogs({ migrations }));

  return executedMigrations;
});
