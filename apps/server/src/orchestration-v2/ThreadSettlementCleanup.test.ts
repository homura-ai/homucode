import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Stream from "effect/Stream";
import * as Queue from "effect/Queue";
import * as PubSub from "effect/PubSub";
import { TestClock } from "effect/testing";
import * as PlatformError from "effect/PlatformError";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as ServerActivation from "../serverActivation.ts";
import * as TerminalManager from "../terminal/Manager.ts";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as ProjectStore from "./ProjectStore.ts";
import * as GitManager from "../git/GitManager.ts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as PendingSettleScripts from "./PendingSettleScripts.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as Deferred from "effect/Deferred";
import { BackgroundGitEnabled } from "../vcs/BackgroundGit.ts";
import { SourceControlProviderKind, DEFAULT_SERVER_SETTINGS, EventId } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import {
  ProjectId,
  ProviderInstanceId,
  RuntimeRequestId,
  NodeId,
  ThreadId,
  type OrchestrationV2ThreadShell,
  type OrchestrationProjectShell,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ShellSnapshot,
  type PullRequestSummary,
  type ServerSettings as ContractServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import * as ThreadSettlementService from "./ThreadSettlementService.ts";

const NOW_MS = Date.parse("2026-06-10T12:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1_000;

function at(offsetMs: number): DateTime.Utc {
  return DateTime.makeUnsafe(NOW_MS + offsetMs);
}

type SettlementShell = OrchestrationV2ThreadShell &
  Pick<ProjectionStore.ProjectionSettlementCandidate, "latestResumingMessageAt">;

function shell(overrides: Partial<SettlementShell> = {}): SettlementShell {
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("project-1"),
    title: "Thread",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "full-access",
    interactionMode: "default",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: ThreadId.make("thread-1"),
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdBy: "user",
    creationSource: "web",
    activeRunId: null,
    latestVisibleMessage: null,
    hasActionableProposedPlan: false,
    itemCount: 0,
    visibleItemCount: 0,
    lastVisitedAt: null,
    deletedAt: null,
    branch: null,
    linkedPullRequest: null,
    status: "idle",
    activityRunStatus: null,
    pendingRuntimeRequest: null,
    pendingBackgroundTasks: [],
    latestRunId: null,
    latestRunRequestedAt: null,
    latestRunStartedAt: null,
    latestRunCompletedAt: null,
    latestUserMessageAt: null,
    latestResumingMessageAt: overrides.latestUserMessageAt ?? null,
    createdAt: at(-30 * DAY_MS),
    updatedAt: at(-10 * DAY_MS),
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    pinnedAt: null,
    ...overrides,
  };
}

const NOW = "2026-08-28T12:00:00.000Z";
const PROJECT_ID = ProjectId.make("settlement-project");

type AutoSettleCommand = Extract<OrchestrationV2Command, { readonly type: "thread.auto-settle" }>;

const testCrypto = SecureRandom.make((size) => new Uint8Array(size).fill(1));

function makeProject(
  id: ProjectId = PROJECT_ID,
  workspaceRoot = "/workspace/project",
): OrchestrationProjectShell {
  return {
    id,
    title: `Project ${id}`,
    workspaceRoot,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-08-01T00:00:00.000Z",
    updatedAt: NOW,
  };
}

function makeThread(id: string, overrides: Partial<SettlementShell> = {}): SettlementShell {
  return shell({
    id: ThreadId.make(id),
    projectId: PROJECT_ID,
    title: id,
    createdAt: DateTime.makeUnsafe("2026-08-01T00:00:00.000Z"),
    updatedAt: DateTime.makeUnsafe("2026-08-20T00:00:00.000Z"),
    latestUserMessageAt: DateTime.makeUnsafe("2026-08-20T00:00:00.000Z"),
    ...overrides,
  });
}

type SettlementSnapshot = Omit<OrchestrationV2ShellSnapshot, "threads"> & {
  readonly threads: ReadonlyArray<SettlementShell>;
};

function makeSnapshot(
  threads: ReadonlyArray<SettlementShell>,
  projects: ReadonlyArray<OrchestrationProjectShell> = [makeProject()],
): SettlementSnapshot {
  return {
    schemaVersion: 1,
    snapshotSequence: 1,
    projects,
    threads,
    archivedThreads: [],
  };
}

function makePullRequestSummary(input: {
  readonly projectId: ProjectId;
  readonly repository: string;
  readonly number: number;
  readonly state: "open" | "closed" | "merged";
  readonly updatedAt?: string;
}): PullRequestSummary {
  return {
    provider: SourceControlProviderKind.make("github"),
    projectId: input.projectId,
    repository: input.repository,
    number: input.number,
    title: "Pull request",
    url: `https://example.test/${input.repository}/pull/${input.number}`,
    state: input.state,
    headBranch: "feature",
    baseBranch: "main",
    updatedAt: input.updatedAt ?? NOW,
  };
}

// GitManager rereads git state on request, and by default whenever its
// remembered answer is merged or closed.
interface HarnessOptions {
  readonly snapshot: SettlementSnapshot;
  readonly settings?: ContractServerSettings;
  readonly branchPullRequest?: GitManager.GitManager["Service"]["branchPullRequest"];
  readonly pullRequestSummary?: PullRequestService.PullRequestService["Service"]["summary"];
  readonly existingWorktreePaths?: ReadonlyArray<string>;
  readonly unreadablePaths?: ReadonlyArray<string>;
  readonly onExists?: (path: string) => Effect.Effect<void>;
  readonly onDispatch?: (command: AutoSettleCommand) => Effect.Effect<void>;
  readonly onScriptRun?: (
    input: ProjectSetupScriptRunner.ProjectSetupScriptRunnerInput,
  ) => Effect.Effect<ProjectSetupScriptRunner.ProjectSetupScriptRunnerResult | void>;
  readonly onCloseIdle?: () => Effect.Effect<void>;
  readonly cleanupQuestion?: () => boolean;
  readonly cleanupBackgroundTasks?: () => OrchestrationV2ThreadShell["pendingBackgroundTasks"];
  readonly onCleanupRead?: Effect.Effect<void>;
  readonly cleanupBusy?: () => boolean;
  readonly hasActiveSubprocess?: (input: { readonly threadId: string }) => Effect.Effect<boolean>;
  readonly currentThreads?: ReadonlyArray<OrchestrationV2AppThread>;
  readonly projections?: ProjectionStore.ProjectionStoreV2Shape;
}

const makeHarness = Effect.fn("makeThreadSettlementHarness")(function* (options: HarnessOptions) {
  const activation = yield* Deferred.make<void>();
  const snapshots = yield* Ref.make(options.snapshot);
  const snapshotReadCount = yield* Ref.make(0);
  const snapshotReads = yield* Queue.unbounded<number>();
  const candidateReads = yield* Ref.make<ReadonlyArray<string | undefined>>([]);
  const settings = yield* Ref.make(options.settings ?? DEFAULT_SERVER_SETTINGS);
  const settingsReadCount = yield* Ref.make(0);
  const settingsChanges = yield* PubSub.unbounded<ContractServerSettings>();
  const mergedPullRequests = yield* PubSub.unbounded<PullRequestService.PullRequestMergeEvent>();
  const pullRequestRefreshes = yield* PubSub.unbounded<number>();
  const commands = yield* Ref.make<ReadonlyArray<AutoSettleCommand>>([]);
  const branchCalls = yield* Ref.make<
    ReadonlyArray<{ readonly cwd: string; readonly branch: string }>
  >([]);
  const summaryCalls = yield* Ref.make<
    ReadonlyArray<{
      readonly projectId: ProjectId;
      readonly repository: string;
      readonly number: number;
    }>
  >([]);
  const summaryRecovery = yield* Ref.make<ReadonlyArray<boolean | undefined>>([]);
  const invalidatedCwds = yield* Ref.make<ReadonlyArray<string>>([]);
  const domainEvents = yield* PubSub.unbounded<OrchestrationV2DomainEvent>();
  const observedEvents = yield* Queue.unbounded<EventId>();
  const eventsSubscribed = yield* Deferred.make<void>();
  const closedIdle = yield* Queue.unbounded<{ readonly threadId: string }>();
  const scriptRuns =
    yield* Queue.unbounded<ProjectSetupScriptRunner.ProjectSetupScriptRunnerInput>();

  const updateSettings = (patch: ServerSettingsPatch) =>
    Effect.gen(function* () {
      const next = applyServerSettingsPatch(yield* Ref.get(settings), patch);
      yield* Ref.set(settings, next);
      yield* PubSub.publish(settingsChanges, next);
      return next;
    });

  const branchPullRequest: GitManager.GitManager["Service"]["branchPullRequest"] = (
    input,
    lookupOptions,
  ) =>
    Ref.update(branchCalls, (calls) => [...calls, input]).pipe(
      Effect.andThen(options.branchPullRequest?.(input, lookupOptions) ?? Effect.succeed(null)),
    );
  const pullRequestSummary: PullRequestService.PullRequestService["Service"]["summary"] = (
    input,
    readOptions,
  ) =>
    Effect.gen(function* () {
      yield* Ref.update(summaryCalls, (calls) => [...calls, input]);
      yield* Ref.update(summaryRecovery, (values) => [
        ...values,
        readOptions?.recoverTransientFailure,
      ]);
      return yield* (
        options.pullRequestSummary?.(input, readOptions) ??
        Effect.succeed(
          makePullRequestSummary({
            ...input,
            state: "open",
          }),
        )
      );
    });

  const dispatch: Orchestrator.OrchestratorV2Shape["dispatch"] = (command) => {
    if (command.type !== "thread.auto-settle") {
      return Effect.die(new Error(`Unexpected command: ${command.type}`));
    }
    return Ref.update(commands, (recorded) => [...recorded, command]).pipe(
      Effect.andThen(options.onDispatch?.(command) ?? Effect.void),
      Effect.as({ sequence: 1, storedEvents: [] }),
    );
  };

  const serverSettings = ServerSettings.ServerSettingsService.of({
    start: Effect.void,
    ready: Effect.void,
    getSettings: Ref.update(settingsReadCount, (count) => count + 1).pipe(
      Effect.andThen(Ref.get(settings)),
    ),
    updateSettings,
    subagentsInheritParentPin: Effect.succeed(false),
    updateProjectSettingsOverrides: () => Effect.die("Unexpected project settings update"),
    updateProviderInstance: () => Effect.die("Unexpected provider mutation"),
    updateProjectMcpServer: () => Effect.die("Unexpected MCP server update"),
    withSettingsSnapshot: (use) => Ref.get(settings).pipe(Effect.flatMap(use)),
    streamChanges: Stream.fromPubSub(settingsChanges),
    subscribeChanges: PubSub.subscribe(settingsChanges).pipe(
      Effect.map((subscription) => Stream.fromSubscription(subscription)),
    ),
  });

  const layerDependencies = Layer.mergeAll(
    Layer.mock(PendingSettleScripts.PendingSettleScripts)({
      unstarted: [],
      has: () => false,
      enqueue: () => Effect.succeed(true),
      isQueued: () => true,
      isPersisted: () => Effect.succeed(true),
      settle: () => Effect.void,
      track: () => (effect) => effect,
    }),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      listShells: () => Ref.get(snapshots).pipe(Effect.map((snapshot) => snapshot.projects)),
      getShell: (projectId) =>
        Ref.get(snapshots).pipe(
          Effect.map((snapshot) =>
            Option.fromNullishOr(snapshot.projects.find((project) => project.id === projectId)),
          ),
        ),
    }),
    Layer.mock(ProjectionStore.ProjectionStoreV2)({
      getThreadsWithPullRequests: (_threadId, readOptions) =>
        Ref.get(snapshots).pipe(
          Effect.map((snapshot) =>
            snapshot.threads
              .filter(
                (thread) => readOptions?.includeArchived === true || thread.archivedAt === null,
              )
              .map((thread) => ({ ...thread, pullRequests: thread.pullRequests ?? [] })),
          ),
        ),
      ...options.projections,
      getSettlementCandidates: (threadId) =>
        Ref.update(candidateReads, (reads) => [...reads, threadId]).pipe(
          Effect.andThen(Ref.updateAndGet(snapshotReadCount, (count) => count + 1)),
          Effect.tap((count) => Queue.offer(snapshotReads, count)),
          Effect.andThen(
            options.projections?.getSettlementCandidates(threadId) ??
              Ref.get(snapshots).pipe(
                Effect.map((snapshot) =>
                  threadId === undefined
                    ? snapshot.threads
                    : snapshot.threads.filter((thread) => thread.id === threadId),
                ),
              ),
          ),
        ),
      getShellSnapshot: () =>
        Effect.succeed({ schemaVersion: 1, snapshotSequence: 0, threads: [], archivedThreads: [] }),
      getThreadShell: () =>
        Effect.succeed(
          shell({
            activityRunStatus: options.cleanupBusy?.() ? "running" : null,
            pendingBackgroundTasks: options.cleanupBackgroundTasks?.() ?? [],
            pendingRuntimeRequest: options.cleanupQuestion?.()
              ? {
                  id: RuntimeRequestId.make("cleanup-question"),
                  kind: "user_input",
                  createdAt: at(0),
                }
              : null,
          }),
        ).pipe(Effect.tap(() => options.onCleanupRead ?? Effect.void)),
      getThread: (threadId) => {
        if (options.projections) return options.projections.getThread(threadId);
        const thread = options.currentThreads?.find((candidate) => candidate.id === threadId);
        return thread
          ? Effect.succeed(thread)
          : Effect.die(new Error(`Unexpected thread read: ${threadId}`));
      },
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      streamReactorEvents: () =>
        Stream.unwrap(
          PubSub.subscribe(domainEvents).pipe(
            Effect.tap(() => Deferred.succeed(eventsSubscribed, undefined)),
            Effect.map(Stream.fromSubscription),
          ),
        ).pipe(Stream.tap((event) => Queue.offer(observedEvents, event.id))),
      dispatch,
    }),
    Layer.mock(TerminalManager.TerminalManager)({
      closeOnSettle: (input) =>
        Queue.offer(closedIdle, input).pipe(Effect.andThen(options.onCloseIdle?.() ?? Effect.void)),
      hasActiveSubprocess: (input) => options.hasActiveSubprocess?.(input) ?? Effect.succeed(false),
    }),
    Layer.mock(ProjectSetupScriptRunner.ProjectSetupScriptRunner)({
      runForThread: (input) =>
        Queue.offer(scriptRuns, input).pipe(
          Effect.andThen(options.onScriptRun?.(input) ?? Effect.void),
          Effect.map((result) => result ?? ({ status: "no-script" } as const)),
        ),
    }),
    Layer.mock(GitManager.GitManager)({
      branchPullRequest,
      invalidateStatus: (cwd) => Ref.update(invalidatedCwds, (cwds) => [...cwds, cwd]),
    }),
    Layer.mock(RepositoryIdentityResolver.RepositoryIdentityResolver)({}),
    Layer.mock(PullRequestService.PullRequestService)({
      pollsChecks: () => false,
      summary: pullRequestSummary,
      subscribeMerges: PubSub.subscribe(mergedPullRequests).pipe(
        Effect.map((subscription) => Stream.fromSubscription(subscription)),
      ),
      subscribeRefreshes: Stream.fromPubSub(pullRequestRefreshes),
    }),
    Layer.succeed(ServerSettings.ServerSettingsService, serverSettings),
    Layer.succeed(ServerActivation.ServerActivation, Deferred.await(activation)),
    Layer.succeed(SecureRandom.SecureRandom, testCrypto),
    FileSystem.layerNoop({
      exists: (path) =>
        options.unreadablePaths?.includes(path)
          ? Effect.fail(
              PlatformError.systemError({
                _tag: "PermissionDenied",
                module: "FileSystem",
                method: "exists",
                pathOrDescriptor: path,
              }),
            )
          : (options.onExists?.(path) ?? Effect.void).pipe(
              Effect.as(options.existingWorktreePaths?.includes(path) ?? false),
            ),
    }),
    Path.layer,
  );

  return {
    activation,
    settings,
    snapshots,
    snapshotReadCount,
    settingsReadCount,
    snapshotReads,
    candidateReads,
    commands,
    branchCalls,
    summaryCalls,
    summaryRecovery,
    invalidatedCwds,
    closedIdle,
    scriptRuns,
    observedEvents,
    publishEvent: (event: OrchestrationV2DomainEvent) =>
      Deferred.await(eventsSubscribed).pipe(Effect.andThen(PubSub.publish(domainEvents, event))),
    updateSettings,
    publishRefresh: PubSub.publish(pullRequestRefreshes, 1),
    publishMerge: PubSub.publish(mergedPullRequests, {
      projectId: PROJECT_ID,
      repository: "owner/repository",
      number: 42,
      mergedAt: NOW,
    }),
    layer: layerDependencies,
  };
});

