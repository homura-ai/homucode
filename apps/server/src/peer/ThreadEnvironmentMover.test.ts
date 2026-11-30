import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  OrchestratorMcpFailure,
  type OrchestrationV2Run,
  ProjectId,
  ProviderInstanceId,
  type ThreadBundle,
  ThreadId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadBundleService from "../project/ThreadBundleService.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";
import * as ThreadEnvironmentMover from "./ThreadEnvironmentMover.ts";

const threadId = ThreadId.make("thread:source");
const sourceProject = ProjectId.make("project:source");
const box = EnvironmentId.make("environment-box");
const boxProject = ProjectId.make("project:box");
const movedThreadId = ThreadId.make("thread:on-box");

const bundle: ThreadBundle = {
  version: 1,
  title: "Fix the migration",
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6.2-sol" },
  createdAt: "2026-11-30T00:00:00.000Z",
  messages: [],
  items: [],
  attachments: [],
  nativeSession: null,
};

const input: ThreadEnvironmentMover.ThreadMoveInput = {
  threadId,
  toEnvironmentId: box,
  projectId: boxProject,
  action: "move",
  limits: { runtimeMode: "full-access", interactionMode: "default" },
};

type RunStatus = OrchestrationV2Run["status"];

/**
 * The source thread, whose runs have `initial` statuses until its turn ends,
 * and a destination that imports or refuses. Every step lands in `steps`.
 */
const setup = Effect.fn(function* (options: {
  readonly initial: ReadonlyArray<RunStatus>;
  /** The destination refuses this tool. */
  readonly failTool?: string;
  /** Someone runs a turn on the source while it is exported. */
  readonly turnDuringExport?: boolean;
  readonly sourceRuntimeMode?: "auto" | "full-access";
  /** The first export hangs until the move is interrupted. */
  readonly firstExportHangs?: boolean;
}) {
  const steps = yield* Ref.make<ReadonlyArray<string>>([]);
  const step = (name: string) => Ref.update(steps, (all) => [...all, name]);
  const runs = yield* Ref.make(options.initial);
  const turnEnded = yield* Deferred.make<void>();
  const archived = yield* Deferred.make<void>();
  const notified = yield* Deferred.make<string>();
  const exportStarted = yield* Deferred.make<void>();
  const exports = yield* Ref.make(0);
  const run = (status: RunStatus, index: number) =>
    ({ id: `run:source:${index}`, status }) as OrchestrationV2Run;

  const threads = Layer.mock(ThreadManagement.ThreadManagementService)({
    getThreadShell: () =>
      Effect.succeed({
        id: threadId,
        projectId: sourceProject,
        title: "Fix the migration",
        runtimeMode: options.sourceRuntimeMode ?? "auto",
        interactionMode: "default",
        deletedAt: null,
      } as never),
    getProjectThreadRecords: (() =>
      Ref.get(runs).pipe(
        Effect.map((statuses) => ({ runs: statuses.map(run), contextTransfers: [] })),
      )) as never,
    waitForThread: () =>
      Deferred.await(turnEnded).pipe(
        Effect.andThen(Ref.set(runs, ["completed"])),
        Effect.as({ threadId, run: run("completed", 0), timedOut: false }),
      ),
    dispatch: (command) =>
      step(`dispatch ${command.type}`).pipe(
        Effect.andThen(Deferred.succeed(archived, undefined)),
        Effect.as({ sequence: 1 } as never),
      ),
    sendToThread: (send) => Deferred.succeed(notified, send.text).pipe(Effect.as({} as never)),
  });
  const links = Layer.mock(PeerLinks.PeerLinks)({
    enabled: Effect.succeed(true),
    get: () => Effect.succeedSome({ environmentId: box } as never),
  });
  const peers = Layer.mock(PeerMcpClient.PeerMcpClient)({
    call: ((call: { readonly tool: string }) =>
      step(`call ${call.tool}`).pipe(
        Effect.andThen(
          call.tool === options.failTool
            ? Effect.fail(
                new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "No such project there.",
                }),
              )
            : Effect.succeed(
                call.tool === ThreadEnvironmentMover.BUNDLE_IMPORT_TOOL
                  ? { threadId: movedThreadId, resumesNativeSession: true }
                  : {},
              ),
        ),
      )) as never,
  });
  const bundles = Layer.mock(ThreadBundleService.ThreadBundleService)({
    exportThread: () =>
      Ref.getAndUpdate(exports, (count) => count + 1).pipe(
        Effect.tap(() => Deferred.succeed(exportStarted, undefined)),
        Effect.flatMap((count) =>
          options.firstExportHangs === true && count === 0 ? Effect.never : Effect.void,
        ),
        Effect.andThen(step("export")),
        Effect.andThen(
          options.turnDuringExport === true
            ? Ref.update(runs, (all) => [...all, "completed" as const])
            : Effect.void,
        ),
        Effect.as(bundle),
      ),
  });
  const layer = ThreadEnvironmentMover.layer.pipe(
    Layer.provide(Layer.mergeAll(threads, links, peers, bundles, NodeCrypto.layer)),
  );
  return { steps, layer, turnEnded, archived, notified, exportStarted };
});

