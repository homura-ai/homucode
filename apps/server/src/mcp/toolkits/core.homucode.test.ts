import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  NodeId,
  ProviderInstanceId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";
import * as ThreadManagement from "../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadSearch from "../../orchestration-v2/ThreadSearch.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../../scheduledTasks/ScheduledTaskService.ts";
import * as ThreadFolderService from "../../threadFolders/ThreadFolderService.ts";
import * as McpHttpServer from "../McpHttpServer.ts";
import * as McpInvocationContext from "../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../McpToolAccess.testkit.ts";
import * as PeerForwarding from "../../peer/PeerForwarding.ts";
import * as PeerLinkRequests from "../../peer/PeerLinkRequests.ts";
import * as PeerLinks from "../../peer/PeerLinks.ts";

const layerThreadToolkit = McpHttpServer.layerThreadToolkit.pipe(
  Layer.provide(Layer.mock(ThreadSearch.ThreadSearch)({})),
  Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
  Layer.provide(Layer.mock(ThreadFolderService.ThreadFolderService)({})),
  Layer.provide(Layer.mock(PeerForwarding.PeerForwarding)({})),
  Layer.provide(Layer.mock(PeerLinkRequests.PeerLinkRequests)({})),
  Layer.provide(Layer.mock(PeerLinks.PeerLinks)({})),
  // Tool analytics read the registry whenever one is present.
  Layer.provide(
    Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
  ),
);

const threadId = ThreadId.make("mcp-core-thread");

const scope: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("mcp-core-environment"),
  requestNamespace: "mcp-core-session",
  thread: {
    threadId,
    providerSessionId: "mcp-core-session",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  issuedAt: 0,
  capabilities: new Set(["orchestration"]),
};

const client = McpSchema.McpServerClient.of({
  clientId: 1,
  protocolVersion: "2025-06-18",
  clientCapabilities: {},
  clientInfo: { name: "mcp-core", version: "1" },
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "mcp-core", version: "1" },
  },
  getClient: Effect.die("unused"),
});

it.effect("a pending question read keeps option previews, and dismiss closes it", () => {
  const dispatched: Array<unknown> = [];
  const shell = McpToolAccessTestkit.liveThreadShell(threadId);
  const requestId = RuntimeRequestId.make("previewed-question");
  const projection = McpToolAccessTestkit.idleThreadProjection(shell);
  const questions = [
    {
      id: "post",
      header: "Review",
      question: "Post it?",
      options: [{ label: "Post", description: "Publish the draft", preview: "Full proposed text" }],
    },
  ];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const result = yield* server
      .callTool({ name: "t3_pending_request", arguments: { action: "read", requestId } })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(result.structuredContent).toEqual({ requestId, questions });
    const dismissed = yield* server
      .callTool({ name: "t3_pending_request", arguments: { action: "dismiss", requestId } })
      .pipe(
        Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
        Effect.provideService(McpSchema.McpServerClient, client),
      );
    expect(dismissed.isError).toBe(false);
    expect(dispatched).toMatchObject([{ type: "thread.user-input.dismiss", requestId }]);
  }).pipe(
    Effect.provide(
      layerThreadToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(NodeCrypto.layer),
        Layer.provide(
          Layer.mock(ThreadManagement.ThreadManagementService)({
            getThreadShell: () => Effect.succeed(shell),
            getProjectThreadRecords: () =>
              Effect.succeed({
                ...projection,
                runtimeRequests: [
                  {
                    id: requestId,
                    nodeId: NodeId.make("root"),
                    providerTurnId: null,
                    nativeRequestRef: null,
                    kind: "user_input",
                    status: "pending",
                    responseCapability: { type: "message" },
                    createdAt: shell.createdAt,
                    resolvedAt: null,
                  },
                ],
                turnItems: [
                  {
                    id: TurnItemId.make("previewed-question-item"),
                    threadId,
                    runId: null,
                    nodeId: null,
                    providerThreadId: null,
                    providerTurnId: null,
                    nativeItemRef: null,
                    parentItemId: null,
                    ordinal: 0,
                    status: "running",
                    title: null,
                    startedAt: shell.createdAt,
                    completedAt: null,
                    updatedAt: shell.updatedAt,
                    type: "user_input_request",
                    requestId,
                    questions,
                  },
                ],
              }),
            dispatch: (command) => {
              dispatched.push(command);
              return Effect.succeed({ sequence: 1, storedEvents: [] } as never);
            },
          }),
        ),
      ),
    ),
  );
});