const startHarness = Effect.fn("startThreadSettlementHarness")(function* (
  reactor: Effect.Success<typeof ThreadSettlementService.make>,
  activation: Deferred.Deferred<void>,
  snapshotReads: Queue.Queue<number>,
) {
  yield* reactor.start();
  yield* Deferred.succeed(activation, undefined);
  yield* Queue.take(snapshotReads);
  yield* reactor.drain;
});

const appThread = (
  id: string,
  settledOverride: OrchestrationV2AppThread["settledOverride"],
  worktreePath: string | null = null,
): OrchestrationV2AppThread => {
  const threadId = ThreadId.make(id);
  return {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId: PROJECT_ID,
    title: id,
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: DateTime.makeUnsafe(NOW),
    updatedAt: DateTime.makeUnsafe(NOW),
    archivedAt: null,
    settledOverride,
    settledAt: settledOverride === "settled" ? DateTime.makeUnsafe(NOW) : null,
    lastVisitedAt: null,
    deletedAt: null,
  };
};
const settledEvent = (thread: OrchestrationV2AppThread): OrchestrationV2DomainEvent => ({
  type: "thread.settled",
  id: EventId.make(`event:settled:${thread.id}`),
  threadId: thread.id,
  occurredAt: DateTime.makeUnsafe(NOW),
  payload: thread,
});