it.effect("archives the source only after the destination imported it", () =>
  Effect.gen(function* () {
    const { steps, layer } = yield* setup({ initial: ["completed"] });
    const result = yield* ThreadEnvironmentMover.ThreadEnvironmentMover.pipe(
      Effect.flatMap((mover) => mover.moveThread(input)),
      Effect.provide(layer),
    );
    expect(result).toEqual({
      status: "moved",
      threadId: movedThreadId,
      resumesNativeSession: true,
      sourceArchived: true,
    });
    expect(yield* Ref.get(steps)).toEqual([
      "export",
      `call ${ThreadEnvironmentMover.BUNDLE_IMPORT_TOOL}`,
      "dispatch thread.archive",
    ]);
  }),
);

it.effect("keeps the source when the destination refuses the import", () =>
  Effect.gen(function* () {
    const { steps, layer } = yield* setup({
      initial: ["completed"],
      failTool: ThreadEnvironmentMover.BUNDLE_IMPORT_TOOL,
    });
    const error = yield* ThreadEnvironmentMover.ThreadEnvironmentMover.pipe(
      Effect.flatMap((mover) => mover.moveThread(input)),
      Effect.provide(layer),
      Effect.flip,
    );
    expect(error.message).toBe("No such project there.");
    expect(yield* Ref.get(steps)).not.toContain("dispatch thread.archive");
  }),
);

it.effect("moves a working thread once its turn ends", () =>
  Effect.gen(function* () {
    const { steps, layer, turnEnded, archived } = yield* setup({ initial: ["running"] });
    yield* Effect.gen(function* () {
      const mover = yield* ThreadEnvironmentMover.ThreadEnvironmentMover;
      expect(yield* mover.moveThread(input)).toEqual({ status: "after_turn" });
      const second = yield* Effect.flip(mover.moveThread(input));
      expect(second.code).toBe("invalid_request");
      expect(yield* Ref.get(steps)).toEqual([]);
      yield* Deferred.succeed(turnEnded, undefined);
      yield* Deferred.await(archived);
    }).pipe(Effect.provide(layer));
    expect(yield* Ref.get(steps)).toEqual([
      "export",
      `call ${ThreadEnvironmentMover.BUNDLE_IMPORT_TOOL}`,
      "dispatch thread.archive",
    ]);
  }),
);

it.effect("tells a thread whose move after its turn failed", () =>
  Effect.gen(function* () {
    const { steps, layer, turnEnded, notified } = yield* setup({
      initial: ["running"],
      failTool: ThreadEnvironmentMover.BUNDLE_IMPORT_TOOL,
    });
    const text = yield* Effect.gen(function* () {
      const mover = yield* ThreadEnvironmentMover.ThreadEnvironmentMover;
      yield* mover.moveThread(input);
      yield* Deferred.succeed(turnEnded, undefined);
      return yield* Deferred.await(notified);
    }).pipe(Effect.provide(layer));
    expect(text).toContain("No such project there.");
    expect(yield* Ref.get(steps)).not.toContain("dispatch thread.archive");
  }),
);

it.effect("keeps the source when the copy or its continuation is not complete", () =>
  Effect.gen(function* () {
    for (const options of [{ failTool: "t3_thread_send" }, { turnDuringExport: true }] as const) {
      const { steps, layer } = yield* setup({ initial: ["completed"], ...options });
      const result = yield* ThreadEnvironmentMover.ThreadEnvironmentMover.pipe(
        Effect.flatMap((mover) =>
          mover.moveThread({ ...input, continuationPrompt: "Keep going on the migration." }),
        ),
        Effect.provide(layer),
      );
      expect(result).toMatchObject({
        status: "moved",
        threadId: movedThreadId,
        sourceArchived: false,
      });
      expect(yield* Ref.get(steps)).not.toContain("dispatch thread.archive");
    }
  }),
);

it.effect("refuses a thread whose modes are above the caller's", () =>
  Effect.gen(function* () {
    const { steps, layer } = yield* setup({
      initial: ["completed"],
      sourceRuntimeMode: "full-access",
    });
    const error = yield* ThreadEnvironmentMover.ThreadEnvironmentMover.pipe(
      Effect.flatMap((mover) =>
        mover.moveThread({ ...input, limits: { runtimeMode: "auto", interactionMode: "default" } }),
      ),
      Effect.provide(layer),
      Effect.flip,
    );
    expect(error.code).toBe("runtime_mode_escalation_denied");
    expect(yield* Ref.get(steps)).toEqual([]);
  }),
);

it.effect("an interrupted move lets the thread be moved again", () =>
  Effect.gen(function* () {
    const { layer, exportStarted } = yield* setup({
      initial: ["completed"],
      firstExportHangs: true,
    });
    const result = yield* Effect.gen(function* () {
      const mover = yield* ThreadEnvironmentMover.ThreadEnvironmentMover;
      const first = yield* Effect.forkChild(mover.moveThread(input));
      yield* Deferred.await(exportStarted);
      yield* Fiber.interrupt(first);
      return yield* mover.moveThread(input);
    }).pipe(Effect.provide(layer));
    expect(result).toMatchObject({ status: "moved", sourceArchived: true });
  }),
);
