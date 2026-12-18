import { useSyncExternalStore } from "react";

/**
 * Media whose deletion is queued or running. Renaming and trimming run outside the media queue, so they check here
 * instead: a PATCH for a medium that is about to go would get a 404 and, if the deletion fails, report a video as gone
 * that still exists.
 */
const deleting = new Set<string>();
const listeners = new Set<() => void>();

function entry(channelId: string, id: number): string {
  return `${channelId}:${String(id)}`;
}

function emit(): void {
  for (const listener of listeners) listener();
}

/** Marks the medium as being deleted; the returned function lifts the mark, whatever the outcome. */
export function markDeleting(channelId: string, id: number): () => void {
  const name = entry(channelId, id);
  deleting.add(name);
  emit();
  return () => {
    deleting.delete(name);
    emit();
  };
}

export function useIsDeleting(channelId: string, id: number): boolean {
  const name = entry(channelId, id);
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => deleting.has(name)
  );
}
