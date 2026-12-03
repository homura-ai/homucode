import {
  isProviderNativeSubagentThread,
  type ContextMenuItem,
  type ThreadId,
} from "@t3tools/contracts";
import type { SnoozePreset } from "@t3tools/client-runtime/state/thread-settled";
import { msg } from "gt-react";

import { m, type MessageResolver } from "../i18n/messages";

import type { ThreadFolderMenuId } from "../hooks/threadFolderMenu";

export type ThreadActionMenuId =
  | "find"
  | "new-thread-on-branch"
  | "filter-by-project"
  | "turn-into-project"
  | "project-settings"
  | "pin"
  | "unpin"
  | "settle"
  | "unsettle"
  | "auto-settle"
  | "auto-settle:enabled"
  | "auto-settle:disabled"
  | "snooze"
  | `snooze:${string}`
  | "unsnooze"
  | "rename"
  | "regenerate-title"
  | "mark-unread"
  | "share-guest"
  | "move-workspace"
  | "continue-elsewhere"
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "copy-thread"
  | "copy-thread-id"
  | "stop-with-subagents"
  | "move-to-new-project"
  | "move-to-project"
  | `move-to-project:${string}`
  | `move-to-environment:${string}`
  | `move-to-environment-project:${string}`
  | "copy-to-project"
  | `copy-to-environment:${string}`
  | `copy-to-project:${string}`
  | "move-to-root"
  | "move-under"
  | `move-under:${string}`
  | "archive"
  | "delete"
  | ThreadFolderMenuId;

export type DraftActionMenuId =
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "project-settings"
  | "discard";

export function buildDraftActionMenuItems(
  options: {
    readonly hasPath: boolean;
    readonly hasBranch: boolean;
    readonly hasProject: boolean;
  },
  resolve: MessageResolver = m,
): ReadonlyArray<ContextMenuItem<DraftActionMenuId>> {
  return [
    {
      id: "copy",
      label: resolve(msg({ context: "submenu of things to copy" })`Copy`),
      icon: "copy",
      disabled: !options.hasPath && !options.hasBranch,
      children: [
        ...(options.hasPath
          ? [
              {
                id: "copy-path" as const,
                label: resolve(msg({ context: "copy the file path" })`Path`),
                icon: "folder",
              },
            ]
          : []),
        ...(options.hasBranch
          ? [
              {
                id: "copy-branch" as const,
                label: resolve(msg({ context: "copy the git branch name" })`Branch`),
                icon: "git-branch",
              },
            ]
          : []),
      ],
    },
    ...(options.hasProject
      ? [
          {
            id: "project-settings" as const,
            label: resolve(msg("Project settings")),
            icon: "settings",
          },
        ]
      : []),
    {
      id: "discard",
      label: resolve(msg("Discard draft")),
      icon: "trash",
      destructive: true,
      separatorBefore: true,
    },
  ];
}

