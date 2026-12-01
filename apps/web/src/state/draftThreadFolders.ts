import type { ScopedThreadRef, ThreadFolderId } from "@t3tools/contracts";

// Drafts opened from a folder. Their threads join the folder once created.
const draftFolders = new Map<string, ThreadFolderId>();
const keyOf = (ref: ScopedThreadRef) => `${ref.environmentId}\u0000${ref.threadId}`;

export function setDraftThreadFolder(draftRef: ScopedThreadRef, folderId: ThreadFolderId | null) {
  if (folderId === null) draftFolders.delete(keyOf(draftRef));
  else draftFolders.set(keyOf(draftRef), folderId);
}

export function readDraftThreadFolder(draftRef: ScopedThreadRef): ThreadFolderId | null {
  return draftFolders.get(keyOf(draftRef)) ?? null;
}
