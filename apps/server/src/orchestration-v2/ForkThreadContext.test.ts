import { expect, it } from "vite-plus/test";
import { ThreadId } from "@t3tools/contracts";
import { forkThreadContext } from "./ForkThreadContext.ts";

it("tells only a fork's first prompt that it is a fork, never side chats or subagents", () => {
  const source = ThreadId.make("source");
  const fork = {
    lineage: {
      parentThreadId: source,
      relationshipToParent: "fork" as const,
      rootThreadId: source,
    },
  };
  expect(forkThreadContext(fork, 0)).toContain("fork of thread source");
  expect(forkThreadContext(fork, 1)).toBe("");
  expect(forkThreadContext({ lineage: { ...fork.lineage, sideChat: true } }, 0)).toBe("");
  expect(
    forkThreadContext({ lineage: { ...fork.lineage, relationshipToParent: "subagent" } }, 0),
  ).toBe("");
  expect(
    forkThreadContext(
      { lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: source } },
      0,
    ),
  ).toBe("");
});