export interface ThreadActionMenuState {
  readonly canOperate: boolean;
  /** Settle, snooze and their undo stay available until the host denies the operate scope. */
  readonly canTriage?: boolean;
  readonly canFind?: boolean;
  /** False where no inline title editor is rendered, such as sidebar search results. */
  readonly canRename?: boolean;
  readonly branch: string | null;
  readonly projectFilter: {
    readonly label: string;
    readonly isActive: boolean;
  } | null;
  readonly isPinned: boolean;
  readonly isSettled: boolean;
  readonly autoSettleEnabled: boolean;
  readonly isSnoozed: boolean;
  readonly canSnoozeNow: boolean;
  readonly isRegeneratingTitle: boolean;
  /** Archive rejects attached providers, so disable it while running. */
  readonly isRunning: boolean;
  /** The server marks unread against the latest run's completion, so in-flight runs cannot be. */
  readonly hasCompletedRun: boolean;
  readonly supports: {
    readonly settlement: boolean;
    readonly autoSettleOptOut: boolean;
    readonly snooze: boolean;
    readonly pinning: boolean;
    readonly titleRegeneration: boolean;
  };
  readonly snoozePresets: ReadonlyArray<SnoozePreset>;
  /** Guest links need their own grant, so the caller checks it instead of `canOperate`. */
  readonly canShareWithGuest?: boolean;
  readonly folderMenu?: ContextMenuItem<ThreadFolderMenuId> | null;
  /** The thread's machine offers links, this client may move threads, and no move is under way. */
  readonly canContinueElsewhere?: boolean;
  readonly canMoveWorkspace?: boolean;
  /** A No project thread with its own folder, on a server that can promote it. */
  readonly canTurnIntoProject?: boolean;
  /** Where the thread can be re-parented to, or null when it cannot move. */
  readonly move?: ThreadMoveOptions | null;
  readonly moveProjectOptions?: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly projectDirectoryChangeBlocked?: boolean;
  /** Projects on other connected environments; moving there copies the conversation. */
  readonly moveEnvironmentOptions?: ReadonlyArray<{
    readonly environmentId: string;
    readonly label: string;
    readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  }>;
  /** The thread's own environment and its live projects; copies may also go to `moveEnvironmentOptions`. */
  readonly copyProjectOptions?: {
    readonly environmentId: string;
    readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  };
  readonly hasRunningSubagents?: boolean;
}

/** Whether any subagent thread directly under `threadId` is still running. */
export function hasRunningSubagents<
  T extends {
    readonly lineage: {
      readonly parentThreadId: ThreadId | null;
      readonly relationshipToParent: "fork" | "subagent" | null;
    };
  },
>(threadId: ThreadId, threads: ReadonlyArray<T>, isRunning: (thread: T) => boolean): boolean {
  return threads.some(
    (candidate) =>
      candidate.lineage.parentThreadId === threadId &&
      candidate.lineage.relationshipToParent === "subagent" &&
      isRunning(candidate),
  );
}

export interface ThreadMoveOptions {
  readonly canMoveToRoot: boolean;
  readonly candidates: ReadonlyArray<{ readonly threadId: ThreadId; readonly title: string }>;
}

type MovableThread = {
  readonly id: ThreadId;
  readonly environmentId: string;
  readonly projectId: string;
  readonly title: string;
  readonly archivedAt: string | null;
  readonly updatedAt: string;
  readonly lineage: {
    readonly parentThreadId: ThreadId | null;
    readonly relationshipToParent: "fork" | "subagent" | null;
    readonly sideChat?: boolean | undefined;
  };
  readonly delegatedFrom?: unknown;
  readonly latestRun: unknown;
  readonly source: {
    readonly creationSource: Parameters<typeof isProviderNativeSubagentThread>[0]["creationSource"];
  };
};

const isNativeSubagent = (thread: MovableThread) =>
  isProviderNativeSubagentThread({
    lineage: { ...thread.lineage, rootThreadId: thread.id },
    creationSource: thread.source.creationSource,
  });

/**
 * The server's `thread.move` rules, so the menu offers only moves it accepts: side chats,
 * provider-native subagents and tasks from linked environments stay put, and a thread moves
 * under a thread of its own project that has run, is not its parent, and is not below it.
 */
