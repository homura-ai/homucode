import type { OrchestrationV2ConversationMessage, ThreadId } from "@t3tools/contracts";
import { messageSource } from "@t3tools/shared/messageSource";
import * as DateTime from "effect/DateTime";

const QUOTED_BYTES = 8_000;

type ChildMessage = Pick<
  OrchestrationV2ConversationMessage,
  | "id"
  | "role"
  | "createdAt"
  | "text"
  | "createdBy"
  | "creationSource"
  | "context"
  | "scheduledTaskId"
  | "senderThreadId"
> &
  Partial<Pick<OrchestrationV2ConversationMessage, "notification" | "linkedSender">>;

/**
 * The human messages in a thread after the sender thread's last message to it, oldest first.
 * The content is never interpreted: whoever reads them decides what they mean.
 */
export function humanMessagesSince<M extends ChildMessage>(
  messages: ReadonlyArray<M>,
  senderThreadId: ThreadId,
): ReadonlyArray<M> {
  const users = messages
    .filter((message) => message.role === "user")
    .toSorted((left, right) => DateTime.Order(left.createdAt, right.createdAt));
  const lastSent = users.findLastIndex((message) => message.senderThreadId === senderThreadId);
  return users.slice(lastSent + 1).filter((message) => messageSource(message).kind === "human");
}

function sentFromLabel(message: ChildMessage): string {
  const source = messageSource(message);
  if (source.kind !== "human") return "unknown device";
  const device = source.device ?? "unknown device";
  return source.guestName === undefined ? device : `${device}, guest ${source.guestName}`;
}

const quote = (text: string) =>
  text
    .split("\n")
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");

/**
 * The human messages quoted verbatim with their devices, newest kept when they are long.
 * Undefined when there are none.
 */
export function quoteHumanMessages(
  messages: ReadonlyArray<ChildMessage>,
  intro: string,
): string | undefined {
  if (messages.length === 0) return undefined;
  let remaining = QUOTED_BYTES;
  const kept: Array<string> = [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]!;
    const header = `Human message ${index + 1} of ${messages.length}, sent from ${sentFromLabel(message)}:`;
    const full = `${header}\n${quote(message.text)}`;
    const bytes = Buffer.byteLength(full);
    if (bytes <= remaining) {
      kept.unshift(full);
      remaining -= bytes;
      continue;
    }
    // The newest message always shows; its end, where a closing instruction sits, is kept.
    if (kept.length === 0) {
      const bytes = Buffer.from(message.text);
      let start = Math.max(0, bytes.length - remaining);
      // Start on a character boundary, never inside a multi-byte one.
      while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1;
      const tail = bytes.subarray(start).toString();
      const omitted = bytes.length - Buffer.byteLength(tail);
      kept.unshift(
        `${header}\n[The first ${omitted} bytes of this message are omitted; read the thread for all of it.]\n${quote(tail)}`,
      );
    }
    break;
  }
  const omitted = messages.length - kept.length;
  const omittedLine =
    omitted === 0
      ? ""
      : `\n${omitted} older human ${omitted === 1 ? "message is" : "messages are"} omitted; read the thread for ${omitted === 1 ? "it" : "them"}.`;
  return `${intro}${omittedLine}\n\n${kept.join("\n\n")}`;
}

/** The note on a delegated task's result quoting the human messages its child got. */
export function childHumanMessagesNote(
  messages: ReadonlyArray<ChildMessage>,
  parentThreadId: ThreadId,
  childThreadId: ThreadId,
): string | undefined {
  const humans = humanMessagesSince(messages, parentThreadId);
  return quoteHumanMessages(
    humans,
    `Human messages: since your last message to child thread ${childThreadId}, a human sent it ${humans.length === 1 ? "this message" : `these ${humans.length} messages`}, quoted verbatim:`,
  );
}
