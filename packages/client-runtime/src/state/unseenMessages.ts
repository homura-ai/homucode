/**
 * Where a reader who scrolled away from a thread's end stopped seeing new
 * messages: the latest one present when they left, in that thread.
 */
export interface UnseenMessagesMark {
  readonly scope: string;
  readonly lastSeenId: string | null;
}

/**
 * Sets the mark when the reader leaves the end, keeps it while they stay
 * away, and drops it at the end or when the thread changes. Returns `current`
 * when nothing changes, so callers can store it as React state.
 */
export function nextUnseenMessagesMark(
  current: UnseenMessagesMark | null,
  input: {
    readonly scope: string;
    readonly awayFromEnd: boolean;
    readonly messageIds: ReadonlyArray<string>;
  },
): UnseenMessagesMark | null {
  if (!input.awayFromEnd) return null;
  if (current !== null && current.scope === input.scope) return current;
  return { scope: input.scope, lastSeenId: input.messageIds.at(-1) ?? null };
}

/**
 * Messages after the mark, given the ids in timeline order. Older history
 * loaded above the mark does not count.
 */
export function countUnseenMessages(
  messageIds: ReadonlyArray<string>,
  mark: UnseenMessagesMark | null,
): number {
  if (mark === null) return 0;
  if (mark.lastSeenId === null) return messageIds.length;
  const seenIndex = messageIds.lastIndexOf(mark.lastSeenId);
  return seenIndex < 0 ? 0 : messageIds.length - 1 - seenIndex;
}
