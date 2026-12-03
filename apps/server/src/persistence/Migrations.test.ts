import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as Ref from "effect/Ref";
import * as Logger from "effect/Logger";
import * as Console from "effect/Console";
import * as NodeUtil from "node:util";
import type { DatabaseMigrationProgress as Progress } from "@t3tools/contracts";
import {
  databaseMigrationProgress,
  DATABASE_MIGRATION_PROGRESS_MESSAGE,
} from "@t3tools/shared/databaseMigrationLog";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";

import { migrationManifest, runMigrations } from "./Migrations.ts";

import RepairStaleTitleRegeneration from "./Migrations/102_RepairStaleTitleRegeneration.ts";
import IssueTrackerBindings from "./Migrations/103_IssueTrackerBindings.ts";
import ActiveShellIndexIndexes from "./Migrations/104_ActiveShellIndexIndexes.ts";
import BackgroundRecoveryIndexes from "./Migrations/105_BackgroundRecoveryIndexes.ts";
import TurnStartReadIndexes from "./Migrations/106_TurnStartReadIndexes.ts";
import DelegatedTaskReadIndexes from "./Migrations/107_DelegatedTaskReadIndexes.ts";
import ThreadItemCounts from "./Migrations/108_ThreadItemCounts.ts";
import IssueTrackerAdditionalScopes from "./Migrations/109_IssueTrackerAdditionalScopes.ts";
import ProjectionProjectsTrackedFolders from "./Migrations/110_ProjectionProjectsTrackedFolders.ts";
import TaskFolders from "./Migrations/111_TaskFolders.ts";
import WorktreePathKeyIndex from "./Migrations/112_WorktreePathKeyIndex.ts";
import DeferredSlashCommandIndex from "./Migrations/113_DeferredSlashCommandIndex.ts";
import AgentFeedback from "./Migrations/114_AgentFeedback.ts";
import IssueTrackerAccounts from "./Migrations/115_IssueTrackerAccounts.ts";
import Workflows from "./Migrations/116_Workflows.ts";
import SupersededRunAttemptIndex from "./Migrations/117_SupersededRunAttemptIndex.ts";
import LayoutCommandApprovals from "./Migrations/118_LayoutCommandApprovals.ts";
import WorkflowSkippedRuns from "./Migrations/119_WorkflowSkippedRuns.ts";
import WorkflowRunIndexes from "./Migrations/120_WorkflowRunIndexes.ts";
import WorkflowRunTags from "./Migrations/121_WorkflowRunTags.ts";
import ForkHistoryMembership from "./Migrations/122_ForkHistoryMembership.ts";
import WorkflowMailSender from "./Migrations/123_WorkflowMailSender.ts";
import WorkflowPools from "./Migrations/124_WorkflowPools.ts";
import WorkflowRunSubject from "./Migrations/125_WorkflowRunSubject.ts";
import PeerLinkReachabilityErrors from "./Migrations/126_PeerLinkReachabilityErrors.ts";
import AgentFeedbackErrorCode from "./Migrations/127_AgentFeedbackErrorCode.ts";
import WorkflowOpenedRunReceipts from "./Migrations/128_WorkflowOpenedRunReceipts.ts";
import WorkflowRunTagIndex from "./Migrations/129_WorkflowRunTagIndex.ts";
import PullRequestThreadIndex from "./Migrations/130_PullRequestThreadIndex.ts";
import WorkflowRunReferenceLookup from "./Migrations/131_WorkflowRunReferenceLookup.ts";
import ScheduledTaskPendingOutcome from "./Migrations/132_ScheduledTaskPendingOutcome.ts";
import ScheduledRunPromptIndex from "./Migrations/133_ScheduledRunPromptIndex.ts";
import HomuCompletion from "./Migrations/096_ThreadCompletionOutbox.ts";
import HomuAssistance from "./Migrations/097_WorkAssistanceContinuity.ts";
import HomuRouter from "./Migrations/098_ProjectRouterNotices.ts";
import HomuFolders from "./Migrations/099_ThreadFolders.ts";
import HomuFolderRules from "./Migrations/100_ThreadFolderRules.ts";

const v2Migrations = migrationManifest.filter(([id]) => id >= 55);
const newerMigrationId = Math.max(...migrationManifest.map(([id]) => id)) + 1;

const history = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  return rows.map((row) => [row.migration_id, row.name] as const);
});

