import { useAtomValue } from "@effect/atom-react";
import { createPendingThreadOrderHold } from "@t3tools/client-runtime/state/thread-order-hold";
import { Atom } from "effect/reactivity";
import { layoutThreadFolders } from "@t3tools/client-runtime/state/thread-folders";

import { appAtomRegistry } from "./atom-registry";
import { environmentServerConfigsAtom, threadFoldersAtom } from "./server";
import { steadyNavigationThreadShellsAtom } from "./threads";
import { queuedThreadKeysAtom } from "./use-thread-outbox";

export const threadArrangementOpenAtom = Atom.make(false).pipe(Atom.keepAlive);

export const threadDropBusyAtom = Atom.make(false).pipe(Atom.keepAlive);

const unfiledThreadShellsAtom = Atom.make((get) => {
  const threads = get(steadyNavigationThreadShellsAtom);
  const folders = get(threadFoldersAtom);
  return folders.length ? layoutThreadFolders({ threads, folders }).unfiled : threads;
});

export const { pendingThreadOrderAtom, getPendingThreadOrder, beginPendingThreadOrder } =
  createPendingThreadOrderHold({
    registry: appAtomRegistry,
    threadsAtom: unfiledThreadShellsAtom,
    serverConfigsAtom: environmentServerConfigsAtom,
    queuedThreadKeysAtom,
    label: "mobile:pending-thread-order",
  });

export function usePendingThreadOrder() {
  return useAtomValue(pendingThreadOrderAtom);
}
