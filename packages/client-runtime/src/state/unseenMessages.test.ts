import { describe, expect, it } from "vite-plus/test";

import { countUnseenMessages, nextUnseenMessagesMark } from "./unseenMessages.ts";

const msg = (id: string, order: number) => ({ id, order, isMessage: true });
const other = (id: string, order: number) => ({ id, order, isMessage: false });

describe("unseen messages", () => {
  it("counts messages published after the reader leaves the end", () => {
    const shown = [msg("a", 2), msg("b", 4), other("t1", 5)];
    const left = nextUnseenMessagesMark(null, { scope: "t1", awayFromEnd: true, rows: shown });
    expect(countUnseenMessages(shown, left)).toBe(0);
    const later = [...shown, other("t2", 6), msg("c", 7), msg("d", 9)];
    const kept = nextUnseenMessagesMark(left, { scope: "t1", awayFromEnd: true, rows: later });
    expect(kept).toBe(left);
    expect(countUnseenMessages(later, kept)).toBe(2);
    // Older history loaded above, or earlier rows dropped, do not change the count.
    expect(countUnseenMessages([msg("x", 0), msg("y", 1), ...later], kept)).toBe(2);
    // Imported records share one timestamp, so a paged row can tie the oldest loaded row.
    expect(countUnseenMessages([msg("tied", 2), ...later], kept)).toBe(2);
    expect(countUnseenMessages([msg("c", 7), msg("d", 9)], kept)).toBe(2);
  });

  it("counts a message that started before rows already shown but was published after", () => {
    const shown = [msg("a", 2), other("tool", 6)];
    const left = nextUnseenMessagesMark(null, { scope: "t1", awayFromEnd: true, rows: shown });
    expect(countUnseenMessages([msg("a", 2), msg("late", 5), other("tool", 6)], left)).toBe(1);
  });

  it("clears at the end and restarts on another thread", () => {
    const left = nextUnseenMessagesMark(null, {
      scope: "t1",
      awayFromEnd: true,
      rows: [msg("a", 1)],
    });
    expect(
      nextUnseenMessagesMark(left, { scope: "t1", awayFromEnd: false, rows: [msg("a", 1)] }),
    ).toBeNull();
    const switched = nextUnseenMessagesMark(left, {
      scope: "t2",
      awayFromEnd: true,
      rows: [msg("p", 3), msg("q", 8)],
    });
    expect(switched?.scope).toBe("t2");
    expect(countUnseenMessages([msg("p", 3), msg("q", 8)], switched)).toBe(0);
  });

  it("waits for the thread's rows before marking", () => {
    const loading = nextUnseenMessagesMark(null, { scope: "t1", awayFromEnd: true, rows: [] });
    expect(loading).toBeNull();
    const loaded = nextUnseenMessagesMark(loading, {
      scope: "t1",
      awayFromEnd: true,
      rows: [msg("a", 1), msg("b", 2)],
    });
    expect(countUnseenMessages([msg("a", 1), msg("b", 2)], loaded)).toBe(0);
  });
});
