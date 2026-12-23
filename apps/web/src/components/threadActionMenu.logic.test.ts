import { describe, expect, it } from "vite-plus/test";

import { type ContextMenuItem, ThreadId } from "@t3tools/contracts";

import {
  buildSidebarThreadMenuItems,
  buildMoveEnvironmentOptions,
  buildThreadActionMenuItems,
  hasRunningSubagents,
  moveParentFromMenuId,
  parseEnvironmentProjectMenuId,
  resolveThreadMoveOptions,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  hasCompletedRun: true,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it("disables project moves while working and enforces operation permission", () => {
    const state = {
      ...baseState,
      isRunning: true,
      moveProjectOptions: [{ id: "destination", title: "Destination" }],
    };
    const move = buildThreadActionMenuItems(state).find((item) => item.id === "move-to-project");
    expect(move?.disabled).not.toBe(true);
    expect(move?.children).toMatchObject([
      { id: "move-to-project:destination", disabled: true },
      { id: "move-to-new-project", disabled: true },
    ]);
    const busyInBackground = buildThreadActionMenuItems({
      ...state,
      isRunning: false,
      projectDirectoryChangeBlocked: true,
    }).find((item) => item.id === "move-to-project");
    expect(busyInBackground?.children?.every((item) => item.disabled)).toBe(true);
    const elsewhereItems = buildThreadActionMenuItems({
      ...state,
      copyProjectOptions: { environmentId: "here", projects: [{ id: "local", title: "Local" }] },
      moveEnvironmentOptions: buildMoveEnvironmentOptions({
        sourceEnvironmentId: "here",
        projects: [
          { environmentId: "here", id: "local", title: "Local" },
          { environmentId: "laptop", id: "app", title: "App" },
          { environmentId: "laptop", id: "old", title: "Old", archivedAt: "2026-01-01" },
          { environmentId: "viewer", id: "docs", title: "Docs" },
        ],
        environmentLabel: (environmentId) => (environmentId === "laptop" ? "Laptop" : null),
        canOperate: (environmentId) => environmentId !== "viewer",
      }),
    });
    const laptop = elsewhereItems.find((item) => item.id === "move-to-project")?.children?.at(-1);
    // Running threads cannot be archived, which the cross-environment move ends with.
    expect(laptop).toMatchObject({ label: "On Laptop", disabled: true });
    expect(laptop?.children?.map((item) => parseEnvironmentProjectMenuId(item.id))).toEqual([
      { action: "move", environmentId: "laptop", projectId: "app" },
    ]);
    // A copy leaves the source alone, so it stays available while running.
    const copy = elsewhereItems.find((item) => item.id === "copy-to-project");
    expect(copy?.children?.at(-1)?.disabled).not.toBe(true);
    expect(
      copy?.children?.flatMap((item) =>
        (item.children ?? [item]).map((child) => parseEnvironmentProjectMenuId(child.id)),
      ),
    ).toEqual([
      { action: "copy", environmentId: "here", projectId: "local" },
      { action: "copy", environmentId: "laptop", projectId: "app" },
    ]);
    const denied = buildThreadActionMenuItems({ ...state, canOperate: false }).find(
      (item) => item.id === "move-to-project",
    );
    expect(denied?.disabled).toBe(true);
    expect(denied?.children?.[0]?.disabled).toBe(true);
  });

  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "snooze",
            "unsnooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("places the folder menu after the snooze group and disables it without permission", () => {
    const folderMenu = {
      id: "folder" as const,
      label: "Move to folder",
      children: [{ id: "folder:new" as const, label: "New folder…" }],
    };
    const ids = (canOperate: boolean, menu: typeof folderMenu | null) =>
      buildThreadActionMenuItems({ ...baseState, canOperate, folderMenu: menu });
    const items = ids(true, folderMenu).map((item) => item.id);
    expect(items.slice(items.indexOf("snooze"), items.indexOf("rename") + 1)).toEqual([
      "snooze",
      "folder",
      "rename",
    ]);
    expect(
      ids(true, folderMenu)
        .find((item) => item.id === "snooze")
        ?.children?.map((child) => [child.id, child.separatorBefore === true]),
    ).toEqual([
      ["snooze:custom", false],
      ["snooze:hour", true],
    ]);
    expect(ids(true, null).some((item) => item.id === "folder")).toBe(false);
    const locked = ids(false, folderMenu).find((item) => item.id === "folder");
    expect(locked?.disabled).toBe(true);
    expect(locked?.children?.every((child) => child.disabled)).toBe(true);
  });

  it("offers snooze presets and custom time alongside Wake thread for a snoozed thread", () => {
    const items = buildThreadActionMenuItems({ ...baseState, isSnoozed: true });
    expect(items.find((item) => item.id === "snooze")).toMatchObject({
      disabled: false,
      children: [{ id: "snooze:custom" }, { id: "snooze:hour" }],
    });
    expect(items.find((item) => item.id === "unsnooze")?.disabled).not.toBe(true);
  });

  it("disables archive, moving and turning into a project while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canTurnIntoProject: true,
      canContinueElsewhere: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "turn-into-project")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "continue-elsewhere")?.disabled).toBe(true);
  });
});

