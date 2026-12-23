import {
  type CommandId,
  type MessageId,
  type OrchestrationV2Command,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { OrchestratorV2 } from "./Orchestrator.ts";

/** The send that delivers a cancelled steer again, or undefined once anything else sent it. */
export const steerResendCommand = Effect.fn("SteerResend.steerResendCommand")(function* (
  threads: Pick<OrchestratorV2["Service"], "getThreadRecords">,
  input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
  },
) {
  const { messages } = yield* threads.getThreadRecords(input.threadId, ["messages"], {
    messageIds: [input.messageId],
  });
  const message = messages.find((row) => row.id === input.messageId);
  if (message === undefined) return undefined;
  const { turnItems } = yield* threads.getThreadRecords(input.threadId, ["turnItems"], {
    turnItemRunIds: [message.runId],
  });
  const item = turnItems.find(
    (row) => row.type === "user_message" && row.messageId === input.messageId,
  );
  if (
    item?.type !== "user_message" ||
    item.status !== "cancelled" ||
    (item.inputIntent !== "steer" && item.inputIntent !== "promoted_queued_to_steer")
  ) {
    return undefined;
  }
  // The same message id moves the dropped steer into the turn that delivers it.
  return {
    type: "message.dispatch",
    commandId: input.commandId,
    threadId: input.threadId,
    messageId: input.messageId,
    text: message.text,
    ...(message.context ? { context: message.context } : {}),
    attachments: message.attachments,
    deliveryIntent: "auto",
    dispatchMode: { type: "start_immediately" },
    createdBy: message.createdBy,
    creationSource: message.creationSource,
    ...(message.scheduledTaskId === undefined ? {} : { scheduledTaskId: message.scheduledTaskId }),
    ...(message.senderThreadId === undefined ? {} : { senderThreadId: message.senderThreadId }),
    ...(message.linkedSender === undefined ? {} : { linkedSender: message.linkedSender }),
  } satisfies Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>;
});
