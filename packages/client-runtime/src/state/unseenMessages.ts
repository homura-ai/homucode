/** A timeline row ordered by when it started; history paging never changes it. */
export interface UnseenMessagesRow {
  readonly order: number;
  readonly isMessage: boolean;
}

/**
 * Where a reader who scrolled away from a thread's end stopped seeing new
 * rows: the latest row order present when they left, in that thread.
 */
export interface UnseenMessagesMark {
  readonly scope: string;
  readonly after: number;
}

/**
 * Sets the mark when the reader leaves the end, keeps it while they stay
 * away, and drops it at the end or when the thread changes. A thread whose rows
 * have not loaded yet is not marked, so its existing messages never count as new.
 * Returns `current` when nothing changes, so callers can store it as React state.
 */
export function nextUnseenMessagesMark(
  current: UnseenMessagesMark | null,
  input: {
    readonly scope: string;
    readonly awayFromEnd: boolean;
    readonly rows: ReadonlyArray<UnseenMessagesRow>;
  },
): UnseenMessagesMark | null {
  if (!input.awayFromEnd) return null;
  if (current !== null && current.scope === input.scope) return current;
  if (input.rows.length === 0) return null;
  let after = Number.NEGATIVE_INFINITY;
  for (const row of input.rows) after = Math.max(after, row.order);
  return { scope: input.scope, after };
}

/**
 * Messages that arrived after the mark, by their row order. Older history
 * loaded later sorts before the mark and does not count.
 */
export function countUnseenMessages(
  rows: ReadonlyArray<UnseenMessagesRow>,
  mark: UnseenMessagesMark | null,
): number {
  if (mark === null) return 0;
  return rows.filter((row) => row.isMessage && row.order > mark.after).length;
}