const clientScope = (
  access: McpInvocationContext.McpClientCaller["access"],
): McpInvocationContext.McpInvocationScope => ({
  environmentId: EnvironmentId.make("mcp-core-environment"),
  requestNamespace: "client:session-1",
  thread: undefined,
  client: { sessionId: "session-1", label: "Claude Code", access },
  issuedAt: 0,
  capabilities: new Set(["orchestration", "worktree", "pull-requests", "issues"]),
});

it.effect(
  "dispatches the thread menu actions agents reach through organize, queue, and questions",
  () => {
    const dispatched: Array<unknown> = [];
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const call = (name: string, args: Record<string, unknown>) =>
        server
          .callTool({ name, arguments: { threadId: "menu-thread", ...args } })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
            Effect.provideService(McpSchema.McpServerClient, client),
          );
      for (const action of [
        "move_project",
        "mark_read",
        "auto_settle_off",
        "close_guest_share",
        "stop_session",
      ]) {
        const result = yield* call("t3_thread_organize", {
          action,
          ...(action === "move_project" ? { projectId: "project-infra" } : {}),
        });
        expect(result.isError, action).toBe(false);
      }
      expect((yield* call("t3_queue", { action: "resume" })).isError).toBe(false);
      expect(
        (yield* call("t3_queue", { action: "start", queuedRunId: "queued-run" })).isError,
      ).toBe(false);
      expect(dispatched).toMatchObject([
        { type: "thread.project.move", threadId: "menu-thread", projectId: "project-infra" },
        { type: "thread.visit", threadId: "menu-thread", visitedAt: expect.any(String) },
        { type: "thread.auto-settle.set", enabled: false },
        { type: "thread.guest-share.close" },
        { type: "provider-session.detach", providerSessionId: "session-a" },
        { type: "provider-session.detach", providerSessionId: "session-b" },
        { type: "queue.resume" },
        { type: "queued-run.start", runId: "queued-run" },
      ]);
    }).pipe(
      Effect.provide(
        layerThreadToolkit.pipe(
          Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(
            Layer.mock(ThreadManagement.ThreadManagementService)({
              getThreadShell: (id) => Effect.succeed(McpToolAccessTestkit.liveThreadShell(id)),
              getProjectThreadRecords: ({ threadId: id }) =>
                Effect.succeed({
                  ...McpToolAccessTestkit.idleThreadProjection(
                    McpToolAccessTestkit.liveThreadShell(id),
                  ),
                  providerSessions: [{ id: "session-a" }, { id: "session-b" }],
                } as never),
              dispatch: (command) => {
                dispatched.push(command);
                return Effect.succeed({ sequence: dispatched.length, storedEvents: [] } as never);
              },
            }),
          ),
        ),
      ),
    );
  },
);

it.effect("returns the app thread id for root and delegated MCP callers", () =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const identify = (invocation: McpInvocationContext.McpInvocationScope) =>
      server
        .callTool({ name: "t3_thread_id", arguments: {} })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
          Effect.provideService(McpSchema.McpServerClient, client),
        );
    const childId = ThreadId.make("mcp-core-child");
    expect((yield* identify(scope)).structuredContent).toEqual({ threadId });
    expect(
      (yield* identify({
        ...scope,
        thread: { ...scope.thread!, threadId: childId, subagent: true },
      })).structuredContent,
    ).toEqual({ threadId: childId });
    expect(yield* identify(clientScope("auto")).pipe(Effect.flip)).toBeInstanceOf(
      McpSchema.InvalidParams,
    );
  }).pipe(
    Effect.provide(
      layerThreadToolkit.pipe(
        Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
        Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
        Layer.provide(NodeCrypto.layer),
      ),
    ),
  ),
);
