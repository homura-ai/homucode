import * as OrchestratorMcpService from "../../OrchestratorMcpService.ts";
import { graphemeSegmenter } from "../../../utils/graphemePrefix.ts";

import {
  type CommandId,
  type ProjectIconOverride,
  type ProviderUserInputAnswers,
  type RuntimeRequestId,
  type ThreadFolderError,
  type ThreadFolderRule,
  ThreadFolderId,
  type ThreadFolderMutation,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type RunId,
  OrchestratorMcpFailure,
  type OrchestrationV2Command,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import { INDEFINITE_SNOOZE_UNTIL } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { modelSelectionCommandType } from "@t3tools/shared/model";
import { pinOrderKeyBetween, topOfPinnedRunOrderKey } from "@t3tools/shared/pinOrderKey";

import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import {
  DispatchModeLimit,
  exceededDispatchModeLimit,
} from "../../../orchestration-v2/DispatchModeLimit.ts";
import {
  dispatchFailure,
  newCommandId,
  readCaller,
  readThread,
  unavailable,
} from "../../threadAccess.ts";
import { providerOptionDescriptors, refuseAgentModePick } from "../../delegatedTaskModes.ts";
import { firstLineTitle } from "../../firstLineTitle.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import type * as ThreadManagement from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as ThreadSearch from "../../../orchestration-v2/ThreadSearch.ts";
import * as ScheduledTasks from "../../../scheduledTasks/ScheduledTaskService.ts";
import * as ThreadFolders from "../../../threadFolders/ThreadFolderService.ts";
import { queuedRunsInDeliveryOrder } from "../../../orchestration-v2/QueuedRunOrder.ts";
import { rejectionText } from "../../../orchestration-v2/runOutput.ts";
import { AssistanceToolkit, ThreadToolkit } from "./tools.ts";

const MARK = /^\p{M}/u;

// Keep whole grapheme clusters within the code point limit so a flag or joined emoji is never cut.
function cutQueuedText(text: string, limit: number) {
  const starts: number[] = [];
  let count = 0;
  for (const { index, segment } of graphemeSegmenter().segment(text)) {
    count += Array.from(segment).length;
    if (count > limit) {
      // Segmenter splits some dependent vowel signs (Myanmar ါ) off their letter; drop the letter too.
      let end = index;
      while (end > 0 && MARK.test(text.slice(end, end + 2))) end = starts.pop() ?? 0;
      return { text: text.slice(0, end), truncated: true };
    }
    starts.push(index);
  }
  return { text, truncated: false };
}

export function queueEntry(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  runId: RunId,
  limit: number,
) {
  const run = projection.runs.find((run) => run.id === runId && run.status === "queued");
  const message = projection.messages.find((message) => message.id === run?.userMessageId);
  if (run === undefined || message === undefined) return undefined;
  return { queuedRunId: run.id, ...cutQueuedText(message.text, limit) };
}
const dispatch = Effect.fn("mcp.dispatchThreadCommand")(function* (
  threadId: ThreadId | undefined,
  command: (common: { commandId: CommandId; threadId: ThreadId }) => OrchestrationV2Command,
) {
  const { threads, projection } = yield* readThread(threadId);
  const result = yield* threads
    .dispatch(command({ commandId: yield* newCommandId(), threadId: projection.thread.id }))
    .pipe(Effect.mapError(dispatchFailure));
  return { sequence: result.sequence };
});

/**
 * Places an agent pin at the top of the Pinned section, as a client pin is placed.
 * Without a key the sidebar sorts the pin below every keyed pin. Ordering is
 * best effort: if the index cannot be read, the pin still lands, keyless.
 */
const topOfPinnedRunKey = Effect.fn("mcp.topOfPinnedRunKey")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "listActiveShellIndex">,
) {
  const index = yield* threads.listActiveShellIndex().pipe(Effect.orElseSucceed(() => null));
  if (index === null) return undefined;
  const pinnedKeys = index.flatMap((entry) => (entry.pinnedAt == null ? [] : [entry.pinOrderKey]));
  return topOfPinnedRunOrderKey(pinnedKeys) ?? undefined;
});