const v2TableCount = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'orchestration_v2_%'
  `;
  return rows.length;
});

describe("runMigrations", () => {
  it.effect("refuses to start when another migration took a V2 id", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name) VALUES (55, 'FutureMainMigration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 54 }), []);
      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      assert.include(String(exit), "55_OrchestrationV2 (recorded: FutureMainMigration)");
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("refuses to start when a later id would skip V2 migrations", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'FutureMainMigration')
      `;
      const before = yield* history;

      const exit = yield* Effect.exit(runMigrations());

      assert.isTrue(Exit.isFailure(exit));
      for (const [id, name] of v2Migrations) {
        assert.include(String(exit), `${id}_${name} (recorded: nothing)`);
      }
      assert.deepStrictEqual(yield* history, before);
      assert.strictEqual(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("upgrades a database at exactly 54, then rechecks it without a write lock", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      const current = yield* Ref.make<Progress | null>(null);
      const steps: Array<Progress | null> = [];
      const loggedSteps: Array<Progress | null> = [];
      let output = "";
      const pretty = Logger.consolePretty({ mode: "tty", colors: false });
      const logger = Logger.make((options) => {
        pretty.log(options);
        if (String(options.message).startsWith(DATABASE_MIGRATION_PROGRESS_MESSAGE)) {
          steps.push(Ref.getUnsafe(current));
          loggedSteps.push(databaseMigrationProgress(output.slice(-4_000)));
        }
      });
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
          Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
          Effect.provideService(Console.Console, {
            ...globalThis.console,
            log: (...args) => {
              output += `${NodeUtil.format(...args)}\n`;
            },
          }),
        ),
        v2Migrations,
      );
      assert.deepStrictEqual(
        steps,
        v2Migrations.map((_, index) => ({ current: index + 1, total: v2Migrations.length })),
      );
      assert.deepStrictEqual(loggedSteps, steps);
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
        [],
      );
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(yield* history, migrationManifest);
      assert.isAbove(yield* v2TableCount, 0);

      // query_only rejects BEGIN IMMEDIATE, which CLI startup would otherwise take on the live database.
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  // 81: builds that already had upstream's ProjectionMessageSearchText before the Homu rows.
  it.effect.each([80, 81])(
    "upgrades the legacy Homu migration ledger without losing fork data (upstream through %s)",
    (upstreamThrough) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: upstreamThrough });
        for (const [id, name, migration] of [
          [82, "ThreadCompletionOutbox", HomuCompletion],
          [83, "WorkAssistanceContinuity", HomuAssistance],
          [84, "ProjectRouterNotices", HomuRouter],
          [85, "ThreadFolders", HomuFolders],
          [86, "ThreadFolderRules", HomuFolderRules],
        ] as const) {
          yield* sql.withTransaction(
            migration.pipe(
              Effect.andThen(
                sql`INSERT INTO effect_sql_migrations(migration_id, name) VALUES (${id}, ${name})`,
              ),
            ),
          );
        }
        yield* sql`INSERT INTO thread_completion_outbox(thread_id, run_id, workspace_root, payload_json) VALUES ('thread:legacy', 'run:legacy', '/repo', '{}')`;
        yield* sql`INSERT INTO thread_folders(folder_id, name, created_at, updated_at, sort_key) VALUES ('legacy-folder', 'Kept folder', '2026-11-14', '2026-11-14', 23)`;
        yield* sql`UPDATE effect_sql_migrations SET name = 'Unexpected' WHERE migration_id = 80`;
        const invalidHistory = yield* history;
        const rejected = yield* Effect.exit(runMigrations());
        assert.isTrue(Exit.isFailure(rejected));
        assert.deepStrictEqual(yield* history, invalidHistory);
        yield* sql`UPDATE effect_sql_migrations SET name = 'ScheduledTaskThreadMode' WHERE migration_id = 80`;
        yield* runMigrations();
        assert.deepStrictEqual(yield* history, migrationManifest);
        const completions = yield* sql`SELECT thread_id FROM thread_completion_outbox`;
        assert.deepStrictEqual(completions, [{ thread_id: "thread:legacy" }]);
        const folders = yield* sql`SELECT name, sort_key FROM thread_folders`;
        assert.deepStrictEqual(folders, [{ name: "Kept folder", sort_key: 23 }]);
        yield* sql`PRAGMA query_only = ON`;
        assert.deepStrictEqual(yield* runMigrations(), []);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([
    "upstream-title-repair",
    "upstream-v0.1.11",
    "upstream-v0.1.13",
    "upstream-main",
    "homu",
  ] as const)("upgrades the shipped %s migration ledger into the combined history", (source) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: source === "homu" ? 102 : 95 });
      const upstream = [
        [96, "RepairStaleTitleRegeneration", RepairStaleTitleRegeneration],
        [97, "IssueTrackerBindings", IssueTrackerBindings],
        [98, "ActiveShellIndexIndexes", ActiveShellIndexIndexes],
        [99, "BackgroundRecoveryIndexes", BackgroundRecoveryIndexes],
        [100, "TurnStartReadIndexes", TurnStartReadIndexes],
        [101, "DelegatedTaskReadIndexes", DelegatedTaskReadIndexes],
        [102, "ThreadItemCounts", ThreadItemCounts],
        [103, "IssueTrackerAdditionalScopes", IssueTrackerAdditionalScopes],
        [104, "ProjectionProjectsTrackedFolders", ProjectionProjectsTrackedFolders],
        [105, "TaskFolders", TaskFolders],
        [106, "WorktreePathKeyIndex", WorktreePathKeyIndex],
        [107, "DeferredSlashCommandIndex", DeferredSlashCommandIndex],
        [108, "AgentFeedback", AgentFeedback],
        [109, "IssueTrackerAccounts", IssueTrackerAccounts],
        [110, "Workflows", Workflows],
        [111, "SupersededRunAttemptIndex", SupersededRunAttemptIndex],
        [112, "LayoutCommandApprovals", LayoutCommandApprovals],
        [113, "WorkflowSkippedRuns", WorkflowSkippedRuns],
        [114, "WorkflowRunIndexes", WorkflowRunIndexes],
        [115, "WorkflowRunTags", WorkflowRunTags],
        [116, "ForkHistoryMembership", ForkHistoryMembership],
        [117, "WorkflowMailSender", WorkflowMailSender],
        [118, "WorkflowPools", WorkflowPools],
        [119, "WorkflowRunSubject", WorkflowRunSubject],
        [120, "PeerLinkReachabilityErrors", PeerLinkReachabilityErrors],
        [121, "AgentFeedbackErrorCode", AgentFeedbackErrorCode],
        [122, "WorkflowOpenedRunReceipts", WorkflowOpenedRunReceipts],
        [123, "WorkflowRunTagIndex", WorkflowRunTagIndex],
        [124, "PullRequestThreadIndex", PullRequestThreadIndex],
        [125, "WorkflowRunReferenceLookup", WorkflowRunReferenceLookup],
        [126, "ScheduledTaskPendingOutcome", ScheduledTaskPendingOutcome],
        [127, "ScheduledRunPromptIndex", ScheduledRunPromptIndex],
      ] as const;
      const alreadyApplied =
        source === "upstream-main"
          ? upstream
          : source === "upstream-v0.1.13"
            ? upstream.slice(0, 24)
            : source === "upstream-v0.1.11"
              ? upstream.slice(0, 7)
              : source === "upstream-title-repair"
                ? upstream.slice(0, 1)
                : [];
      for (const [id, name, migration] of alreadyApplied) {
        yield* sql.withTransaction(
          migration.pipe(
            Effect.andThen(
              sql`INSERT INTO effect_sql_migrations(migration_id, name) VALUES (${id}, ${name})`,
            ),
          ),
        );
      }
      const migrated = yield* runMigrations();
      if (source === "homu") {
        assert.deepStrictEqual(
          migrated,
          migrationManifest.filter(([id]) => id > 102),
        );
      }
      // Upstream's entries after v0.1.11 are not safe to rerun, so only HomuCode's own and the
      // upstream entries this ledger lacks run.
      if (source === "upstream-v0.1.13") {
        assert.deepStrictEqual(
          migrated,
          migrationManifest.filter(([id]) => (id > 95 && id < 102) || id > 125),
        );
      }
      if (source === "upstream-main") {
        assert.deepStrictEqual(
          migrated,
          migrationManifest.filter(([id]) => id > 95 && id < 102),
        );
      }
      assert.deepStrictEqual(yield* history, migrationManifest);
      yield* sql`PRAGMA query_only = ON`;
      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("takes no write transaction when the schema is already current", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      const before = yield* history;
      // query_only makes BEGIN IMMEDIATE fail with SQLITE_READONLY, so any write-lock acquisition
      // by CLI bootstrap against an up-to-date database fails this test.
      yield* sql`PRAGMA query_only = ON`;

      assert.deepStrictEqual(yield* runMigrations(), []);
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("drops the unused correlation index and keeps correlation values", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        INSERT INTO orchestration_events (
          event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
          command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json
        )
        VALUES (
          'event-1', 'thread', 'thread-1', 0, 'thread.created', '2026-01-01T00:00:00.000Z',
          'command-1', NULL, 'correlation-1', 'client', '{}', '{}'
        )
      `;

      yield* runMigrations();

      const indexes = yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'index' AND tbl_name = 'orchestration_events' AND sql IS NOT NULL
      `;
      const indexNames = indexes.map((row) => row.name);
      assert.notInclude(indexNames, "idx_orch_events_correlation_id");
      for (const kept of [
        "idx_orch_events_stream_version",
        "idx_orch_events_stream_sequence",
        "idx_orch_events_command_id",
        "idx_orchestration_events_agent_stream_sequence",
      ]) {
        assert.include(indexNames, kept);
      }
      const events = yield* sql<{ readonly correlation_id: string | null }>`
        SELECT correlation_id FROM orchestration_events WHERE event_id = 'event-1'
      `;
      assert.deepStrictEqual(events, [{ correlation_id: "correlation-1" }]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect.each([30, 54])("still starts with a site-local migration at id %s", (id) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 54 });
      yield* sql`
        UPDATE effect_sql_migrations SET name = 'SiteLocalMigration' WHERE migration_id = ${id}
      `;

      assert.deepStrictEqual(yield* runMigrations(), v2Migrations);
      assert.isAbove(yield* v2TableCount, 0);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("only checks V2 migrations within the requested limit", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 55 });
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (56, 'SiteLocalMigration'), (${newerMigrationId}, 'NewerV2Migration')
      `;
      const before = yield* history;

      assert.deepStrictEqual(yield* runMigrations({ toMigrationInclusive: 55 }), []);
      const exit = yield* Effect.exit(runMigrations({ toMigrationInclusive: 56 }));
      assert.isTrue(Exit.isFailure(exit));
      assert.include(
        String(exit),
        "56_RemoveRedundantProjectionIndexes (recorded: SiteLocalMigration)",
      );
      assert.notInclude(String(exit), "57_ScheduledTaskWebhooks");
      assert.deepStrictEqual(yield* history, before);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("keeps the migrations that finished before a later one failed", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 81 });
      yield* sql`CREATE TABLE orchestration_v2_projection_turn_item_counts (thread_id TEXT)`;

      const current = yield* Ref.make<Progress | null>(null);
      const exit = yield* Effect.exit(
        runMigrations().pipe(
          Effect.provideService(DatabaseMigrationProgress.DatabaseMigrationProgress, { current }),
        ),
      );

      assert.isTrue(Exit.isFailure(exit));
      assert.isNull(yield* Ref.get(current));
      assert.deepStrictEqual(
        yield* history,
        migrationManifest.filter(([id]) => id <= 84),
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("reapplies peer link migrations whose ledger rows are missing", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: 72 });
      yield* sql`DELETE FROM effect_sql_migrations WHERE migration_id BETWEEN 70 AND 72`;

      assert.deepStrictEqual(
        yield* runMigrations(),
        migrationManifest.filter(([id]) => id >= 70),
      );
      assert.deepStrictEqual(yield* history, migrationManifest);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("still starts after a newer build recorded a later V2 migration", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations();
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (${newerMigrationId}, 'NewerV2Migration')
      `;

      assert.deepStrictEqual(yield* runMigrations(), []);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );
});

// The npm launcher reads the highest migration id from these file names.
it.effect("registers every migration file", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const dir = path.join(import.meta.dirname, "Migrations");
    const files = (yield* fs.readDirectory(dir)).flatMap((name) => {
      const match = /^(\d+)_(\w+)\.ts$/.exec(name);
      return match ? [[Number(match[1]), match[2]] as const] : [];
    });
    assert.deepStrictEqual(
      files.toSorted(([a], [b]) => a - b),
      migrationManifest,
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);
