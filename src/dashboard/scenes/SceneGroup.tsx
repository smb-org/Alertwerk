import { useId } from "react";
import type { EditorAlert } from "../editor/preview";
import { onceClicked } from "./once-clicked";
import type { SceneTarget } from "./scene-geometry";
import { selectionText } from "./scene-selection";

/** Steht statt der Zahlenfelder, solange mehrere Alerts gewählt sind, und ist genauso hoch. Schalten wirkt sofort. */
export function SceneGroup({ alerts, onTargets, isBusy, inScene, onSwitch }: {
  /** Alle Gewählten, auch die, die eine Suche in der Liste gerade ausblendet. */
  alerts: readonly EditorAlert[];
  onTargets: ReadonlySet<SceneTarget>;
  /** An einem von ihnen wird gerade geschaltet. */
  isBusy: boolean;
  /** „in Gaming“ */
  inScene: string;
  onSwitch: (on: boolean) => void;
}) {
  const stateId = useId();
  const title = selectionText(alerts.length);
  const names = alerts.map(({ name }) => name).join(", ");
  const on = alerts.filter(({ id }) => onTargets.has(id)).length;
  const off = alerts.length - on;
  const state = off === 0 ? "alle an" : on === 0 ? "alle aus" : `${String(on)} an, ${String(off)} aus`;
  /** Gesperrt bleibt der Knopf fokussierbar: Nach dem Schalten stünde der Fokus sonst nirgends. */
  const button = (wanted: boolean, isDone: boolean) => <button type="button" className="scene-list-action" data-scene-switch={wanted ? "on" : "off"}
    aria-label={`Hier ${wanted ? "einschalten" : "ausschalten"}: ${title.replace(" gewählt", "")} ${inScene}`} aria-describedby={stateId}
    aria-disabled={isDone || isBusy || undefined} data-done={isDone || undefined}
    {...onceClicked(() => { if (!isDone && !isBusy) onSwitch(wanted); })}>Hier {wanted ? "einschalten" : "ausschalten"}</button>;
  return <div className="scene-values" data-scene-values="group">
    <h2>{title}</h2>
    <div className="scene-group-info"><span title={names}>{names}</span><span id={stateId}>{state}</span></div>
    <div className="scene-group-actions">{button(true, off === 0)}{button(false, on === 0)}</div>
  </div>;
}
