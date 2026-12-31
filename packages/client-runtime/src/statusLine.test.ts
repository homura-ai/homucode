import * as DateTime from "effect/DateTime";
import { ProviderDriverKind, ProviderInstanceId, UsageLimitSourceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { ContextWindowSnapshot } from "./state/contextWindow.ts";
import {
  buildStatusLineInput,
  buildStatusLineModelUsage,
  buildStatusLineStats,
  expandStatusLineLabel,
  formatStatusLineSpan,
  formatStatusLineTokens,
  nextStatusLineMetricsSample,
  parseAnsiLines,
  stampStatusLineInput,
  statusLineColorRole,
  statusLineModelName,
  fitStatusLineItems,
  statusLineBurnRisk,
  statusLineCacheRisk,
  statusLineColorMix,
  formatStatusLineWeeklyUsage,
  statusLineNativeColorMix,
  statusLineQuotaColorPercent,
  statusLineUsageHue,
  parseStatusLineBurnTau,
  reserveStatusLineText,
  splitStatusLineItems,
  type StatusLineInputSource,
  type StatusLineItem,
} from "./statusLine.ts";

const plain = { background: null, bold: false, dim: false, italic: false, underline: false };

describe("parseAnsiLines", () => {
  it("styles text the way the 01-1/statusline script colors it", () => {
    const text = "\u001b[38;5;15m~/code \u001b[38;5;183mi@o\u001b[38;5;8m |\u001b[0m";
    expect(parseAnsiLines(text)).toEqual([
      [
        { text: "~/code ", color: null, ...plain },
        { text: "i@o", color: "#d7afff", ...plain },
        { text: " |", color: "#808080", ...plain },
      ],
    ]);
  });

  it("handles basic, truecolor, attributes, and resets", () => {
    expect(parseAnsiLines("\u001b[1;31mred\u001b[22;38;2;1;2;3mrgb\u001b[39;4mu\u001b[mx")).toEqual(
      [
        [
          { text: "red", color: "#cd0000", ...plain, bold: true },
          { text: "rgb", color: "#010203", ...plain },
          { text: "u", color: null, ...plain, underline: true },
          { text: "x", color: null, ...plain },
        ],
      ],
    );
  });

  it("carries style across lines and drops other escapes", () => {
    expect(
      parseAnsiLines(
        "\u001b]0;title\u0007\u001b[32mone\u001b[2K\ntwo\u001b]8;;https://x\u001b\\\n\n",
      ),
    ).toEqual([
      [{ text: "one", color: "#00cd00", ...plain }],
      [{ text: "two", color: "#00cd00", ...plain }],
    ]);
  });
});

describe("statusLineColorRole", () => {
  it.each([
    ["#cd0000", "error"],
    ["#ff5f87", "error"],
    ["#cdcd00", "warning"],
    ["#ffaf00", "warning"],
    ["#00cd00", "success"],
    ["#00cdcd", "info"],
    ["#5c5cff", "info"],
    ["#d7afff", "accent"],
    ["#cd00cd", "accent"],
    ["#808080", "muted"],
    ["#d0d0d0", "foreground"],
    ["red", "foreground"],
  ] as const)("maps %s to %s", (color, role) => {
    expect(statusLineColorRole(color)).toBe(role);
  });
});

describe("splitStatusLineItems", () => {
  const muted = { color: "#808080", ...plain };
  const accent = { color: "#d7afff", ...plain };

  it("splits the built-in line into directory, items, and clock", () => {
    const [line = []] = parseAnsiLines(
      "\u001b[38;5;15m~/code/homucode \u001b[38;5;183muser@workstation \u001b[38;5;8m| \u001b[38;5;183mO5.5\u001b[38;5;8m, up \u001b[38;5;183m1h02m [21:41:07] \u001b[38;5;8mcache \u001b[38;5;183m37%\u001b[38;5;8m, v\u001b[38;5;183m2.1.3",
    );
    const pipe = [{ text: "|", ...muted }];
    const comma = [{ text: ",", ...muted }];
    expect(splitStatusLineItems(line)).toEqual([
      {
        kind: "directory",
        segments: [{ text: "~/code/homucode", color: null, ...plain }],
        dropAt: 3,
        // With `user@host` dropped, its ` |` follows the directory.
        separators: [[], [], pipe, []],
      },
      {
        kind: "text",
        segments: [{ text: "user@workstation", ...accent }],
        dropAt: 2,
        separators: [pipe, pipe, [], []],
      },
      {
        kind: "text",
        segments: [{ text: "O5.5", ...accent }],
        dropAt: 0,
        separators: [comma, comma, comma, comma],
      },
      {
        kind: "text",
        segments: [
          { text: "up ", ...muted },
          { text: "1h02m", ...accent },
        ],
        dropAt: 0,
        separators: [comma, comma, comma, comma],
      },
      {
        kind: "clock",
        segments: [{ text: "[21:41:07]", ...accent }],
        dropAt: 0,
        separators: [[], [], [], []],
      },
      {
        kind: "text",
        segments: [
          { text: "cache ", ...muted },
          { text: "37%", ...accent },
        ],
        dropAt: 0,
        // With the version dropped, nothing follows and the comma goes too.
        separators: [comma, [], [], []],
      },
      {
        kind: "text",
        segments: [
          { text: "v", ...muted },
          { text: "2.1.3", ...accent },
        ],
        dropAt: 1,
        separators: [[], [], [], []],
      },
    ]);
  });

  it("keeps a styled directory with spaces whole", () => {
    const [line = []] = parseAnsiLines("/repos/My Project \u001b[38;5;183muser@workstation");
    expect(splitStatusLineItems(line).map((item) => [item.kind, item.segments[0]?.text])).toEqual([
      ["directory", "/repos/My Project"],
      ["text", "user@workstation"],
    ]);
  });

  it("does not take a clock styled with the directory into the directory", () => {
    const [line = []] = parseAnsiLines("~/repo up 2h [12:34:56] \u001b[38;5;183mmain");
    expect(splitStatusLineItems(line).map((item) => item.kind)).toEqual([
      "directory",
      "text",
      "clock",
      "text",
    ]);
  });

  it("keeps a line without separators, directory, or clock as one item", () => {
    const line = [{ text: "A6 medium [1:2]", color: null, ...plain }];
    expect(splitStatusLineItems(line)).toEqual([
      { kind: "text", segments: line, dropAt: 0, separators: [[], [], [], []] },
    ]);
  });

  // An item's text, then the separator after it while nothing is dropped.
  const texts = (item: StatusLineItem) =>
    [...item.segments, ...(item.separators[0] ?? [])].map((segment) => segment.text);

  it("gives each labelled value its own item", () => {
    const [line = []] = parseAnsiLines(
      "\u001b[38;5;118m+3 \u001b[38;5;8mcache \u001b[38;5;183m37%\u001b[38;5;8m, in \u001b[38;5;183m5k \u001b[38;5;8mout \u001b[38;5;183m6\u001b[38;5;8m, ctx \u001b[38;5;46m8% \u001b[38;5;8m(\u001b[38;5;46m80k\u001b[38;5;8m)",
    );
    expect(splitStatusLineItems(line).map(texts)).toEqual([
      ["+3"],
      ["cache ", "37%", ","],
      ["in ", "5k"],
      ["out ", "6", ","],
      ["ctx ", "8% ", "(", "80k", ")"],
    ]);
  });

  it("keeps a line made only of items it could drop", () => {
    const line = [{ text: "~/repo ci@build-host", color: null, ...plain }];
    expect(splitStatusLineItems(line).map((item) => item.dropAt)).toEqual([0, 0]);
  });

  it("drops a version by its muted label, whatever the provider calls it", () => {
    const [line = []] = parseAnsiLines(
      "\u001b[38;5;8mfast \u001b[38;5;183moff\u001b[38;5;8m, v\u001b[38;5;183magy_acp_server_20260818_01_RC01",
    );
    expect(splitStatusLineItems(line).map((item) => item.dropAt)).toEqual([0, 1]);
  });

  it("gives a clock at the end of an item no extra comma", () => {
    const line = [{ text: "up 5s [9:05], v2", color: null, ...plain }];
    expect(splitStatusLineItems(line).map(texts)).toEqual([["up 5s", ","], ["[9:05]"], ["v2"]]);
  });
});

describe("expandStatusLineLabel", () => {
  it("writes out a muted label and leaves other text alone", () => {
    expect(expandStatusLineLabel({ text: "conx ", color: "#808080", ...plain })).toBe("context ");
    expect(expandStatusLineLabel({ text: "v", color: "#808080", ...plain })).toBe("version ");
    expect(expandStatusLineLabel({ text: "), 5h ", color: "#808080", ...plain })).toBe(
      "), 5h limit ",
    );
    expect(expandStatusLineLabel({ text: "in ", color: "#d7afff", ...plain })).toBeNull();
    expect(expandStatusLineLabel({ text: "style ", color: "#808080", ...plain })).toBeNull();
  });

  it("writes out the model name the built-in script shortened", () => {
    const model = { text: "O5.5 ", color: "#d7afff", ...plain };
    expect(expandStatusLineLabel(model, "Opus 5.5")).toBe("Opus 5.5 ");
    expect(expandStatusLineLabel(model, "Sol 6.2")).toBeNull();
    expect(expandStatusLineLabel(model)).toBeNull();
    // A name with nothing to shorten is not treated as a short form of itself.
    expect(expandStatusLineLabel({ ...model, text: "o" }, "o")).toBeNull();
  });
});

describe("reserveStatusLineText", () => {
  it.each([
    ["8%", "00%"],
    ["100%", "000%"],
    ["5s", "00s"],
    ["1d02h", "00d00h"],
    ["9m59s", "00m00s"],
    ["79.7k ", "00.0k "],
    ["(80k)", "(00k)"],
    ["6", "00"],
    ["999", "000"],
    ["1.0k", "00.0k"],
    ["101.3k", "000.0k"],
    ["+3 ", "+3 "],
    ["-120", "-120"],
    ["O5.5 medium", "O5.5 medium"],
    ["Opus 5.5", "Opus 5.5"],
    ["2.1.325", "2.1.325"],
    ["[21:41:07]", "[21:41:07]"],
  ])("reserves %s as %s", (text, reserved) => {
    expect(reserveStatusLineText({ text, color: "#d7afff", ...plain })).toBe(reserved);
  });

  it("leaves labels alone", () => {
    expect(reserveStatusLineText({ text: "5h ", color: "#808080", ...plain })).toBe("5h ");
  });
});

const context: ContextWindowSnapshot = {
  usedTokens: 341_000,
  totalProcessedTokens: null,
  maxTokens: 1_000_000,
  remainingTokens: 659_000,
  usedPercentage: 34.1,
  remainingPercentage: 65.9,
  inputTokens: 338_000,
  cachedInputTokens: 334_620,
  outputTokens: 21_400,
  reasoningOutputTokens: null,
  lastUsedTokens: null,
  lastInputTokens: null,
  lastCachedInputTokens: null,
  lastOutputTokens: null,
  lastReasoningOutputTokens: null,
  toolUses: null,
  durationMs: null,
  compactsAutomatically: true,
  autoCompactThreshold: null,
  cost: null,
  updatedAt: "2026-11-16T00:00:00.000Z",
};

describe("buildStatusLineInput", () => {
  const source: StatusLineInputSource = {
    threadId: "thread-1",
    cwd: "/home/user/code",
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-opus-5-5",
      options: [
        { id: "effort", value: "high" },
        { id: "fastMode", value: false },
      ],
    },
    providers: [
      {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: ProviderDriverKind.make("claudeAgent"),
        status: "ready",
        enabled: true,
        installed: true,
        auth: { status: "authenticated" },
        checkedAt: "2026-11-16T00:00:00.000Z",
        version: "2.1.311",
        models: [
          {
            slug: "claude-opus-5-5",
            name: "Claude Opus 5.5",
            isCustom: false,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
        usageLimits: {
          checkedAt: "2026-11-16T00:00:00.000Z",
          windows: [
            {
              id: "weekly-fable",
              kind: "weekly",
              label: "Fable",
              modelIds: ["claude-fable-5-2"],
              usedPercent: 90,
            },
            {
              id: "session",
              kind: "session",
              label: "5h",
              usedPercent: 47.4,
              resetsAt: "2026-11-16T02:01:00.000Z",
            },
            { id: "weekly", kind: "weekly", label: "7d", usedPercent: 43 },
          ],
        },
      },
    ],
    usageLimitSources: [],
    contextWindow: context,
    nowMs: Date.parse("2026-11-16T00:48:31.000Z"),
  };

  it("colors raw usage before rounding and ignores invalid branches even when unreachable", () => {
    const colors = (statusLineColorFunction: string) =>
      buildStatusLineStats({ ...source, statusLineColorFunction });
    const prefix = 'usage => usage <= 34.1 ? "#00ff00" : usage < 47.2 ? "#ff8800" : ';
    expect(colors(prefix + '"#ff0000"')).toMatchObject({
      customColor: "#00ff00",
      weekly: { customColor: "#ff8800" },
      fiveHour: { customColor: "#ff0000" },
    });
    expect(colors(prefix + "fetch()")).toEqual(buildStatusLineStats(source));
  });

  it("uses the selected Antigravity model's subscription pool for both limits", () => {
    const instanceId = ProviderInstanceId.make("antigravity");
    const input = {
      ...source,
      modelSelection: { instanceId, model: "gemini-4-neon" },
      providers: [
        {
          ...source.providers[0]!,
          instanceId,
          driver: ProviderDriverKind.make("antigravity"),
          usageLimits: {
            checkedAt: source.providers[0]!.checkedAt,
            windows: [
              { id: "3p-5h", kind: "session", label: "Claude/GPT", usedPercent: 0 },
              { id: "3p-weekly", kind: "weekly", label: "Claude/GPT", usedPercent: 0 },
              { id: "gemini-5h", kind: "session", label: "Gemini", usedPercent: 17 },
              { id: "gemini-weekly", kind: "weekly", label: "Gemini", usedPercent: 19 },
            ],
          },
        },
      ],
    } satisfies StatusLineInputSource;
    expect(buildStatusLineStats(input)).toMatchObject({
      fiveHour: { remainingPercent: 83 },
      weekly: { remainingPercent: 81 },
    });
    expect(buildStatusLineInput(input).rate_limits).toMatchObject({
      five_hour: { used_percentage: 17 },
      seven_day: { used_percentage: 19 },
    });
  });

  it("puts Gemini limits first for Antigravity even when falling back to unsorted instance limits", () => {
    const primaryId = ProviderInstanceId.make("antigravity");
    const secondaryId = ProviderInstanceId.make("antigravity-2");
    const sharedAuth = { ...source.providers[0]!.auth, email: "person@example.com" };
    const unsortedWindows = [
      { id: "3p-5h", kind: "session" as const, label: "Claude and GPT session", usedPercent: 0 },
      { id: "gemini-5h", kind: "session" as const, label: "Session", usedPercent: 34 },
      { id: "3p-weekly", kind: "weekly" as const, label: "Claude and GPT weekly", usedPercent: 0 },
      { id: "gemini-weekly", kind: "weekly" as const, label: "Weekly", usedPercent: 100 },
    ];
    const input = {
      ...source,
      modelSelection: { instanceId: primaryId, model: "default" },
      providers: [
        {
          ...source.providers[0]!,
          instanceId: primaryId,
          driver: ProviderDriverKind.make("antigravity"),
          auth: sharedAuth,
          usageLimits: {
            checkedAt: "2026-11-16T00:40:00.000Z",
            windows: unsortedWindows,
          },
        },
        {
          ...source.providers[0]!,
          instanceId: secondaryId,
          driver: ProviderDriverKind.make("antigravity"),
          auth: sharedAuth,
          usageLimits: {
            checkedAt: "2026-11-16T00:45:00.000Z",
            windows: unsortedWindows,
          },
        },
      ],
    } satisfies StatusLineInputSource;
    expect(
      buildStatusLineModelUsage(input)
        .find((provider) => provider.instanceId === primaryId)
        ?.limits.map((limit) => limit.id),
    ).toEqual(["gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly"]);
    expect(buildStatusLineStats(input)).toMatchObject({
      fiveHour: { remainingPercent: 66 },
      weekly: { remainingPercent: 0 },
    });
  });

  it("maps a thread onto Claude Code's status line fields", () => {
    const input = stampStatusLineInput(
      buildStatusLineInput(source),
      "2026-11-16T00:00:00.000Z",
      Date.parse("2026-11-16T00:48:31.000Z"),
    );
    expect(input).toEqual({
      session_id: "thread-1",
      cwd: "/home/user/code",
      workspace: { current_dir: "/home/user/code", project_dir: "/home/user/code" },
      model: { id: "claude-opus-5-5", display_name: "Opus 5.5" },
      effort: { level: "high" },
      fast_mode: false,
      version: "2.1.311",
      cost: { total_duration_ms: 2_911_000 },
      context_window: {
        context_window_size: 1_000_000,
        used_percentage: 34,
        remaining_percentage: 66,
        current_usage: { input_tokens: 341_000 },
        total_input_tokens: 338_000,
        total_output_tokens: 21_400,
      },
      prompt_cache: { hit_ratio: 0.99 },
      rate_limits: {
        five_hour: {
          used_percentage: 47,
          resets_at: Date.parse("2026-11-16T02:01:00.000Z") / 1000,
        },
        seven_day: { used_percentage: 43 },
      },
    });
  });

  it("uses only the selected proxy's account pool for both status line outputs", () => {
    const provider = source.providers[0]!;
    const origin = "http://127.0.0.1:8318";
    const endpoint = origin + "/team-a";
    const reset = "2026-11-16T02:01:00.000Z";
    const hub = {
      id: UsageLimitSourceId.make("proxy"),
      kind: "cliproxy" as const,
      label: "CLIProxyAPI",
      origin,
      endpoint,
      checkedAt: provider.checkedAt,
      accounts: [30, 70].map((usedPercent, index) => ({
        id: String(index),
        driver: provider.driver,
        plan: index === 0 ? "Claude Pro Subscription" : "Claude Ultra Subscription",
        usageLimits: {
          checkedAt: provider.checkedAt,
          windows: [
            {
              id: "five_hour",
              kind: "session" as const,
              label: "Session",
              usedPercent,
              resetsAt: reset,
              windowDurationMins: 180,
              burnRatePercentPerSecond: (10 + index * 10) / 3_600,
              burnRateInterval: {
                elapsedMs: 60 * 60_000,
                previousRate: (10 + index * 10) / 3_600,
                observedRate: 0,
              },
            },
            {
              id: "seven_day",
              kind: "weekly" as const,
              label: "Weekly",
              usedPercent: index === 0 ? 20 : 75,
            },
          ],
        },
      })),
    };
    const routed = {
      ...source,
      nowMs: Date.parse(reset) - 60 * 60_000,
      providers: [{ ...provider, auth: { ...provider.auth, endpoint } }],
      usageLimitSources: [
        { ...hub, id: UsageLimitSourceId.make("other-proxy"), endpoint: origin + "/team-b" },
        hub,
      ],
    };

    expect(buildStatusLineModelUsage(routed)[0]?.limits).toEqual([
      {
        id: "five_hour",
        label: "Session",
        scope: [],
        remainingPercent: 50,
        projectedRemainingPercent: 35,
        resetsAtMs: Date.parse(reset),
        burnRatePercentPerSecond: 15 / 3_600,
      },
      {
        id: "seven_day",
        label: "Weekly",
        scope: [],
        targetPercentPerHour: null,
        remainingPercent: 30,
        projectedRemainingPercent: null,
        resetsAtMs: null,
      },
      {
        id: "weekly-fable",
        label: "Fable",
        scope: ["claude-fable-5-2"],
        targetPercentPerHour: null,
        remainingPercent: 10,
        projectedRemainingPercent: null,
        resetsAtMs: null,
      },
    ]);
    expect(buildStatusLineStats(routed)).toMatchObject({
      fiveHour: {
        remainingPercent: 50,
        projectedRemainingPercent: 35,
        resetsAtMs: Date.parse(reset),
      },
      weekly: { remainingPercent: 30, resetsAtMs: null },
    });
    expect(buildStatusLineInput(routed).rate_limits).toEqual({
      five_hour: { used_percentage: 50, resets_at: Date.parse(reset) / 1000 },
      seven_day: { used_percentage: 70 },
    });
    const fastSmoothing = {
      ...routed,
      statusLineSessionBurnTauMinutes: 15,
      statusLineWeeklyBurnTauMinutes: 720,
      usageLimitSources: [
        {
          ...hub,
          accounts: hub.accounts.map((account) => ({
            ...account,
            usageLimits: {
              ...account.usageLimits,
              windows: account.usageLimits.windows.map((window) =>
                window.kind === "weekly"
                  ? {
                      ...window,
                      resetsAt: reset,
                      burnRateInterval: {
                        elapsedMs: 720 * 60_000,
                        previousRate: 40 / 3_600,
                        observedRate: 0,
                      },
                    }
                  : window,
              ),
            },
          })),
        },
      ],
    };
    const slowSession = { ...fastSmoothing, statusLineSessionBurnTauMinutes: 120 };
    const slowWeekly = { ...fastSmoothing, statusLineWeeklyBurnTauMinutes: 2880 };
    const projected = (input: typeof fastSmoothing) => {
      const { fiveHour, weekly } = buildStatusLineStats(input);
      return [fiveHour?.projectedRemainingPercent, weekly?.projectedRemainingPercent];
    };
    expect(projected(fastSmoothing)).toEqual([50, 15]);
    expect(projected(slowSession)).toEqual([41, 15]);
    expect(projected(slowWeekly)).toEqual([50, -1]);
    expect(
      buildStatusLineModelUsage(slowWeekly)[0]
        ?.limits.slice(0, 2)
        .map((limit) => limit.projectedRemainingPercent),
    ).toEqual(projected(slowWeekly));
    const incompleteTiers = {
      ...routed,
      usageLimitSources: [
        {
          ...hub,
          accounts: hub.accounts.map((account, index) => ({
            ...account,
            email: index === 0 ? "alice@example.com" : "bob@example.com",
            plan: index === 0 ? account.plan : "Claude Subscription",
            usageLimits: {
              ...account.usageLimits,
              windows: account.usageLimits.windows.map((window) =>
                window.kind === "weekly" ? { ...window, usedPercent: 25 + index * 50 } : window,
              ),
            },
          })),
        },
      ],
    };
    expect(buildStatusLineStats(incompleteTiers)).toMatchObject({
      weekly: null,
      weeklyAccounts: [
        { label: null, remainingPercent: 75 },
        { label: null, remainingPercent: 25 },
      ],
    });
    expect(buildStatusLineInput(incompleteTiers).rate_limits).toEqual({
      five_hour: { used_percentage: 50, resets_at: Date.parse(reset) / 1000 },
    });
    expect(buildStatusLineModelUsage(incompleteTiers)[0]?.limits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "Weekly", remainingPercent: 75 }),
        expect.objectContaining({ label: "Weekly", remainingPercent: 25 }),
      ]),
    );
    const nearlySpent = buildStatusLineStats({
      ...routed,
      showSessionDepletionRatio: true,
      usageLimitSources: [
        {
          ...hub,
          accounts: hub.accounts.map((account, index) => ({
            ...account,
            usageLimits: {
              ...account.usageLimits,
              windows: account.usageLimits.windows.map((window) =>
                window.kind === "session"
                  ? {
                      ...window,
                      usedPercent: 99 + index,
                      burnRatePercentPerSecond: 0.25 / 3_600,
                    }
                  : window,
              ),
            },
          })),
        },
      ],
    }).fiveHour!;
    expect(nearlySpent.remainingPercent).toBe(1);
    expect(nearlySpent.depletionRatioPercent).toBe(50);
    expect(statusLineQuotaColorPercent(nearlySpent, routed.nowMs)).toBeCloseTo(20);
    expect(
      buildStatusLineStats({ ...source, usageLimitSources: routed.usageLimitSources }).weekly,
    ).toMatchObject({ remainingPercent: 57 });
    expect(
      buildStatusLineStats({ ...routed, usageLimitSources: [routed.usageLimitSources[0]!] }).weekly,
    ).toMatchObject({ remainingPercent: 57 });
    const staggered = hub.accounts.map((account, index) => ({
      ...account,
      usageLimits: {
        ...account.usageLimits,
        windows: account.usageLimits.windows.map((window) =>
          window.kind === "session"
            ? {
                ...window,
                usedPercent: 30,
                resetsAt: DateTime.formatIso(
                  DateTime.makeUnsafe(Date.parse(reset) + index * 45 * 60_000),
                ),
              }
            : window,
        ),
      },
    }));
    expect(
      buildStatusLineStats({
        ...routed,
        nowMs: Date.parse(reset) - 90 * 60_000,
        usageLimitSources: [{ ...hub, accounts: staggered }],
      }).fiveHour,
    ).toEqual({
      remainingPercent: 70,
      projectedRemainingPercent: 48,
      resetsAtMs: Date.parse(reset),
      burnRatePercentPerSecond: 15 / 3_600,
    });
    const accountsAfterReset = hub.accounts.map((account, index) => ({
      ...account,
      usageLimits: {
        ...account.usageLimits,
        windows: account.usageLimits.windows.map((window) =>
          index === 0 && window.kind === "session"
            ? { ...window, resetsAt: provider.checkedAt }
            : window,
        ),
      },
    }));
    expect(
      buildStatusLineStats({
        ...routed,
        usageLimitSources: [{ ...hub, accounts: accountsAfterReset }],
      }).fiveHour,
    ).toEqual({
      remainingPercent: 30,
      projectedRemainingPercent: 10,
      resetsAtMs: Date.parse(reset),
      burnRatePercentPerSecond: 20 / 3_600,
    });

    const weeklyOnly = hub.accounts.map((account) => ({
      ...account,
      usageLimits: {
        ...account.usageLimits,
        windows: account.usageLimits.windows.filter((window) => window.kind === "weekly"),
      },
    }));
    expect(
      buildStatusLineStats({
        ...routed,
        usageLimitSources: [{ ...hub, accounts: weeklyOnly }],
      }),
    ).toMatchObject({
      fiveHour: { remainingPercent: 53, resetsAtMs: Date.parse(reset) },
      weekly: { remainingPercent: 30, resetsAtMs: null },
    });
  });

  it("identifies generic hub plans from native logins without mixing quota routes or workspaces", () => {
    const { usageLimits: _usageLimits, ...provider } = source.providers[0]!;
    const providerRoute = "http://127.0.0.1:8318/team-a";
    const reset = "2026-11-20T00:00:00.000Z";
    const native = (id: string, label: string, type: string, workspaceId: string) => ({
      ...provider,
      instanceId: ProviderInstanceId.make(id),
      auth: { ...provider.auth, email: `${id}@example.com`, label, type, workspaceId },
    });
    const pro = native("pro", "Claude Pro Subscription", "pro", "workspace-pro");
    const proxied = {
      ...provider,
      checkedAt: "2026-11-16T00:01:00.000Z",
      auth: {
        ...pro.auth,
        type: "customEndpoint",
        label: "Custom API endpoint",
        endpoint: providerRoute,
      },
    };
    const ultra = {
      ...native("ultra", "Claude Ultra Subscription", "max20", "workspace-ultra"),
      usageLimits: {
        checkedAt: provider.checkedAt,
        windows: [],
        unavailable: { reason: "probeFailed" as const },
      },
    };
    const accounts = [pro, ultra].map((login, index) => ({
      id: login.instanceId,
      driver: login.driver,
      email: login.auth.email,
      plan: "Claude Subscription",
      usageLimits: {
        checkedAt: provider.checkedAt,
        windows: [
          {
            id: "seven_day",
            kind: "weekly" as const,
            label: "Weekly",
            usedPercent: index === 0 ? 20 : 80,
            resetsAt: reset,
            burnRatePercentPerSecond: 0.001,
          },
          {
            id: "five_hour",
            kind: "session" as const,
            label: "Session",
            usedPercent: index === 0 ? 10 : 50,
            resetsAt: reset,
          },
        ],
      },
    }));
    const hub = {
      id: UsageLimitSourceId.make("quota-hub"),
      kind: "cliproxy" as const,
      label: "Accounts",
      checkedAt: provider.checkedAt,
      providerRoute,
      endpoint: "http://127.0.0.1:8838",
      accounts,
    };
    const routed = { ...source, providers: [proxied, pro, ultra], usageLimitSources: [hub] };
    expect(buildStatusLineStats(routed).weekly).toMatchObject({ remainingPercent: 25 });
    expect(
      buildStatusLineStats({
        ...routed,
        usageLimitSources: [{ ...hub, providerRoute: providerRoute + "/other" }],
      }).weekly,
    ).toBeNull();

    const ambiguous = {
      ...routed,
      providers: [
        ...routed.providers,
        {
          ...ultra,
          instanceId: ProviderInstanceId.make("other-workspace"),
          auth: { ...ultra.auth, workspaceId: "other-workspace" },
        },
      ],
    };
    expect(buildStatusLineStats(ambiguous).weekly).toBeNull();
    expect(buildStatusLineModelUsage(ambiguous)[0]?.limits).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: "Weekly", remainingPercent: 80 }),
        expect.objectContaining({ label: "Weekly", remainingPercent: 20 }),
      ]),
    );

    const [proAccount, ultraAccount] = accounts;
    const staleUltra = {
      ...ultraAccount!,
      usageLimits: {
        ...ultraAccount!.usageLimits,
        windows: [
          {
            ...ultraAccount!.usageLimits.windows[0]!,
            resetsAt: provider.checkedAt,
            usedPercent: 100,
          },
          ultraAccount!.usageLimits.windows[1]!,
        ],
      },
    };
    const stale = {
      ...routed,
      usageLimitSources: [{ ...hub, accounts: [proAccount!, staleUltra] }],
    };
    expect(buildStatusLineStats(stale).weekly).toMatchObject({
      remainingPercent: 7,
      resetsAtMs: Date.parse(reset),
      projectedRemainingPercent: null,
    });
    expect(buildStatusLineStats(stale).fiveHour).toMatchObject({ remainingPercent: 70 });
    expect(buildStatusLineInput(stale).rate_limits).toMatchObject({
      seven_day: { used_percentage: 93, resets_at: Date.parse(reset) / 1000 },
    });
  });

  it("binds a quota adapter only to its explicit provider route", () => {
    const provider = source.providers[0]!;
    const providerRoute = "http://127.0.0.1:8318";
    const endpoint = "http://127.0.0.1:8838";
    const { usageLimits, ...providerWithoutLimits } = provider;
    const adapter = {
      id: UsageLimitSourceId.make("claude-local-quota"),
      kind: "cliproxy" as const,
      label: "Claude quota adapter",
      origin: endpoint,
      endpoint,
      checkedAt: provider.checkedAt,
      accounts: [
        {
          id: "claude-quota",
          driver: provider.driver,
          usageLimits: {
            ...usageLimits!,
            windows: usageLimits!.windows.map((window) =>
              window.id === "weekly" ? { ...window, id: "seven_day" } : window,
            ),
          },
        },
      ],
    };
    const withAdapter = (route: string, explicitRoute?: string): StatusLineInputSource => ({
      ...source,
      providers: [{ ...providerWithoutLimits, auth: { ...provider.auth, endpoint: route } }],
      usageLimitSources: [
        { ...adapter, ...(explicitRoute === undefined ? {} : { providerRoute: explicitRoute }) },
      ],
    });

    const associated = withAdapter(providerRoute, providerRoute);
    expect(buildStatusLineStats(associated)).toMatchObject({
      fiveHour: { remainingPercent: 53, resetsAtMs: Date.parse("2026-11-16T02:01:00.000Z") },
      weekly: { remainingPercent: 57, resetsAtMs: null },
    });
    expect(buildStatusLineInput(associated).rate_limits).toMatchObject({
      five_hour: { used_percentage: 47 },
      seven_day: { used_percentage: 43 },
    });
    for (const unmatched of [
      withAdapter(providerRoute),
      withAdapter(providerRoute + "/unrelated", providerRoute),
      withAdapter(endpoint, providerRoute),
    ]) {
      expect(buildStatusLineStats(unmatched)).toMatchObject({ fiveHour: null, weekly: null });
    }
    const codex = ProviderInstanceId.make("codex");
    const codexDriver = ProviderDriverKind.make("codex");
    expect(
      buildStatusLineStats({
        ...associated,
        modelSelection: { instanceId: codex, model: "gpt-6.2-sol" },
        providers: [
          {
            ...providerWithoutLimits,
            instanceId: codex,
            driver: codexDriver,
            auth: { ...provider.auth, endpoint: providerRoute },
          },
        ],
        usageLimitSources: [
          ...associated.usageLimitSources,
          {
            ...adapter,
            id: UsageLimitSourceId.make("codex-hub"),
            origin: providerRoute,
            endpoint: providerRoute,
            accounts: adapter.accounts.map((account) => ({ ...account, driver: codexDriver })),
          },
        ],
      }).weekly,
    ).toEqual({
      remainingPercent: 57,
      projectedRemainingPercent: null,
      resetsAtMs: null,
      targetPercentPerHour: null,
    });
  });

  it("lists every enabled provider's models and keeps their limits separate", () => {
    const claude = source.providers[0]!;
    const codex = {
      ...claude,
      instanceId: ProviderInstanceId.make("codex"),
      driver: ProviderDriverKind.make("codex"),
      displayName: "Work Codex",
      models: [{ ...claude.models[0]!, slug: "gpt-6.2-sol", name: "GPT-6.2 Sol" }],
      usageLimits: { checkedAt: claude.checkedAt, windows: [] },
    };
    const usage = buildStatusLineModelUsage({
      ...source,
      providers: [claude, codex, { ...codex, enabled: false }],
    });

    expect(usage).toMatchObject([
      { name: "Claude", models: ["Claude Opus 5.5"], limits: [{ id: "weekly-fable" }, {}, {}] },
      { name: "Work Codex", models: ["GPT-6.2 Sol"], limits: [] },
    ]);
  });

  it.each([
    [0, 150, 0, 100, 100],
    [25.1, 150, 4, 75, 65],
    [30, 225, 28, 70, -35],
    [44, 150, undefined, 56, null],
    [55, 0, 12, 45, null],
    [55, 150, 0, 45, 45],
  ] as const)(
    "projects %s%% spent with %s minutes left and a smoothed burn of %s%% per hour",
    (usedPercent, minutesToReset, hourlyBurn, remainingPercent, projectedRemainingPercent) => {
      const provider = source.providers[0]!;
      const stats = buildStatusLineStats({
        ...source,
        showSessionDepletionRatio: true,
        providers: [
          {
            ...provider,
            usageLimits: {
              checkedAt: provider.checkedAt,
              windows: [
                {
                  id: "session",
                  kind: "session",
                  label: "5h",
                  usedPercent,
                  windowDurationMins: 300,
                  ...(hourlyBurn === undefined
                    ? {}
                    : { burnRatePercentPerSecond: hourlyBurn / 3_600 }),
                  resetsAt: DateTime.formatIso(
                    DateTime.makeUnsafe(source.nowMs + minutesToReset * 60_000),
                  ),
                },
              ],
            },
          },
        ],
      });
      expect(stats.fiveHour).toMatchObject({ remainingPercent, projectedRemainingPercent });
      if (hourlyBurn === undefined || minutesToReset === 0) {
        expect(stats.fiveHour?.depletionRatioPercent).toBeUndefined();
      }
    },
  );

  it.each([
    [25, 10, 65, 13],
    [50, 50, 0, 100],
    [60, 60, -20, 150],
    [0, 0, 100, 0],
    [100, 100, -100, undefined],
  ] as const)(
    "reports independent depletion ratios for %s%% spent and %s%% forecast burn",
    (usedPercent, projectedBurn, projected, ratio) => {
      const provider = source.providers[0]!;
      const ratioSource = {
        ...source,
        providers: [
          {
            ...provider,
            usageLimits: {
              checkedAt: provider.checkedAt,
              windows: [
                {
                  id: "session",
                  kind: "session" as const,
                  label: "5h",
                  usedPercent,
                  windowDurationMins: 300,
                  burnRatePercentPerSecond: projectedBurn / (150 * 60),
                  resetsAt: DateTime.formatIso(DateTime.makeUnsafe(source.nowMs + 150 * 60_000)),
                },
                {
                  id: "weekly",
                  kind: "weekly" as const,
                  label: "7d",
                  usedPercent,
                  windowDurationMins: 10_080,
                  burnRatePercentPerSecond: projectedBurn / (5_040 * 60),
                  resetsAt: DateTime.formatIso(DateTime.makeUnsafe(source.nowMs + 5_040 * 60_000)),
                },
              ],
            },
          },
        ],
      };
      const defaults = buildStatusLineStats(ratioSource);
      expect(defaults.fiveHour?.depletionRatioPercent).toBeUndefined();
      expect(defaults.weekly?.depletionRatioPercent).toBeUndefined();

      const sessionOnly = buildStatusLineStats({
        ...ratioSource,
        showSessionDepletionRatio: true,
      });
      expect(sessionOnly.fiveHour?.projectedRemainingPercent).toBe(projected);
      expect(sessionOnly.fiveHour?.depletionRatioPercent).toBe(ratio);
      expect(sessionOnly.weekly?.depletionRatioPercent).toBeUndefined();

      const weeklyOnly = buildStatusLineStats({
        ...ratioSource,
        showWeeklyDepletionRatio: true,
      });
      expect(weeklyOnly.weekly?.projectedRemainingPercent).toBe(projected);
      expect(weeklyOnly.weekly?.depletionRatioPercent).toBe(ratio);
      expect(weeklyOnly.fiveHour?.depletionRatioPercent).toBeUndefined();
    },
  );

  it("never takes a scoped Claude weekly window, such as Fable's, for the main one", () => {
    const provider = source.providers[0]!;
    const limits = provider.usageLimits!;
    const fable = {
      id: "seven_day_fable",
      kind: "weekly" as const,
      label: "Weekly · Fable",
      usedPercent: 80,
    };
    const withFable = {
      ...source,
      providers: [{ ...provider, usageLimits: { ...limits, windows: [fable, ...limits.windows] } }],
    };
    expect(buildStatusLineStats(withFable).weekly).toMatchObject({ remainingPercent: 57 });
    const onlyFable = {
      ...source,
      providers: [{ ...provider, usageLimits: { ...limits, windows: [fable] } }],
    };
    expect(buildStatusLineStats(onlyFable).weekly).toBeNull();
    expect(buildStatusLineInput(onlyFable)).not.toHaveProperty("rate_limits");
  });

  it("colors weekly quotas by remaining usage or the target while keeping quota pace", () => {
    const provider = source.providers[0]!;
    const usageLimits = {
      checkedAt: provider.checkedAt,
      windows: [
        {
          id: "weekly",
          kind: "weekly" as const,
          label: "Weekly",
          usedPercent: 20,
          resetsAt: DateTime.formatIso(DateTime.makeUnsafe(source.nowMs + 3_600_000)),
          burnRatePercentPerSecond: 2 / 3_600,
        },
      ],
    };
    const input = {
      ...source,
      showWeeklyDepletionRatio: true,
      providers: [{ ...provider, usageLimits }],
    };
    const weekly = buildStatusLineStats(input).weekly!;
    expect(statusLineQuotaColorPercent(weekly, source.nowMs)).toBe(20);
    expect(weekly).toMatchObject({ projectedRemainingPercent: 78, depletionRatioPercent: 3 });

    const targeted = { ...input, statusLineWeeklyTargetPercentPerHour: 2 };
    const limit = buildStatusLineModelUsage(targeted)[0]!.limits[0]!;
    expect(statusLineQuotaColorPercent(limit, source.nowMs)).toBe(50);
    expect(limit.depletionRatioPercent).toBe(weekly.depletionRatioPercent);
    expect(buildStatusLineStats(targeted).weekly?.targetPercentPerHour).toBe(2);
  });

  it("switches estimators and decays idle EMA with at most one estimated point", () => {
    const provider = source.providers[0]!;
    const minute = 60_000;
    const toIso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
    const window = {
      id: "weekly",
      kind: "weekly" as const,
      label: "Weekly",
      usedPercent: 20,
      resetsAt: toIso(source.nowMs + 6 * 24 * 60 * minute),
      burnRatePercentPerSecond: 0.01,
      burnRateSampledAtMs: source.nowMs - 30 * minute,
      burnEstimate: {
        checkpointAtMs: source.nowMs - 30 * minute,
        homuUsedPercent: 0.4,
        unexplainedRatePercentPerSecond: 0.001,
      },
      meterHistory: [
        { atMs: source.nowMs - 90 * minute, usedPercent: 10 },
        { atMs: source.nowMs - 30 * minute, usedPercent: 20 },
      ],
    };
    const input = {
      ...source,
      providers: [
        { ...provider, usageLimits: { checkedAt: provider.checkedAt, windows: [window] } },
      ],
      statusLineWeeklyBurnTauMinutes: 30,
    };
    const weekly = buildStatusLineStats(input).weekly!;
    expect(weekly.remainingPercent).toBe(79);
    expect(weekly.burnRatePercentPerSecond).toBeCloseTo(
      0.01 * Math.exp(-1) + (1 - Math.exp(-1)) / 1800,
    );
    const sliding = buildStatusLineStats({
      ...input,
      statusLineWeeklyRateEstimator: { kind: "sliding", minutes: 60 },
    }).weekly!;
    expect(sliding.burnRatePercentPerSecond).toBeCloseTo(11 / 3600);
    const withoutObservedHistory = buildStatusLineStats({
      ...input,
      providers: [
        {
          ...input.providers[0]!,
          usageLimits: {
            checkedAt: provider.checkedAt,
            windows: [
              {
                ...window,
                meterHistory: [
                  { atMs: source.nowMs - 24 * 60 * minute, usedPercent: 0 },
                  window.meterHistory[1]!,
                ],
              },
            ],
          },
        },
      ],
      statusLineWeeklyRateEstimator: { kind: "sliding", minutes: 60 },
    }).weekly!;
    expect(withoutObservedHistory.burnRatePercentPerSecond).toBeUndefined();
    const reset = buildStatusLineStats({
      ...input,
      statusLineWeeklyRateEstimator: { kind: "reset" },
    }).weekly!;
    expect(reset.burnRatePercentPerSecond).toBeCloseTo(21 / (24 * 3600));
    expect(buildStatusLineInput(input).rate_limits).toMatchObject({
      seven_day: { used_percentage: 20 },
    });
  });

  it("weights grouped account usage by API-equivalent weekly allowances", () => {
    const provider = source.providers[0]!;
    const driver = ProviderDriverKind.make("codex");
    const endpoint = "http://localhost:8317";
    const instanceId = ProviderInstanceId.make("codex");
    const reset = DateTime.formatIso(DateTime.makeUnsafe(source.nowMs + 3_600_000));
    const grouped = buildStatusLineStats({
      ...source,
      providers: [{ ...provider, instanceId, driver, auth: { endpoint, status: "authenticated" } }],
      usageLimitSources: [
        {
          id: UsageLimitSourceId.make("proxy"),
          kind: "cliproxy",
          label: "Proxy",
          endpoint,
          checkedAt: provider.checkedAt,
          accounts: [20, 80].map((usedPercent, index) => ({
            id: String(index),
            driver,
            plan: index === 0 ? "ChatGPT Pro 100 Subscription" : "ChatGPT Edu Plus Subscription",
            usageLimits: {
              checkedAt: provider.checkedAt,
              windows: [
                { id: "weekly", kind: "weekly", label: "Weekly", usedPercent, resetsAt: reset },
              ],
            },
          })),
        },
      ],
      statusLineCustomBars: [
        {
          id: "group",
          label: "Group",
          visible: true,
          showQuotaPace: true,
          targetPercentPerHour: null,
          source: {
            type: "usage",
            scope: { kind: "provider", providerInstanceId: instanceId },
            basis: "percentages",
            window: { kind: "ema" },
          },
        },
      ],
    });
    expect(grouped.customBars?.[0]?.usedPercent).toBeCloseTo((20 * 573 + 80 * 60) / (573 + 60));
  });

  it("builds custom bars from tracked quota and reported metric values", () => {
    const stats = buildStatusLineStats({
      ...source,
      statusLineCustomBars: [
        {
          id: "quota",
          visible: true,
          showQuotaPace: true,
          label: "Fable",
          targetPercentPerHour: null,
          source: {
            type: "quota",
            providerInstanceId: source.providers[0]!.instanceId,
            limitId: "weekly-fable",
          },
        },
        {
          id: "metric",
          visible: true,
          showQuotaPace: true,
          label: "Build minutes",
          targetPercentPerHour: 4,
          source: { type: "metric", key: "build" },
        },
        {
          id: "missing",
          visible: true,
          showQuotaPace: true,
          label: "Missing",
          targetPercentPerHour: null,
          source: { type: "metric", key: "toString" },
        },
      ],
      statusLineMetricsSample: {
        metrics: { build: { remainingPercent: 32, burnRatePercentPerHour: 4 } },
        metricsAtMs: source.nowMs,
        customStarts: undefined,
      },
    });
    expect(stats.customBars).toMatchObject([
      { id: "quota", label: "Fable", remainingPercent: 10 },
      { id: "metric", label: "Build minutes", remainingPercent: 32, resetsAtMs: null },
      { id: "missing", label: "Missing", remainingPercent: null },
    ]);
    expect(statusLineQuotaColorPercent(stats.customBars![1]!, source.nowMs)).toBe(50);
  });

  it("keeps the last good metrics through failed polls and marks them stale", () => {
    const good = nextStatusLineMetricsSample(
      null,
      {
        metrics: {
          live: { remainingPercent: 32 },
          silent: { remainingPercent: 8, stale: true, observedAt: "2026-11-15T20:00:00.000Z" },
        },
        customStarts: { group: "2026-11-15T00:00:00.000Z" },
      },
      source.nowMs,
    );
    const failed = nextStatusLineMetricsSample(good, {}, source.nowMs + 60_000);
    expect(failed).toEqual(good);
    const late = { metrics: { live: { remainingPercent: 90 } } };
    expect(nextStatusLineMetricsSample(good, late, source.nowMs - 1)).toEqual(good);
    const failedFirst = nextStatusLineMetricsSample(null, {}, source.nowMs);
    expect(nextStatusLineMetricsSample(failedFirst, late, source.nowMs - 1)).toMatchObject(late);
    const bars = (nowMs: number) =>
      buildStatusLineStats({
        ...source,
        nowMs,
        statusLineCustomBars: ["live", "silent"].map((key) => ({
          id: key,
          visible: true,
          showQuotaPace: true,
          label: key,
          targetPercentPerHour: null,
          source: { type: "metric", key },
        })),
        statusLineMetricsSample: failed,
      }).customBars;
    const silent = {
      remainingPercent: 8,
      stale: { updatedAtMs: Date.parse("2026-11-15T20:00:00.000Z") },
    };
    expect(bars(source.nowMs + 60_000)?.[0]).not.toHaveProperty("stale");
    expect(bars(source.nowMs + 60_000)?.[1]).toMatchObject(silent);
    expect(bars(source.nowMs + 11 * 60_000)).toMatchObject([
      { remainingPercent: 32, stale: { updatedAtMs: source.nowMs } },
      silent,
    ]);
  });

  it("gives a client the same facts to draw itself", () => {
    expect(buildStatusLineStats(source)).toEqual({
      modelName: "Opus 5.5",
      effort: "high",
      fastMode: false,
      version: "2.1.311",
      threadWeeklyUsage: null,
      threadWeeklyUsagePartial: false,
      apiTime: null,
      outputStyle: null,
      cwd: "/home/user/code",
      contextPercent: 34.1,
      contextTokens: 341_000,
      contextMaxTokens: 1_000_000,
      fiveHour: {
        remainingPercent: 53,
        projectedRemainingPercent: null,
        resetsAtMs: Date.parse("2026-11-16T02:01:00.000Z"),
        usedPercent: 47.4,
      },
      weekly: {
        remainingPercent: 57,
        projectedRemainingPercent: null,
        resetsAtMs: null,
        targetPercentPerHour: null,
      },
      weeklyAccounts: [],
      cachePercent: 99,
      inputTokens: 338_000,
      outputTokens: 21_400,
    });
  });

  it("shows 5-hour usage only when it is reported and the dial is allowed", () => {
    const provider = source.providers[0]!;
    const limits = provider.usageLimits!;
    const weeklyOnly = {
      ...source,
      providers: [
        {
          ...provider,
          usageLimits: {
            ...limits,
            windows: limits.windows.filter(({ kind }) => kind === "weekly"),
          },
        },
      ],
    };
    const defaults = buildStatusLineStats(source);
    expect(defaults.fiveHour).toMatchObject({ remainingPercent: 53 });
    expect(buildStatusLineStats(weeklyOnly)).toEqual({ ...defaults, fiveHour: null });

    const hidden = { ...source, hideSessionLimit: true, showSessionDepletionRatio: true };
    expect(buildStatusLineStats(hidden)).toEqual({ ...defaults, fiveHour: null });
    expect(buildStatusLineInput(hidden)).toEqual(buildStatusLineInput(source));
  });
});

