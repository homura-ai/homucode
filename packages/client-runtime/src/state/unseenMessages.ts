/** A timeline row ordered by when it started; history paging never changes it. */
export interface UnseenMessagesRow {
  readonly id: string;
  readonly order: number;
  readonly isMessage: boolean;
}

/**
 * What a reader who scrolled away from a thread's end had already been shown:
 * the messages present when they left, and the oldest row then loaded. Rows
 * no newer than that come from history paging, not from new activity.
 */
export interface UnseenMessagesMark {
  readonly scope: string;
  readonly oldest: number;
  readonly seen: ReadonlySet<string>;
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
  let oldest = Number.POSITIVE_INFINITY;
  for (const row of input.rows) oldest = Math.min(oldest, row.order);
  return {
    scope: input.scope,
    oldest,
    seen: new Set(input.rows.flatMap((row) => (row.isMessage ? [row.id] : []))),
  };
}

/**
 * Messages published since the mark. A message can start before rows the
 * reader saw yet appear after them, so it counts by identity, not by time.
 */
export function countUnseenMessages(
  rows: ReadonlyArray<UnseenMessagesRow>,
  mark: UnseenMessagesMark | null,
): number {
  if (mark === null) return 0;
  return rows.filter((row) => row.isMessage && row.order > mark.oldest && !mark.seen.has(row.id))
    .length;
}