describe("buildSidebarThreadMenuItems", () => {
  it("offers folders, project moves, the thread tree and a new wake time from the row", () => {
    const projects = [{ id: "other", title: "Other" }];
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      isSnoozed: true,
      confirmsDelete: true,
      folderMenu: { id: "folder", label: "Move to folder", icon: "folder", children: [] },
      moveProjectOptions: projects,
      copyProjectOptions: { environmentId: "environment", projects },
      move: {
        canMoveToRoot: true,
        candidates: [{ threadId: ThreadId.make("parent"), title: "Parent" }],
      },
      hasRunningSubagents: true,
    });
    const ids = items.map((item) => item.id);
    for (const id of [
      "folder",
      "move-to-project",
      "copy-to-project",
      "move-to-root",
      "move-under",
      "stop-with-subagents",
      "unsnooze",
    ] as const) {
      expect(ids).toContain(id);
    }
    expect(items.find((item) => item.id === "snooze")?.children?.map((child) => child.id)).toEqual([
      "snooze:custom",
      "snooze:hour",
    ]);
    expect(items.some((item) => item.icon !== undefined)).toBe(false);
  });

  it("keeps guest sharing, copying and triage open to read-only clients", () => {
    const items = buildSidebarThreadMenuItems({
      ...baseState,
      canOperate: false,
      canTriage: true,
      grouped: false,
      branch: "main",
      canShareWithGuest: true,
      canContinueElsewhere: true,
      canMoveWorkspace: true,
      confirmsDelete: true,
    });
    const disabled = (list: ReadonlyArray<ContextMenuItem>): string[] =>
      list.flatMap((item) => [
        ...(item.disabled ? [item.id] : []),
        ...disabled(item.children ?? []),
      ]);
    expect(disabled(items)).toEqual([
      "pin",
      "rename",
      "regenerate-title",
      "organize",
      "group",
      "move-workspace",
      "continue-elsewhere",
      "archive",
      "delete",
    ]);
  });
});

