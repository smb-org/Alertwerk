/** „Alert testen“, ohne React: was sich testen lässt, womit es beginnt und wann ein laufender Test endet. */
import type { CanvasSize } from "../../shared/types";
import type { EditorAlert } from "../editor/preview";
import { alertFrameIn } from "./scene-geometry";
import { alertInScene, scenesOfAlert } from "./scene-places";
import type { SceneSelection } from "./scene-selection";

export interface TestEntry { alert: EditorAlert; isOn: boolean }

/** Was mit dem Entwurf in der Szene liegt, auch Ausgeschaltetes. */
export const testEntries = (alerts: readonly EditorAlert[], sceneKey: string): TestEntry[] => alerts.flatMap((alert) => {
  const { isPlaced, on } = alertInScene(alert, sceneKey);
  return isPlaced ? [{ alert, isOn: on }] : [];
});

/** Das Fenster beginnt mit dem in der Szene gewählten Alert, sonst mit dem ersten. Das Ergebnis ist die `record_id`. */
export function firstPick(entries: readonly TestEntry[], selection: SceneSelection): string | null {
  const chosen = [...selection].reverse().find((target) => entries.some(({ alert }) => alert.id === target));
  return (entries.find(({ alert }) => alert.id === chosen) ?? entries[0])?.alert.record_id ?? null;
}

/** Wo der Alert gespeichert an ist. Nur dort spielt ihn ein Test in OBS. */
export function savedScenesOf(recordId: string, saved: readonly EditorAlert[] | undefined): string[] {
  const alert = saved?.find((item) => item.record_id === recordId);
  return alert ? scenesOfAlert(alert) : [];
}

/** Ändert sich das, passt das Gespielte nicht mehr ins Bild, und der Test hält an. `null`: Der Alert liegt nicht mehr hier. */
export function testStand(recordId: string, { entries, sceneKey, mainSize, sceneSize, isPeeking }: {
  entries: readonly TestEntry[]; sceneKey: string; mainSize: CanvasSize; sceneSize: CanvasSize; isPeeking: boolean;
}): string | null {
  const entry = entries.find(({ alert }) => alert.record_id === recordId);
  if (!entry) return null;
  const { x, y, sw } = alertFrameIn(entry.alert, sceneKey, mainSize);
  return [x, y, sw, sceneSize.w, sceneSize.h, isPeeking].join(" ");
}
