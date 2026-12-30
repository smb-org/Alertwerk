import { useCallback, useRef, useState } from "react";
import type { WidgetView } from "../../shared/widgets";
import type { EditorAlert } from "../editor/preview";
import { useWidgetWrites } from "../widgets/widget-data";
import { useSceneWrites } from "./scene-data";
import { alertInScene, widgetInScene } from "./scene-places";

/** Was gerade geschaltet wird, mit dem gewünschten Zustand. */
type Wanted = ReadonlyMap<string, boolean>;

export interface SceneSwitches {
  /** Ändert sich nur, wenn ein Schalten beginnt oder endet; dazu gehören `isAlertOn` und `isWidgetOn`. */
  wanted: Wanted;
  switchAlert: (scene: string, alert: EditorAlert, on: boolean) => void;
  switchWidget: (scene: string, widget: WidgetView, on: boolean) => void;
  /** Legt Topfi in diese Szene; liefert, ob er dort liegt. */
  moveTopfi: (scene: string) => Promise<boolean>;
  topfiMoving: boolean;
}

const keyOf = (scene: string, recordId: string): string => `${scene} ${recordId}`;

/** Ob an diesem Auge gerade gefragt oder geschrieben wird. */
export const isSwitching = (wanted: Wanted, scene: string, { record_id }: { record_id: string }): boolean =>
  wanted.has(keyOf(scene, record_id));
/** Ob der Alert dort an ist; während des Schaltens schon der neue Zustand. */
export const isAlertOn = (wanted: Wanted, scene: string, alert: EditorAlert): boolean =>
  wanted.get(keyOf(scene, alert.record_id)) ?? alertInScene(alert, scene).on;
/** Ob das Widget dort eingeblendet ist; während des Schaltens schon der neue Zustand. */
export const isWidgetOn = (wanted: Wanted, scene: string, widget: WidgetView): boolean =>
  wanted.get(keyOf(scene, widget.record_id)) ?? widgetInScene(widget, scene).shown;

/**
 * Die Augen des Szenen-Editors. Jedes steht für sich: Gesperrt ist nur das, an dem gerade geschrieben wird, und ein
 * zweiter Klick darauf zählt nicht. Bei Fehler oder Abbruch gilt wieder der gespeicherte Zustand.
 */
export function useSceneSwitches({ channelId, switchAlert }: {
  channelId: string;
  /** Meldet Fehler selbst. */
  switchAlert: (scene: string, alert: EditorAlert, on: boolean) => Promise<unknown>;
}): SceneSwitches {
  const { showWidget, hideWidget } = useWidgetWrites(channelId, { queueSwitches: true });
  const { moveTopfi } = useSceneWrites(channelId);
  const [wanted, setWanted] = useState<Wanted>(() => new Map());
  const running = useRef(new Set<string>());

  const run = useCallback(async (key: string, on: boolean, write: () => Promise<unknown>): Promise<void> => {
    if (running.current.has(key)) return;
    running.current.add(key);
    setWanted((current) => new Map(current).set(key, on));
    try { await write(); } catch { /* Der Schreibweg hat den Fehler schon gemeldet. */ }
    finally {
      running.current.delete(key);
      setWanted((current) => new Map([...current].filter(([item]) => item !== key)));
    }
  }, []);

  return {
    wanted,
    switchAlert: (scene, alert, on) => { void run(keyOf(scene, alert.record_id), on, () => switchAlert(scene, alert, on)); },
    switchWidget: (scene, widget, on) => { void run(keyOf(scene, widget.record_id), on,
      () => (on ? showWidget : hideWidget).run({ widget, overlay: scene })); },
    moveTopfi: async (scene) => {
      try { return (await moveTopfi.run({ overlay: scene }))?.overlay === scene; }
      catch { return false; }
    },
    topfiMoving: moveTopfi.isPending
  };
}
