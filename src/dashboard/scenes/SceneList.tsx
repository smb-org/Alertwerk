import { useId, useState, type KeyboardEvent, type MouseEvent } from "react";
import type { OverlayInfo } from "../../shared/overlays";
import type { WidgetView } from "../../shared/widgets";
import { addsToSelection } from "../editor/layer-actions";
import type { EditorAlert } from "../editor/preview";
import { EventIcon } from "../event-log/icons";
import { followView } from "../shell/Rail";
import { hashOf } from "../shell/views";
import { showBlockedText } from "../widgets/widget-texts";
import { onceClicked } from "./once-clicked";
import { widgetTarget, type SceneTarget } from "./scene-geometry";
import { widgetInScene } from "./scene-places";
import type { SceneSelection } from "./scene-selection";
import { inSceneText } from "./scene-texts";
import { selectOnKey } from "./SceneStage";
import type { ScenePlacements } from "./use-scene-placements";
import { isSwitching } from "./use-scene-switches";

interface SceneListProps {
  sceneKey: string;
  scenes: readonly OverlayInfo[] | undefined;
  alerts: readonly EditorAlert[];
  /** Auch die, die nicht in dieser Szene liegen. */
  widgets: readonly WidgetView[];
  topfiScene: string;
  /** Das zuletzt Gewählte. */
  selectedId: SceneTarget | null;
  selection: SceneSelection;
  /** Jeder Klick nimmt einen Alert dazu oder heraus, auch ohne Umschalt. */
  picksSeveral: boolean;
  /** Was in dieser Szene an ist. */
  onTargets: ReadonlySet<SceneTarget>;
  isSolo: boolean;
  placements: ScenePlacements;
  onSelect: (target: SceneTarget) => void;
  onToggle: (alertId: number) => void;
  onPicksSeveral: (picksSeveral: boolean) => void;
  onOpen: (alert: EditorAlert) => void;
  onSolo: (isSolo: boolean) => void;
  onAddWidget: (widget: WidgetView) => void;
  onMoveTopfi: () => void;
  onOpenTopfiSettings: () => void;
}

/**
 * Was in der Szene liegt und was nicht. Das Auge schaltet sofort, auch im laufenden Stream; ein Klick auf die Zeile wählt
 * nur aus.
 */
