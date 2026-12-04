import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";
import {
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import { reconcileV2PreviewMigration } from "./reconcileV2PreviewMigration.ts";

import Migration0001 from "./Migrations/001_OrchestrationEvents.ts";
import Migration0002 from "./Migrations/002_OrchestrationCommandReceipts.ts";
import Migration0003 from "./Migrations/003_CheckpointDiffBlobs.ts";
import Migration0004 from "./Migrations/004_ProviderSessionRuntime.ts";
import Migration0005 from "./Migrations/005_Projections.ts";
import Migration0006 from "./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts";
import Migration0007 from "./Migrations/007_ProjectionThreadMessageAttachments.ts";
import Migration0008 from "./Migrations/008_ProjectionThreadActivitySequence.ts";
import Migration0009 from "./Migrations/009_ProviderSessionRuntimeMode.ts";
import Migration0010 from "./Migrations/010_ProjectionThreadsRuntimeMode.ts";
import Migration0011 from "./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts";
import Migration0012 from "./Migrations/012_ProjectionThreadsInteractionMode.ts";
import Migration0013 from "./Migrations/013_ProjectionThreadProposedPlans.ts";
import Migration0014 from "./Migrations/014_ProjectionThreadProposedPlanImplementation.ts";
import Migration0015 from "./Migrations/015_ProjectionTurnsSourceProposedPlan.ts";
import Migration0016 from "./Migrations/016_CanonicalizeModelSelections.ts";
import Migration0017 from "./Migrations/017_ProjectionThreadsArchivedAt.ts";
import Migration0018 from "./Migrations/018_ProjectionThreadsArchivedAtIndex.ts";
import Migration0019 from "./Migrations/019_ProjectionSnapshotLookupIndexes.ts";
import Migration0020 from "./Migrations/020_AuthAccessManagement.ts";
import Migration0021 from "./Migrations/021_AuthSessionClientMetadata.ts";
import Migration0022 from "./Migrations/022_AuthSessionLastConnectedAt.ts";
import Migration0023 from "./Migrations/023_ProjectionThreadShellSummary.ts";
import Migration0024 from "./Migrations/024_BackfillProjectionThreadShellSummary.ts";
import Migration0025 from "./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts";
import Migration0026 from "./Migrations/026_CanonicalizeModelSelectionOptions.ts";
import Migration0027 from "./Migrations/027_ProviderSessionRuntimeInstanceId.ts";
import Migration0028 from "./Migrations/028_ProjectionThreadSessionInstanceId.ts";
import Migration0029 from "./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts";
import Migration0030 from "./Migrations/030_ProjectionThreadShellArchiveIndexes.ts";
import Migration0031 from "./Migrations/031_AuthAuthorizationScopes.ts";
import Migration0032 from "./Migrations/032_AuthPairingProofKeyThumbprint.ts";
import Migration0033 from "./Migrations/033_ProjectionThreadsSettled.ts";
import Migration0034 from "./Migrations/034_ProjectionThreadsSnoozed.ts";
import Migration0035 from "./Migrations/035_ProjectionThreadTitleRegeneration.ts";
import Migration0036 from "./Migrations/036_ProjectionThreadsPinned.ts";
import Migration0037 from "./Migrations/037_ProjectionTurnsKeysetIndex.ts";
import Migration0038 from "./Migrations/038_ProjectionThreadsPinOrderKey.ts";
import Migration0039 from "./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts";
import Migration0040 from "./Migrations/040_ProjectionProjectFaviconPath.ts";
import Migration0041 from "./Migrations/041_AuthSessionClientConnection.ts";
import Migration0042 from "./Migrations/042_ProjectionThreadLinkedPullRequest.ts";
import Migration0043 from "./Migrations/043_ProjectionThreadsUnsettledAt.ts";
import Migration0044 from "./Migrations/044_ClearAutomaticProjectModelDefaults.ts";
import Migration0045 from "./Migrations/045_ProjectionProjectsAutoPull.ts";
import Migration0046 from "./Migrations/046_RepairAutomaticSettlementTimestamps.ts";
import Migration0047 from "./Migrations/047_ProjectionProjectIcon.ts";
import Migration0048 from "./Migrations/048_ProjectionThreadBranchPullRequest.ts";
import Migration0049 from "./Migrations/049_ProjectionThreadsActiveOrderKey.ts";
import Migration0050 from "./Migrations/050_ProjectionThreadPullRequests.ts";
import Migration0051 from "./Migrations/051_ProjectionThreadMessageContext.ts";
import Migration0052 from "./Migrations/052_ProjectionThreadTitleState.ts";
import Migration0053 from "./Migrations/053_PullRequestFilesViewed.ts";
import Migration0054 from "./Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts";
import Migration0055 from "./Migrations/055_OrchestrationV2.ts";
import Migration0056 from "./Migrations/056_RemoveRedundantProjectionIndexes.ts";
import Migration0057 from "./Migrations/057_ScheduledTaskWebhooks.ts";
import Migration0058 from "./Migrations/058_WebhookRelayDeliveries.ts";
import Migration0059 from "./Migrations/059_McpAppModelContext.ts";
import Migration0060 from "./Migrations/060_ThreadSnapshotWindowIndexes.ts";
import Migration0061 from "./Migrations/061_PullRequestReviewGuides.ts";
import Migration0062 from "./Migrations/062_ThreadFailureLookupIndex.ts";
import Migration0063 from "./Migrations/063_DropUnusedV1Projections.ts";
import Migration0064 from "./Migrations/064_CanonicalizeThreadPullRequestLinks.ts";
import Migration0065 from "./Migrations/065_CodexUsageNativeTurnIndex.ts";
import Migration0066 from "./Migrations/066_RepairClientSettlementTimestamps.ts";
import Migration0067 from "./Migrations/067_WebhookDedupe.ts";
import Migration0068 from "./Migrations/068_ShellStopRequestIndex.ts";
import Migration0069 from "./Migrations/069_ThreadMessageSearch.ts";
import Migration0070 from "./Migrations/070_PeerLinks.ts";
import Migration0071 from "./Migrations/071_PeerLinkFence.ts";
import Migration0072 from "./Migrations/072_WaitingLinkRequestIndex.ts";
import Migration0073 from "./Migrations/073_ActiveTurnItemIndexes.ts";
import Migration0074 from "./Migrations/074_ExcludeAttachmentPlaceholdersFromSearch.ts";
import Migration0075 from "./Migrations/075_SubagentDeliveryState.ts";
import Migration0076 from "./Migrations/076_ProjectionProjectsPinArchive.ts";
import Migration0077 from "./Migrations/077_RepairBooleanSettledOverride.ts";
import Migration0078 from "./Migrations/078_DropOrchestrationEventCorrelationIndex.ts";
import Migration0079 from "./Migrations/079_DelegatedRecoveryIndexes.ts";
import Migration0080 from "./Migrations/080_ScheduledTaskThreadMode.ts";
import Migration0081 from "./Migrations/081_ProjectionMessageSearchText.ts";
import Migration0082 from "./Migrations/082_TurnItemConversationIndex.ts";
import Migration0083 from "./Migrations/083_CommandReadIndexes.ts";
import Migration0084 from "./Migrations/084_LastExecutedRunIndex.ts";
import Migration0085 from "./Migrations/085_TurnItemCounts.ts";
import Migration0086 from "./Migrations/086_QueuedTurnInputIndex.ts";
import Migration0087 from "./Migrations/087_ProjectionProjectsCustomTitle.ts";
import Migration0088 from "./Migrations/088_TurnItemTypeStatusIndex.ts";
import Migration0089 from "./Migrations/089_ShellThreadReadIndexes.ts";
import Migration0090 from "./Migrations/090_AuthConnectDevices.ts";
import Migration0091 from "./Migrations/091_AuthConnectDeniedRequests.ts";
import Migration0092 from "./Migrations/092_QueuedTurnInputIndexJsonValid.ts";
import Migration0093 from "./Migrations/093_ProviderTurnAttemptIndex.ts";
import Migration0094 from "./Migrations/094_TurnItemMessageOrdinalIndex.ts";
import Migration0095 from "./Migrations/095_TurnItemInlineWorkOutput.ts";
import HomuMigration96 from "./Migrations/096_ThreadCompletionOutbox.ts";
import HomuMigration97 from "./Migrations/097_WorkAssistanceContinuity.ts";
import HomuMigration98 from "./Migrations/098_ProjectRouterNotices.ts";
import HomuMigration99 from "./Migrations/099_ThreadFolders.ts";
import HomuMigration100 from "./Migrations/100_ThreadFolderRules.ts";
import HomuMigration101 from "./Migrations/101_ThreadTitleIdIndex.ts";
import RepairStaleTitleRegeneration from "./Migrations/102_RepairStaleTitleRegeneration.ts";
import Migration0103 from "./Migrations/103_IssueTrackerBindings.ts";
import Migration0104 from "./Migrations/104_ActiveShellIndexIndexes.ts";
import Migration0105 from "./Migrations/105_BackgroundRecoveryIndexes.ts";
import Migration0106 from "./Migrations/106_TurnStartReadIndexes.ts";
import Migration0107 from "./Migrations/107_DelegatedTaskReadIndexes.ts";
import Migration0108 from "./Migrations/108_ThreadItemCounts.ts";
// Upstream's migrations from 103 on run after the HomuCode ones, at upstream id + 6.
import UpstreamIssueTrackerAdditionalScopes from "./Migrations/109_IssueTrackerAdditionalScopes.ts";
import UpstreamProjectionProjectsTrackedFolders from "./Migrations/110_ProjectionProjectsTrackedFolders.ts";
import UpstreamTaskFolders from "./Migrations/111_TaskFolders.ts";
import UpstreamWorktreePathKeyIndex from "./Migrations/112_WorktreePathKeyIndex.ts";
import UpstreamDeferredSlashCommandIndex from "./Migrations/113_DeferredSlashCommandIndex.ts";
import UpstreamAgentFeedback from "./Migrations/114_AgentFeedback.ts";
import UpstreamIssueTrackerAccounts from "./Migrations/115_IssueTrackerAccounts.ts";
import UpstreamWorkflows from "./Migrations/116_Workflows.ts";
import UpstreamSupersededRunAttemptIndex from "./Migrations/117_SupersededRunAttemptIndex.ts";
import UpstreamLayoutCommandApprovals from "./Migrations/118_LayoutCommandApprovals.ts";
import UpstreamWorkflowSkippedRuns from "./Migrations/119_WorkflowSkippedRuns.ts";
import UpstreamWorkflowRunIndexes from "./Migrations/120_WorkflowRunIndexes.ts";
import UpstreamWorkflowRunTags from "./Migrations/121_WorkflowRunTags.ts";
import UpstreamForkHistoryMembership from "./Migrations/122_ForkHistoryMembership.ts";
import UpstreamWorkflowMailSender from "./Migrations/123_WorkflowMailSender.ts";
import UpstreamWorkflowPools from "./Migrations/124_WorkflowPools.ts";
import UpstreamWorkflowRunSubject from "./Migrations/125_WorkflowRunSubject.ts";
import UpstreamPeerLinkReachabilityErrors from "./Migrations/126_PeerLinkReachabilityErrors.ts";
import UpstreamAgentFeedbackErrorCode from "./Migrations/127_AgentFeedbackErrorCode.ts";
import UpstreamWorkflowOpenedRunReceipts from "./Migrations/128_WorkflowOpenedRunReceipts.ts";
import UpstreamWorkflowRunTagIndex from "./Migrations/129_WorkflowRunTagIndex.ts";
import UpstreamPullRequestThreadIndex from "./Migrations/130_PullRequestThreadIndex.ts";
import UpstreamWorkflowRunReferenceLookup from "./Migrations/131_WorkflowRunReferenceLookup.ts";
import UpstreamScheduledTaskPendingOutcome from "./Migrations/132_ScheduledTaskPendingOutcome.ts";
import UpstreamScheduledRunPromptIndex from "./Migrations/133_ScheduledRunPromptIndex.ts";

const migrationEntries = [
  [1, "OrchestrationEvents", Migration0001],
  [2, "OrchestrationCommandReceipts", Migration0002],
  [3, "CheckpointDiffBlobs", Migration0003],
  [4, "ProviderSessionRuntime", Migration0004],
  [5, "Projections", Migration0005],
  [6, "ProjectionThreadSessionRuntimeModeColumns", Migration0006],
  [7, "ProjectionThreadMessageAttachments", Migration0007],
  [8, "ProjectionThreadActivitySequence", Migration0008],
  [9, "ProviderSessionRuntimeMode", Migration0009],
  [10, "ProjectionThreadsRuntimeMode", Migration0010],
  [11, "OrchestrationThreadCreatedRuntimeMode", Migration0011],
  [12, "ProjectionThreadsInteractionMode", Migration0012],
  [13, "ProjectionThreadProposedPlans", Migration0013],
  [14, "ProjectionThreadProposedPlanImplementation", Migration0014],
  [15, "ProjectionTurnsSourceProposedPlan", Migration0015],
  [16, "CanonicalizeModelSelections", Migration0016],
  [17, "ProjectionThreadsArchivedAt", Migration0017],
  [18, "ProjectionThreadsArchivedAtIndex", Migration0018],
  [19, "ProjectionSnapshotLookupIndexes", Migration0019],
  [20, "AuthAccessManagement", Migration0020],
  [21, "AuthSessionClientMetadata", Migration0021],
  [22, "AuthSessionLastConnectedAt", Migration0022],
  [23, "ProjectionThreadShellSummary", Migration0023],
  [24, "BackfillProjectionThreadShellSummary", Migration0024],
  [25, "CleanupInvalidProjectionPendingApprovals", Migration0025],
  [26, "CanonicalizeModelSelectionOptions", Migration0026],
  [27, "ProviderSessionRuntimeInstanceId", Migration0027],
  [28, "ProjectionThreadSessionInstanceId", Migration0028],
  [29, "ProjectionThreadDetailOrderingIndexes", Migration0029],
  [30, "ProjectionThreadShellArchiveIndexes", Migration0030],
  [31, "AuthAuthorizationScopes", Migration0031],
  [32, "AuthPairingProofKeyThumbprint", Migration0032],
  [33, "ProjectionThreadsSettled", Migration0033],
  [34, "ProjectionThreadsSnoozed", Migration0034],
  [35, "ProjectionThreadTitleRegeneration", Migration0035],
  [36, "ProjectionThreadsPinned", Migration0036],
  [37, "ProjectionTurnsKeysetIndex", Migration0037],
  [38, "ProjectionThreadsPinOrderKey", Migration0038],
  [39, "ProjectionProjectsDefaultThreadEnvMode", Migration0039],
  [40, "ProjectionProjectFaviconPath", Migration0040],
  [41, "AuthSessionClientConnection", Migration0041],
  [42, "ProjectionThreadLinkedPullRequest", Migration0042],
  [43, "ProjectionThreadsUnsettledAt", Migration0043],
  [44, "ClearAutomaticProjectModelDefaults", Migration0044],
  [45, "ProjectionProjectsAutoPull", Migration0045],
  [46, "RepairAutomaticSettlementTimestamps", Migration0046],
  [47, "ProjectionProjectIcon", Migration0047],
  [48, "ProjectionThreadBranchPullRequest", Migration0048],
  [49, "ProjectionThreadsActiveOrderKey", Migration0049],
  [50, "ProjectionThreadPullRequests", Migration0050],
  [51, "ProjectionThreadMessageContext", Migration0051],
  [52, "ProjectionThreadTitleState", Migration0052],
  [53, "PullRequestFilesViewed", Migration0053],
  [54, "ProjectionThreadsAutoSettleDisabledAt", Migration0054],
  // Preserve this migration's schema. Future V2 schema changes need new migrations.
  [55, "OrchestrationV2", Migration0055],
  [56, "RemoveRedundantProjectionIndexes", Migration0056],
  [57, "ScheduledTaskWebhooks", Migration0057],
  [58, "WebhookRelayDeliveries", Migration0058],
  [59, "McpAppModelContext", Migration0059],
  [60, "ThreadSnapshotWindowIndexes", Migration0060],
  [61, "PullRequestReviewGuides", Migration0061],
  [62, "ThreadFailureLookupIndex", Migration0062],
  [63, "DropUnusedV1Projections", Migration0063],
  [64, "CanonicalizeThreadPullRequestLinks", Migration0064],
  [65, "CodexUsageNativeTurnIndex", Migration0065],
  [66, "RepairClientSettlementTimestamps", Migration0066],
  [67, "WebhookDedupe", Migration0067],
  [68, "ShellStopRequestIndex", Migration0068],
  [69, "ThreadMessageSearch", Migration0069],
  [70, "PeerLinks", Migration0070],
  [71, "PeerLinkFence", Migration0071],
  [72, "WaitingLinkRequestIndex", Migration0072],
  [73, "ActiveTurnItemIndexes", Migration0073],
  [74, "ExcludeAttachmentPlaceholdersFromSearch", Migration0074],
  [75, "SubagentDeliveryState", Migration0075],
  [76, "ProjectionProjectsPinArchive", Migration0076],
  [77, "RepairBooleanSettledOverride", Migration0077],
  [78, "DropOrchestrationEventCorrelationIndex", Migration0078],
  [79, "DelegatedRecoveryIndexes", Migration0079],
  [80, "ScheduledTaskThreadMode", Migration0080],
  [81, "ProjectionMessageSearchText", Migration0081],
  [82, "TurnItemConversationIndex", Migration0082],
  [83, "CommandReadIndexes", Migration0083],
  [84, "LastExecutedRunIndex", Migration0084],
  [85, "TurnItemCounts", Migration0085],
  [86, "QueuedTurnInputIndex", Migration0086],
  [87, "ProjectionProjectsCustomTitle", Migration0087],
  [88, "TurnItemTypeStatusIndex", Migration0088],
  [89, "ShellThreadReadIndexes", Migration0089],
  [90, "AuthConnectDevices", Migration0090],
  [91, "AuthConnectDeniedRequests", Migration0091],
  [92, "QueuedTurnInputIndexJsonValid", Migration0092],
  [93, "ProviderTurnAttemptIndex", Migration0093],
  [94, "TurnItemMessageOrdinalIndex", Migration0094],
  [95, "TurnItemInlineWorkOutput", Migration0095],
  [96, "ThreadCompletionOutbox", HomuMigration96],
  [97, "WorkAssistanceContinuity", HomuMigration97],
  [98, "ProjectRouterNotices", HomuMigration98],
  [99, "ThreadFolders", HomuMigration99],
  [100, "ThreadFolderRules", HomuMigration100],
  [101, "ThreadTitleIdIndex", HomuMigration101],
  [102, "RepairStaleTitleRegeneration", RepairStaleTitleRegeneration],
  [103, "IssueTrackerBindings", Migration0103],
  [104, "ActiveShellIndexIndexes", Migration0104],
  [105, "BackgroundRecoveryIndexes", Migration0105],
  [106, "TurnStartReadIndexes", Migration0106],
  [107, "DelegatedTaskReadIndexes", Migration0107],
  [108, "ThreadItemCounts", Migration0108],
  [109, "IssueTrackerAdditionalScopes", UpstreamIssueTrackerAdditionalScopes],
  [110, "ProjectionProjectsTrackedFolders", UpstreamProjectionProjectsTrackedFolders],
  [111, "TaskFolders", UpstreamTaskFolders],
  [112, "WorktreePathKeyIndex", UpstreamWorktreePathKeyIndex],
  [113, "DeferredSlashCommandIndex", UpstreamDeferredSlashCommandIndex],
  [114, "AgentFeedback", UpstreamAgentFeedback],
  [115, "IssueTrackerAccounts", UpstreamIssueTrackerAccounts],
  [116, "Workflows", UpstreamWorkflows],
  [117, "SupersededRunAttemptIndex", UpstreamSupersededRunAttemptIndex],
  [118, "LayoutCommandApprovals", UpstreamLayoutCommandApprovals],
  [119, "WorkflowSkippedRuns", UpstreamWorkflowSkippedRuns],
  [120, "WorkflowRunIndexes", UpstreamWorkflowRunIndexes],
  [121, "WorkflowRunTags", UpstreamWorkflowRunTags],
  [122, "ForkHistoryMembership", UpstreamForkHistoryMembership],
  [123, "WorkflowMailSender", UpstreamWorkflowMailSender],
  [124, "WorkflowPools", UpstreamWorkflowPools],
  [125, "WorkflowRunSubject", UpstreamWorkflowRunSubject],
  [126, "PeerLinkReachabilityErrors", UpstreamPeerLinkReachabilityErrors],
  [127, "AgentFeedbackErrorCode", UpstreamAgentFeedbackErrorCode],
  [128, "WorkflowOpenedRunReceipts", UpstreamWorkflowOpenedRunReceipts],
  [129, "WorkflowRunTagIndex", UpstreamWorkflowRunTagIndex],
  [130, "PullRequestThreadIndex", UpstreamPullRequestThreadIndex],
  [131, "WorkflowRunReferenceLookup", UpstreamWorkflowRunReferenceLookup],
  [132, "ScheduledTaskPendingOutcome", UpstreamScheduledTaskPendingOutcome],
  [133, "ScheduledRunPromptIndex", UpstreamScheduledRunPromptIndex],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

const makeMigrationLoader = (throughId?: number) =>
  Migrator.fromRecord(
    Object.fromEntries(
      migrationEntries
        .filter(([id]) => throughId === undefined || id <= throughId)
        .map(([id, name, migration]) => [`${id}_${name}`, migration]),
    ),
  );

const FIRST_V2_MIGRATION_ID = 55;

export function skippedV2Migrations(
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

// Migrators skip ids up to the highest recorded; reject collisions that would skip V2 schema.
const assertV2MigrationsCanRun = Effect.fn("assertV2MigrationsCanRun")(function* (
  throughId?: number,
) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return;
  const recorded = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`SELECT migration_id, name FROM effect_sql_migrations`;
  const skipped = skippedV2Migrations(
    recorded.map((row) => ({ id: row.migration_id, name: row.name })),
    throughId,
  );
  const latestRecordedId = Math.max(0, ...recorded.map((row) => row.migration_id));
  if (skipped.length === 0) return;
  return yield* new Migrator.MigrationError({
    kind: "BadState",
    message: `This database's migration history would skip required schema migrations: ${skipped.join(", ")}. The migrator skips every id up to the highest recorded id (${latestRecordedId}), regardless of name. It was probably written by a different build. Start the build that wrote it, or report this migration history so an upgrade path can be added.`,
  });
});

const latestMigrationId = Math.max(...migrationEntries.map(([id]) => id));

// Mirrors the Migrator, which runs only ids above the highest recorded, plus the V2-preview reconciliation.
export const hasPendingMigrations = Effect.fn("hasPendingMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return true;
  const rows = yield* sql<{ readonly latestId: number | null; readonly previewRows: number }>`
    SELECT
      MAX(migration_id) AS latestId,
      SUM(name = 'OrchestrationV2' AND migration_id IN (53, 54)) AS previewRows
    FROM effect_sql_migrations
  `;
  const row = rows[0];
  return (row?.latestId ?? 0) < latestMigrationId || (row?.previewRows ?? 0) > 0;
});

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

const UPSTREAM_TAIL = [
  ...UPSTREAM_V0111_TAIL,
  "IssueTrackerAdditionalScopes",
  "ProjectionProjectsTrackedFolders",
  "TaskFolders",
  "WorktreePathKeyIndex",
  "DeferredSlashCommandIndex",
  "AgentFeedback",
  "IssueTrackerAccounts",
  "Workflows",
  "SupersededRunAttemptIndex",
  "LayoutCommandApprovals",
  "WorkflowSkippedRuns",
  "WorkflowRunIndexes",
  "WorkflowRunTags",
  "ForkHistoryMembership",
  "WorkflowMailSender",
  "WorkflowPools",
  "WorkflowRunSubject",
  "PeerLinkReachabilityErrors",
  "AgentFeedbackErrorCode",
  "WorkflowOpenedRunReceipts",
  "WorkflowRunTagIndex",
  "PullRequestThreadIndex",
  "WorkflowRunReferenceLookup",
  "ScheduledTaskPendingOutcome",
  "ScheduledRunPromptIndex",
] as const;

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
          entry[2],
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

const schemaIsCurrent = Effect.fn("schemaIsCurrent")(function* (throughId?: number) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return false;
  const rows = yield* sql<{
    readonly latest: number | null;
    readonly legacy: number;
  }>`SELECT MAX(migration_id) AS latest,
       SUM(name = 'OrchestrationV2' AND migration_id IN (53, 54)) AS legacy
     FROM effect_sql_migrations`;
  const target = Math.max(
    ...migrationEntries
      .filter(([id]) => throughId === undefined || id <= throughId)
      .map(([id]) => id),
  );
  const row = rows[0];
  return row !== undefined && (row.legacy ?? 0) === 0 && (row.latest ?? 0) >= target;
});

