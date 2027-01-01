import { useState } from "react";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import type { WidgetPlace, WidgetView } from "../../shared/widgets";
import type { EditorAlert } from "../editor/preview";
import { onceClicked } from "./once-clicked";
import type { HeldElement } from "./scene-draft";
import { lowestTopfiY, widgetTarget, type SceneTarget, type TopfiFrame } from "./scene-geometry";
import type { SceneEdits } from "./use-scene-draft";

interface SceneValuesProps extends Pick<SceneEdits, "isReady" | "isLocked" | "hold" | "place"> {
  sceneSize: CanvasSize;
  alerts: readonly EditorAlert[];
  widgets: readonly WidgetView[];
  selectedId: SceneTarget | null;
  frameOf: (alert: EditorAlert) => AlertFrame;
  placeOf: (widget: WidgetView) => WidgetPlace;
  topfiFrame: TopfiFrame;
  /** Nimmt einen Alert oder ein Widget aus der Szene. */
  onTakeOut: (target: SceneTarget) => void;
}

const fields = [{ key: "x", name: "x", label: "X" }, { key: "y", name: "y", label: "Y" }, { key: "sw", name: "width", label: "Breite" }] as const;

/** Ein Griff auf die Bühne und „Speichern“ übernehmen zuerst den getippten Wert; sonst ginge er verloren. */
export function commitFocusedNumber(): void {
  const focused = document.activeElement;
  if (focused instanceof HTMLInputElement && focused.dataset.sceneField) focused.blur();
}

/** Zahlenfelder für das gewählte Ziel: eine feste Fläche über der Liste, damit beim Wählen nichts springt. */
export function SceneValues({ sceneSize, alerts, widgets, selectedId, frameOf, placeOf, topfiFrame, isReady, isLocked, hold, place,
  onTakeOut }: SceneValuesProps) {
  const alert = alerts.find((item) => item.id === selectedId);
  const widget = widgets.find((item) => widgetTarget(item) === selectedId);
  const chosen = selectedId === "topfi" ? topfiFrame : widget ? placeOf(widget) : alert && frameOf(alert);
  if (selectedId === null || !chosen) return <div className="scene-values" />;
  const name = widget?.name ?? alert?.name ?? "Topfi";
  const lowestY = lowestTopfiY(topfiFrame.sw, sceneSize);
  const disabled = !isReady(selectedId);

  return <div className="scene-values" data-scene-values={selectedId}>
    <h2 title={name} tabIndex={-1} data-settings-heading>{name}</h2>
    <div className="scene-values-fields" data-scene-placement-controls aria-disabled={disabled}>
      {fields.map(({ key, name: field, label }) => <SceneNumber key={`${String(selectedId)}-${field}`} label={`${name} ${label} %`}
        text={label} field={field} id={String(selectedId)} disabled={disabled} value={chosen[key]}
        onStart={() => hold(selectedId)} onCommit={(held, value) => place([{ held, patch: { [key]: value } }])} />)}
    </div>
    {selectedId === "topfi" && <span className="scene-values-note">{lowestY === null ? "Festes Widget, immer quadratisch."
      : `In dieser Szene reicht Topfi höchstens bis Y ${lowestY.toLocaleString("de", { maximumFractionDigits: 1 })}.`}</span>}
    {selectedId !== "topfi" && <button type="button" className="scene-take-out" data-scene-take-out aria-label={`Herausnehmen: ${name}`}
      aria-disabled={isLocked || undefined} {...onceClicked(() => { if (!isLocked) onTakeOut(selectedId); })}>Herausnehmen</button>}
  </div>;
}

/** Übernimmt bei Enter und beim Verlassen. Grenzen und Raster setzt der Entwurf, danach steht hier sein Wert. */
function SceneNumber({ label, text, field, id, value, disabled, onStart, onCommit }: {
  label: string;
  text: string;
  field: string;
  id: string;
  value: number;
  disabled: boolean;
  /** Hält beim ersten Zeichen fest, wovon die Eingabe ausgeht. */
  onStart: () => HeldElement | null;
  onCommit: (held: HeldElement, value: number) => void;
}) {
  /** Getipptes, das noch nicht übernommen ist. */
  const [typed, setTyped] = useState<{ text: string; held: HeldElement | null } | null>(null);

  function commit(entered: typeof typed): void {
    setTyped(null);
    if (!entered?.held) return;
    const { text: number, held } = entered;
    // Auch was der Browser nicht als Zahl liest, kommt als leerer Text an.
    if (number.trim() !== "" && Number.isFinite(Number(number))) onCommit(held, Number(number));
  }

  return <label className="scene-number"><span>{text} %</span>
    <input type="number" step="0.5" aria-label={label} data-scene-id={id} data-scene-field={field}
      disabled={disabled} value={typed?.text ?? numberText(value)} onChange={(event) => {
        const entered = { text: event.currentTarget.value, held: typed ? typed.held : onStart() };
        // Autofill schreibt ohne Fokus; dann käme auch kein Verlassen.
        if (document.activeElement === event.currentTarget) setTyped(entered);
        else commit(entered);
      }}
      onBlur={() => commit(typed)} onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); commit(typed); }
      }} /></label>;
}

function numberText(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toFixed(2))) : "0";
}
