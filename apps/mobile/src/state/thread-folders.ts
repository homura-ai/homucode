import { m } from "../i18n/messages";
import { msg, useGT } from "gt-react-native";
import { useAtomValue } from "@effect/atom-react";
import {
  createThreadFolderMemberKeysAtom,
  findThreadFolder,
  scopedThreadFolderKey,
} from "@t3tools/client-runtime/state/thread-folders";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { effectiveSnoozed, isShelvedSettled } from "@t3tools/client-runtime/state/thread-settled";
import type { MenuAction } from "@react-native-menu/menu";
import {
  ThreadFolderId,
  ThreadFolderName,
  type ScopedThreadRef,
  type ThreadFolderMutation,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { useEffect, useMemo } from "react";

import * as Dialog from "../components/ui/Dialog";
import { uuidv4 } from "../lib/uuid";
import { appAtomRegistry } from "./atom-registry";
import { environmentServerConfigsAtom, serverEnvironment, threadFoldersAtom } from "./server";
import { environmentSnapshotAtom } from "./shell";
import { threadFamilies } from "./threads";
import { useAtomCommand } from "./use-atom-command";

const missingFolderMembersAtom = createThreadFolderMemberKeysAtom(
  threadFoldersAtom,
  environmentSnapshotAtom,
);

export function useThreadFolders() {
  const memberKeys = useAtomValue(missingFolderMembersAtom);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- retains folder members omitted from the environment shell
  useEffect(() => {
    return threadFamilies.mountGroup(
      appAtomRegistry,
      JSON.parse(memberKeys) as readonly ScopedThreadRef[],
    );
  }, [memberKeys]);
  return useAtomValue(threadFoldersAtom);
}

const writableFolderEnvironmentsAtom = Atom.make(
  (get) =>
    new Set(
      [...get(environmentServerConfigsAtom)].flatMap(([id, config]) =>
        config.environment.capabilities.threadFolders === true &&
        get(serverEnvironment.mutateThreadFolders.permissionAtom(id))
          ? [id]
          : [],
      ),
    ),
);

const isThreadFolderName = Schema.is(ThreadFolderName);
const FOLDER_CREATE = "extra:thread-folder:create";
const FOLDER_REMOVE = "extra:thread-folder:remove";
const FOLDER_MOVE_PREFIX = "extra:thread-folder:move:";

/** Matches the thread list: a folder whose every loaded member is settled sits under Settled. */
function settledFolderIds(
  folders: ReturnType<typeof useThreadFolders>,
  threads: readonly EnvironmentThreadShell[],
  now: string,
): ReadonlySet<string> {
  const byKey = new Map(threads.map((thread) => [`${thread.environmentId}:${thread.id}`, thread]));
  const settled = new Set<string>();
  for (const folder of folders) {
    const members = folder.threadIds.flatMap((threadId) => {
      const thread = byKey.get(`${folder.environmentId}:${threadId}`);
      return thread === undefined ? [] : [thread];
    });
    if (
      members.length > 0 &&
      members.every((member) => isShelvedSettled(member) && !effectiveSnoozed(member, { now }))
    ) {
      settled.add(scopedThreadFolderKey(folder));
    }
  }
  return settled;
}

export function useThreadFolderMenu(
  folders: ReturnType<typeof useThreadFolders>,
  threads: readonly EnvironmentThreadShell[],
  now: string,
) {
  const gt = useGT();
  const writableEnvironments = useAtomValue(writableFolderEnvironmentsAtom);
  const mutate = useAtomCommand(serverEnvironment.mutateThreadFolders, { reportFailure: false });
  const settledFolders = useMemo(
    () => settledFolderIds(folders, threads, now),
    [folders, threads, now],
  );

  const forThread = (thread: EnvironmentThreadShell) => {
    const current = findThreadFolder(folders, thread);
    const filed = current !== null;
    if (!writableEnvironments.has(thread.environmentId)) return { filed, actions: undefined };
    const destinations = folders.filter(
      (folder) => folder.environmentId === thread.environmentId && folder.id !== current?.id,
    );
    const destination = (folder: (typeof destinations)[number]) => ({
      id: `${FOLDER_MOVE_PREFIX}${folder.id}`,
      title: folder.name,
    });
    const isSettled = (folder: (typeof destinations)[number]) =>
      settledFolders.has(scopedThreadFolderKey(folder));
    const settledDestinations = destinations.filter(isSettled);
    const actions: MenuAction[] = [
      {
        id: "extra:thread-folder",
        title: gt("Move to folder"),
        image: "folder",
        subactions: [
          { id: FOLDER_CREATE, title: gt("New folder…"), image: "folder.badge.plus" },
          ...destinations.filter((folder) => !isSettled(folder)).map(destination),
          ...(settledDestinations.length > 0
            ? [
                {
                  id: "extra:thread-folder:settled",
                  title: gt("Settled folders"),
                  subactions: settledDestinations.map(destination),
                },
              ]
            : []),
          ...(current ? [{ id: FOLDER_REMOVE, title: gt("Remove from folder") }] : []),
        ],
      },
    ];
    return { filed, actions };
  };

  const onAction = (thread: EnvironmentThreadShell, action: string) => {
    const commit = (input: ThreadFolderMutation) => {
      void mutate({ environmentId: thread.environmentId, input }).then((result) => {
        if (result._tag !== "Failure") return;
        const error = Cause.squash(result.cause);
        Dialog.alert(
          m(msg("Could not update folder")),
          error instanceof Error ? error.message : m(msg("The folder could not be updated.")),
        );
      });
    };

    if (action === FOLDER_CREATE) {
      Dialog.prompt({
        title: m(msg("New folder")),
        initialValue: "",
        placeholder: m(msg("Folder name")),
        confirmText: m(msg("Create")),
        onConfirm: (value) => {
          const name = value.trim();
          if (!isThreadFolderName(name)) {
            Dialog.alert(
              m(msg("Invalid folder name")),
              m(msg("Use a name between 1 and 80 characters.")),
            );
            return;
          }
          commit({
            type: "folder.create",
            folderId: ThreadFolderId.make(`folder:${uuidv4()}`),
            name,
            threadIds: [thread.id],
          });
        },
      });
    } else if (action === FOLDER_REMOVE) {
      commit({ type: "folder.move", folderId: null, threadIds: [thread.id] });
    } else if (action.startsWith(FOLDER_MOVE_PREFIX)) {
      commit({
        type: "folder.move",
        folderId: ThreadFolderId.make(action.slice(FOLDER_MOVE_PREFIX.length)),
        threadIds: [thread.id],
      });
    }
  };

  return { forThread, onAction };
}
