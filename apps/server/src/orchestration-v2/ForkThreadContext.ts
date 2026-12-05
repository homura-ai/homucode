import type { OrchestrationV2AppThread } from "@t3tools/contracts";

/** Told once, with the first prompt a fork sends; side chats carry their own framing. */
export function forkThreadContext(
  thread: Pick<OrchestrationV2AppThread, "lineage">,
  deliveredProviderTurnCount: number,
): string {
  const { lineage } = thread;
  if (
    lineage.relationshipToParent !== "fork" ||
    lineage.parentThreadId === null ||
    lineage.sideChat === true ||
    deliveredProviderTurnCount > 0
  ) {
    return "";
  }
  return `[T3] This thread is a fork of thread ${lineage.parentThreadId}. Any earlier context here came from that thread, which continues separately. Work on the messages sent in this thread.`;
}
