import {
  CommandId,
  type EnvironmentId,
  MessageId,
  OrchestratorMcpFailure,
  OrchestratorMcpThreadSendResult,
  type OrchestrationV2LinkedSender,
  type OrchestrationV2Run,
  type ProjectId,
  ThreadBundle,
  ThreadBundleImportResult,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberSet from "effect/FiberSet";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadBundleService from "../project/ThreadBundleService.ts";
import * as PeerLinks from "./PeerLinks.ts";
import * as PeerMcpClient from "./PeerMcpClient.ts";

/** The tool a destination environment imports a bundle with; only linked peers see it. */
export const BUNDLE_IMPORT_TOOL = "t3_thread_bundle_import";

/** How long a move waits for the thread's work to end before it gives up. */
const AFTER_TURN_WAIT_MS = 24 * 60 * 60 * 1_000;

export interface ThreadMoveInput {
  readonly threadId: ThreadId;
  readonly toEnvironmentId: EnvironmentId;
  /** A project in the destination environment. */
  readonly projectId: ProjectId;
  /** `move` archives the source once the destination has the thread; `copy` leaves it. */
  readonly action: "move" | "copy";
  /** Sent to the new thread once it exists, starting its first turn there. */
  readonly continuationPrompt?: string | undefined;
  /** The calling agent's modes, which cap the new thread there. */
  readonly limits: PeerMcpClient.PeerCallLimits;
  readonly sender?: OrchestrationV2LinkedSender | undefined;
}

export type ThreadMoveResult =
  | {
      readonly status: "moved" | "copied";
      readonly threadId: ThreadId;
      /** False when the destination rebuilds the agent's context from the history instead. */
      readonly resumesNativeSession: boolean;
      /** False when the source started new work while it was copied, so it was left in place. */
      readonly sourceArchived: boolean;
      /** Why `continuationPrompt` did not reach the new thread. */
      readonly continuationError?: string;
    }
  | { readonly status: "after_turn" };

/**
 * Moves or copies a thread into a project on a linked environment: the thread
 * is exported here as a bundle, imported there over the link, and only then is
 * the source archived. A thread with work running, such as the agent moving
 * itself, moves once that work ends.
 */
export class ThreadEnvironmentMover extends Context.Service<
  ThreadEnvironmentMover,
  {
    readonly moveThread: (
      input: ThreadMoveInput,
    ) => Effect.Effect<ThreadMoveResult, OrchestratorMcpFailure>;
  }
>()("t3/peer/ThreadEnvironmentMover") {}

const failure = (code: OrchestratorMcpFailure["code"], message: string) =>
  new OrchestratorMcpFailure({ code, message });

/** Queued runs start on their own once the active one ends, so they count as work too. */
const hasWork = (runs: ReadonlyArray<Pick<OrchestrationV2Run, "status">>) =>
  runs.some((run) => !ThreadManagement.isTerminalRunStatus(run.status));

const encodeBundle = Schema.encodeEffect(ThreadBundle);

const make = Effect.gen(function* () {
  const peers = yield* PeerMcpClient.PeerMcpClient;
  const links = yield* PeerLinks.PeerLinks;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const bundles = yield* ThreadBundleService.ThreadBundleService;
  const random = yield* SecureRandom.SecureRandom;
  const afterTurn = yield* FiberSet.make<void, never>();
  // One pending move per thread: a second request while one waits is refused, not stacked.
  const waiting = yield* Ref.make<ReadonlySet<ThreadId>>(new Set());

  const commandId = (purpose: string) =>
    random.uuidV4().pipe(Effect.map((id) => CommandId.make(`server:thread-move:${purpose}:${id}`)));

  const loadThread = Effect.fn("ThreadEnvironmentMover.loadThread")(function* (threadId: ThreadId) {
    const shell = yield* threads
      .getThreadShell(threadId)
      .pipe(Effect.mapError((error) => failure("orchestration_error", error.message)));
    if (shell === null || shell.deletedAt !== null) {
      return yield* failure("thread_not_found", "The thread was not found.");
    }
    return shell;
  });

  const runsOf = (projectId: ProjectId, threadId: ThreadId) =>
    threads.getProjectThreadRecords({ projectId, threadId }, ["runs"]).pipe(
      Effect.map((records) => records.runs),
      Effect.mapError((error) => failure("orchestration_error", error.message)),
    );

  const transferNow = Effect.fn("ThreadEnvironmentMover.transferNow")(function* (
    input: ThreadMoveInput,
  ) {
    const source = yield* loadThread(input.threadId);
    const bundle = yield* bundles
      .exportThread({ threadId: input.threadId })
      .pipe(Effect.mapError((error) => failure("orchestration_error", error.message)));
    const encoded = yield* encodeBundle(bundle).pipe(
      Effect.mapError(() => failure("orchestration_error", "The thread could not be packed.")),
    );
    const call = <S extends Schema.Decoder<unknown>>(
      tool: string,
      args: Record<string, unknown>,
      success: S,
    ) =>
      peers.call({
        environmentId: input.toEnvironmentId,
        tool,
        arguments: args,
        limits: input.limits,
        ...(input.sender === undefined ? {} : { sender: input.sender }),
        success,
      });
    const imported = yield* call(
      BUNDLE_IMPORT_TOOL,
      { projectId: input.projectId, bundle: encoded },
      ThreadBundleImportResult,
    );
    // Archived only now that the destination has it, and only if nothing new started meanwhile.
    const sourceArchived =
      input.action === "move" && !hasWork(yield* runsOf(source.projectId, source.id));
    if (sourceArchived) {
      yield* threads
        .dispatch({
          type: "thread.archive",
          commandId: yield* commandId("archive"),
          threadId: source.id,
        })
        .pipe(Effect.mapError((error) => failure("orchestration_error", error.message)));
    }
    const continuationError =
      input.continuationPrompt === undefined
        ? undefined
        : yield* call(
            "t3_thread_send",
            { threadId: imported.threadId, message: input.continuationPrompt, mode: "auto" },
            OrchestratorMcpThreadSendResult,
          ).pipe(
            Effect.as(undefined),
            Effect.catch((error) => Effect.succeed(error.message)),
          );
    return {
      status: input.action === "move" ? "moved" : "copied",
      threadId: imported.threadId,
      resumesNativeSession: imported.resumesNativeSession,
      sourceArchived,
      ...(continuationError === undefined ? {} : { continuationError }),
    } as const;
  });

  /** Tells the source thread why a move it asked for before its turn ended did not happen. */
  const reportFailure = Effect.fn("ThreadEnvironmentMover.reportFailure")(
    function* (input: ThreadMoveInput, projectId: ProjectId, error: OrchestratorMcpFailure) {
      const id = yield* random.uuidV4();
      yield* threads.sendToThread({
        projectId,
        commandId: CommandId.make(`server:thread-move:failed:${id}`),
        threadId: input.threadId,
        messageId: MessageId.make(`server:thread-move:failed:${id}`),
        text: `The ${input.action} of this thread to another environment did not happen: ${error.message} The thread is still here.`,
        attachments: [],
        mode: "queue",
        createdBy: "system",
        creationSource: "server",
      });
    },
    (effect) => Effect.ignore(effect),
  );

  const waitForQuiet = Effect.fn("ThreadEnvironmentMover.waitForQuiet")(function* (
    projectId: ProjectId,
    threadId: ThreadId,
  ) {
    while (hasWork(yield* runsOf(projectId, threadId))) {
      const waited = yield* threads
        .waitForThread({ projectId, threadId, timeoutMs: AFTER_TURN_WAIT_MS })
        .pipe(Effect.mapError((error) => failure("orchestration_error", error.message)));
      if (waited.timedOut) {
        return yield* failure("orchestration_error", "Its work was still running a day later.");
      }
      // The latest run ended while an older one, or a queued one, still has work.
      if (hasWork(yield* runsOf(projectId, threadId))) yield* Effect.sleep(Duration.seconds(1));
    }
  });

  const moveThread = Effect.fn("ThreadEnvironmentMover.moveThread")(function* (
    input: ThreadMoveInput,
  ) {
    if (!(yield* links.enabled)) {
      return yield* failure(
        "capability_denied",
        "Linked environments is off on this machine. The user can turn it on in Settings → Labs.",
      );
    }
    const link = yield* links
      .get(input.toEnvironmentId)
      .pipe(Effect.mapError((error) => failure("orchestration_error", error.message)));
    if (Option.isNone(link)) {
      return yield* failure(
        "invalid_request",
        "That environment is not linked. List linked ones with t3_environment_links, or link it with t3_environment_link.",
      );
    }
    const source = yield* loadThread(input.threadId);
    if (!hasWork(yield* runsOf(source.projectId, source.id))) return yield* transferNow(input);
    const claimed = yield* Ref.modify(waiting, (current) =>
      current.has(input.threadId) ? [false, current] : [true, new Set(current).add(input.threadId)],
    );
    if (!claimed) {
      return yield* failure(
        "invalid_request",
        "This thread already moves when its turn ends. Wait for that move to finish.",
      );
    }
    yield* waitForQuiet(source.projectId, source.id).pipe(
      Effect.andThen(transferNow(input)),
      Effect.catch((error) => reportFailure(input, source.projectId, error)),
      Effect.asVoid,
      Effect.ensuring(
        Ref.update(waiting, (current) => {
          const next = new Set(current);
          next.delete(input.threadId);
          return next;
        }),
      ),
      FiberSet.run(afterTurn),
    );
    return { status: "after_turn" } as const;
  });

  return ThreadEnvironmentMover.of({ moveThread });
});

export const layer = Layer.effect(ThreadEnvironmentMover, make);
