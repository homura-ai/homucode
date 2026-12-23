import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  type OrchestrationV2ThreadShell,
  type ScheduledTask,
  type ScheduledTaskUpsertInput,
  ScheduledTaskId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import { type McpInvocationScope } from "./McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";

const layerOrchestratorService = OrchestratorMcpService.layer.pipe(
  Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
  Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
);

describe("OrchestratorMcpService provider resolution", () => {
  describe("the base branch of an unbound scheduled task", () => {
    const projectId = ProjectId.make("project:scheduled-base");
    const workspaceRoot = "/repo/scheduled-base";
    const existing: ScheduledTask = {
      id: ScheduledTaskId.make("scheduled-task:base"),
      title: "Nightly",
      prompt: "Check the build",
      enabled: true,
      schedule: { type: "interval", everyMs: 3_600_000 },
      projectId,
      threadId: null,
      workspaceStrategy: { type: "root" },
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
      runtimeMode: "approval-required",
      interactionMode: "default",
      createdBy: "agent",
      creationSource: "mcp",
      createdAt: "2026-10-05T00:00:00.000Z",
      updatedAt: "2026-10-05T00:00:00.000Z",
      nextRunAt: null,
      lastRunAt: null,
      lastRunStatus: "never",
      lastRunError: null,
      runCount: 0,
      sendMode: "queue",
    };
    const client: McpInvocationScope = {
      environmentId: EnvironmentId.make("environment:scheduled-base"),
      requestNamespace: "client:scheduled-base",
      thread: undefined,
      client: {
        sessionId: "scheduled-base",
        label: "Claude Code",
        access: "approval-required",
      },
      capabilities: new Set(["orchestration"]),
      issuedAt: 1,
    };
    const service = (
      git: Partial<GitVcsDriver.GitVcsDriver["Service"]>,
      saved: Ref.Ref<ReadonlyArray<ScheduledTask["workspaceStrategy"]>>,
      task: ScheduledTask = existing,
      modes?: Ref.Ref<ReadonlyArray<ScheduledTaskUpsertInput["threadMode"]>>,
      selections?: Ref.Ref<ReadonlyArray<ScheduledTask["modelSelection"]>>,
      inputs?: Ref.Ref<ReadonlyArray<ScheduledTaskUpsertInput>>,
      defaults: {
        readonly project: ScheduledTask["modelSelection"] | null;
        readonly environment?: ScheduledTask["modelSelection"];
      } = { project: existing.modelSelection },
    ) =>
      OrchestratorMcpService.layer.pipe(
        Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
        Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)(git)),
        Layer.provide(
          Layer.mergeAll(
            NodeServices.layer,
            NodeCrypto.layer,
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getThreadShell: () => Effect.succeed(null),
            }),
            ServerSettings.layerTest(
              defaults.environment === undefined
                ? {}
                : { defaultModelSelection: defaults.environment },
            ),
            Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
            Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
              list: () => Effect.succeed([]),
            }),
            Layer.mock(ProjectService.ProjectService)({
              getById: () =>
                Effect.succeedSome({
                  id: projectId,
                  workspaceRoot,
                  defaultModelSelection: defaults.project,
                } as never),
            }),
            Layer.mock(SecretRequests.SecretRequests)({}),
            Layer.mock(RemoteDelegation.RemoteDelegation)({}),
            Layer.mock(ScheduledTaskService.ScheduledTaskService)({
              list: () => Effect.succeed({ tasks: [task] }),
              upsert: (input) =>
                Ref.update(saved, (strategies) => [...strategies, input.workspaceStrategy]).pipe(
                  Effect.andThen(
                    inputs === undefined
                      ? Effect.void
                      : Ref.update(inputs, (all) => [...all, input]),
                  ),
                  Effect.andThen(
                    selections === undefined
                      ? Effect.void
                      : Ref.update(selections, (all) => [...all, input.modelSelection]),
                  ),
                  Effect.as({ task: { ...task, modelSelection: input.modelSelection } }),
                ),
            }),
          ),
        ),
      );
    const masterRepository: Partial<GitVcsDriver.GitVcsDriver["Service"]> = {
      resolvePrimaryRemoteName: () => Effect.succeed("origin"),
      resolveDefaultBranchName: (cwd, remoteName) =>
        Effect.succeed(cwd === workspaceRoot && remoteName === "origin" ? "master" : null),
      resolveCommit: () => Effect.succeed({ commitSha: "abc123" }),
    };
    const schedule = { type: "interval", everyMs: 3_600_000 } as const;

    it.effect.each([
      { name: "continues one thread when unbound by default", input: {}, mode: "continue" },
      {
        name: "starts a new thread each run when unbound explicitly",
        input: { bindToCurrentThread: false },
        mode: "new_thread",
      },
    ] as const)("a task created outside a thread $name", ({ input, mode }) =>
      Effect.gen(function* () {
        const inputs = yield* Ref.make<ReadonlyArray<ScheduledTaskUpsertInput>>([]);
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.provide(
            service(
              masterRepository,
              yield* Ref.make<ReadonlyArray<ScheduledTask["workspaceStrategy"]>>([]),
              existing,
              undefined,
              undefined,
              inputs,
            ),
          ),
        );
        yield* mcp.scheduleTask(client, {
          projectId,
          prompt: "Check the build",
          schedule,
          ...input,
        });
        assert.deepEqual(
          (yield* Ref.get(inputs)).map((saved) => [saved.threadId, saved.threadMode]),
          [[null, mode]],
        );
      }),
    );
  });
});

