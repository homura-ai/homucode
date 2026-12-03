import { m } from "~/i18n/messages";
import { msg } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { resolveMadoHomuSelection } from "@t3tools/client-runtime/madohomu";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { useRouter, useSearch } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import {
  useProjects,
  useThreadProjection,
  useThreadShell,
  useThreadStatus,
  useVisibleThreadShells,
} from "../../state/entities";
import { useEnvironmentShellStatus } from "../../state/shell";
import { useSnoozeWakeClock } from "../Sidebar.logic";
import {
  groupWebMadoHomuThreads,
  listWebMadoHomuThreads,
  madohomuCreatedThreadIdsAtom,
  madohomuFirstRowId,
  madohomuNamedThread,
  startMadoHomuThread,
} from "../../madohomu";
import { useSidebar } from "../ui/sidebar";
import { toastManager } from "../ui/toast";

/** MadoHomu's project threads, grouped the way the sidebar shows them. */
export function useMadoHomuThreads(environmentId: EnvironmentId) {
  const settings = useEnvironmentSettings(environmentId);
  const project =
    useProjects().find(
      (p) => p.environmentId === environmentId && p.id === settings.madohomuProjectId,
    ) ?? null;
  const search = useSearch({ from: "/_chat/madohomu" });
  const threads = listWebMadoHomuThreads(
    useVisibleThreadShells(),
    environmentId,
    project?.id,
    settings,
    search.threadId,
  );
  const clockMs = useSnoozeWakeClock(threads);
  const now = new Date(clockMs).toISOString();
  const groups = groupWebMadoHomuThreads(threads, settings, now);
  return { settings, project, threads, groups, now };
}

/**
 * The thread MadoHomu shows (see `resolveMadoHomuSelection`). The page, the sidebar highlight
 * and the thread shortcuts all read this one choice.
 */
export function useMadoHomuSelection(environmentId: EnvironmentId) {
  const search = useSearch({ from: "/_chat/madohomu" });
  const { groups, project } = useMadoHomuThreads(environmentId);
  const ref = search.threadId ? scopeThreadRef(environmentId, search.threadId) : null;
  const shell = useThreadShell(ref);
  const detailRef = shell === null ? ref : null;
  const { named, listLoaded } = madohomuNamedThread({
    ref,
    shell,
    detail: useThreadProjection(detailRef),
    detailStatus: useThreadStatus(detailRef),
    shellStatus: useEnvironmentShellStatus(environmentId),
    created: useAtomValue(madohomuCreatedThreadIdsAtom),
  });
  const selection = resolveMadoHomuSelection({
    namedId: search.threadId,
    named,
    projectId: project?.id ?? null,
    listLoaded,
    firstId: madohomuFirstRowId(groups),
  });
  return { ...selection, namedId: search.threadId, namedLoaded: named !== null };
}

export function useMadoHomuSelectedThreadId(environmentId: EnvironmentId): ThreadId | null {
  return useMadoHomuSelection(environmentId).threadId;
}

/**
 * MadoHomu's "New thread" button, the same path as the keyboard command (`startMadoHomuThread`).
 * It shows the sidebar, where the new thread's row opens for naming.
 */
export function useMadoHomuNewThread() {
  const router = useRouter();
  const { isMobile, setOpen, setOpenMobile } = useSidebar();
  const [creating, setCreating] = useState(false);
  const creatingRef = useRef(false);
  const createThread = () => {
    if (creatingRef.current) return Promise.resolve();
    creatingRef.current = true;
    setCreating(true);
    if (isMobile) setOpenMobile(true);
    else setOpen(true);
    return startMadoHomuThread(router)
      .then((started) => {
        if (!started) toastManager.add({ type: "error", title: m(msg("Could not create thread")) });
      })
      .finally(() => {
        creatingRef.current = false;
        setCreating(false);
      });
  };
  return { createThread, creating };
}
