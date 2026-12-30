import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cropFrameToContentDetailed, type CropClampField } from "../../editor";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import type { WidgetPlace, WidgetView } from "../../shared/widgets";
import type { EditorAlert } from "../editor/preview";
import { confirmLive, mayBeLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { clampWidgetPlace } from "../widgets/widget-data";
import { clampSceneAlert, clampSceneTopfi, lowestTopfiY, widgetTarget, type SceneTarget, type TopfiFrame } from "./scene-geometry";
import { MAIN_SCENE } from "./scene-places";
import { onceClicked } from "./once-clicked";
import type { PlacementCommits, ScenePlacements } from "./use-scene-placements";

interface SceneValuesProps extends PlacementCommits {
  sceneKey: string;
  sceneSize: CanvasSize;
  /** Leinwand der Alerts ohne eigenen Rahmen, auch beim Zuschneiden. */
  mainSize: CanvasSize;
  alerts: readonly EditorAlert[];
  widgets: readonly WidgetView[];
  active: boolean;
  selectedId: SceneTarget | null;
  frameOf: (alert: EditorAlert) => AlertFrame;
  placeOf: (widget: WidgetView) => WidgetPlace;
  topfiFrame: TopfiFrame;
  isReady: (target: SceneTarget) => boolean;
  isBusy: (target: SceneTarget) => boolean;
  commitCrop: ScenePlacements["commitCrop"];
  /** Nimmt ein Widget aus der Szene. */
  onTakeOut: (widget: WidgetView) => void;
}

interface CropWarning {
  alert: EditorAlert;
  doc: EditorAlert["doc"];
  left: number;
  top: number;
  changes: string[];
  trigger: HTMLButtonElement;
}

const fieldLabels = { x: "X", y: "Y", width: "Breite" } as const;

/** Ein Griff auf die Bühne übernimmt zuerst den getippten Wert; sonst ginge er mit dem Wechsel des Ziels verloren. */
export function commitFocusedNumber(): void {
  const focused = document.activeElement;
  if (focused instanceof HTMLInputElement && focused.dataset.sceneField) focused.blur();
}

/** Zahlenfelder für das gewählte Ziel: eine feste Fläche über der Liste, damit beim Wählen nichts springt. */
export function SceneValues({ sceneKey, sceneSize, mainSize, alerts, widgets, active, selectedId, frameOf, placeOf, topfiFrame, isReady,
  isBusy, commitAlerts, commitCrop, commitTopfi, commitWidget, onTakeOut }: SceneValuesProps) {
  const cropWarningRef = useRef<HTMLDivElement>(null);
  // Die Rückfrage gehört zum gewählten Ziel: Wechselt es oder verlässt man die Szene, verfällt sie.
  const [cropState, setCropState] = useState<{ active: boolean; target: SceneTarget | null; warning: CropWarning | null }>(
    () => ({ active, target: selectedId, warning: null }));
  if (cropState.active !== active || cropState.target !== selectedId) setCropState({ active, target: selectedId, warning: null });
  const cropWarning = cropState.warning;
  const setCropWarning = useCallback((warning: CropWarning | null): void => setCropState({ active, target: selectedId, warning }), [active, selectedId]);
  const mainSizeRef = useRef({ w: mainSize.w, h: mainSize.h });
  useLayoutEffect(() => {
    const previous = mainSizeRef.current;
    if (previous.w !== mainSize.w || previous.h !== mainSize.h) {
      const warning = cropWarning;
      const activeElement = warning?.trigger.ownerDocument.activeElement;
      const focusIsInWarning = activeElement !== null && activeElement !== undefined && cropWarningRef.current?.contains(activeElement);
      setCropWarning(null);
      if (focusIsInWarning && warning?.trigger.isConnected) warning.trigger.focus({ preventScroll: true });
    }
    mainSizeRef.current = { w: mainSize.w, h: mainSize.h };
  }, [cropWarning, mainSize.h, mainSize.w, setCropWarning]);
  useLayoutEffect(() => {
    const warning = cropWarning;
    if (!warning) return;
    cropWarningRef.current?.querySelector<HTMLButtonElement>("[data-crop-warning-cancel]")?.focus({ preventScroll: true });
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setCropWarning(null);
      warning.trigger.focus({ preventScroll: true });
    };
    warning.trigger.ownerDocument.addEventListener("keydown", onKeyDown);
    return () => warning.trigger.ownerDocument.removeEventListener("keydown", onKeyDown);
  }, [cropWarning, setCropWarning]);

  function cropAlert(alert: EditorAlert, button: HTMLButtonElement): void {
    setCropWarning(null);
    const cropped = cropFrameToContentDetailed(alert.doc, mainSize);
    if (cropped.clamped && JSON.stringify(cropped.doc) === JSON.stringify(alert.doc)) {
      toast("Rahmen lässt sich nicht weiter verkleinern", "hint");
      return;
    }
    if (!cropped.doc.frame) return;
    if (!cropped.clamped) {
      setCropWarning(null);
      void commitCrop(alert, cropped.doc);
      return;
    }
    if (mayBeLive()) {
      // Eine Frage statt zwei: die Zuschnitt-Warnung steht in der Stream-Rückfrage.
      const warning = `Beim Zuschneiden werden Werte begrenzt: ${describeCropClamps(cropped.clampedFields).join(", ")}.`;
      void Promise.resolve(confirmLive("save", warning)).then((ok) => { if (ok) void commitCrop(alert, cropped.doc, true); });
      return;
    }
    const rect = button.getBoundingClientRect();
    const view = button.ownerDocument.defaultView;
    const width = Math.min(300, (view?.innerWidth ?? 1024) - 32);
    const estimatedHeight = 176;
    const top = rect.bottom + estimatedHeight + 8 < (view?.innerHeight ?? 768)
      ? rect.bottom + 8 : Math.max(8, rect.top - estimatedHeight - 8);
    const left = Math.max(16, Math.min(rect.right - width, (view?.innerWidth ?? 1024) - width - 16));
    setCropWarning({ alert, doc: cropped.doc, left, top, changes: describeCropClamps(cropped.clampedFields), trigger: button });
  }

  const alert = alerts.find((item) => item.id === selectedId) ?? null;
  const widget = widgets.find((item) => widgetTarget(item) === selectedId) ?? null;
  const chosen: PlacementSnapshot | null = selectedId === "topfi" ? { kind: "topfi", scene: sceneKey, frame: topfiFrame }
    : widget ? { kind: "widget", scene: sceneKey, widget, frame: placeOf(widget) }
      : alert ? { kind: "alert", scene: sceneKey, alert, frame: frameOf(alert) } : null;
  const lowestY = lowestTopfiY(topfiFrame.sw, sceneSize);
  const name = widget?.name ?? alert?.name ?? "Topfi";
  const disabled = selectedId === null || !isReady(selectedId) || isBusy(selectedId);

  function commitNumber(version: PlacementSnapshot, key: "x" | "y" | "sw", value: number): void {
    if (version.kind === "topfi") void commitTopfi(version.scene, version.frame, { ...version.frame, [key]: value });
    else if (version.kind === "widget") void commitWidget(version.scene, version.widget, { ...version.frame, [key]: value });
    else {
      const { x, y, sw } = version.frame;
      void commitAlerts(version.scene, [{ start: version.alert, place: { x, y, sw, [key]: value } }]);
    }
  }

  return <>
    {!chosen ? <div className="scene-values" /> : <div className="scene-values" data-scene-values={selectedId}>
      <h2 title={name}>{name}</h2>
      <div className="scene-values-fields" data-scene-placement-controls aria-disabled={disabled}>
        {(["x", "y", "width"] as const).map((field) => <SceneNumber key={`${String(selectedId)}-${field}`}
          label={`${name} ${fieldLabels[field]} %`} field={field} id={String(selectedId)} disabled={disabled}
          value={chosen.frame[field === "width" ? "sw" : field]} snapshot={chosen} onCommit={commitNumber} />)}
      </div>
      {chosen.kind === "topfi" && <span className="scene-values-note">{lowestY === null ? "Festes Widget, immer quadratisch."
        : `In dieser Szene reicht Topfi höchstens bis Y ${lowestY.toLocaleString("de", { maximumFractionDigits: 1 })}.`}</span>}
      {/* Nie gesperrt: Der Klick kann auf ein eben getipptes Feld folgen, dessen Platz noch geschrieben wird. */}
      {chosen.kind === "widget" && <button type="button" className="scene-crop" data-scene-take-out aria-label={`Herausnehmen: ${name}`}
        {...onceClicked(() => onTakeOut(chosen.widget))}>Herausnehmen</button>}
      {/* Es ändert die Leinwand und damit den Alert in jeder Szene; deshalb nur dort, wo sein Rahmen steht. */}
      {chosen.kind === "alert" && sceneKey === MAIN_SCENE && <button type="button" className="scene-crop float-trigger" data-scene-crop={chosen.alert.id}
        aria-expanded={cropWarning?.alert.id === chosen.alert.id} disabled={disabled} aria-label={`An Inhalt anpassen: ${name}`}
        onClick={(event) => cropAlert(chosen.alert, event.currentTarget)}>An Inhalt anpassen</button>}
    </div>}
    {cropWarning && createPortal(<div ref={cropWarningRef} className="scene-crop-warning float" data-scene-crop-warning role="dialog"
      aria-label="An Inhalt anpassen" style={{ left: `${String(cropWarning.left)}px`, top: `${String(cropWarning.top)}px` }}>
      <strong className="float-title">Beim Zuschneiden werden Werte begrenzt:</strong>
      <ul>{cropWarning.changes.map((change) => <li key={change}>{change}</li>)}</ul>
      <div className="scene-crop-warning-actions">
        <button type="button" className="btn-primary" onClick={() => {
          const current = cropWarning;
          setCropWarning(null);
          void commitCrop(current.alert, current.doc);
        }}>Trotzdem anpassen</button>
        <button type="button" className="btn-small" data-crop-warning-cancel onClick={() => {
          const current = cropWarning;
          setCropWarning(null);
          current.trigger.focus({ preventScroll: true });
        }}>Abbrechen</button>
      </div>
    </div>, document.body)}
  </>;
}

