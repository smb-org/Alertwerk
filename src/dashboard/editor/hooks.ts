import { useCallback, useSyncExternalStore } from "react";
import type { EditorSnapshot, EditorStore } from "./store";

export function useEditor<T>(store: EditorStore, selector: (snapshot: EditorSnapshot) => T): T {
  const getSelected = useCallback(() => selector(store.getSnapshot()), [selector, store]);
  return useSyncExternalStore(store.subscribe, getSelected, getSelected);
}

export function useEditorTime(store: EditorStore): number {
  return useSyncExternalStore(store.subscribeTime, store.getTimeSnapshot, store.getTimeSnapshot);
}