export function SceneList({ sceneKey, scenes, alerts, widgets, topfiScene, selectedId, selection, picksSeveral, onTargets, isSolo, placements,
  onSelect, onToggle, onPicksSeveral, onOpen, onSolo, onAddWidget, onMoveTopfi, onOpenTopfiSettings }: SceneListProps) {
  const [query, setQuery] = useState("");
  const { ready, topfiReady, widgetsReady, busyAlertIds, topfiBusy, widgetsBusy } = placements;
  const { wanted, switchAlerts, switchWidget, topfiMoving } = placements.switches;
  const nameOf = (key: string) => scenes?.find((scene) => scene.key === key)?.name;
  const inScene = inSceneText(sceneKey, scenes);
  const matches = (name: string) => name.toLocaleLowerCase("de").includes(query.trim().toLocaleLowerCase("de"));

  const found = widgets.filter(({ name }) => matches(name));
  const here = found.filter((widget) => widgetInScene(widget, sceneKey).place !== null);
  const away = found.filter((widget) => widgetInScene(widget, sceneKey).place === null);
  const foundAlerts = alerts.filter(({ name }) => matches(name));
  const isTopfiHere = topfiScene === sceneKey;
  const showsTopfi = matches("Topfi");
  const isAwayEmpty = away.length === 0 && (isTopfiHere || !showsTopfi);
  const isEmpty = here.length === 0 && foundAlerts.length === 0 && !(isTopfiHere && showsTopfi);

  /** Was jede wählbare Zeile hat. */
  const pick = (event: Parameters<typeof addsToSelection>[0], target: SceneTarget): void => {
    if (typeof target === "number" && (picksSeveral || addsToSelection(event))) onToggle(target); else onSelect(target);
  };
  const row = (target: SceneTarget, isReady: boolean, isBusy: boolean) => ({
    className: `scene-list-row${selection.includes(target) ? " is-selected" : ""}${!isReady || isBusy ? " is-disabled" : ""}${onTargets.has(target) ? "" : " is-off"}`,
    "data-target-id": target,
    "aria-current": selectedId === target ? "true" as const : undefined,
    tabIndex: 0,
    onClick: (event: MouseEvent) => pick(event, target),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => selectOnKey(event, () => pick(event, target))
  });

  return <>
    <div className="scene-list-head"><h2>In dieser Szene</h2>
      {alerts.length > 1 && <button type="button" className="scene-pick-several" data-scene-several aria-pressed={picksSeveral}
        title="Mehrere wählen (oder Umschalt-Klick)" onClick={() => onPicksSeveral(!picksSeveral)}>Mehrere wählen</button>}
    </div>
    <div className="scene-list-tools">
      <input type="search" aria-label="Platzierungen suchen" placeholder="Suchen" value={query}
        onChange={(event) => setQuery(event.currentTarget.value)} />
      <button type="button" className="btn-small" data-scene-solo disabled={!isSolo && selectedId === null}
        onClick={() => onSolo(!isSolo)}>{isSolo ? "Im Editor alle zeigen" : `Im Editor nur ${selection.length > 1 ? "diese" : "diesen"} zeigen`}</button>
    </div>
    <p className="scene-legend"><span><EyeIcon isOpen />an in dieser Szene</span><span><EyeIcon isOpen={false} />aus</span></p>
    <div className="scene-list-rows">
      {here.length > 0 && <h3>Widgets</h3>}
      {here.map((widget) => {
        const target = widgetTarget(widget);
        return <div key={target} {...row(target, widgetsReady, widgetsBusy)}>
          <WidgetEye widget={widget} isOn={onTargets.has(target)} isBusy={isSwitching(wanted, sceneKey, widget)} inScene={inScene}
            onSwitch={(on) => switchWidget(sceneKey, widget, on)} />
        </div>;
      })}
      {isTopfiHere && showsTopfi && <div {...row("topfi", topfiReady, topfiBusy)}>
        <span className="scene-eye-space" />
        <div className="scene-list-title"><strong>Topfi</strong><span className="scene-list-sub">erscheint, wenn Topfi spricht</span></div>
        <a className="scene-list-action" href={hashOf("topfi")} aria-label="Einstellung von Topfi" onClick={(event) => {
          event.stopPropagation();
          followView(event, onOpenTopfiSettings);
        }}>Einstellung</a>
      </div>}
      {foundAlerts.length > 0 && <h3>Alerts</h3>}
      {foundAlerts.map((alert) => {
        const { id, name } = alert;
        const isOn = onTargets.has(id);
        const isBusy = busyAlertIds.has(id);
        const rule = alert.used_by?.[0] as { name: string; event?: string } | undefined;
        const onText = isOn ? "läuft hier" : "aus";
        const state = `${onText} · ${rule?.name ?? "in keiner Regel"}`;
        const isMarked = selection.includes(id) && (picksSeveral || selection.length > 1);
        return <div key={id} {...row(id, ready, isBusy)} role="group" aria-label={`${name}, ${onText}${isMarked ? ", gewählt" : ""}`}>
          <Eye isOn={isOn} isBusy={isSwitching(wanted, sceneKey, alert)} label={`${name} ${inScene} ${isOn ? "ausschalten" : "einschalten"}`}
            onSwitch={(on) => switchAlerts(sceneKey, [alert], on)} />
          {rule ? <EventIcon type={rule.event} /> : <span className="ev-icon" aria-hidden="true" />}
          <div className="scene-list-title"><strong title={name}>{name}</strong>
            <span className="scene-list-sub" title={state}>{state}</span></div>
          <button type="button" className="scene-open" data-scene-open={id} aria-label="Öffnen" title="Öffnen" aria-disabled={isBusy || undefined}
            onClick={(event) => { event.stopPropagation(); if (!isBusy) onOpen(alert); }}><EditIcon /></button>
        </div>;
      })}
      {isEmpty && <p className="scene-list-none">{query.trim() === "" ? "Hier liegt noch nichts." : "Nichts gefunden."}</p>}
    </div>
    {/* Mit mehreren Szenen steht die Gruppe immer da: Dort sucht man, was hier fehlt. */}
    {(!isAwayEmpty || (query.trim() === "" && (scenes?.length ?? 1) > 1)) && <>
      <div className="scene-list-head"><h2>Nicht in dieser Szene</h2></div>
      <div className="scene-list-rows">
        {away.map((widget) => <div key={widget.id} className="scene-away-row" data-away-id={widgetTarget(widget)} role="group"
          aria-label={`${widget.name}, nicht in dieser Szene`} tabIndex={-1}>
          <div className="scene-list-title"><strong title={widget.name}>{widget.name}</strong><span className="scene-list-sub">Widget</span></div>
          <button type="button" className="scene-list-action" aria-label={`Hinzufügen: ${widget.name}`}
            {...onceClicked(() => onAddWidget(widget))}>Hinzufügen</button>
        </div>)}
        {!isTopfiHere && showsTopfi && <div className="scene-away-row" data-away-id="topfi" role="group" aria-label="Topfi, nicht in dieser Szene"
          tabIndex={-1}>
          <div className="scene-list-title"><strong>Topfi</strong>
            <span className="scene-list-sub">liegt in „{nameOf(topfiScene) ?? "einer anderen Szene"}“</span></div>
          <button type="button" className="scene-list-action" aria-label="Hierher legen: Topfi" aria-disabled={topfiMoving || undefined}
            {...onceClicked(onMoveTopfi)}>Hierher legen</button>
        </div>}
        {isAwayEmpty && <p className="scene-list-none">Alle Widgets und Topfi liegen hier.</p>}
      </div>
    </>}
  </>;
}