export function resolveThreadMoveOptions(
  thread: MovableThread,
  threads: ReadonlyArray<MovableThread>,
  limit = 15,
): ThreadMoveOptions | null {
  if (
    thread.archivedAt !== null ||
    thread.lineage.sideChat === true ||
    thread.delegatedFrom != null ||
    isNativeSubagent(thread)
  ) {
    return null;
  }
  const sameScope = threads.filter(
    (candidate) =>
      candidate.environmentId === thread.environmentId && candidate.projectId === thread.projectId,
  );
  const byId = new Map(sameScope.map((candidate) => [candidate.id, candidate] as const));
  const isBelowThread = (candidate: MovableThread) => {
    const visited = new Set<ThreadId>();
    let current: MovableThread | undefined = candidate;
    while (current !== undefined && current.lineage.parentThreadId !== null) {
      if (current.lineage.parentThreadId === thread.id) return true;
      if (visited.has(current.id)) return false;
      visited.add(current.id);
      current = byId.get(current.lineage.parentThreadId);
    }
    return false;
  };
  const currentParentId =
    thread.lineage.relationshipToParent === "subagent" ? thread.lineage.parentThreadId : null;
  const candidates = sameScope
    .filter(
      (candidate) =>
        candidate.id !== thread.id &&
        candidate.id !== currentParentId &&
        candidate.archivedAt === null &&
        candidate.latestRun != null &&
        candidate.lineage.sideChat !== true &&
        !isNativeSubagent(candidate) &&
        !isBelowThread(candidate),
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, limit)
    .map((candidate) => ({ threadId: candidate.id, title: candidate.title }));
  return { canMoveToRoot: currentParentId !== null, candidates };
}

/** The new parent a move menu id asks for: a thread, `null` for root, or undefined if not a move. */
export function moveParentFromMenuId(id: string): ThreadId | null | undefined {
  if (id === "move-to-root") return null;
  return id.startsWith("move-under:") ? (id.slice("move-under:".length) as ThreadId) : undefined;
}

/** Local navigation, read markers, and copying remain available to read-only clients. */
export function threadActionRequiresOperate(action: ThreadActionMenuId): boolean {
  return ![
    "find",
    "new-thread-on-branch",
    "project-settings",
    "mark-unread",
    "share-guest",
    "copy",
    "copy-path",
    "copy-branch",
    "copy-thread",
    "copy-thread-id",
  ].includes(action);
}

/**
 * The server marks unread against the latest run's completion, and a stopped run never reads as
 * unread, so only a run that finished on its own can be marked unread.
 */
export function canMarkLatestRunUnread(
  run: { readonly status: string; readonly completedAt?: string | null } | null | undefined,
): boolean {
  return run?.completedAt != null && run.status !== "interrupted" && run.status !== "cancelled";
}

export function isThreadTriageAction(action: string): boolean {
  return (
    action === "settle" ||
    action === "unsettle" ||
    action === "snooze" ||
    action === "unsnooze" ||
    action.startsWith("snooze:")
  );
}