describe("formatStatusLineTokens", () => {
  it.each([
    [588, "588"],
    [1_000, "1k"],
    [68_800, "68.8k"],
    [99_960, "100k"],
    [341_000, "341k"],
    [999_600, "1M"],
    [1_234_567, "1.2M"],
  ])("%d is %s", (tokens, text) => {
    expect(formatStatusLineTokens(tokens)).toBe(text);
  });
});

describe("formatStatusLineSpan", () => {
  it.each([
    [59_000, "0m"],
    [48 * 60_000, "48m"],
    [108 * 60_000, "1h48m"],
    [(2 * 1440 + 4 * 60 + 59) * 60_000, "2d04h"],
  ])("%d ms is %s", (ms, text) => {
    expect(formatStatusLineSpan(ms)).toBe(text);
  });
});

describe("statusLineModelName", () => {
  it.each([
    ["Claude Opus 5.5", "Opus 5.5"],
    ["GPT-6.1-Sol", "Sol 6.1"],
    ["GPT-6-Astra", "Astra 6"],
    ["claude-fable-5-2", "fable 5 2"],
  ])("%s becomes %s", (name, expected) => {
    expect(statusLineModelName(name)).toBe(expected);
  });
});

describe("status line presentation", () => {
  it("interpolates usage colors and gives cache misses their own scale", () => {
    const mix = (from: string, to: string, amount: number) => [from, to, amount].join(":");
    const colors = ["green", "yellow", "red"] as const;
    expect(statusLineColorMix(24.5, colors, mix)).toBe("green:yellow:0.49");
    expect(statusLineColorMix(50, colors, mix)).toBe("yellow");
    expect(statusLineColorMix(75, colors, mix)).toBe("yellow:red:0.5");
    expect([0, 25, 50, 75, 100].map(statusLineUsageHue)).toEqual([120, 90, 60, 30, 0]);
    expect([100, 99, 98, 94, 90, 70].map(statusLineCacheRisk)).toEqual([0, 25, 50, 75, 100, 100]);
  });

  it("interpolates native theme colors with an eight-digit hex endpoint", () => {
    expect(statusLineNativeColorMix("#047857", "#ffdad6ff", 0.5)).toBe("rgb(130, 169, 151)");
  });

  it.each([
    [0, 0],
    [0.025, 20],
    [0.05, 50],
    [0.1, 90],
  ] as const)("colors a burn rate of %s as risk %s", (burnRatePercentPerSecond, risk) => {
    const limit = {
      remainingPercent: 50,
      projectedRemainingPercent: -80,
      resetsAtMs: 1_000_000,
      burnRatePercentPerSecond,
    };
    expect(statusLineBurnRisk(limit, 0)).toBeCloseTo(risk);
    expect(statusLineQuotaColorPercent(limit, 0)).toBeCloseTo(risk);
    expect(statusLineBurnRisk(limit, 1_000_000)).toBe(0);
    expect(statusLineQuotaColorPercent(limit, 1_000_000)).toBe(50);
    expect(statusLineBurnRisk({ ...limit, remainingPercent: 0 }, 0)).toBe(100);
  });

  it.each([
    [null, null, 99],
    [1_000_000, null, 99],
    [1_000_000, -20, 99],
  ] as const)(
    "colors an unmeasured quota with reset %s and projected remainder %s as %s",
    (resetsAtMs, projectedRemainingPercent, colorPercent) => {
      const limit = { remainingPercent: 1, projectedRemainingPercent, resetsAtMs };
      expect(statusLineQuotaColorPercent(limit, 0)).toBe(colorPercent);
      expect(statusLineBurnRisk(limit, 0)).toBe(0);
    },
  );

  it("preserves the slope at a 100% depletion ratio", () => {
    const limit = { remainingPercent: 50, projectedRemainingPercent: null, resetsAtMs: 1_000_000 };
    const before = statusLineBurnRisk({ ...limit, burnRatePercentPerSecond: 0.04995 }, 0);
    const after = statusLineBurnRisk({ ...limit, burnRatePercentPerSecond: 0.05005 }, 0);
    expect((50 - before) / 0.1).toBeCloseTo(0.5, 3);
    expect((after - 50) / 0.1).toBeCloseTo(0.5, 3);
  });

  it("shortens labels before it drops 5h and retains weekly first", () => {
    const core = { full: 100, compact: 85 };
    const items = [
      { id: "weekly", full: 55, compact: 45 },
      { id: "fiveHour", full: 50 },
      { id: "cost", full: 40 },
    ] as const;
    expect(fitStatusLineItems(245, core, items)).toEqual({
      compact: false,
      visible: new Set(["weekly", "fiveHour", "cost"]),
    });
    expect(fitStatusLineItems(220, core, items)).toEqual({
      compact: true,
      visible: new Set(["weekly", "fiveHour", "cost"]),
    });
    // 5h no longer fits, but cost after it still does.
    expect(fitStatusLineItems(175, core, items)).toEqual({
      compact: true,
      visible: new Set(["weekly", "cost"]),
    });
    expect(fitStatusLineItems(140, core, items)).toEqual({
      compact: true,
      visible: new Set(["weekly"]),
    });
    expect([
      parseStatusLineBurnTau(""),
      parseStatusLineBurnTau(" 12.5 "),
      parseStatusLineBurnTau("0"),
    ]).toEqual([null, 12.5, null]);
  });

  it("formats quota estimates and keeps API-equivalent cost available to custom commands", () => {
    const accounting = {
      apiCostUsd: 10,
      subscriptionCostUsd: 0.32,
      partial: false,
      apiDurationMs: 100,
      outputStyle: "default",
    };
    expect(formatStatusLineWeeklyUsage(accounting)).toBeNull();
    expect(formatStatusLineWeeklyUsage({ ...accounting, weeklyUsagePercent: [2.04, 2.04] })).toBe(
      "≈2.04%",
    );
    expect(formatStatusLineWeeklyUsage({ ...accounting, weeklyUsagePercent: [2.04, 15.625] })).toBe(
      "≈2.04–15.63%",
    );
    expect(
      formatStatusLineWeeklyUsage({
        ...accounting,
        weeklyUsagePercent: [2.049, 15.625],
        partial: true,
      }),
    ).toBe("≈2.05–15.63%+");
    expect(
      formatStatusLineWeeklyUsage({
        ...accounting,
        weeklyUsagePercent: [0.006, 0.014],
        partial: true,
      }),
    ).toBe("≈0.0060–0.014%+");
    expect(
      formatStatusLineWeeklyUsage({
        ...accounting,
        weeklyUsagePercent: [2.049, 2.049],
        partial: true,
      }),
    ).toBe("≥2.04%");
    expect(formatStatusLineWeeklyUsage({ ...accounting, weeklyUsagePercent: [0.001, 0.001] })).toBe(
      "<0.01%",
    );

    const input = buildStatusLineInput({
      threadId: "thread",
      cwd: null,
      modelSelection: null,
      providers: [],
      usageLimitSources: [],
      contextWindow: null,
      nowMs: 0,
      accounting,
    });
    expect(stampStatusLineInput(input, "1970-01-01T00:00:00.000Z", 1000)).toMatchObject({
      cost: { total_cost_usd: 10, total_api_duration_ms: 100, total_duration_ms: 1000 },
      output_style: { name: "default" },
    });
  });
});