/** Der Inhalt der Zeile eines Widgets. Lässt es sich nicht einblenden, steht dort, warum. */
function WidgetEye({ widget, isOn, isBusy, inScene, onSwitch }: {
  widget: WidgetView; isOn: boolean; isBusy: boolean; inScene: string; onSwitch: (on: boolean) => void;
}) {
  const stateId = useId();
  const { name } = widget;
  const reason = showBlockedText(widget);
  // Ausblenden geht immer.
  const isLocked = !isOn && reason !== null;
  return <>
    <Eye isOn={isOn} isBusy={isBusy} isLocked={isLocked} describedBy={isLocked ? stateId : undefined}
      label={`${name} ${inScene} ${isOn ? "ausblenden" : "einblenden"}`} onSwitch={onSwitch} />
    <div className="scene-list-title"><strong title={name}>{name}</strong>
      {/* Der Grund hält seinen Platz auch, solange es eingeblendet ist: Sonst spränge die Liste beim Ausblenden. */}
      <span className="scene-list-sub scene-list-state" data-reserve={reason ?? undefined}><span id={stateId} aria-live="polite">
        {isOn ? "eingeblendet" : reason ?? "ausgeblendet"}</span></span></div>
  </>;
}

/** Der Schalter für diese Szene, `aria-pressed` heißt an. Gesperrt bleibt er fokussierbar, damit sein Grund zu hören ist. */
function Eye({ isOn, isBusy, isLocked = false, label, describedBy, onSwitch }: {
  isOn: boolean; isBusy: boolean; isLocked?: boolean; label: string; describedBy?: string; onSwitch: (on: boolean) => void;
}) {
  return <button type="button" className="scene-eye" aria-pressed={isOn} aria-label={label} title={label} aria-describedby={describedBy}
    aria-disabled={isLocked || isBusy || undefined} {...onceClicked(() => { if (!isLocked && !isBusy) onSwitch(!isOn); })}><EyeIcon isOpen={isOn} /></button>;
}

function EditIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16Z" /><path d="m13.5 6.5 4 4" />
  </svg>;
}

function EyeIcon({ isOpen }: { isOpen: boolean }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true" focusable="false">
    {isOpen ? <>
      <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
      <circle cx="12" cy="12" r="2.5" />
    </> : <>
      <path d="M3 3l18 18" />
      <path d="M10.6 6.2A10.7 10.7 0 0 1 12 6c6.5 0 10 6 10 6a16 16 0 0 1-3 3.6" />
      <path d="M6.2 6.9C3.5 8.4 2 12 2 12s3.5 6 10 6c1.3 0 2.4-.2 3.4-.7" />
    </>}
  </svg>;
}
