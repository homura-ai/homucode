import { msg, part, plural, T, useGT, useLocale, useMessages } from "gt-react-native";
import { m } from "../../i18n/messages";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useAtomValue } from "@effect/atom-react";
import { LegendList } from "@legendapp/list/react-native";
import {
  findUntouchedMadoHomuThread,
  groupMadoHomuThreads,
  MADOHOMU_SCRATCH_PAGE,
  MADOHOMU_SCRATCH_PLACE,
  madohomuEmptyPinnedText,
  madohomuIconColor,
  madohomuNewThreadPlace,
  type MadoHomuNewThreadPlace,
} from "@t3tools/client-runtime/madohomu";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { effectiveSnoozed, isShelvedSettled } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  isListedThreadLineage,
  type ScopedProjectRef,
  type ThreadId,
} from "@t3tools/contracts";
import { type ReactNode, useContext, useMemo, useRef, useState } from "react";
import { Pressable, View } from "react-native";
import type { SwipeableMethods } from "react-native-gesture-handler/ReanimatedSwipeable";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppBar } from "../../components/ui/AppBar";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Menu } from "../../components/ui/Menu";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { Sheet } from "../../components/ui/Sheet";
import { useBarOverlap } from "../../components/ui/useBarInset";
import { AndroidTaskSurfaceContext } from "../../lib/backHandler";
import { uuidv4 } from "../../lib/uuid";
import { NativeScrollView } from "../../native/NativeScrollViewMarker";
import { useThreadShells, useVisibleThreadShells } from "../../state/entities";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../../state/olderSettledShelf";
import { threadListEnvironmentsAtom } from "../../state/presentation";
import { appAtomRegistry } from "../../state/atom-registry";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useQueuedThreadKeys } from "../../state/use-thread-outbox";
import {
  getComposerDraftSnapshot,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { useThreadListActions } from "../home/useThreadListActions";
import { openSettings } from "../settings/settings-navigation";
import {
  ThreadListRow,
  ThreadListSection,
  ThreadListShowMoreRow,
} from "../threads/thread-list-items";
import {
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "../threads/threadList";
import { waitForThreadShell } from "../threads/threadForkNavigation";
import { useThreadRowProviderInstanceResolver } from "../threads/thread-provider-instance";
import { useOpenThreadPullRequests } from "../threads/use-open-thread-pull-requests";
import { useThreadListNow } from "../threads/use-thread-list-now";
import { useThreadRowLayout } from "../threads/thread-row-layout";
import { useThreadListSnoozePresets } from "../threads/useThreadList";
import { threadRowPermissionsAtom } from "../../state/thread-row-permissions-atom";
import { DEFAULT_THREAD_ROW_PERMISSIONS } from "../../state/thread-row-permissions";
import { exitAndroidTask } from "./madohomuLauncher";
import {
  buildMadoHomuListRows,
  dropMadoHomuThread,
  madohomuDropPatch,
  moveMadoHomuThread,
  type MadoHomuDrop,
  type MadoHomuListRow,
  type MadoHomuThreadRow,
} from "./madohomuList";
import { MadoHomuIcon } from "./MadoHomuIcon";
import { MadoHomuProjectPicker } from "./MadoHomuProjectPicker";
import { MadoHomuReorderList, type MadoHomuReorderThread } from "./MadoHomuReorderList";
import { useMadoHomuActions } from "./useMadoHomuActions";
import { useMadoHomuProjectSelection } from "./useMadoHomuDestination";
import { promptSectionName, useMadoHomuThreadMenu } from "./useMadoHomuThreadMenu";

export function MadoHomuRouteScreen(props: StaticScreenProps<{ readonly environmentId: string }>) {
  const environmentId = EnvironmentId.make(props.route.params.environmentId);
  return <MadoHomuWorkspace key={environmentId} environmentId={environmentId} />;
}

// Sections flipped from their default open state, kept while the app runs so leaving the screen
// keeps them.
let rememberedToggled: ReadonlySet<string> = new Set();

/** Pinned and custom sections for Reorder mode, and the other sections' headers to dim. */
function reorderSectionsOf(
  rows: ReadonlyArray<MadoHomuListRow>,
  leading: (thread: EnvironmentThreadShell) => ReactNode,
) {
  const sections: { id: string; title: string; threads: MadoHomuReorderThread[] }[] = [];
  const dimmed: string[] = [];
  for (const row of rows) {
    if (row.type === "more") continue;
    const manual = row.kind === "pinned" || row.kind === "custom";
    if (row.type === "section") {
      if (manual) sections.push({ id: row.id, title: row.title, threads: [] });
      else dimmed.push(`${row.title} (${row.count}${row.countIsPartial ? " loaded" : ""})`);
    } else if (row.type === "thread" && manual) {
      const thread = row.row.item.thread;
      sections
        .at(-1)
        ?.threads.push({ id: thread.id, title: thread.title, leading: leading(thread) });
    }
  }
  return { sections, dimmed };
}

function MadoHomuWorkspace({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const locale = useLocale();
  const resolve = useMessages();
  const actions = useMadoHomuActions(environmentId);
  const projectSelection = useMadoHomuProjectSelection();
  const listActions = useThreadListActions();
  const navigation = useNavigation();
  const taskSurface = useContext(AndroidTaskSurfaceContext);
  const insets = useSafeAreaInsets();
  // The bar covers the top of the body on iOS, so the fixed block clears it itself.
  const barOverlap = useBarOverlap();
  const [toggled, setToggled] = useState<ReadonlySet<string>>(() => rememberedToggled);
  const [scratchCount, setScratchCount] = useState(MADOHOMU_SCRATCH_PAGE);
  const projectId = actions.project?.id;
  const [settledPage, setSettledPage] = useState({
    projectId,
    limit: THREAD_LIST_SETTLED_INITIAL_COUNT,
  });
  const settledLimit =
    settledPage.projectId === projectId ? settledPage.limit : THREAD_LIST_SETTLED_INITIAL_COUNT;
  const [choosingProject, setChoosingProject] = useState(false);
  const [savingProject, setSavingProject] = useState(false);
  const pendingProject = useRef(false);
  const changeProject = async (project: ScopedProjectRef | null) => {
    if (pendingProject.current) return;
    pendingProject.current = true;
    setSavingProject(true);
    await (async () => {
      const success = project
        ? await projectSelection.changeProject(project)
        : await actions.save({ madohomuProjectId: null });
      if (!success) return;
      setChoosingProject(false);
      if (project && project.environmentId !== environmentId && navigation.isFocused()) {
        navigation.dispatch(
          StackActions.replace("MadoHomu", { environmentId: project.environmentId }),
        );
      }
    })().finally(() => {
      pendingProject.current = false;
      setSavingProject(false);
    });
  };
  const [busy, setBusy] = useState(false);
  const [reordering, setReordering] = useState(false);
  // A drop shows at once and holds until the next settings arrive from the server.
  const [pendingDrop, setPendingDrop] = useState<{
    readonly base: object;
    readonly threadId: ThreadId;
    readonly drop: MadoHomuDrop;
  } | null>(null);
  const pending = useRef(false);
  const openSwipeableRef = useRef<SwipeableMethods | null>(null);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canEdit = actions.canWrite && canOperate;
  const canCreateThread = actions.canCreate && actions.canWrite && Boolean(actions.modelSelection);
  const queuedThreadKeys = useQueuedThreadKeys();
  const openThreadPullRequests = useOpenThreadPullRequests();
  const {
    providersByEnvironmentId,
    machineByEnvironmentId,
    settlementEnvironmentIds,
    snoozeEnvironmentIds,
    snoozePresetsByEnvironmentId,
    pinningEnvironmentIds,
    autoSettleOptOutEnvironmentIds,
    titleRegenerationEnvironmentIds,
  } = useAtomValue(threadListEnvironmentsAtom);
  const resolveProviderInstance = useThreadRowProviderInstanceResolver(providersByEnvironmentId);
  const { settings: savedSettings } = actions;
  const dropPatch =
    pendingDrop && pendingDrop.base === savedSettings
      ? madohomuDropPatch(savedSettings, pendingDrop.threadId, pendingDrop.drop)
      : null;
  const settings = dropPatch
    ? {
        ...savedSettings,
        madohomuThreadOrder: dropPatch.madohomuThreadOrder,
        madohomuThreads: { ...savedSettings.madohomuThreads, ...dropPatch.madohomuThreads },
      }
    : savedSettings;
  const inProject = (thread: EnvironmentThreadShell) =>
    thread.environmentId === environmentId &&
    thread.projectId === projectId &&
    thread.archivedAt === null &&
    thread.deletedAt === null;
  // Subagents and side chats report to their parent; only ones the user filed get a row.
  const hasListedLineage = (thread: EnvironmentThreadShell) =>
    isListedThreadLineage(thread.lineage) || settings.madohomuThreads[thread.id] !== undefined;
  const projectThreads = useThreadShells().filter(inProject);
  const threads = useVisibleThreadShells().filter(
    (thread) => inProject(thread) && hasListedLineage(thread),
  );
  const now = useThreadListNow(threads);
  const rowLayout = useThreadRowLayout();
  const rowPermissionsByEnvironmentId = useAtomValue(threadRowPermissionsAtom);
  const { presetsByEnvironment: resolvedSnoozePresets } = useThreadListSnoozePresets(
    snoozePresetsByEnvironmentId,
    now,
  );
  // Reorder mode needs a project to edit; without one the screen shows the picker instead.
  const reorderMode = reordering && settings.madohomuEnabled && actions.project !== null;
  const settledScopes = useMemo(
    () => (projectId === undefined ? [] : [{ environmentId, projectIds: [projectId] }]),
    [environmentId, projectId],
  );
  const settledShelf = useOlderSettledShelf({
    scopes: settledScopes,
    expanded: settings.madohomuEnabled && !reorderMode && toggled.has("settled"),
    visibleCount: settledLimit,
  });
  const unloadedSettledCount = settledShelf.unloadedCount(projectThreads);
  const settledPages = settledShelf.environments.get(environmentId)?.pages;
  const settledHistoryStatus =
    settledPages?.frontier != null && (unloadedSettledCount > 0 || settledShelf.pages.size > 0)
      ? "pageable"
      : unloadedSettledCount > 0 && settledPages?.reads.length === 0
        ? "unavailable"
        : "complete";
  const localSettledCount = projectThreads.filter(
    (thread) =>
      hasListedLineage(thread) && isShelvedSettled(thread) && !effectiveSnoozed(thread, { now }),
  ).length;
  const rows = buildMadoHomuListRows({
    resolve,
    threads,
    settings,
    now,
    toggled,
    scratchCount,
    settledLimit,
    isListedSettled: settledShelf.isListed,
    settledHistory: {
      totalCount: localSettledCount + unloadedSettledCount,
      status: settledHistoryStatus,
    },
    keepManualOpen: reorderMode,
    snoozeEnvironmentIds,
    queuedThreadKeys,
    isWorking: isThreadWorking,
  });
  const listedSettledThreads = rows
    .filter((row): row is MadoHomuThreadRow => row.type === "thread" && row.kind === "settled")
    .map((row) => row.row.item.thread);
  useOlderSettledShelfGrowth(settledShelf, listedSettledThreads);
  const open = (threadId: ThreadId) =>
    navigation.dispatch(StackActions.push("Thread", { environmentId, threadId, madohomu: true }));
  const create = async (place: MadoHomuNewThreadPlace = MADOHOMU_SCRATCH_PLACE) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    await (async () => {
      // An untouched empty thread from an earlier "New thread" is reused, not duplicated.
      await waitForComposerDraftsLoaded();
      const untouched = findUntouchedMadoHomuThread(
        groupMadoHomuThreads(threads, settings, { now })
          .filter((group) => madohomuNewThreadPlace(group) !== null)
          .flatMap((group) => group.threads)
          .filter((thread) => {
            if (thread.branch !== null || thread.worktreePath !== null) return false;
            const draft = getComposerDraftSnapshot(scopedThreadKey(environmentId, thread.id));
            return draft.text.trim().length === 0 && draft.attachments.length === 0;
          }),
        settings,
        place,
      );
      const threadId = untouched?.id ?? (await actions.createThread(undefined, null, place));
      if (!threadId) return;
      open(threadId);
      // New thread asks for a name once the thread's shell arrives from the server.
      const ref = scopeThreadRef(environmentId, threadId);
      const shell =
        untouched ??
        ((await waitForThreadShell(ref))
          ? appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref))
          : null);
      if (shell) listActions.renameThread(shell);
    })().finally(() => {
      pending.current = false;
      setBusy(false);
    });
  };
  const toggleSection = (id: string) =>
    setToggled((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      rememberedToggled = next;
      return next;
    });
  const addSection = () =>
    promptSectionName(m(msg("New section")), "", (name) => void actions.addSection(name));
  const handleSwipeableWillOpen = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current !== methods) {
      openSwipeableRef.current?.close();
      openSwipeableRef.current = methods;
    }
  };
  const handleSwipeableClose = (methods: SwipeableMethods) => {
    if (openSwipeableRef.current === methods) openSwipeableRef.current = null;
  };
  const newThreadOnBranch = (thread: EnvironmentThreadShell) =>
    navigation.dispatch(
      StackActions.push("Thread", {
        draft: {
          requestId: uuidv4(),
          environmentId: String(thread.environmentId),
          projectId: String(thread.projectId),
          branch: thread.branch,
          worktreePath: thread.worktreePath,
          madohomu: true,
        },
      }),
    );

  const stepThread = (threadId: ThreadId, direction: "up" | "down") => {
    const order = moveMadoHomuThread({ threads, settings, now, threadId, direction });
    if (order) void actions.setThreadOrder(order);
  };
  const dropThread = (threadId: ThreadId, sectionId: string, index: number) => {
    if (!canEdit) return false;
    const drop = dropMadoHomuThread({ threads, settings, now, threadId, sectionId, index });
    if (!drop) return false;
    const pending = { base: savedSettings, threadId, drop };
    setPendingDrop(pending);
    void actions.dropThread(threadId, drop).then((saved) => {
      if (!saved) setPendingDrop((current) => (current === pending ? null : current));
    });
    return true;
  };
  const threadMenu = useMadoHomuThreadMenu({
    environmentId,
    actions,
    canEdit,
    onReorder: () => setReordering(true),
    onStep: stepThread,
  });
  const leadingOf = (thread: EnvironmentThreadShell) => {
    const entry = settings.madohomuThreads[thread.id];
    return (
      <MadoHomuIcon
        icon={entry?.icon ?? null}
        color={madohomuIconColor(thread.id, entry?.color)}
        size={18}
      />
    );
  };

  const renderRow = ({ item }: { readonly item: MadoHomuListRow }) => {
    if (item.type === "section") {
      const badge =
        item.attention > 0 ? (
          <View className="shrink-0 flex-row items-center gap-0.5 rounded-full border border-warning-border bg-warning px-1.5">
            <SymbolView
              name="exclamationmark.shield"
              size={10}
              tintColorClassName="accent-warning-foreground"
              type="monochrome"
            />
            <Text className="text-2xs font-t3-medium text-warning-foreground">
              {item.attention}
            </Text>
          </View>
        ) : undefined;
      const { count, attention } = item;
      const countLabel = item.countIsPartial
        ? gt`${plural({ count }, { one: part`${{ count }} thread loaded`, other: part`${{ count }} threads loaded` })}`
        : gt`${plural({ count }, { one: part`${{ count }} thread`, other: part`${{ count }} threads` })}`;
      const disclosure =
        item.expanded === null
          ? undefined
          : {
              expanded: item.expanded,
              onToggle: () => toggleSection(item.id),
              accessibilityLabel:
                attention > 0
                  ? gt`${{ title: item.title }}, ${{ countLabel }}, ${{ attention }} need you`
                  : gt`${{ title: item.title }}, ${{ countLabel }}`,
              accessibilityHint: item.expanded
                ? gt`Collapses the section.`
                : gt`Expands the section.`,
            };
      const place = canCreateThread ? madohomuNewThreadPlace(item) : null;
      const newThreadButton = place ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`New thread in ${{ name: item.title }}`}
          disabled={busy}
          hitSlop={8}
          className="px-1 py-1"
          onPress={() => void create(place)}
          style={({ pressed }) => ({ opacity: pressed || busy ? 0.5 : 1 })}
        >
          <SymbolView
            name="plus"
            size={14}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
          />
        </Pressable>
      ) : null;
      const heading = (accessory?: ReactNode) => (
        <ThreadListSection
          label={item.title}
          badge={badge}
          tone={item.kind === "snoozed" ? "snoozed" : "default"}
          {...(disclosure ? { disclosure } : {})}
          accessory={
            <>
              {accessory}
              {newThreadButton}
            </>
          }
        />
      );
      if (item.kind !== "custom") return heading();
      const index = settings.madohomuSections.findIndex((section) => section.id === item.id);
      const sectionEdit = { disabled: !canEdit };
      // The heading's tap folds the section, so the section menu opens from its own button.
      return heading(
        <Menu
          accessibilityLabel={gt`${{ title: item.title }} section actions`}
          actions={[
            {
              id: "new-thread",
              title: gt`New thread`,
              image: "plus",
              attributes: { disabled: !place || busy },
            },
            {
              id: "rename",
              title: gt`Rename section`,
              image: "square.and.pencil",
              attributes: sectionEdit,
            },
            {
              id: "up",
              title: gt`Move up`,
              image: "arrow.up",
              attributes: { disabled: !canEdit || index <= 0 },
            },
            {
              id: "down",
              title: gt`Move down`,
              image: "arrow.down",
              attributes: {
                disabled: !canEdit || index < 0 || index >= settings.madohomuSections.length - 1,
              },
            },
            {
              id: "delete",
              title: gt`Delete section`,
              image: "trash",
              attributes: { destructive: true, disabled: !canEdit },
            },
          ]}
          onPressAction={({ nativeEvent }) => {
            if (nativeEvent.event === "new-thread" && place) void create(place);
            if (!canEdit) return;
            if (nativeEvent.event === "up" || nativeEvent.event === "down")
              void actions.moveSection(item.id, nativeEvent.event);
            if (nativeEvent.event === "rename")
              promptSectionName(
                m(msg("Rename section")),
                item.title,
                (name) => void actions.renameSection(item.id, name),
              );
            if (nativeEvent.event === "delete")
              Dialog.confirm({
                title: m(msg`Delete “${{ title: item.title }}”?`),
                message: m(msg("Its threads move back to Pinned.")),
                confirmText: m(msg({ context: "verb, confirms deletion" })`Delete`),
                destructive: true,
                onConfirm: () => void actions.deleteSection(item.id),
              });
          }}
        >
          <View className="px-1 py-1">
            <SymbolView
              name="ellipsis"
              size={14}
              tintColorClassName="accent-foreground-muted"
              type="monochrome"
            />
          </View>
        </Menu>,
      );
    }
    if (item.type === "empty") {
      return (
        <Text className="px-5 py-2 text-sm text-foreground-muted">
          {item.kind === "custom"
            ? gt`Use Move to in a thread's menu.`
            : item.kind === "settled"
              ? settledHistoryStatus === "unavailable"
                ? gt`Connect to load older settled threads.`
                : gt`No visible settled threads.`
              : madohomuEmptyPinnedText(
                  {
                    hasThreads: threads.length > 0 || unloadedSettledCount > 0,
                    canDrag: false,
                  },
                  resolve,
                )}
        </Text>
      );
    }
    if (item.type === "more") {
      if (item.kind === "settled") {
        return (
          <ThreadListShowMoreRow
            hiddenCount={item.count}
            {...(settledShelf.loading
              ? { state: "loading" }
              : settledShelf.failed
                ? { state: "failed" }
                : {})}
            onPress={() => {
              if (settledShelf.failed) {
                settledShelf.retry();
              } else {
                setSettledPage({
                  projectId,
                  limit: settledLimit + THREAD_LIST_SETTLED_PAGE_COUNT,
                });
              }
            }}
          />
        );
      }
      return (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={gt`${plural(
            { count: item.count },
            {
              one: part`Show more, ${{ count: item.count }} more thread`,
              other: part`Show more, ${{ count: item.count }} more threads`,
            },
          )}`}
          onPress={() => setScratchCount((count) => count + MADOHOMU_SCRATCH_PAGE)}
          className="px-5 py-3"
        >
          <Text className="text-sm text-foreground-muted">
            {gt`Show more (${{ count: item.count }})`}
          </Text>
        </Pressable>
      );
    }
    const { row } = item;
    const thread = row.item.thread;
    const rowPermissions =
      rowPermissionsByEnvironmentId.get(thread.environmentId) ?? DEFAULT_THREAD_ROW_PERMISSIONS;
    return (
      <ThreadListRow
        rowLayout={rowLayout}
        thread={thread}
        variant={row.item.variant}
        hasQueuedMessages={row.hasQueuedMessages}
        snoozed={row.item.snoozed}
        pinned={row.item.pinned}
        wokeAt={row.item.wokeAt}
        snoozePresetMinute={row.snoozePresetMinute ?? ""}
        resolvedSnoozePresets={
          row.snoozePresetMinute === undefined
            ? undefined
            : resolvedSnoozePresets.get(thread.environmentId)
        }
        snoozeWakeLabelText={row.snoozeWakeLabelText}
        timeLabel={row.timeLabel}
        showTrailingDivider={row.showTrailingDivider}
        project={null}
        projectIconFallbacks={undefined}
        leading={leadingOf(thread)}
        providerInstance={resolveProviderInstance(thread)}
        providers={providersByEnvironmentId.get(thread.environmentId)}
        environmentLabel={null}
        environmentMachine={machineByEnvironmentId.get(thread.environmentId)}
        onSelectThread={(selected) => open(selected.id)}
        onOpenThreadPullRequests={(selected, pr) => {
          openSwipeableRef.current?.close();
          openThreadPullRequests(selected, pr);
        }}
        onDeleteThread={listActions.confirmDeleteThread}
        onArchiveThread={listActions.archiveThread}
        onNewThreadOnBranch={newThreadOnBranch}
        onRenameThread={listActions.renameThread}
        onRegenerateThreadTitle={listActions.regenerateThreadTitle}
        titleRegenerationSupported={titleRegenerationEnvironmentIds.has(thread.environmentId)}
        canOperateThread={rowPermissions.canOperateThread}
        triageOnly={rowPermissions.triageOnly}
        canShareWithGuest={rowPermissions.canShareWithGuest}
        canMoveThreads={rowPermissions.canMoveThreads}
        settlementSupported={settlementEnvironmentIds.has(thread.environmentId)}
        onSettleThread={listActions.settleThread}
        snoozeSupported={snoozeEnvironmentIds.has(thread.environmentId)}
        snoozePresets={snoozePresetsByEnvironmentId.get(thread.environmentId)}
        pinningSupported={pinningEnvironmentIds.has(thread.environmentId)}
        autoSettleOptOutSupported={autoSettleOptOutEnvironmentIds.has(thread.environmentId)}
        onSnoozeThread={listActions.snoozeThread}
        onUnsnoozeThread={listActions.unsnoozeThread}
        onUnsettleThread={listActions.unsettleThread}
        onPinThread={listActions.pinThread}
        onUnpinThread={listActions.unpinThread}
        onSetThreadAutoSettle={listActions.setThreadAutoSettle}
        onSwipeableClose={handleSwipeableClose}
        onSwipeableWillOpen={handleSwipeableWillOpen}
        pinMenuTitles={{ pin: gt`Pin in HomuCode`, unpin: gt`Unpin in HomuCode` }}
        extraMenuActions={threadMenu.menu(
          thread.id,
          item.kind === "pinned" || item.kind === "custom" ? item : null,
        )}
        onExtraMenuAction={(selected, event) => threadMenu.handle(selected.id, event)}
      />
    );
  };

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title="MadoHomu"
        onBack={() => (navigation.canGoBack() ? navigation.goBack() : exitAndroidTask(taskSurface))}
        {...(reorderMode
          ? { confirm: { label: gt`Done`, onPress: () => setReordering(false) } }
          : {})}
        menus={
          reorderMode
            ? []
            : [
                {
                  title: gt`MadoHomu options`,
                  icon: "gearshape",
                  items: [
                    ...(settings.madohomuEnabled
                      ? [
                          {
                            id: "project",
                            title: gt`Change project…`,
                            icon: "folder",
                            disabled: projectSelection.isSelecting || savingProject,
                            onPress: () => {
                              openSwipeableRef.current?.close();
                              setChoosingProject(true);
                            },
                          },
                        ]
                      : []),
                    ...(settings.madohomuEnabled && actions.project && canEdit
                      ? [
                          {
                            id: "reorder",
                            title: gt`Reorder…`,
                            icon: "arrow.up.arrow.down",
                            onPress: () => {
                              openSwipeableRef.current?.close();
                              setReordering(true);
                            },
                          },
                          {
                            id: "new-section",
                            title: gt`New section…`,
                            icon: "folder.badge.plus",
                            onPress: addSection,
                          },
                        ]
                      : []),
                    {
                      id: "settings",
                      title: gt`MadoHomu settings`,
                      icon: "slider.horizontal.3",
                      onPress: () => openSettings(navigation, "SettingsMadoHomu"),
                    },
                  ],
                },
              ]
        }
      />
      {!settings.madohomuEnabled ? (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-4 p-5"
        >
          <Text className="text-base text-foreground-muted">
            <T>Enable MadoHomu in Settings to use it.</T>
          </Text>
          <Button
            label={gt`MadoHomu settings`}
            onPress={() => openSettings(navigation, "SettingsMadoHomu")}
          />
        </ScrollView>
      ) : !actions.project ? (
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          contentContainerClassName="gap-4 p-5"
        >
          <Text className="text-base text-foreground">
            <T>Make a new project for MadoHomu to focus on, or choose one you already have.</T>
          </Text>
          <MadoHomuProjectPicker
            environmentId={environmentId}
            projectId={settings.madohomuProjectId}
            environments={projectSelection.linked}
            selectionIssue={projectSelection.selectionIssue}
            disabled={savingProject || projectSelection.isSelecting}
            canClear={actions.canWrite}
            onChange={(project) => void changeProject(project)}
          />
        </ScrollView>
      ) : reorderMode ? (
        <MadoHomuReorderList
          {...reorderSectionsOf(rows, leadingOf)}
          // One drop at a time: the next settings push would drop a second pending one early.
          disabled={!canEdit || dropPatch !== null}
          bottomInset={Math.max(insets.bottom, 18) + 18}
          onDrop={dropThread}
          onStep={stepThread}
        />
      ) : (
        <View className="flex-1">
          <View className="gap-3 px-5 pb-3" style={{ paddingTop: barOverlap + 12 }}>
            <Button
              label={gt`New thread`}
              icon="plus"
              size="compact"
              loading={busy}
              disabled={!actions.canCreate || !actions.canWrite || !actions.modelSelection}
              onPress={() => void create()}
            />
            {!actions.modelSelection ? (
              <Text className="text-sm text-foreground-muted">
                <T>Set up an agent in Settings to create threads.</T>
              </Text>
            ) : null}
          </View>
          <LegendList
            data={rows}
            extraData={{
              locale,
              settings,
              canEdit,
              settledHistoryStatus,
              settledLoading: settledShelf.loading,
              settledFailed: settledShelf.failed,
            }}
            renderScrollComponent={NativeScrollView}
            keyExtractor={(row) => row.key}
            getItemType={(row) => row.type}
            contentInsetAdjustmentBehavior="automatic"
            onScrollBeginDrag={() => openSwipeableRef.current?.close()}
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
            renderItem={renderRow}
          />
        </View>
      )}
      {settings.madohomuEnabled && choosingProject ? (
        <Sheet
          title={gt`Change project`}
          dismissDisabled={savingProject}
          onClose={() => setChoosingProject(false)}
        >
          <ScrollView
            contentInsetAdjustmentBehavior="automatic"
            contentContainerClassName="gap-4 p-5 pb-12"
          >
            <MadoHomuProjectPicker
              environmentId={environmentId}
              projectId={settings.madohomuProjectId}
              environments={projectSelection.linked}
              selectionIssue={projectSelection.selectionIssue}
              disabled={savingProject || projectSelection.isSelecting}
              canClear={false}
              onChange={(project) => void changeProject(project)}
            />
          </ScrollView>
        </Sheet>
      ) : null}
      {threadMenu.editor}
    </View>
  );
}