function describeCropClamps(fields: readonly CropClampField[]): string[] {
  const labels: Record<CropClampField, string> = {
    frame: "Rahmen wird begrenzt",
    "text-size": "Textgröße wird kleiner",
    "text-stroke": "Textkontur wird angepasst",
    "text-shadow-blur": "Schattenunschärfe wird angepasst",
    "text-shadow-offset": "Schatten wird kürzer",
    "text-background": "Text-Hintergrund wird angepasst",
    "shape-border": "Formkontur wird angepasst",
    "shape-glow": "Leuchten wird abgeschnitten",
    "avatar-ring": "Avatar-Ring wird angepasst"
  };
  return fields.length > 0 ? [...new Set(fields)].map((field) => labels[field]) : ["Rahmen wird begrenzt"];
}

/** Stand und Szene, mit denen eine Eingabe begann. */
type PlacementSnapshot = { scene: string } & ({ kind: "alert"; alert: EditorAlert; frame: AlertFrame } |
  { kind: "topfi"; frame: TopfiFrame } |
  { kind: "widget"; widget: WidgetView; frame: WidgetPlace });

function SceneNumber({ label, field, id, value, disabled = false, snapshot, onCommit }: {
  label: string;
  field: "x" | "y" | "width";
  id: string;
  value: number;
  disabled?: boolean;
  snapshot: PlacementSnapshot;
  onCommit: (snapshot: PlacementSnapshot, field: "x" | "y" | "sw", value: number) => void;
}) {
  const start = useRef<PlacementSnapshot | null>(null);
  const editing = useRef(false);
  const committed = useRef(false);
  const edited = useRef(false);
  const [draft, setDraft] = useState(() => numberText(value));
  const latest = useRef(snapshot);
  useEffect(() => { latest.current = snapshot; });

  useEffect(() => {
    if (editing.current && edited.current) return;
    // Nach „Abbrechen“ liegt der Fokus noch im Feld: Anzeige und Ausgangsstand folgen dem gespeicherten Wert.
    setDraft(numberText(value));
    if (editing.current) start.current = structuredClone(latest.current);
  }, [value]);

  function begin(): void {
    start.current = structuredClone(snapshot);
    editing.current = true;
    committed.current = false;
    edited.current = false;
  }

  function commit(): void {
    if (!editing.current || committed.current) return;
    editing.current = false;
    committed.current = true;
    const baseline = start.current ?? snapshot;
    start.current = null;
    const fieldName = field === "width" ? "sw" : field;
    if (!edited.current) {
      setDraft(numberText(value));
      return;
    }
    edited.current = false;
    commitValue(baseline, fieldName, draft);
  }

  function change(value: string, input: HTMLInputElement): void {
    setDraft(value);
    // Autofill and other browser supplied values can arrive without a focus event.
    // Treat that change as a committed value; normal keyboard edits still commit on blur/Enter.
    if (!editing.current && document.activeElement !== input) {
      const fieldName = field === "width" ? "sw" : field;
      commitValue(structuredClone(snapshot), fieldName, value);
      committed.current = true;
      return;
    }
    if (!editing.current) begin();
    edited.current = true;
  }

  function commitValue(baseline: PlacementSnapshot, fieldName: "x" | "y" | "sw", text: string): void {
    const entered = Number(text);
    // Auch was der Browser nicht als Zahl liest, kommt als leerer Text an.
    if (text.trim() === "" || !Number.isFinite(entered)) {
      setDraft(numberText(value));
      return;
    }
    const next = baseline.kind === "topfi"
      ? clampSceneTopfi({ ...baseline.frame, [fieldName]: entered })
      : baseline.kind === "widget" ? clampWidgetPlace({ ...baseline.frame, [fieldName]: entered })
        : clampSceneAlert({ ...baseline.frame, [fieldName]: entered });
    const nextValue = next[fieldName];
    if (baseline.frame[fieldName] !== nextValue) onCommit(baseline, fieldName, nextValue);
    setDraft(numberText(nextValue));
  }

  return <label className="scene-number"><span>{field === "width" ? "Breite" : field.toUpperCase()} %</span>
    <input type="number" step="0.5" aria-label={label} data-scene-id={id} data-scene-field={field}
      disabled={disabled} value={draft} onFocus={begin} onChange={(event) => change(event.currentTarget.value, event.currentTarget)}
      onBlur={commit} onKeyDown={(event) => {
        if (event.key === "Enter") { event.preventDefault(); commit(); }
      }} /></label>;
}

function numberText(value: number): string {
  return Number.isFinite(value) ? String(Number(value.toFixed(2))) : "0";
}

