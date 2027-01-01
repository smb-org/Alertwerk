import { useId, useLayoutEffect, useRef } from "react";
import type { EditorAlert } from "../editor/preview";
import { Icon } from "../shell/icons";
import { onceClicked } from "./once-clicked";
import type { SceneTarget } from "./scene-geometry";
import { selectionText } from "./scene-selection";
import { GROUP_DRAG_TEXT, groupStateText, REMOVE_LABEL } from "./scene-texts";
import { SettingsHead } from "./SettingsHead";

/** Rechts, solange mehrere Alerts gewählt sind: wer, und was für alle zugleich geht. */
export function SceneGroup({ alerts, onTargets, isLocked, inScene, onSwitch, onTakeOut }: {
  /** Alle Gewählten, auch die, die eine Suche in der Liste gerade ausblendet. */
  alerts: readonly EditorAlert[];
  onTargets: ReadonlySet<SceneTarget>;
  isLocked: boolean;
  /** „in Gaming“ */
  inScene: string;
  onSwitch: (on: boolean) => void;
  onTakeOut: (targets: readonly SceneTarget[]) => void;
}) {
  const stateId = useId();
  const title = selectionText(alerts.length);
  const count = title.replace(" gewählt", "");
  const on = alerts.filter(({ id }) => onTargets.has(id)).length;
  const off = alerts.length - on;
  const state = groupStateText(on, alerts.length);
  // Stehen alle gleich, gibt es nur den einen Knopf. War es der andere, der gedrückt wurde, erbt er den Fokus.
  const actions = useRef<HTMLDivElement>(null);
  const isPressed = useRef(false);
  useLayoutEffect(() => {
    const isLost = document.activeElement === null || document.activeElement === document.body;
    if (isPressed.current && isLost) actions.current?.querySelector<HTMLElement>("[data-scene-switch]")?.focus({ preventScroll: true });
    isPressed.current = false;
  }, [on, off]);
  const button = (wanted: boolean) => <button key={state.isUniform ? "only" : String(wanted)} type="button" className="scene-group-switch"
    data-scene-switch={wanted ? "on" : "off"}
    aria-label={`Hier ${wanted ? "einschalten" : "ausschalten"}: ${count} ${inScene}`} aria-describedby={stateId} aria-disabled={isLocked || undefined}
    {...onceClicked(() => {
      if (isLocked) return;
      isPressed.current = true;
      onSwitch(wanted);
    })}>Hier {wanted ? "einschalten" : "ausschalten"}</button>;
  return <div className="scene-chosen" data-scene-values="group">
    <SettingsHead icon={<Icon name="alerts" />} name={title} detail={inScene} />
    <div className="scene-chosen-group">
      <h3 className="sr-only">Gewählt</h3>
      <ul className="scene-group-names">{alerts.map(({ id, name }) => <li key={id} title={name}>{name}</li>)}</ul>
    </div>
    <div className="scene-chosen-group">
      <h3 className="sr-only">In dieser Szene</h3>
      <p id={stateId} className={state.isUniform ? "sr-only" : "scene-settings-note"}>{state.text}</p>
      <div className="scene-group-actions" ref={actions}>
        {[off > 0 && button(true), on > 0 && button(false)]}
        <button type="button" className="scene-link" data-scene-remove aria-label={`${REMOVE_LABEL}: ${count}`} aria-disabled={isLocked || undefined}
          {...onceClicked(() => { if (!isLocked) onTakeOut(alerts.map(({ id }) => id)); })}>{REMOVE_LABEL}</button>
      </div>
      <p className="scene-settings-note">{GROUP_DRAG_TEXT}</p>
    </div>
  </div>;
}
