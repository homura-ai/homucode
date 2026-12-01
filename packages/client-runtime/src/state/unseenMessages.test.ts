import { describe, expect, it } from "vite-plus/test";

import { countUnseenMessages, nextUnseenMessagesMark } from "./unseenMessages.ts";

describe("unseen messages", () => {
  it("counts messages that arrive after the reader leaves the end", () => {
    const left = nextUnseenMessagesMark(null, {
      scope: "t1",
      awayFromEnd: true,
      messageIds: ["a", "b"],
    });
    expect(countUnseenMessages(["a", "b"], left)).toBe(0);
    const kept = nextUnseenMessagesMark(left, {
      scope: "t1",
      awayFromEnd: true,
      messageIds: ["a", "b", "c", "d"],
    });
    expect(kept).toBe(left);
    expect(countUnseenMessages(["a", "b", "c", "d"], kept)).toBe(2);
    // Earlier history loading above the mark is not new.
    expect(countUnseenMessages(["x", "y", "a", "b", "c", "d"], kept)).toBe(2);
  });

  it("clears at the end and restarts on another thread", () => {
    const left = nextUnseenMessagesMark(null, {
      scope: "t1",
      awayFromEnd: true,
      messageIds: ["a"],
    });
    expect(
      nextUnseenMessagesMark(left, { scope: "t1", awayFromEnd: false, messageIds: ["a", "b"] }),
    ).toBeNull();
    const switched = nextUnseenMessagesMark(left, {
      scope: "t2",
      awayFromEnd: true,
      messageIds: ["p", "q"],
    });
    expect(switched).toEqual({ scope: "t2", lastSeenId: "q" });
    expect(countUnseenMessages(["p", "q"], switched)).toBe(0);
  });

  it("counts every message when the thread had none at the mark", () => {
    const left = nextUnseenMessagesMark(null, { scope: "t1", awayFromEnd: true, messageIds: [] });
    expect(countUnseenMessages(["a", "b"], left)).toBe(2);
  });
});
