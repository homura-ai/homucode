import { describe, expect, it } from "vite-plus/test";

import { countUnseenMessages, nextUnseenMessagesMark } from "./unseenMessages.ts";

const msg = (order: number) => ({ order, isMessage: true });
const other = (order: number) => ({ order, isMessage: false });

describe("unseen messages", () => {
  it("counts messages that arrive after the reader leaves the end", () => {
    const left = nextUnseenMessagesMark(null, {
      scope: "t1",
      awayFromEnd: true,
      rows: [msg(2), msg(4), other(5)],
    });
    expect(left).toEqual({ scope: "t1", after: 5 });
    expect(countUnseenMessages([msg(2), msg(4), other(5)], left)).toBe(0);
    const kept = nextUnseenMessagesMark(left, {
      scope: "t1",
      awayFromEnd: true,
      rows: [msg(2), msg(4), other(5), other(6), msg(7), msg(9)],
    });
    expect(kept).toBe(left);
    expect(countUnseenMessages([msg(2), msg(4), other(5), other(6), msg(7), msg(9)], kept)).toBe(2);
    // Older history loaded above the mark, or earlier rows dropped, do not change the count.
    expect(
      countUnseenMessages([msg(0), msg(1), msg(2), msg(4), other(5), msg(7), msg(9)], kept),
    ).toBe(2);
    expect(countUnseenMessages([msg(7), msg(9)], kept)).toBe(2);
  });

  it("clears at the end and restarts on another thread", () => {
    const left = nextUnseenMessagesMark(null, { scope: "t1", awayFromEnd: true, rows: [msg(1)] });
    expect(
      nextUnseenMessagesMark(left, { scope: "t1", awayFromEnd: false, rows: [msg(1), msg(3)] }),
    ).toBeNull();
    const switched = nextUnseenMessagesMark(left, {
      scope: "t2",
      awayFromEnd: true,
      rows: [msg(3), msg(8)],
    });
    expect(switched).toEqual({ scope: "t2", after: 8 });
    expect(countUnseenMessages([msg(3), msg(8)], switched)).toBe(0);
  });

  it("waits for the thread's rows before marking", () => {
    const loading = nextUnseenMessagesMark(null, { scope: "t1", awayFromEnd: true, rows: [] });
    expect(loading).toBeNull();
    const loaded = nextUnseenMessagesMark(loading, {
      scope: "t1",
      awayFromEnd: true,
      rows: [msg(1), msg(2)],
    });
    expect(countUnseenMessages([msg(1), msg(2)], loaded)).toBe(0);
  });
});
