import { useAtomValue } from "@effect/atom-react";
import {
  MADOHOMU_NEW_THREAD_TITLE,
  madohomuMorningBriefInput,
  madohomuRuntimeMode,
  findMadoHomuMorningBriefThread,
  MADOHOMU_PINNED_PLACE,
  type MadoHomuNewThreadPlace,
} from "@t3tools/client-runtime/madohomu";
import {
  DEFAULT_SERVER_SETTINGS,
  AuthOrchestrationOperateScope,
  ScheduledTaskId,
  ThreadId,
  type EnvironmentId,
  type MadoHomuThreadSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { useProjects, useEnvironmentServerConfig, useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { scheduledTaskDefaultModel } from "@t3tools/client-runtime/scheduled-task-model";
import { madohomuDropPatch, madohomuPlacePatch, type MadoHomuDrop } from "./madohomuList";

/** Settings and filing only, for screens that must not subscribe to every thread or task. */
export function useMadoHomuFiling(environmentId: EnvironmentId) {
  const settings = useEnvironmentServerConfig(environmentId)?.settings ?? DEFAULT_SERVER_SETTINGS;
  const update = useAtomCommand(serverEnvironment.updateSettings);
  const canWrite = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const save = async (patch: ServerSettingsPatch) =>
    (await update({ environmentId, input: { patch } }))._tag === "Success";
  // Read at save time so this hook stays off the thread list.
  const createdAt = (threadId: ThreadId) =>
    appAtomRegistry.get(
      environmentThreadShells.threadShellAtom(scopeThreadRef(environmentId, threadId)),
    )?.createdAt;
  const setThreadPlace = (threadId: ThreadId, place: { readonly section: string | null } | null) =>
    save(madohomuPlacePatch(settings, threadId, place, createdAt));
  /** Makes a section and files the thread at its end, in one save. */
  const moveToNewSection = (threadId: ThreadId, name: string) => {
    const id = uuidv4();
    return save({
      madohomuSections: [...settings.madohomuSections, { id, name }],
      ...madohomuPlacePatch(settings, threadId, { section: id }, createdAt),
    });
  };
  return { settings, canWrite, save, setThreadPlace, moveToNewSection };
}

export function useMadoHomuActions(environmentId: EnvironmentId) {
  const config = useEnvironmentServerConfig(environmentId);
  const { settings, canWrite, save, setThreadPlace, moveToNewSection } =
    useMadoHomuFiling(environmentId);
  const projects = useProjects();
  const threads = useThreadShells();
  const project =
    projects.find(
      (candidate) =>
        candidate.environmentId === environmentId &&
        candidate.id === settings.madohomuProjectId &&
        candidate.archivedAt === null,
    ) ?? null;
  const modelSelection = scheduledTaskDefaultModel(config, project);
  const taskQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const task =
    taskQuery.data?.tasks.find((row) => row.id === settings.madohomuMorningBriefTaskId) ?? null;
  const create = useAtomCommand(threadEnvironment.create);
  const upsert = useAtomCommand(serverEnvironment.upsertScheduledTask);
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled);
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canSchedule = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );

  const createThread = async (
    title: string = MADOHOMU_NEW_THREAD_TITLE,
    icon: string | null = null,
    place: MadoHomuNewThreadPlace = MADOHOMU_PINNED_PLACE,
  ) => {
    if (!settings.madohomuEnabled || !project || !modelSelection || !canWrite || !canOperate)
      return null;
    const threadId = ThreadId.make(uuidv4());
    const result = await create({
      environmentId,
      input: {
        threadId,
        projectId: project.id,
        title,
        modelSelection,
        runtimeMode: madohomuRuntimeMode(settings, project),
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        creationSource: "mobile",
      },
    });
    if (result._tag !== "Success") return null;
    const entry = {
      icon,
      prompt: "",
      pinned: place.pinned,
      ...(place.section === null ? {} : { section: place.section }),
    };
    return (await save({ madohomuThreads: { [threadId]: entry } })) ? threadId : null;
  };

  const setThreadOrder = (madohomuThreadOrder: ThreadId[]) => save({ madohomuThreadOrder });

  const dropThread = (threadId: ThreadId, drop: MadoHomuDrop) =>
    save(madohomuDropPatch(settings, threadId, drop));

  const addSection = (name: string) =>
    save({ madohomuSections: [...settings.madohomuSections, { id: uuidv4(), name }] });

  const renameSection = (id: string, name: string) =>
    save({
      madohomuSections: settings.madohomuSections.map((section) =>
        section.id === id ? { ...section, name } : section,
      ),
    });

  const moveSection = (id: string, direction: "up" | "down") => {
    const sections = [...settings.madohomuSections];
    const index = sections.findIndex((section) => section.id === id);
    const target = index + (direction === "up" ? -1 : 1);
    const moved = sections[index];
    const other = sections[target];
    if (!moved || !other || index < 0) return Promise.resolve(false);
    sections[index] = other;
    sections[target] = moved;
    return save({ madohomuSections: sections });
  };

  const deleteSection = (id: string) =>
    save({
      madohomuSections: settings.madohomuSections.filter((section) => section.id !== id),
      madohomuThreads: Object.fromEntries(
        Object.entries(settings.madohomuThreads)
          .filter(([, entry]) => entry.section === id)
          .map(([threadId, entry]) => [threadId, { ...entry, section: null }]),
      ) as Record<ThreadId, MadoHomuThreadSettings>,
    });

  const setMorningBrief = async (enabled: boolean, timeOfDay: string) => {
    if (!enabled) {
      if (!settings.madohomuMorningBriefTaskId || (taskQuery.isSuccess && !task)) return true;
      return (
        (
          await setEnabled({
            environmentId,
            input: { id: settings.madohomuMorningBriefTaskId, enabled: false },
          })
        )._tag === "Success"
      );
    }
    if (!settings.madohomuEnabled || !project || !modelSelection || !taskQuery.isSuccess)
      return false;
    const existing = findMadoHomuMorningBriefThread(
      threads,
      environmentId,
      project.id,
      task?.threadId ?? null,
    );
    const threadId = existing?.id ?? (await createThread("Morning brief", "☀️"));
    if (!threadId) return false;
    if (existing) {
      if (
        !(await save({
          madohomuThreads: {
            [threadId]: {
              ...settings.madohomuThreads[threadId],
              icon: "☀️",
              prompt: settings.madohomuThreads[threadId]?.prompt ?? "",
              pinned: true,
            },
          },
        }))
      )
        return false;
    }
    const result = await upsert({
      environmentId,
      input: madohomuMorningBriefInput({
        id: task?.id ?? settings.madohomuMorningBriefTaskId ?? ScheduledTaskId.make(uuidv4()),
        projectId: project.id,
        threadId,
        modelSelection,
        runtimeMode: madohomuRuntimeMode(settings, project),
        timeOfDay,
        creationSource: "mobile",
      }),
    });
    return result._tag === "Success" && save({ madohomuMorningBriefTaskId: result.value.task.id });
  };

  return {
    settings,
    project,
    modelSelection,
    task,
    taskQuery,
    canWrite,
    canCreate: canOperate,
    canSchedule,
    save,
    createThread,
    setMorningBrief,
    setThreadPlace,
    moveToNewSection,
    setThreadOrder,
    dropThread,
    addSection,
    renameSection,
    moveSection,
    deleteSection,
  };
}
