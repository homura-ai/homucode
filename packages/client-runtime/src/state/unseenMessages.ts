/**
 * Where a reader who scrolled away from a thread's end stopped seeing new
 * rows: the latest row order (turn item position or creation time) present
 * when they left, in that thread.
 */
export interface UnseenMessagesRow {
  readonly order: number;
  readonly isMessage: boolean;
}

export interface UnseenMessagesMark {
  readonly scope: string;
  readonly after: number | null;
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
    readonly rows: ReadonlyArray<UnseenMessagesRow>;
  },
): UnseenMessagesMark | null {
  if (!input.awayFromEnd) return null;
  if (current !== null && current.scope === input.scope) return current;
  let after: number | null = null;
  for (const row of input.rows) if (after === null || row.order > after) after = row.order;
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
  const after = mark.after;
  return rows.filter((row) => row.isMessage && (after === null || row.order > after)).length;
}