/** Key that places a pinned thread just above `beforeThreadId`, or last when null. */
const pinReorderKey = Effect.fn("mcp.pinReorderKey")(function* (
  threads: Pick<ThreadManagement.ThreadManagementService["Service"], "listActiveShellIndex">,
  threadId: ThreadId,
  beforeThreadId: ThreadId | null,
) {
  const index = yield* threads.listActiveShellIndex().pipe(Effect.mapError(unavailable));
  const pinned = index.filter((entry) => entry.pinnedAt != null);
  if (!pinned.some((entry) => entry.id === threadId)) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Only a pinned thread can be reordered. Pin it first.",
    });
  }
  const keys = pinned
    .filter((entry) => entry.id !== threadId)
    .map((entry) => ({ id: entry.id, key: entry.pinOrderKey ?? null }))
    .toSorted((left, right) =>
      left.key === null || right.key === null
        ? Number(left.key === null) - Number(right.key === null)
        : left.key.localeCompare(right.key),
    );
  const at = beforeThreadId === null ? keys.length : keys.findIndex((e) => e.id === beforeThreadId);
  if (at === -1) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "`beforeThreadId` is not a pinned thread.",
    });
  }
  const before = at === 0 ? null : keys[at - 1]!.key;
  const after = at === keys.length ? null : keys[at]!.key;
  const orderKey =
    (at > 0 && before === null) || (at < keys.length && after === null)
      ? null
      : pinOrderKeyBetween(before, after);
  if (orderKey === null) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "That position has no stored order yet. Drag it once in the sidebar, then retry.",
    });
  }
  return orderKey;
});
const decodeQuotedQuestionId = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String));

function unwrapQuotedQuestionId(key: string, questionIds: ReadonlySet<string>): string | undefined {
  if (key.length < 2 || !key.startsWith('"') || !key.endsWith('"')) return undefined;
  const parsed = decodeQuotedQuestionId(key);
  if (Option.isSome(parsed) && questionIds.has(parsed.value)) {
    return parsed.value;
  }
  const stripped = key.slice(1, -1);
  return questionIds.has(stripped) ? stripped : undefined;
}

/**
 * Some MCP tool-call harnesses (such as Antigravity/Gemini) wrap non-identifier object keys
 * like `"0"` or full-sentence question IDs in literal double quotes (`"\"0\""`).
 * When a key does not match a pending question ID directly, unwrap one pair of quotes if doing so
 * unambiguously matches a question ID not already answered directly.
 */
export function normalizeAnswerKeys(
  answers: ProviderUserInputAnswers,
  questionIds: ReadonlySet<string>,
): ProviderUserInputAnswers {
  const remapped = new Map<string, string>();
  const targetCounts = new Map<string, number>();

  for (const key of Object.keys(answers)) {
    if (questionIds.has(key)) continue;
    const unwrapped = unwrapQuotedQuestionId(key, questionIds);
    if (unwrapped === undefined || Object.hasOwn(answers, unwrapped)) continue;
    remapped.set(key, unwrapped);
    targetCounts.set(unwrapped, (targetCounts.get(unwrapped) ?? 0) + 1);
  }

  if (remapped.size === 0) return answers;

  let changed = false;
  const normalized = Object.fromEntries(
    Object.entries(answers).map(([key, value]) => {
      const target = remapped.get(key);
      if (target !== undefined && targetCounts.get(target) === 1) {
        changed = true;
        return [target, value] as const;
      }
      return [key, value] as const;
    }),
  );
  return changed ? normalized : answers;
}