export interface RunMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

export const runMigrations = Effect.fn("runMigrations")(function* ({
  toMigrationInclusive,
}: RunMigrationsOptions = {}) {
  const progress = yield* Effect.serviceOption(DatabaseMigrationProgress.DatabaseMigrationProgress);
  // The desktop waits past its readiness budget until the finished line follows this one.
  const hasPending = yield* hasPendingMigrations();
  if (hasPending) yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  const includesV2 =
    toMigrationInclusive === undefined || toMigrationInclusive >= FIRST_V2_MIGRATION_ID;
  // Both the preview reconcile and the migrator open BEGIN IMMEDIATE. Every CLI process runs this
  // setup against the live database, so skip the write lock when a plain read proves no work:
  // the migrator itself only runs ids above the highest recorded id.
  const reconciledMigrations = includesV2 ? yield* reconcileHomuMigrationHistory() : [];
  const current = yield* schemaIsCurrent(toMigrationInclusive);
  const previewMigrations = includesV2 && !current ? yield* reconcileV2PreviewMigration() : [];
  if (includesV2) {
    yield* assertV2MigrationsCanRun(toMigrationInclusive);
  }
  const sql = yield* SqlClient.SqlClient;
  const ledger = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  const [latest] =
    ledger.length === 0
      ? []
      : yield* sql<{
          readonly id: number | null;
        }>`SELECT MAX(migration_id) AS id FROM effect_sql_migrations`;
  const latestRecordedId = latest?.id ?? 0;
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
    for (const [index, [id, name]] of pending.entries()) {
      if (Option.isSome(progress)) {
        yield* Ref.set(progress.value.current, { current: index + 1, total: pending.length });
      }
      if (latestRecordedId > 0) {
        yield* Effect.log(
          `${DATABASE_MIGRATION_PROGRESS_MESSAGE} (${index + 1} of ${pending.length})`,
        ).pipe(
          Effect.annotateLogs({
            migration: `${id}_${name}`,
            progress: `${index + 1} of ${pending.length}`,
          }),
        );
      }
      executedMigrations.push(...(yield* run({ loader: makeMigrationLoader(id) })));
    }
  }).pipe(
    Effect.ensuring(Option.isSome(progress) ? Ref.set(progress.value.current, null) : Effect.void),
  );
  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);
  yield* migrations.length === 0
    ? Effect.logDebug("Database schema is current")
    : Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(Effect.annotateLogs({ migrations }));

  const recorded = yield* sql<{
    readonly migration_id: number;
    readonly name: string;
  }>`SELECT migration_id, name FROM effect_sql_migrations`;
  const manifestNames = new Map<number, string>(migrationEntries.map(([id, name]) => [id, name]));
  const divergent = recorded.flatMap((row) => {
    const expected = manifestNames.get(row.migration_id);
    if (expected === undefined) {
      return [`${row.migration_id}:${row.name} (unknown to this build)`];
    }
    return expected === row.name
      ? []
      : [`${row.migration_id}:${row.name} (this build: ${expected})`];
  });
  if (divergent.length > 0) {
    yield* Effect.logWarning(
      "Database migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
    ).pipe(Effect.annotateLogs({ divergent }));
  }
  return executedMigrations;
});