describe("resolveThreadMoveOptions", () => {
  type Lineage = Parameters<typeof resolveThreadMoveOptions>[0]["lineage"];
  const thread = (
    id: string,
    lineage: Partial<Lineage> = {},
    overrides: Partial<Parameters<typeof resolveThreadMoveOptions>[0]> = {},
  ) => ({
    id: ThreadId.make(id),
    environmentId: "environment",
    projectId: "project",
    title: id,
    archivedAt: null,
    updatedAt: "2026-01-01T00:00:00.000Z",
    lineage: { parentThreadId: null, relationshipToParent: null, ...lineage },
    latestRun: {},
    source: { creationSource: "web" as const },
    ...overrides,
  });
  const subagentOf = (parent: string) => ({
    parentThreadId: ThreadId.make(parent),
    relationshipToParent: "subagent" as const,
  });
  const root = thread("root", {}, { updatedAt: "2026-01-03T00:00:00.000Z" });
  const other = thread("other", {}, { updatedAt: "2026-01-02T00:00:00.000Z" });
  const child = thread("child", subagentOf("root"));
  const grandchild = thread("grandchild", subagentOf("child"));
  const threads = [
    root,
    other,
    child,
    grandchild,
    thread("never-ran", {}, { latestRun: null }),
    thread("archived", {}, { archivedAt: "2026-01-01T00:00:00.000Z" }),
    thread("elsewhere", {}, { projectId: "project-other" }),
    thread("side-chat", { parentThreadId: ThreadId.make("root"), sideChat: true }),
    thread("native", subagentOf("root"), { source: { creationSource: "provider" } }),
  ];
  const ids = (options: ReturnType<typeof resolveThreadMoveOptions>) =>
    options?.candidates.map((candidate) => candidate.threadId);

  it("offers root to subagents and the same project's threads that can take a subagent", () => {
    expect(resolveThreadMoveOptions(child, threads)?.canMoveToRoot).toBe(true);
    // Not itself, its own parent, or anything below it.
    expect(ids(resolveThreadMoveOptions(child, threads))).toEqual(["other"]);
    expect(resolveThreadMoveOptions(root, threads)).toMatchObject({ canMoveToRoot: false });
    expect(ids(resolveThreadMoveOptions(root, threads))).toEqual(["other"]);
    expect(ids(resolveThreadMoveOptions(other, threads))).toEqual(["root", "child", "grandchild"]);
  });

  it("does not move side chats, provider-native subagents or delegated tasks", () => {
    expect(resolveThreadMoveOptions(threads[7]!, threads)).toBeNull();
    expect(resolveThreadMoveOptions(threads[8]!, threads)).toBeNull();
    expect(resolveThreadMoveOptions({ ...child, delegatedFrom: {} }, threads)).toBeNull();
  });

  it("puts the moves in the menu and reads them back", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      move: resolveThreadMoveOptions(child, threads),
    });
    expect(items.find((item) => item.id === "move-to-root")).toBeDefined();
    const under = items.find((item) => item.id === "move-under");
    expect(under?.children?.map((item) => item.id)).toEqual(["move-under:other"]);
    expect(moveParentFromMenuId("move-under:other")).toBe("other");
    expect(moveParentFromMenuId("move-to-root")).toBeNull();
    expect(moveParentFromMenuId("pin")).toBeUndefined();
    expect(
      buildThreadActionMenuItems({ ...baseState, canOperate: false, move: null }).some((item) =>
        item.id.startsWith("move"),
      ),
    ).toBe(false);
  });
});

describe("Stop with subagents", () => {
  const parentId = ThreadId.make("parent");
  const thread = (
    id: string,
    parentThreadId: ThreadId | null,
    relationshipToParent: "fork" | "subagent" | null,
    running: boolean,
  ) => ({ id, running, lineage: { parentThreadId, relationshipToParent } });

  it("finds running subagents directly under the thread only", () => {
    const isRunning = (candidate: { readonly running: boolean }) => candidate.running;
    expect(
      hasRunningSubagents(parentId, [thread("a", parentId, "subagent", true)], isRunning),
    ).toBe(true);
    expect(
      hasRunningSubagents(
        parentId,
        [
          thread("idle", parentId, "subagent", false),
          thread("fork", parentId, "fork", true),
          thread("elsewhere", ThreadId.make("other"), "subagent", true),
        ],
        isRunning,
      ),
    ).toBe(false);
  });

  it("is offered only while subagents are running", () => {
    expect(
      buildThreadActionMenuItems(baseState).some((item) => item.id === "stop-with-subagents"),
    ).toBe(false);
    expect(
      buildThreadActionMenuItems({ ...baseState, hasRunningSubagents: true }).find(
        (item) => item.id === "stop-with-subagents",
      )?.label,
    ).toBe("Stop with subagents");
  });
});
