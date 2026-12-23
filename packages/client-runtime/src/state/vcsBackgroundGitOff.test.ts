import * as VcsStatuses from "./vcsStatuses.ts";
import { vi } from "vite-plus/test";
import {
  EnvironmentId,
  GitManagerError,
  AuthSourceControlWriteScope,
  WS_METHODS,
  type VcsListRefsResult,
  type VcsStatusResult,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
  type SupervisorConnectionState,
} from "../connection/model.ts";
import * as EnvironmentRegistry from "../connection/registry.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import * as Persistence from "../platform/persistence.ts";
import { EnvironmentRpcUnavailableError } from "../rpc/client.ts";
import type { WsRpcProtocolClient } from "../rpc/protocol.ts";
import type { RpcSession } from "../rpc/session.ts";
import { createGitEnvironmentAtoms } from "./git.ts";
import { createVcsEnvironmentAtoms } from "./vcs.ts";
import { vcsRefsCacheStateAtom } from "./vcsRefInvalidation.ts";

const TARGET = new PrimaryConnectionTarget({
  environmentId: EnvironmentId.make("environment-1"),
  label: "Test environment",
  httpBaseUrl: "https://environment.example.test",
  wsBaseUrl: "wss://environment.example.test",
});

const CONNECTED_CONNECTION_STATE: SupervisorConnectionState = {
  ...AVAILABLE_CONNECTION_STATE,
  desired: true,
  network: "online",
  phase: "connected",
  attempt: 1,
  generation: 1,
};

function session(client: WsRpcProtocolClient): RpcSession {
  return {
    client,
    initialConfig: Effect.never,
    subscribeServerConfig: (input = {}) => client.subscribeServerConfig(input),
    ready: Effect.void,
    probe: Effect.void,
    inboundFrames: Effect.succeed(0),
    awaitingReply: Effect.succeed(false),
    closed: Effect.never,
  };
}

function cacheWithRefs(
  refs: Option.Option<VcsListRefsResult>,
  overrides: Partial<Persistence.EnvironmentCacheStore["Service"]> = {},
) {
  return Persistence.EnvironmentCacheStore.of({
    loadShell: () => Effect.succeedNone,
    saveShell: () => Effect.void,
    loadThread: () => Effect.succeedNone,
    saveThread: () => Effect.void,
    saveThreadIfNewer: () => Effect.succeed(true),
    removeThread: () => Effect.void,
    loadServerConfig: () => Effect.succeedNone,
    saveServerConfig: () => Effect.void,
    loadVcsRefs: () => Effect.succeed(refs),
    saveVcsRefs: () => Effect.void,
    removeVcsRefs: () => Effect.void,
    clearVcsRefs: () => Effect.void,
    clear: () => Effect.void,
    ...overrides,
  });
}

