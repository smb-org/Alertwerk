import { useId, useState, type ReactNode } from "react";
import type { OverlayInfo } from "../../shared/overlays";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import { widgetKindInfo, type WidgetPlace, type WidgetView } from "../../shared/widgets";
import type { EditorAlert, EditorMedia } from "../editor/preview";
import { EventIcon } from "../event-log/icons";
import { Icon } from "../shell/icons";
import { onceClicked } from "./once-clicked";
import { alertKindText, isSavedShown, widgetSwitch } from "./scene-chosen";
import type { HeldElement } from "./scene-draft";
import type { SceneConnection } from "./scene-connection";
import { lowestTopfiY, widgetTarget, type SceneTarget, type TopfiFrame } from "./scene-geometry";
import { NOT_ON_STAGE_TEXT, REMOVE_LABEL, switchText, TOPFI_KIND_TEXT, topfiLimitText } from "./scene-texts";
import { pendingRuleForAlert } from "./scene-new-alert";
import { AlertDetails, TopfiDetails } from "./SceneDetails";
import { SceneIcon } from "./SceneIcon";
import { SettingsHead } from "./SettingsHead";
import type { SceneEdits } from "./use-scene-draft";

interface SceneValuesProps extends Pick<SceneEdits, "isReady" | "isLocked" | "hold" | "place" | "saved" | "draft" | "removePendingAlertRule"> {
  sceneKey: string;
  sceneName: string;
  connection?: SceneConnection;
  scenes: readonly OverlayInfo[] | undefined;
  sceneSize: CanvasSize;
  /** Leinwand der Alerts ohne eigenen Rahmen. */
  mainSize: CanvasSize;
  media: readonly EditorMedia[];
  active: boolean;
  alerts: readonly EditorAlert[];
  widgets: readonly WidgetView[];
  selectedId: SceneTarget | null;
  /** Was in dieser Szene an ist. */
  onTargets: ReadonlySet<SceneTarget>;
  frameOf: (alert: EditorAlert) => AlertFrame;
  placeOf: (widget: WidgetView) => WidgetPlace;
  topfiFrame: TopfiFrame;
  onSwitch: (targets: readonly SceneTarget[], on: boolean) => void;
  /** Nimmt Alerts oder ein Widget aus der Szene. */
  onTakeOut: (targets: readonly SceneTarget[]) => void;
  onOpen: (alert: EditorAlert) => void;
  /** Der Inhalt des gewählten Widgets. */
  widgetContent: ReactNode;
  onOpenTopfiSettings: () => void;
}

const fields = [{ key: "x", name: "x", label: "X" }, { key: "y", name: "y", label: "Y" }, { key: "sw", name: "width", label: "Breite" }] as const;

/** Felder, die Getipptes erst beim Verlassen übernehmen: die Zahlen zum Platz und die Farben im Inhalt. */
const COMMITS_ON_BLUR = "[data-scene-field],[data-scene-content] .color-field input";

/** Ein Griff auf die Bühne und „Speichern“ übernehmen zuerst den getippten Wert; sonst ginge er verloren. */
export function commitFocusedField(): void {
  const focused = document.activeElement;
  if (focused instanceof HTMLInputElement && focused.matches(COMMITS_ON_BLUR)) focused.blur();
}

/** Das eine Gewählte: Kopf, was nur in dieser Szene gilt, und sein Inhalt oder der Weg dorthin. */
export function SceneValues(props: SceneValuesProps) {
  const { sceneKey, sceneName, connection, sceneSize, alerts, widgets, selectedId, onTargets, frameOf, placeOf, topfiFrame, saved, draft, isReady, isLocked, hold,
    place, onSwitch, onTakeOut } = props;
  const reasonId = useId();
  const alert = alerts.find((item) => item.id === selectedId);
  const widget = widgets.find((item) => widgetTarget(item) === selectedId);
  const chosen = selectedId === "topfi" ? topfiFrame : widget ? placeOf(widget) : alert && frameOf(alert);
  if (selectedId === null || !chosen) return null;
  const name = widget?.name ?? alert?.name ?? "Topfi";
  const disabled = !isReady(selectedId);
  const isOn = onTargets.has(selectedId);
  const switched = widget ? widgetSwitch(widget, isOn, isSavedShown(saved.widgets, widget, sceneKey))
    : { reason: null, isBlocked: false };
  const { reason } = switched;
  const usedBy: ReadonlyArray<{ name: string; event?: string }> = alert?.used_by ?? [];
  const pendingRule = alert ? pendingRuleForAlert(draft, alert.record_id) : undefined;
  const shownBy = pendingRule
    ? [{ name: pendingRule.name, event: pendingRule.event_type }, ...usedBy] : usedBy;

  return <div className="scene-chosen" data-scene-values={selectedId}>
    {alert ? <SettingsHead icon={shownBy[0] ? <EventIcon type={shownBy[0].event} /> : <Icon name="alerts" />}
      name={name} detail={alertKindText(shownBy)} />
      : widget ? <SettingsHead icon={<SceneIcon icon={{ type: "widget", kind: widget.kind }} size={20} />} name={name} detail={widgetKindInfo(widget.kind)?.label ?? "Widget"} />
        : <SettingsHead icon={<Icon name="topfi" />} name={name} detail={TOPFI_KIND_TEXT} />}
    <div className="scene-chosen-group">
      <h3>In dieser Szene</h3>
      {selectedId !== "topfi" && <>
        <div className="scene-chosen-switch-row">
          <button type="button" role="switch" className="scene-switch" aria-checked={isOn}
            aria-disabled={isLocked || switched.isBlocked || undefined} aria-describedby={reason === null ? undefined : reasonId}
            {...onceClicked(() => { if (isLocked || switched.isBlocked) return; commitFocusedField(); onSwitch([selectedId], !isOn); })}>
            {switchText(alert ? "alert" : "widget", isOn)}</button>
          <button type="button" className="scene-link" data-scene-remove aria-label={`${REMOVE_LABEL}: ${name}`}
            aria-disabled={isLocked || undefined}
            {...onceClicked(() => { if (isLocked) return; commitFocusedField(); onTakeOut([selectedId]); })}>{REMOVE_LABEL}</button>
        </div>
        {!isOn && <p className="scene-settings-note">{NOT_ON_STAGE_TEXT}</p>}
        {reason !== null && <p id={reasonId} className="scene-settings-note">{reason}</p>}
      </>}
      <div className="scene-values-fields" data-scene-placement-controls aria-disabled={disabled}>
        {fields.map(({ key, name: field, label }) => <SceneNumber key={`${String(selectedId)}-${field}`} label={`${name} ${label} %`}
          text={label} field={field} id={String(selectedId)} disabled={disabled} value={chosen[key]}
          onStart={() => hold(selectedId)} onCommit={(held, value) => place([{ held, patch: { [key]: value } }])} />)}
      </div>
      {selectedId === "topfi" && <p className="scene-settings-note">{topfiLimitText(lowestTopfiY(topfiFrame.sw, sceneSize))}</p>}
    </div>
    {alert ? <AlertDetails key={alert.id} alert={alert} sceneKey={sceneKey} sceneName={sceneName} connection={connection}
      pendingRule={pendingRule} scenes={props.scenes} media={props.media} mainSize={props.mainSize} active={props.active}
      isLocked={isLocked} onOpen={props.onOpen} onRemovePendingRule={props.removePendingAlertRule} />
      : widget ? props.widgetContent
        : <TopfiDetails onOpen={props.onOpenTopfiSettings} />}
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