describe("deferred settlement cleanup", () => {
  it.effect(
    "background Git disabled retains manual settlement cleanup without automatic reads",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const thread = appThread("manual-settled-thread", "settled", "/worktrees/thread");
          const fixture = yield* makeHarness({
            snapshot: makeSnapshot([makeThread("candidate", { branch: "feature" })]),
            currentThreads: [thread],
            existingWorktreePaths: ["/worktrees/thread"],
          });
          yield* Effect.gen(function* () {
            const service = yield* ThreadSettlementService.make;
            yield* service.start();
            yield* Deferred.succeed(fixture.activation, undefined);
            yield* TestClock.adjust("5 minutes");
            yield* fixture.publishEvent(settledEvent(thread));
            assert.deepStrictEqual(yield* Queue.take(fixture.closedIdle), { threadId: thread.id });
            const script = yield* Queue.take(fixture.scriptRuns);
            assert.strictEqual(script.threadId, thread.id);
            assert.strictEqual(script.trigger, "settle");
            assert.deepStrictEqual(yield* Ref.get(fixture.branchCalls), []);
            assert.strictEqual(yield* Ref.get(fixture.snapshotReadCount), 0);
          }).pipe(
            Effect.provide(fixture.layer),
            Effect.provideService(BackgroundGitEnabled, false),
          );
        }),
      ),
  );

  it.effect.each([true, false])(
    "defers terminal and script cleanup while the settled thread is working (background Git %s)",
    (backgroundGitEnabled) =>
      Effect.scoped(
        Effect.gen(function* () {
          const thread = appThread("working-settled", "settled", "/worktrees/working");
          let busy = true;
          const read = yield* Deferred.make<void>();
          const fixture = yield* makeHarness({
            snapshot: makeSnapshot([]),
            currentThreads: [thread],
            existingWorktreePaths: ["/worktrees/working"],
            cleanupBusy: () => busy,
            onCleanupRead: Deferred.succeed(read, undefined),
          });
          yield* Effect.gen(function* () {
            const service = yield* ThreadSettlementService.make;
            if (backgroundGitEnabled) {
              yield* startHarness(service, fixture.activation, fixture.snapshotReads);
            } else {
              yield* service.start();
              yield* Deferred.succeed(fixture.activation, undefined);
            }
            yield* fixture.publishEvent(settledEvent(thread));
            yield* Deferred.await(read);
            assert.strictEqual(yield* Queue.size(fixture.closedIdle), 0);
            assert.strictEqual(yield* Queue.size(fixture.scriptRuns), 0);
            busy = false;
            yield* fixture.publishEvent({
              ...settledEvent(thread),
              type: "provider-session.detached",
            } as OrchestrationV2DomainEvent);
            assert.strictEqual((yield* Queue.take(fixture.scriptRuns)).threadId, thread.id);
            if (!backgroundGitEnabled) {
              assert.strictEqual(yield* Ref.get(fixture.snapshotReadCount), 0);
              assert.deepStrictEqual(yield* Ref.get(fixture.branchCalls), []);
            }
          }).pipe(
            Effect.provide(fixture.layer),
            Effect.provideService(BackgroundGitEnabled, backgroundGitEnabled),
          );
        }),
      ),
  );

  it.effect.each([true, false])(
    "keeps cleanup deferred when a queued run starts during worktree I/O (background Git %s)",
    (backgroundGitEnabled) =>
      Effect.scoped(
        Effect.gen(function* () {
          const thread = appThread("queued-cleanup", "settled", "/worktrees/queued");
          let busy = false;
          let promote = true;
          const marker = yield* Deferred.make<void>();
          const fixture = yield* makeHarness({
            snapshot: makeSnapshot([]),
            currentThreads: [thread],
            existingWorktreePaths: ["/worktrees/queued"],
            cleanupBusy: () => busy,
            onCleanupRead: Effect.suspend(() =>
              busy ? Deferred.succeed(marker, undefined) : Effect.void,
            ),
            onExists: () =>
              Effect.sync(() => {
                if (promote) {
                  busy = true;
                  promote = false;
                }
              }),
          });
          yield* Effect.gen(function* () {
            const service = yield* ThreadSettlementService.make;
            if (backgroundGitEnabled) {
              yield* startHarness(service, fixture.activation, fixture.snapshotReads);
            } else {
              yield* service.start();
              yield* Deferred.succeed(fixture.activation, undefined);
            }
            yield* fixture.publishEvent(settledEvent(thread));
            yield* Deferred.await(marker);
            assert.strictEqual(yield* Queue.size(fixture.scriptRuns), 0);
            busy = false;
            yield* fixture.publishEvent({
              ...settledEvent(thread),
              type: "provider-session.detached",
            } as OrchestrationV2DomainEvent);
            assert.strictEqual((yield* Queue.take(fixture.scriptRuns)).threadId, thread.id);
            if (!backgroundGitEnabled) {
              assert.strictEqual(yield* Ref.get(fixture.snapshotReadCount), 0);
              assert.deepStrictEqual(yield* Ref.get(fixture.branchCalls), []);
            }
          }).pipe(
            Effect.provide(fixture.layer),
            Effect.provideService(BackgroundGitEnabled, backgroundGitEnabled),
          );
        }),
      ),
  );

  it.effect("resumes deferred cleanup when the last independent job wait is cleared", () =>
    Effect.gen(function* () {
      const thread = appThread("job-cleanup", "settled", "/worktrees/job");
      const marker = appThread("job-cleanup-marker", "settled", "/worktrees/marker");
      let waiting = true;
      const read = yield* Deferred.make<void>();
      const fixture = yield* makeHarness({
        snapshot: makeSnapshot([]),
        currentThreads: [thread, marker],
        existingWorktreePaths: ["/worktrees/job", "/worktrees/marker"],
        cleanupBackgroundTasks: () =>
          waiting ? [{ taskId: "external-job:job", kind: "background_task" }] : [],
        onCleanupRead: Deferred.succeed(read, undefined),
      });
      yield* Effect.gen(function* () {
        const service = yield* ThreadSettlementService.make;
        yield* startHarness(service, fixture.activation, fixture.snapshotReads);
        yield* fixture.publishEvent(settledEvent(thread));
        yield* Deferred.await(read);
        waiting = false;
        yield* fixture.publishEvent({
          ...settledEvent(thread),
          type: "thread.metadata-updated",
          payload: { ...thread, externalJobWaits: [] },
        });
        yield* fixture.publishEvent(settledEvent(marker));
        assert.strictEqual((yield* Queue.take(fixture.scriptRuns)).threadId, thread.id);
      }).pipe(Effect.provide(fixture.layer));
    }),
  );

  it.effect.each([true, false])(
    "resumes deferred cleanup when the last pending question is dismissed (background Git %s)",
    (backgroundGitEnabled) =>
      Effect.scoped(
        Effect.gen(function* () {
          const thread = appThread("question-cleanup", "settled", "/worktrees/question");
          let pending = true;
          const read = yield* Deferred.make<void>();
          const fixture = yield* makeHarness({
            snapshot: makeSnapshot([]),
            currentThreads: [thread],
            existingWorktreePaths: ["/worktrees/question"],
            cleanupQuestion: () => pending,
            onCleanupRead: Deferred.succeed(read, undefined),
          });
          yield* Effect.gen(function* () {
            const service = yield* ThreadSettlementService.make;
            if (backgroundGitEnabled) {
              yield* startHarness(service, fixture.activation, fixture.snapshotReads);
            } else {
              yield* service.start();
              yield* Deferred.succeed(fixture.activation, undefined);
            }
            yield* fixture.publishEvent(settledEvent(thread));
            yield* Deferred.await(read);
            assert.strictEqual(yield* Queue.size(fixture.closedIdle), 0);
            pending = false;
            yield* fixture.publishEvent({
              ...settledEvent(thread),
              type: "runtime-request.updated",
              payload: {
                id: RuntimeRequestId.make("cleanup-question"),
                nodeId: NodeId.make("cleanup-question-node"),
                providerTurnId: null,
                nativeRequestRef: null,
                kind: "user_input",
                status: "resolved",
                decision: "cancel",
                responseCapability: { type: "message" },
                createdAt: at(0),
                resolvedAt: at(0),
              },
            });
            assert.strictEqual((yield* Queue.take(fixture.scriptRuns)).threadId, thread.id);
            if (!backgroundGitEnabled) {
              assert.strictEqual(yield* Ref.get(fixture.snapshotReadCount), 0);
              assert.deepStrictEqual(yield* Ref.get(fixture.branchCalls), []);
            }
          }).pipe(
            Effect.provide(fixture.layer),
            Effect.provideService(BackgroundGitEnabled, backgroundGitEnabled),
          );
        }),
      ),
  );
});
