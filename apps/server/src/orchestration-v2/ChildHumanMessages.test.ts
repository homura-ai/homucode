import { MessageId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { humanMessagesSince, quoteHumanMessages } from "./ChildHumanMessages.ts";

const parent = ThreadId.make("parent");
let clock = 0;
const message = (
  id: string,
  text: string,
  fields: { readonly role?: "user" | "assistant"; readonly from?: "parent" | "human" | "script" },
) => ({
  id: MessageId.make(id),
  role: fields.role ?? ("user" as const),
  text,
  createdAt: DateTime.makeUnsafe((clock += 1000)),
  createdBy: fields.from === "human" ? ("user" as const) : ("agent" as const),
  creationSource: fields.from === "human" ? ("web" as const) : ("mcp" as const),
  scheduledTaskId: undefined,
  senderThreadId: fields.from === "parent" ? parent : undefined,
  context:
    fields.from === "human"
      ? {
          version: 1 as const,
          records: [],
          sentFrom: { surface: "desktop" as const, os: "Linux" as const, deviceName: "o" },
        }
      : undefined,
});

describe("humanMessagesSince", () => {
  it("returns only human messages after the parent's last message, oldest first", () => {
    const messages = [
      message("task", "do the work", { from: "parent" }),
      message("early", "an earlier note", { from: "human" }),
      message("followup", "continue", { from: "parent" }),
      message("reply", "working on it", { role: "assistant" }),
      message("script", "from a script", { from: "script" }),
      message("stop", "st0p, change nothing", { from: "human" }),
      message("why", "and tell me why", { from: "human" }),
    ];
    expect(
      humanMessagesSince(messages.toReversed(), parent).map((candidate) => candidate.id),
    ).toEqual(["stop", "why"]);
    expect(humanMessagesSince(messages.slice(0, 3), parent)).toEqual([]);
  });
});

describe("quoteHumanMessages", () => {
  it("quotes each message verbatim with its device", () => {
    const humans = [message("stop", "stop\n\nwait for me", { from: "human" })];
    expect(quoteHumanMessages(humans, "Intro:")).toBe(
      "Intro:\n\nHuman message 1 of 1, sent from o (T3 desktop, Linux):\n> stop\n>\n> wait for me",
    );
    expect(quoteHumanMessages([], "Intro:")).toBeUndefined();
  });

  it("keeps the newest messages and says how many older ones it left out", () => {
    const humans = [
      message("a", "x".repeat(5000), { from: "human" }),
      message("b", "y".repeat(5000), { from: "human" }),
      message("c", "newest", { from: "human" }),
    ];
    const quoted = quoteHumanMessages(humans, "Intro:")!;
    expect(quoted).toContain("1 older human message is omitted");
    expect(quoted).not.toContain("Human message 1 of 3");
    expect(quoted).toContain("Human message 2 of 3");
    expect(quoted).toContain("Human message 3 of 3, sent from o (T3 desktop, Linux):\n> newest");
  });

  it("keeps the end of a single message too long to quote whole", () => {
    const text = `${"z".repeat(20_000)}\nnow stop`;
    const quoted = quoteHumanMessages([message("a", text, { from: "human" })], "I:")!;
    expect(quoted).toMatch(
      /Human message 1 of 1, sent from o \(T3 desktop, Linux\):\n\[The first \d+ bytes of this message are omitted; read the thread for all of it\.\]\n> z+\n> now stop$/,
    );
  });
});