const readQuestion = Effect.fn("mcp.readQuestion")(function* (input: {
  threadId?: ThreadId | undefined;
  requestId: RuntimeRequestId;
}) {
  const context = yield* readThread(input.threadId, ["runtimeRequests", "turnItems"]);
  const request = context.projection.runtimeRequests.find(
    (request) => request.id === input.requestId && request.kind === "user_input",
  );
  const item = context.projection.turnItems.find(
    (item) => item.type === "user_input_request" && item.requestId === input.requestId,
  );
  if (request === undefined || item?.type !== "user_input_request")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "The pending user-input request was not found.",
    });
  if (request.status !== "pending")
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message:
        request.status === "resolved"
          ? "The user-input request was already answered."
          : `The user-input request is no longer pending (${request.status}).`,
    });
  return { ...context, request, item };
});
/** A field the chosen action needs. `null` counts as given, as in `beforeRunId: null`. */
const required = <A>(value: A | undefined, name: string) =>
  value === undefined
    ? Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `This action needs \`${name}\`.`,
        }),
      )
    : Effect.succeed(value);
const folderFailure = (error: ThreadFolderError) =>
  error.cause === undefined
    ? new OrchestratorMcpFailure({ code: "invalid_request", message: error.message })
    : unavailable();

const listFolders = Effect.fn("mcp.listThreadFolders")(function* () {
  yield* readCaller();
  const folders = yield* ThreadFolders.ThreadFolderService;
  return yield* folders.list().pipe(Effect.mapError(unavailable));
});

const writeFolders = Effect.fn("mcp.writeThreadFolders")(function* (input: {
  readonly action: "create" | "update" | "delete" | "move" | "reorder" | "apply_rule";
  readonly beforeFolderId?: ThreadFolderId | null | undefined;
  readonly rule?: ThreadFolderRule | null | undefined;
  readonly autoFile?: boolean | undefined;
  readonly folderId?: ThreadFolderId | null | undefined;
  readonly name?: string | undefined;
  readonly icon?: ProjectIconOverride | null | undefined;
  readonly threadIds?: ReadonlyArray<ThreadId> | undefined;
  readonly inferRules?: boolean;
}) {
  const { caller } = yield* readCaller();
  const folders = yield* ThreadFolders.ThreadFolderService;
  const folderId = () => required(input.folderId ?? undefined, "folderId");
  let mutation: ThreadFolderMutation;
  switch (input.action) {
    case "create": {
      const crypto = yield* SecureRandom.SecureRandom;
      mutation = {
        type: "folder.create",
        folderId: ThreadFolderId.make(`folder:${yield* crypto.uuidV4().pipe(Effect.orDie)}`),
        name: yield* required(input.name, "name"),
        ...(input.icon === undefined ? {} : { icon: input.icon }),
        ...(input.rule === undefined ? {} : { rule: input.rule }),
        ...(input.autoFile === undefined ? {} : { autoFile: input.autoFile }),
        ...(input.threadIds === undefined || input.threadIds.length === 0
          ? {}
          : { threadIds: input.threadIds }),
      };
      break;
    }
    case "update":
      if (
        input.name === undefined &&
        input.icon === undefined &&
        input.rule === undefined &&
        input.autoFile === undefined
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "update needs `name`, `icon`, `rule`, or `autoFile`.",
        });
      }
      mutation = {
        type: "folder.update",
        folderId: yield* folderId(),
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.icon === undefined ? {} : { icon: input.icon }),
        ...(input.rule === undefined ? {} : { rule: input.rule }),
        ...(input.autoFile === undefined ? {} : { autoFile: input.autoFile }),
      };
      break;
    case "reorder":
      mutation = {
        type: "folder.reorder",
        folderId: yield* folderId(),
        beforeFolderId: yield* required(input.beforeFolderId, "beforeFolderId"),
      };
      break;
    case "apply_rule":
      mutation = { type: "folder.applyRule", folderId: yield* folderId() };
      break;
    case "delete":
      mutation = { type: "folder.delete", folderId: yield* folderId() };
      break;
    case "move": {
      const threadIds =
        input.threadIds === undefined || input.threadIds.length === 0
          ? caller === undefined
            ? undefined
            : [caller.id]
          : input.threadIds;
      mutation = {
        type: "folder.move",
        threadIds: yield* required(threadIds, "threadIds"),
        folderId: yield* required(input.folderId, "folderId"),
      };
      break;
    }
  }
  const result = yield* folders
    .mutate(mutation, { inferRules: input.inferRules ?? true })
    .pipe(Effect.mapError(folderFailure));
  return mutation.type === "folder.create"
    ? { folderId: mutation.folderId, folders: result.folders }
    : { folders: result.folders };
});