export function buildThreadActionMenuItems(
  state: ThreadActionMenuState,
  resolve: MessageResolver = m,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  const copyOptions = state.copyProjectOptions;
  const items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    ...(state.canFind
      ? [{ id: "find" as const, label: resolve(msg("Find in thread")), icon: "text-search" }]
      : []),
    ...(state.branch
      ? [
          {
            id: "new-thread-on-branch" as const,
            label: resolve(msg`New thread on ${{ branch: state.branch }}`),
            icon: "message-square-plus",
          },
        ]
      : []),
    ...(state.supports.pinning
      ? [
          state.isPinned
            ? { id: "unpin" as const, label: resolve(msg("Unpin thread")), icon: "pin-off" }
            : { id: "pin" as const, label: resolve(msg("Pin thread")), icon: "pin" },
        ]
      : []),
    ...(state.supports.settlement
      ? [
          state.isSettled
            ? {
                id: "unsettle" as const,
                label: resolve(msg("Un-settle thread")),
                icon: "circle-check",
              }
            : { id: "settle" as const, label: resolve(msg("Settle thread")), icon: "circle-check" },
        ]
      : []),
    ...(state.supports.snooze
      ? [
          {
            id: "snooze" as const,
            label: resolve(msg({ context: "verb, snooze the thread" })`Snooze`),
            icon: "clock",
            disabled: !state.canSnoozeNow,
            children: [
              {
                id: "snooze:custom" as const,
                label: resolve(msg({ context: "opens the custom snooze time dialog" })`Custom…`),
              },
              ...state.snoozePresets.map((preset, index) => ({
                id: `snooze:${preset.id}` as const,
                label: preset.label,
                detail: preset.whenLabel,
                separatorBefore: index === 0,
              })),
            ],
          },
          ...(state.isSnoozed
            ? [{ id: "unsnooze" as const, label: resolve(msg("Wake thread")), icon: "clock" }]
            : []),
        ]
      : []),
    ...(state.folderMenu ? [state.folderMenu] : []),
    {
      id: "rename",
      label: resolve(msg("Rename thread")),
      icon: "pencil",
      disabled: state.canRename === false,
      separatorBefore: true,
    },
    ...(state.supports.titleRegeneration
      ? [
          {
            id: "regenerate-title" as const,
            label: state.isRegeneratingTitle
              ? resolve(msg("Regenerating…"))
              : resolve(msg("Regenerate title")),
            icon: "refresh-cw",
            disabled: state.isRegeneratingTitle,
          },
        ]
      : []),
    ...(state.hasCompletedRun && !state.isRunning
      ? [{ id: "mark-unread" as const, label: resolve(msg("Mark unread")), icon: "mail-open" }]
      : []),
    ...(state.canShareWithGuest
      ? [{ id: "share-guest" as const, label: resolve(msg("Share with guest")), icon: "user-plus" }]
      : []),
    ...(state.canMoveWorkspace
      ? [
          {
            id: "move-workspace" as const,
            label: resolve(msg("Move to project…")),
            icon: "folder",
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.canContinueElsewhere
      ? [
          {
            id: "continue-elsewhere" as const,
            label: resolve(msg("Continue on another machine…")),
            icon: "monitor-up",
            // A move waits for nothing: the server refuses one while a turn runs.
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.projectFilter
      ? [
          {
            id: "filter-by-project" as const,
            label: state.projectFilter.isActive
              ? resolve(msg("Show all projects"))
              : resolve(msg`Filter by ${{ project: state.projectFilter.label }}`),
            icon: "folder-tree",
          },
        ]
      : []),
    ...(state.canTurnIntoProject
      ? [
          {
            id: "turn-into-project" as const,
            label: resolve(msg("Turn into project")),
            icon: "folder-plus",
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.moveProjectOptions !== undefined
      ? [
          {
            id: "move-to-project" as const,
            label: resolve(msg("Move to project")),
            icon: "folder" as const,
            children: [
              ...state.moveProjectOptions.map((project) => ({
                id: `move-to-project:${project.id}` as const,
                label: project.title,
                disabled: state.projectDirectoryChangeBlocked ?? state.isRunning,
              })),
              {
                id: "move-to-new-project" as const,
                label: resolve(msg("New project…")),
                disabled: state.projectDirectoryChangeBlocked ?? state.isRunning,
              },
              ...(state.moveEnvironmentOptions ?? []).map((environment, index) => ({
                id: `move-to-environment:${environment.environmentId}` as const,
                label: resolve(msg`On ${{ environment: environment.label }}`),
                separatorBefore: index === 0,
                // The source is archived after the copy, and archive rejects a running thread.
                disabled: state.isRunning,
                children: environment.projects.map((project) => ({
                  id: environmentProjectMenuId("move", environment.environmentId, project.id),
                  label: project.title,
                })),
              })),
            ],
          },
        ]
      : []),
    ...(copyOptions !== undefined
      ? [
          {
            id: "copy-to-project" as const,
            label: resolve(msg("Copy to project")),
            icon: "copy" as const,
            children: [
              ...copyOptions.projects.map((project) => ({
                id: environmentProjectMenuId("copy", copyOptions.environmentId, project.id),
                label: project.title,
              })),
              ...(state.moveEnvironmentOptions ?? []).map((environment, index) => ({
                id: `copy-to-environment:${environment.environmentId}` as const,
                label: resolve(msg`On ${{ environment: environment.label }}`),
                separatorBefore: index === 0 && copyOptions.projects.length > 0,
                children: environment.projects.map((project) => ({
                  id: environmentProjectMenuId("copy", environment.environmentId, project.id),
                  label: project.title,
                })),
              })),
            ],
          },
        ]
      : []),
    ...(state.hasRunningSubagents === true
      ? [{ id: "stop-with-subagents" as const, label: resolve(msg("Stop with subagents")) }]
      : []),
    ...(state.move?.canMoveToRoot === true
      ? [{ id: "move-to-root" as const, label: resolve(msg("Move to root")) }]
      : []),
    ...(state.move != null && state.move.candidates.length > 0
      ? [
          {
            id: "move-under" as const,
            label: resolve(msg("Move under")),
            icon: "folder-tree",
            children: state.move.candidates.map((candidate) => ({
              id: `move-under:${candidate.threadId}` as const,
              label: candidate.title,
            })),
          },
        ]
      : []),
    ...(state.supports.autoSettleOptOut
      ? [
          {
            id: "auto-settle" as const,
            label: resolve(msg("Auto-settle behavior")),
            icon: "timer",
            children: [
              {
                id: "auto-settle:enabled" as const,
                label: resolve(msg("Follow settings")),
                checked: state.autoSettleEnabled,
              },
              {
                id: "auto-settle:disabled" as const,
                label: resolve(msg({ context: "auto-settle never" })`Never`),
                checked: !state.autoSettleEnabled,
              },
            ],
          },
        ]
      : []),
    {
      id: "copy",
      label: resolve(msg({ context: "submenu of things to copy" })`Copy`),
      icon: "copy",
      separatorBefore: true,
      children: [
        {
          id: "copy-path",
          label: resolve(msg({ context: "copy the file path" })`Path`),
          icon: "folder",
        },
        ...(state.branch
          ? [
              {
                id: "copy-branch" as const,
                label: resolve(msg({ context: "copy the git branch name" })`Branch`),
                icon: "git-branch",
              },
            ]
          : []),
        {
          id: "copy-thread",
          label: resolve(msg({ context: "copy the thread contents" })`Thread`),
          icon: "message-square",
        },
        { id: "copy-thread-id", label: resolve(msg("Thread ID")), icon: "hash" },
      ],
    },
    { id: "project-settings", label: resolve(msg("Project settings")), icon: "settings" },
    {
      id: "archive",
      label: resolve(msg("Archive thread")),
      icon: "archive",
      disabled: state.isRunning,
      separatorBefore: true,
    },
    {
      id: "delete",
      label: resolve(msg({ context: "verb, delete the thread" })`Delete`),
      destructive: true,
      icon: "trash",
    },
  ];
  return state.canOperate
    ? items
    : items.map((item) =>
        threadActionRequiresOperate(item.id) &&
        !(state.canTriage === true && isThreadTriageAction(item.id))
          ? {
              ...item,
              disabled: true,
              ...(item.children
                ? { children: item.children.map((child) => ({ ...child, disabled: true })) }
                : {}),
            }
          : item,
      );
}

const ENVIRONMENT_PROJECT_PREFIX = {
  move: "move-to-environment-project:",
  copy: "copy-to-project:",
} as const;

function environmentProjectMenuId<A extends keyof typeof ENVIRONMENT_PROJECT_PREFIX>(
  action: A,
  environmentId: string,
  projectId: string,
): `${(typeof ENVIRONMENT_PROJECT_PREFIX)[A]}${string}` {
  return `${ENVIRONMENT_PROJECT_PREFIX[action]}${JSON.stringify([environmentId, projectId])}`;
}

/** A move to another environment's project, or a copy to any environment's project. */
export function parseEnvironmentProjectMenuId(id: string): {
  readonly action: keyof typeof ENVIRONMENT_PROJECT_PREFIX;
  readonly environmentId: string;
  readonly projectId: string;
} | null {
  for (const action of ["move", "copy"] as const) {
    const prefix = ENVIRONMENT_PROJECT_PREFIX[action];
    if (!id.startsWith(prefix)) continue;
    const [environmentId, projectId] = JSON.parse(id.slice(prefix.length)) as [string, string];
    return { action, environmentId, projectId };
  }
  return null;
}

/** Other connected environments' live projects, for moving a thread off its own environment. */
export function buildMoveEnvironmentOptions<E extends string>(input: {
  readonly sourceEnvironmentId: E;
  readonly projects: ReadonlyArray<{
    readonly environmentId: E;
    readonly id: string;
    readonly title: string;
    readonly archivedAt?: unknown;
  }>;
  readonly environmentLabel: (environmentId: E) => string | null;
  readonly canOperate: (environmentId: E) => boolean;
}): NonNullable<ThreadActionMenuState["moveEnvironmentOptions"]> {
  const byEnvironment = new Map<E, Array<{ readonly id: string; readonly title: string }>>();
  for (const project of input.projects) {
    if (project.environmentId === input.sourceEnvironmentId || project.archivedAt) continue;
    if (!input.canOperate(project.environmentId)) continue;
    const projects = byEnvironment.get(project.environmentId) ?? [];
    projects.push({ id: project.id, title: project.title });
    byEnvironment.set(project.environmentId, projects);
  }
  return [...byEnvironment]
    .map(([environmentId, projects]) => ({
      environmentId,
      label:
        input.environmentLabel(environmentId) ?? m(msg({ context: "remote environment" })`Remote`),
      projects,
    }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** A caller's own items, shown above the thread actions. */
export interface ThreadActionMenuAdditions {
  /** A string names a thread action moved up into this section, such as `"rename"`. */
  readonly items: ReadonlyArray<ContextMenuItem | string>;
  /** New labels for the thread actions' own top-level items, by id. */
  readonly labels?: Readonly<Partial<Record<string, string>>> | undefined;
}

/** The caller's own items in `additions`, without the thread actions it moves. */
export function threadActionMenuAddedItems(
  additions: ThreadActionMenuAdditions,
): ReadonlyArray<ContextMenuItem> {
  return additions.items.filter((item): item is ContextMenuItem => typeof item !== "string");
}

export function arrangeThreadActionMenu(
  items: ReadonlyArray<ContextMenuItem>,
  additions: ThreadActionMenuAdditions | undefined,
): ReadonlyArray<ContextMenuItem> {
  if (!additions) return items;
  const labels = additions.labels ?? {};
  const relabel = (item: ContextMenuItem): ContextMenuItem => {
    const label = labels[item.id];
    return label === undefined ? item : { ...item, label };
  };
  const moved = new Set(additions.items.filter((item) => typeof item === "string"));
  const rest: ContextMenuItem[] = [];
  let carrySeparator = false;
  for (const item of items) {
    if (moved.has(item.id)) {
      carrySeparator ||= item.separatorBefore === true;
      continue;
    }
    const shown = relabel(item);
    rest.push(carrySeparator ? { ...shown, separatorBefore: true } : shown);
    carrySeparator = false;
  }
  const top = additions.items.flatMap((item) => {
    if (typeof item !== "string") return [item];
    const action = items.find((candidate) => candidate.id === item);
    return action ? [{ ...relabel(action), separatorBefore: false }] : [];
  });
  if (top.length === 0) return rest;
  return [
    ...top,
    ...rest.map((item, index) => (index === 0 ? { ...item, separatorBefore: true } : item)),
  ];
}

/** MadoHomu has its own pinning and sections, so T3's own items say whose they are. */
export const MADOHOMU_THREAD_MENU_LABELS = {
  pin: "Pin in HomuCode",
  unpin: "Unpin in HomuCode",
  folder: "Move to HomuCode folder",
} as const;