describe("cached VCS refs", () => {
  it.effect("keeps showing a refreshed status while Background Git is off", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const expectedError = new EnvironmentRpcUnavailableError({
          environmentId: TARGET.environmentId,
          message: "pull failed after fetching refs",
        });
        let subscriptionCount = 0;
        let currentStatus = status({ hasWorkingTreeChanges: true });
        const client = {
          [WS_METHODS.vcsPull]: () => Effect.fail(expectedError),
          [WS_METHODS.subscribeVcsStatus]: ({ cwd }: { readonly cwd: string }) => {
            subscriptionCount++;
            return Stream.fail(
              new GitManagerError({
                operation: "backgroundGit",
                cwd,
                detail: "Background Git is disabled (T3CODE_BACKGROUND_GIT=0)",
              }),
            );
          },
          [WS_METHODS.vcsRefreshStatus]: ({ background }: { readonly background?: boolean }) =>
            background
              ? Effect.fail(
                  new GitManagerError({
                    operation: "backgroundGit",
                    cwd: "/repo",
                    detail: "disabled",
                  }),
                )
              : Effect.succeed(currentStatus),
          [WS_METHODS.gitPreparePullRequestThread]: () =>
            Effect.succeed({ branch: "feature/pr", worktreePath: null }),
        } as unknown as WsRpcProtocolClient;
        const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
          target: TARGET,
          state: yield* SubscriptionRef.make(CONNECTED_CONNECTION_STATE),
          session: yield* SubscriptionRef.make(Option.some(session(client))),
          prepared: yield* SubscriptionRef.make(Option.none<PreparedConnection>()),
          connect: Effect.void,
          disconnect: Effect.void,
          retryNow: Effect.void,
        } satisfies EnvironmentSupervisor.EnvironmentSupervisor["Service"]);
        const run: EnvironmentRegistry.EnvironmentRegistry["Service"]["run"] = (
          _environmentId,
          effect,
        ) => Effect.provideService(effect, EnvironmentSupervisor.EnvironmentSupervisor, supervisor);
        const environmentRegistry = EnvironmentRegistry.EnvironmentRegistry.of({
          run,
          followStream: (_environmentId, stream) =>
            Stream.provideService(stream, EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
        } as EnvironmentRegistry.EnvironmentRegistry["Service"]);
        const clears = yield* Ref.make(0);
        const runtime = Atom.runtime(
          VcsStatuses.layer.pipe(
            Layer.provideMerge(
              Layer.merge(
                Layer.succeed(EnvironmentRegistry.EnvironmentRegistry, environmentRegistry),
                Layer.succeed(
                  Persistence.EnvironmentCacheStore,
                  cacheWithRefs(Option.none(), {
                    clearVcsRefs: () => Ref.update(clears, (count) => count + 1),
                  }),
                ),
              ),
            ),
          ),
        );
        const atoms = createVcsEnvironmentAtoms(runtime);
        const registry = yield* Effect.acquireRelease(Effect.sync(AtomRegistry.make), (registry) =>
          Effect.sync(() => registry.dispose()),
        );

        const statusTarget = { environmentId: TARGET.environmentId, input: { cwd: "/repo" } };
        const statusAtom = atoms.status(statusTarget);
        registry.mount(statusAtom);
        const initial = yield* AtomRegistry.getResult(registry, statusAtom, {
          suspendOnWaiting: true,
        }).pipe(Effect.exit);
        expect(initial._tag).toBe("Failure");
        const automatic = yield* Effect.exit(
          atoms.refreshStatus.run(registry, {
            environmentId: TARGET.environmentId,
            input: { cwd: "/repo", background: true },
          }),
        );
        expect(Exit.isFailure(automatic)).toBe(true);
        expect(yield* Ref.get(clears)).toBe(0);
        expect(registry.get(vcsRefsCacheStateAtom(TARGET)).revision).toBe(0);

        const result = yield* Effect.exit(
          atoms.pull.run(registry, {
            environmentId: TARGET.environmentId,
            input: { cwd: "/repo" },
          }),
        );

        expect(Exit.isFailure(result)).toBe(true);
        expect(yield* Ref.get(clears)).toBe(1);
        expect(registry.get(vcsRefsCacheStateAtom(TARGET)).revision).toBe(1);

        const refreshResult = yield* Effect.exit(
          atoms.refreshStatus.run(registry, {
            environmentId: TARGET.environmentId,
            input: { cwd: "/repo" },
          }),
        );

        expect(Exit.isSuccess(refreshResult)).toBe(true);
        expect(
          yield* AtomRegistry.getResult(registry, statusAtom, { suspendOnWaiting: true }),
        ).toEqual(status({ hasWorkingTreeChanges: true }));
        const beforeRefresh = subscriptionCount;
        registry.refresh(statusAtom);
        yield* AtomRegistry.getResult(registry, statusAtom, { suspendOnWaiting: true });
        expect(subscriptionCount).toBe(beforeRefresh + 1);
        currentStatus = status({ hasWorkingTreeChanges: false });
        yield* atoms.refreshStatus.run(registry, statusTarget);
        expect(
          yield* AtomRegistry.getResult(registry, statusAtom, { suspendOnWaiting: true }),
        ).toEqual(currentStatus);
        expect(yield* Ref.get(clears)).toBe(3);
        expect(registry.get(vcsRefsCacheStateAtom(TARGET)).revision).toBe(3);

        const prepareResult = yield* Effect.exit(
          createGitEnvironmentAtoms(runtime).preparePullRequestThread.run(registry, {
            environmentId: TARGET.environmentId,
            input: { cwd: "/repo", reference: "42", mode: "local" },
          }),
        );

        expect(Exit.isSuccess(prepareResult)).toBe(true);
        expect(yield* Ref.get(clears)).toBe(4);
        expect(registry.get(vcsRefsCacheStateAtom(TARGET)).revision).toBe(4);
      }),
    ),
  );
});

vi.mock("./session.ts", () => ({
  createEnvironmentSessionAtoms: () => ({ sessionStateAtom: grantedSessions }),
}));

const grantedSessions = Atom.family((_id: EnvironmentId) =>
  Atom.make(
    AsyncResult.success({
      authenticated: true,
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: [],
        sessionMethods: [],
        sessionCookieName: "test",
      },
      scopes: [AuthSourceControlWriteScope],
    }),
  ),
);

function status(overrides: Partial<VcsStatusResult> = {}): VcsStatusResult {
  return {
    isRepo: true,
    hasPrimaryRemote: true,
    isDefaultRef: false,
    refName: "feature/test",
    hasWorkingTreeChanges: false,
    workingTree: {
      files: [],
      insertions: 0,
      deletions: 0,
    },
    hasUpstream: true,
    aheadCount: 0,
    behindCount: 0,
    pr: null,
    ...overrides,
  };
}