describe("OrchestratorMcpService thread lookup", () => {
  const client: McpInvocationScope = {
    environmentId: EnvironmentId.make("environment:thread-lookup"),
    requestNamespace: "client:thread-lookup",
    thread: undefined,
    client: { sessionId: "thread-lookup", label: "Claude Code", access: "full-access" },
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
    linkedEnvironments: false,
  };
  const service = (
    shells: ReadonlyArray<OrchestrationV2ThreadShell>,
    sent: Ref.Ref<number>,
    overrides: Partial<ThreadManagementService.ThreadManagementService["Service"]> = {},
  ) =>
    layerOrchestratorService.pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: (threadId) =>
              Effect.succeed(shells.find((shell) => shell.id === threadId) ?? null),
            sendToThread: () => Ref.update(sent, (count) => count + 1).pipe(Effect.as({} as never)),
            ...overrides,
          }),
          ServerSettings.layerTest(),
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
            list: () => Effect.succeed([]),
          }),
          Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(RemoteDelegation.RemoteDelegation)({}),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
        ),
      ),
    );

  it.effect("shows a parent the human messages its child got before delivering its send", () =>
    Effect.gen(function* () {
      const parentId = ThreadId.make("thread:human-parent");
      const parentShell = liveThreadShell(parentId);
      const childShell = {
        ...liveThreadShell(ThreadId.make("thread:human-child")),
        lineage: {
          rootThreadId: parentId,
          parentThreadId: parentId,
          relationshipToParent: "subagent" as const,
        },
      };
      const scope: McpInvocationScope = {
        environmentId: client.environmentId,
        requestNamespace: "provider-session:human-parent",
        thread: {
          threadId: parentId,
          providerSessionId: "provider-session:human-parent",
          providerInstanceId: ProviderInstanceId.make("codex"),
        },
        client: undefined,
        capabilities: new Set(["orchestration"]),
        issuedAt: 1,
      };
      let clock = 0;
      const userMessage = (id: string, text: string, fromParent: boolean) => ({
        id: MessageId.make(id),
        threadId: childShell.id,
        runId: null,
        nodeId: null,
        role: "user" as const,
        text,
        attachments: [],
        streaming: false,
        createdBy: fromParent ? ("agent" as const) : ("user" as const),
        creationSource: fromParent ? ("mcp" as const) : ("web" as const),
        ...(fromParent ? { senderThreadId: parentId } : {}),
        context: {
          version: 1 as const,
          records: [],
          ...(fromParent
            ? {}
            : { sentFrom: { surface: "desktop" as const, os: "Linux" as const, deviceName: "o" } }),
        },
        createdAt: DateTime.makeUnsafe((clock += 1000)),
        updatedAt: DateTime.makeUnsafe(clock),
      });
      const childMessages = [
        userMessage("message:task", "do the work", true),
        userMessage("message:stop", "stop and change nothing", false),
      ];
      const sent = yield* Ref.make(0);
      yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        const send = (confirmHumanMessages?: MessageId) =>
          mcp.sendToThread(scope, {
            threadId: childShell.id,
            message: "continue",
            ...(confirmHumanMessages === undefined ? {} : { confirmHumanMessages }),
          });
        const blocked = yield* send().pipe(Effect.flip);
        assert.equal(blocked.code, "human_messages_unconfirmed");
        assert.include(
          blocked.message,
          "Human message 1 of 1, sent from o (T3 desktop, Linux):\n> stop and change nothing",
        );
        assert.include(blocked.message, 'confirmHumanMessages: "message:stop"');
        assert.equal(yield* Ref.get(sent), 0);
        // A stale confirmation names an older message, so a newer one blocks again.
        childMessages.push(userMessage("message:why", "and say why", false));
        const stale = yield* send(MessageId.make("message:stop")).pipe(Effect.flip);
        assert.equal(stale.code, "human_messages_unconfirmed");
        assert.include(stale.message, "> and say why");
        assert.equal(yield* Ref.get(sent), 0);
        yield* send(MessageId.make("message:why"));
        assert.equal(yield* Ref.get(sent), 1);
      }).pipe(
        Effect.provide(
          service([parentShell, childShell], sent, {
            getProjectThreadRecords: ({ threadId }) =>
              Effect.succeed(
                idleThreadProjection(threadId === parentId ? parentShell : childShell),
              ),
            getThreadRecords: (threadId) =>
              Effect.succeed({
                ...idleThreadProjection(threadId === parentId ? parentShell : childShell),
                messages: threadId === parentId ? [] : [...childMessages],
              } as never),
            sendToThread: () =>
              Ref.update(sent, (count) => count + 1).pipe(
                Effect.as({
                  run: { id: RunId.make("run:sent"), status: "running" },
                  delivery: "started",
                } as never),
              ),
          }),
        ),
      );
    }),
  );
});