const writesThread = <P extends { readonly threadId?: ThreadId | undefined }, A, E, R>(
  handle: (params: P) => Effect.Effect<A, E, R>,
) => McpToolAccess.writesThreads((params: P) => [params.threadId], handle);

// The tool is hidden while the setting is off. A call that still arrives is refused here too.
const threadGroupsOn = McpInvocationContext.McpInvocationContext.pipe(
  Effect.flatMap((scope) =>
    scope.threadGroups === true
      ? Effect.void
      : Effect.fail(
          new OrchestratorMcpFailure({
            code: "capability_denied",
            message:
              "Thread groups is off on this machine. The user can turn it on in its Settings → Labs.",
          }),
        ),
  ),
);

export const layerAssistance = McpToolAccess.toLayer(AssistanceToolkit, {
  t3_thread_activity: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const service = yield* OrchestratorMcpService.OrchestratorMcpService;
      return yield* service.threadActivity(scope, input.projectId);
    }),
  ),
  t3_thread_assist: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const service = yield* OrchestratorMcpService.OrchestratorMcpService;
        return yield* service.assistThread(scope, input);
      }),
  ),
});

export const layer = McpToolAccess.toLayer(ThreadToolkit, {
  t3_thread_id: McpToolAccess.readsAsCaller(() =>
    McpInvocationContext.McpInvocationContext.pipe(
      Effect.flatMap((scope) => McpInvocationContext.requireThreadScope(scope, "t3_thread_id")),
      Effect.map(({ thread }) => ({ threadId: thread.threadId })),
    ),
  ),
  run_scheduled_task_now: McpToolAccess.writesEnvironment(
    (input) =>
      Effect.gen(function* () {
        const scheduler = yield* ScheduledTasks.ScheduledTaskService;
        const { tasks } = yield* scheduler.list().pipe(Effect.mapError(unavailable));
        if (!tasks.some((task) => task.id === input.taskId))
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The scheduled task was not found.",
          });
        const { task, threadId } = yield* scheduler
          .runNow({ id: input.taskId })
          .pipe(
            Effect.mapError(
              (error) =>
                new OrchestratorMcpFailure({ code: "orchestration_error", message: error.message }),
            ),
          );
        const scope = yield* McpInvocationContext.McpInvocationContext;
        return {
          taskId: task.id,
          threadId,
          ...(threadId === null
            ? {}
            : {
                link: McpInvocationContext.threadLinkFor(scope, threadId),
              }),
          lastRunStatus:
            task.lastRunStatus === "succeeded" && (task.lastRunQueued || task.lastRunInProgress)
              ? "running"
              : task.lastRunStatus,
          ...(task.lastRunQueued ? { lastRunQueued: true } : {}),
          lastRunError: task.lastRunError,
          runCount: task.runCount,
          nextRunAt: task.nextRunAt,
        };
      }),
    { approval: McpToolAccess.approvalPrompt("run a scheduled task now") },
  ),
  t3_thread_search: McpToolAccess.readsHistory((input) =>
    Effect.gen(function* () {
      const { caller } = yield* readCaller();
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const threadSearch = yield* ThreadSearch.ThreadSearch;
      const { matches } = yield* threadSearch
        .searchThreads({ ...input, projectId: input.projectId ?? caller?.projectId })
        .pipe(Effect.mapError(unavailable));
      return {
        currentThreadId: scope.thread?.threadId ?? null,
        matches: matches.map((match) => ({
          ...match,
          link: McpInvocationContext.threadLinkFor(scope, match.threadId, match.title),
        })),
      };
    }),
  ),
  t3_thread_transfer: McpToolAccess.either(
    (input) => input.action === "status",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { projection } = yield* readThread(input.threadId, ["contextTransfers"]);
        return {
          transfers: projection.contextTransfers.map(
            ({ id, sourceThreadId, targetThreadId, status }) => ({
              id,
              sourceThreadId,
              targetThreadId,
              status,
            }),
          ),
        };
      }),
    ),
    McpToolAccess.writesThreads(
      (input) => [input.threadId, input.targetThreadId],
      (input) =>
        Effect.gen(function* () {
          const sourcePoint = input.sourcePoint ?? { type: "latest_stable" as const };
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const linkFor = (threadId: ThreadId) =>
            McpInvocationContext.threadLinkFor(scope, threadId);
          const { threads, projection } = yield* readThread(input.threadId);
          const commandId = yield* newCommandId();
          if (input.action === "merge_back") {
            const targetThreadId = yield* required(input.targetThreadId, "targetThreadId");
            yield* readThread(targetThreadId);
            const result = yield* threads
              .dispatch({
                type: "thread.merge_back",
                commandId,
                sourceThreadId: projection.thread.id,
                targetThreadId,
                sourcePoint,
                createdBy: "agent",
                creationSource: "mcp",
              })
              .pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence, targetThreadId, link: linkFor(targetThreadId) };
          }
          const targetThreadId = ThreadId.make(`${commandId}:fork`);
          const title = firstLineTitle(input.title);
          const result = yield* threads
            .dispatch({
              type: "thread.fork",
              commandId,
              sourceThreadId: projection.thread.id,
              targetThreadId,
              sourcePoint,
              ...(title === undefined ? {} : { title }),
              createdBy: "agent",
              creationSource: "mcp",
            })
            .pipe(Effect.mapError(dispatchFailure));
          return { sequence: result.sequence, targetThreadId, link: linkFor(targetThreadId) };
        }),
    ),
  ),
  t3_thread_configure: McpToolAccess.either(
    (input) =>
      input.modelSelection === undefined &&
      input.runtimeMode === undefined &&
      input.interactionMode === undefined,
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const {
          projection: { thread },
        } = yield* readThread(input.threadId);
        return {
          threadId: thread.id,
          modelSelection: thread.modelSelection,
          runtimeMode: thread.runtimeMode,
          interactionMode: thread.interactionMode,
        };
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const {
          threads,
          projection: { thread },
        } = yield* readThread(input.threadId);
        // A caller may set modes up to its own, never above them.
        const limit = yield* DispatchModeLimit;
        const exceeded =
          limit === undefined
            ? undefined
            : exceededDispatchModeLimit(limit, {
                runtimeMode: input.runtimeMode ?? thread.runtimeMode,
                interactionMode: input.interactionMode ?? thread.interactionMode,
              });
        if (exceeded !== undefined) {
          return yield* new OrchestratorMcpFailure({
            code:
              exceeded === "runtime"
                ? "runtime_mode_escalation_denied"
                : "interaction_mode_escalation_denied",
            message: `Thread ${thread.id} cannot be given a ${exceeded} mode broader than yours.`,
          });
        }
        let sequence = 0;
        if (input.modelSelection !== undefined) {
          const modelSelection = input.modelSelection;
          const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
          yield* refuseAgentModePick({
            callerRuntimeMode: (yield* readCaller()).limits.runtimeMode,
            picked: modelSelection.options,
            descriptors: providerOptionDescriptors(
              providers.find((provider) => provider.instanceId === modelSelection.instanceId),
            ),
            held:
              thread.modelSelection.instanceId === modelSelection.instanceId
                ? thread.modelSelection.options
                : undefined,
          });
          const type = modelSelectionCommandType(thread.providerInstanceId, modelSelection);
          sequence = (yield* threads
            .dispatch({
              type,
              threadId: thread.id,
              commandId: yield* newCommandId(),
              modelSelection,
            })
            .pipe(Effect.mapError(dispatchFailure))).sequence;
        }
        if (input.runtimeMode !== undefined && input.runtimeMode !== thread.runtimeMode) {
          sequence = (yield* threads
            .dispatch({
              type: "thread.runtime-mode.set",
              threadId: thread.id,
              commandId: yield* newCommandId(),
              runtimeMode: input.runtimeMode,
            })
            .pipe(Effect.mapError(dispatchFailure))).sequence;
        }
        if (
          input.interactionMode !== undefined &&
          input.interactionMode !== thread.interactionMode
        ) {
          sequence = (yield* threads
            .dispatch({
              type: "thread.interaction-mode.set",
              threadId: thread.id,
              commandId: yield* newCommandId(),
              interactionMode: input.interactionMode,
            })
            .pipe(Effect.mapError(dispatchFailure))).sequence;
        }
        return { sequence };
      }),
    ),
  ),
  t3_pending_request: McpToolAccess.either(
    (input) => input.action === "list" || input.action === "read",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        if (input.action === "list") {
          const { projection } = yield* readThread(input.threadId, ["runtimeRequests"]);
          return {
            requestIds: projection.runtimeRequests
              .filter((request) => request.kind === "user_input" && request.status === "pending")
              .map((request) => request.id),
          };
        }
        const requestId = yield* required(input.requestId, "requestId");
        const { item } = yield* readQuestion({ threadId: input.threadId, requestId });
        return { requestId, questions: item.questions };
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        const requestId = yield* required(input.requestId, "requestId");
        const answers =
          input.action === "dismiss" ? undefined : yield* required(input.answers, "answers");
        const { threads, projection, item } = yield* readQuestion({
          threadId: input.threadId,
          requestId,
        });
        const common = {
          threadId: projection.thread.id,
          commandId: yield* newCommandId(),
          requestId,
        };
        const questionIds = new Set(item.questions.map((question) => question.id));
        const result = yield* threads
          .dispatch(
            answers === undefined
              ? { ...common, type: "thread.user-input.dismiss" }
              : {
                  ...common,
                  type: "runtime-request.respond",
                  answers: normalizeAnswerKeys(answers, questionIds),
                  createdBy: "agent",
                  creationSource: "mcp",
                },
          )
          .pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence };
      }),
    ),
  ),
  t3_submit_output: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, threads } = yield* readCaller();
      if (scope.thread === undefined) return yield* unavailable();
      return yield* threads
        .submitRunOutput({
          threadId: scope.thread.threadId,
          commandId: yield* newCommandId(),
          json: input.json,
        })
        .pipe(
          Effect.mapError((error) =>
            error._tag === "ThreadManagementRunOutputRejectedError"
              ? new OrchestratorMcpFailure({
                  code: "invalid_request",
                  // The agent wrote the value, so it is told what in it did not fit.
                  message: rejectionText(error),
                })
              : unavailable(),
          ),
        );
    }),
  ),
  t3_queue: McpToolAccess.either(
    (input) => input.action === "list" || input.action === "read",
    McpToolAccess.reads((input) =>
      Effect.gen(function* () {
        const { threads, projection: queued } = yield* readThread(input.threadId, ["runs"], {
          runStatuses: ["queued"],
        });
        const messages = yield* threads
          .getMessagesById(
            queued.thread.id,
            queued.runs.map((run) => run.userMessageId),
          )
          .pipe(Effect.mapError(unavailable));
        const projection = { runs: queued.runs, messages: [...messages.values()] };
        if (input.action === "list") {
          const runs = queuedRunsInDeliveryOrder(projection);
          const cursor = input.cursor ?? 0;
          const end = cursor + (input.limit ?? 20);
          return {
            items: runs.slice(cursor, end).flatMap((run) => {
              const entry = queueEntry(projection, run.id, 1000);
              return entry === undefined ? [] : [entry];
            }),
            nextCursor: end < runs.length ? end : null,
          };
        }
        const queuedRunId = yield* required(input.queuedRunId, "queuedRunId");
        return (
          queueEntry(projection, queuedRunId, 16000) ??
          (yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The queued message was not found.",
          }))
        );
      }),
    ),
    writesThread((input) =>
      Effect.gen(function* () {
        if (input.action === "resume") {
          return input.queuedRunId === undefined
            ? yield* dispatch(input.threadId, (common) => ({ ...common, type: "queue.resume" }))
            : yield* dispatch(input.threadId, (common) => ({
                ...common,
                type: "queued-run.hold",
                runId: input.queuedRunId!,
                held: false,
              }));
        }
        const runId = yield* required(input.queuedRunId, "queuedRunId");
        switch (input.action) {
          case "hold":
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.hold",
              runId,
              held: true,
            }));
          case "start":
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.start",
              runId,
            }));
          case "edit": {
            const text = yield* required(input.text, "text");
            const { threads, projection } = yield* readThread(input.threadId);
            // An agent must not turn a person's queued message into a provider sign-out.
            const command = yield* ThreadMessageIntake.withQueuedAttachmentsOnSignOutText({
              type: "queued-run.edit",
              commandId: yield* newCommandId(),
              threadId: projection.thread.id,
              runId,
              text,
            }).pipe(
              Effect.mapError((error) =>
                error._tag === "EnvironmentAuthorizationError"
                  ? new OrchestratorMcpFailure({
                      code: "invalid_request",
                      message: "A queued message cannot be edited into a provider sign-out.",
                    })
                  : dispatchFailure(error),
              ),
            );
            const result = yield* threads.dispatch(command).pipe(Effect.mapError(dispatchFailure));
            return { sequence: result.sequence };
          }
          case "reorder": {
            const beforeRunId = yield* required(input.beforeRunId, "beforeRunId");
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.reorder",
              runId,
              beforeRunId,
            }));
          }
          case "promote_to_steer": {
            const targetRunId = yield* required(input.targetRunId, "targetRunId");
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-message.promote-to-steer",
              queuedRunId: runId,
              targetRunId,
            }));
          }
          default:
            return yield* dispatch(input.threadId, (common) => ({
              ...common,
              type: "queued-run.cancel",
              runId,
            }));
        }
      }),
    ),
  ),
  t3_thread_folder: McpToolAccess.either(
    (input) => input.action === "list",
    McpToolAccess.reads(() => listFolders()),
    McpToolAccess.either(
      // A rule reaches threads the caller never named, so only rule-free creates are thread writes.
      (input) => input.action === "move" || (input.action === "create" && input.rule == null),
      McpToolAccess.writesThreads(
        (input) => input.threadIds ?? [undefined],
        // A rule a folder's name implies still reaches unnamed threads, so these writes infer none.
        (input) =>
          writeFolders({
            ...input,
            action: input.action === "move" ? "move" : "create",
            inferRules: false,
          }),
      ),
      McpToolAccess.writes(
        (input) =>
          writeFolders({
            ...input,
            action:
              input.action === "create" ||
              input.action === "delete" ||
              input.action === "reorder" ||
              input.action === "apply_rule"
                ? input.action
                : "update",
          }),
        { refusal: "change this environment's sidebar folders" },
      ),
    ),
  ),
  t3_thread_organize: McpToolAccess.writesThreads(
    (input) => [input.threadId, input.parentThreadId],
    (input) =>
      Effect.gen(function* () {
        const { threads, projection, caller } = yield* readThread(input.threadId);
        const common = { commandId: yield* newCommandId(), threadId: projection.thread.id };
        if (input.action === "settle") {
          return yield* threads
            .settleThread({ ...common, byOwnAgent: caller?.id === projection.thread.id })
            .pipe(Effect.mapError(dispatchFailure));
        }
        if (input.action === "stop_session") {
          const { projection: sessions } = yield* readThread(projection.thread.id, [
            "providerSessions",
          ]);
          let sequence = 0;
          for (const session of sessions.providerSessions) {
            sequence = (yield* threads
              .dispatch({
                ...common,
                commandId: yield* newCommandId(),
                type: "provider-session.detach",
                providerSessionId: session.id,
                reason: "client-requested",
              })
              .pipe(Effect.mapError(dispatchFailure))).sequence;
          }
          return { sequence };
        }
        let command: OrchestrationV2Command;
        switch (input.action) {
          case "mark_read":
            command = {
              ...common,
              type: "thread.visit",
              visitedAt: DateTime.formatIso(yield* DateTime.now),
            };
            break;
          case "auto_settle_on":
          case "auto_settle_off":
            command = {
              ...common,
              type: "thread.auto-settle.set",
              enabled: input.action === "auto_settle_on",
            };
            break;
          case "close_guest_share":
            command = { ...common, type: "thread.guest-share.close" };
            break;
          case "reorder_pin":
            command = {
              ...common,
              type: "thread.pin.reorder",
              orderKey: yield* pinReorderKey(
                threads,
                projection.thread.id,
                yield* required(input.beforeThreadId, "beforeThreadId"),
              ),
            };
            break;
          case "snooze":
            command = {
              ...common,
              type: "thread.snooze",
              snoozedUntil: input.snoozedUntil ?? INDEFINITE_SNOOZE_UNTIL,
            };
            break;
          case "unsnooze":
          case "unsettle":
            command = { ...common, type: `thread.${input.action}`, reason: "user" };
            break;
          case "mark_unread":
            command = { ...common, type: "thread.mark-unread" };
            break;
          case "move_project":
            command = {
              ...common,
              type: "thread.project.move",
              projectId: yield* required(input.projectId, "projectId"),
            };
            break;
          case "move_under":
            command = {
              ...common,
              type: "thread.move",
              parentThreadId: yield* required(input.parentThreadId, "parentThreadId"),
            };
            break;
          case "move_to_root":
            command = { ...common, type: "thread.move", parentThreadId: null };
            break;
          case "pin": {
            // Always send a key, as the client does: the reducer ignores it for a
            // thread that is already pinned, and a projection read before this
            // command can be stale if an unpin commits in between.
            const orderKey = yield* topOfPinnedRunKey(threads);
            command = { ...common, type: "thread.pin", ...(orderKey ? { orderKey } : {}) };
            break;
          }
          default:
            command = { ...common, type: `thread.${input.action}` };
        }
        const result = yield* threads.dispatch(command).pipe(Effect.mapError(dispatchFailure));
        return { sequence: result.sequence };
      }),
  ),
  t3_thread_group: writesThread((input) =>
    Effect.gen(function* () {
      yield* threadGroupsOn;
      const { threads, projection } = yield* readThread(input.threadId);
      const common = { commandId: yield* newCommandId(), threadId: projection.thread.id };
      const current = projection.thread.group ?? null;
      if (input.action === "group" && !input.group) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "group requires `group` with an id and name.",
        });
      }
      // Repeating a call, or renaming the thread's own group, is safe. Moving is the user's call.
      if (input.action === "group" && current !== null && current.id !== input.group?.id) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Thread is already in the group "${current.name}" (${current.id}). Use ungroup first to move it.`,
        });
      }
      const icon =
        input.group?.icon ?? (current?.id === input.group?.id ? current?.icon : undefined);
      const result = yield* threads
        .dispatch(
          input.action === "group" && input.group
            ? {
                ...common,
                type: "thread.group.set",
                group: { ...input.group, ...(icon ? { icon } : {}) },
                expectedGroup: current,
              }
            : { ...common, type: "thread.group.set", group: null },
        )
        .pipe(Effect.mapError(dispatchFailure));
      return { sequence: result.sequence };
    }),
  ),
});
