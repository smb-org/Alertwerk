/**
 * Wer in diesem Tab gerade Eingaben zum Inhalt eines Widgets hält, „Widgets“ oder der Entwurf der Szene: Die andere Ansicht
 * nimmt dann keinen an. Hält nur Kennungen, nie eine Eingabe.
 */
import { useSyncExternalStore } from "react";

export interface WidgetHolds {
  /** `record_id` des Widgets, dessen Formular unter „Widgets“ Eingaben hat oder speichert. */
  form: string | null;
  /** Die Szene, deren Entwurf Inhalt hält, und die `record_id` ihrer Widgets, auch der darin entfernten. */
  scene: { key: string; widgets: readonly string[] } | null;
}

const listeners = new Set<() => void>();
let holds: WidgetHolds = { form: null, scene: null };

export const getWidgetHolds = (): WidgetHolds => holds;

/** Ersetzt, was eine der beiden Ansichten hält. */
export function setWidgetHolds(patch: Partial<WidgetHolds>): void {
  const next = { ...holds, ...patch };
  if (JSON.stringify(next) === JSON.stringify(holds)) return;
  holds = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export const useWidgetHolds = (): WidgetHolds => useSyncExternalStore(subscribe, getWidgetHolds, getWidgetHolds);
