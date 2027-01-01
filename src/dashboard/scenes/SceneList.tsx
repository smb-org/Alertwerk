import { useEffect, useId, useRef, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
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
import { alertInScene, scenesOfAlert, widgetInScene } from "./scene-places";
import type { SceneSelection } from "./scene-selection";
import { isContested } from "./scene-conflicts";
import { isTakenOutElsewhere, rowChange, type ElementRef, type ItemRef } from "./scene-draft";
import { CONTESTED_TEXT, EMPTY_SCENE_TEXT, inSceneText, rowChangeText } from "./scene-texts";
import { selectOnKey } from "./SceneStage";
import type { SceneEdits } from "./use-scene-draft";

interface SceneListProps {
  sceneKey: string;
  scenes: readonly OverlayInfo[] | undefined;
  /** Auch die, die nicht in dieser Szene liegen. */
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
  edits: SceneEdits;
  onSelect: (target: SceneTarget) => void;
  onToggle: (alertId: number) => void;
  onPicksSeveral: (picksSeveral: boolean) => void;
  onOpen: (alert: EditorAlert) => void;
  onOpenWidget: (id: number) => void;
  /** Nur in einer Spalte: Dort stehen die Einstellungen weit unter der Zeile. */
  onOpenSettings?: () => void;
  onAddWidget: (widget: WidgetView) => void;
  onAddAlert: (alert: EditorAlert) => void;
  onBringTopfi: () => void;
  onOpenTopfiSettings: () => void;
  /** Der Knopf „Hinzufügen“ am Kopf. */
  addAction: ReactNode;
  /** Die Suche über der Liste. */
  query: string;
  onQuery: (query: string) => void;
}

/**
 * Was in der Szene liegt und was nicht. Das Auge schaltet nur im Entwurf; ein Klick auf die Zeile wählt aus.
 */
export function SceneList({ sceneKey, scenes, alerts, widgets, topfiScene, selectedId, selection, picksSeveral, onTargets, edits,
  onSelect, onToggle, onPicksSeveral, onOpen, onOpenWidget, onOpenSettings, onAddWidget, onAddAlert, onBringTopfi, onOpenTopfiSettings,
  addAction, query, onQuery }: SceneListProps) {
  const { isReady, isLocked, switchOn, putAlert, putWidget } = edits;
  const scrollRef = useRef<HTMLDivElement>(null);
  // Wer auf der Bühne wählt, sieht auch die Zeile. In einer Spalte rollte dafür die Seite.
  const isColumn = onOpenSettings === undefined;
  useEffect(() => {
    if (!isColumn || selectedId === null) return;
    scrollRef.current?.querySelector<HTMLElement>(".scene-list-row[aria-current]")?.scrollIntoView?.({ block: "nearest" });
  }, [isColumn, selectedId]);
  /** Was sich an einer Zeile beim Speichern ändert, in Worten; der gespeicherte Stand trägt nichts davon. */
  const changeOf = (ref: ElementRef) => {
    const change = edits.isPeeking ? null : rowChange(edits.draft, edits.saved, ref);
    return change && (isContested(edits.conflicts, ref) ? CONTESTED_TEXT : rowChangeText(change));
  };
  /** Ob neben der Änderung auch das Auge genannt wird: nicht, wenn sie es schon nennt oder ein Hinzugefügtes an ist. */
  const namesSwitch = (ref: ElementRef, isOn: boolean): boolean => {
    const change = rowChange(edits.draft, edits.saved, ref);
    return isContested(edits.conflicts, ref) || change === "moved" || (change === "added" && !isOn);
  };
  const nameOf = (key: string) => scenes?.find((scene) => scene.key === key)?.name;
  const inScene = inSceneText(sceneKey, scenes);
  /** Ob das Widget gespeichert hier eingeblendet ist. */
  const isSavedShown = (widget: WidgetView) => edits.saved.widgets?.some((item) =>
    item.record_id === widget.record_id && widgetInScene(item, sceneKey).shown) ?? false;
  const matches = (name: string) => name.toLocaleLowerCase("de").includes(query.trim().toLocaleLowerCase("de"));

  const found = widgets.filter(({ name }) => matches(name));
  const here = found.filter((widget) => widgetInScene(widget, sceneKey).place !== null);
  const away = found.filter((widget) => widgetInScene(widget, sceneKey).place === null);
  const isAlertHere = (alert: EditorAlert) => alertInScene(alert, sceneKey).isPlaced;
  const hereAlerts = alerts.filter((alert) => isAlertHere(alert) && matches(alert.name));
  const awayAlerts = alerts.filter((alert) => !isAlertHere(alert) && matches(alert.name));
  const isTakenOut = (ref: ItemRef) => !edits.isPeeking && isTakenOutElsewhere(edits.draft, edits.saved, ref);
  /** Steht an der Zeile, wenn der Alert mit dem Entwurf in keiner Szene an ist. */
  const nowhereText = (alert: EditorAlert, isChanged: boolean) =>
    scenesOfAlert(alert).length > 0 ? null : isChanged ? "dann nirgends zu sehen" : "nirgends zu sehen";
  const isTopfiHere = topfiScene === sceneKey;
  const topfiChange = changeOf({ kind: "topfi" });
  const topfiText = topfiChange ?? "erscheint, wenn Topfi spricht";
  const showsTopfi = matches("Topfi");
  const isAwayEmpty = away.length === 0 && awayAlerts.length === 0 && (isTopfiHere || !showsTopfi);
  const isEmpty = here.length === 0 && hereAlerts.length === 0 && !(isTopfiHere && showsTopfi);

  /** Was jede wählbare Zeile hat. */
  const pick = (event: Parameters<typeof addsToSelection>[0], target: SceneTarget): void => {
    if (typeof target === "number" && (picksSeveral || addsToSelection(event))) onToggle(target); else onSelect(target);
  };
  const row = (target: SceneTarget) => ({
    className: `scene-list-row${selection.includes(target) ? " is-selected" : ""}${isReady(target) ? "" : " is-disabled"}${onTargets.has(target) ? "" : " is-off"}`,
    "data-target-id": target,
    "aria-current": selectedId === target ? "true" as const : undefined,
    tabIndex: 0,
    onClick: (event: MouseEvent) => pick(event, target),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => selectOnKey(event, () => pick(event, target))
  });

  /** An der gewählten Zeile der Weg zu dem, was rechts bzw. unten steht. */
  const settingsWay = (target: SceneTarget, name: string) => onOpenSettings && selectedId === target &&
    <button type="button" className="scene-list-action" aria-label={`Einstellungen: ${name}`}
      onClick={(event) => { event.stopPropagation(); onOpenSettings(); }}>Einstellungen</button>;

  return <>
    <div className="scene-list-head"><h2>In dieser Szene</h2>{addAction}</div>
    <div className="scene-list-tools">
      <input type="search" aria-label="Platzierungen suchen" placeholder="Suchen" value={query}
        onChange={(event) => onQuery(event.currentTarget.value)} />
    </div>
    <div className="scene-list-scroll" ref={scrollRef}>
      <p className="scene-legend"><span><EyeIcon isOpen />an in dieser Szene</span><span><EyeIcon isOpen={false} />aus</span></p>
      <div className="scene-list-rows">
        {here.length > 0 && <h3>Widgets</h3>}
        {here.map((widget) => {
          const target = widgetTarget(widget);
          const isOn = onTargets.has(target);
          const ref = { kind: "widget", record_id: widget.record_id } as const;
          const change = changeOf(ref);
          // Ein Grund, aus dem es nicht geht, steht immer da.
          const reason = isOn ? null : showBlockedText(widget);
          const state = reason ?? (change && !namesSwitch(ref, isOn) ? null : isOn ? "eingeblendet" : "ausgeblendet");
          return <div key={target} {...row(target)} role="group" aria-label={[widget.name, change, state].filter(Boolean).join(", ")}>
            <WidgetEye widget={widget} isOn={isOn} isSavedOn={isSavedShown(widget)} isLocked={isLocked} inScene={inScene}
              change={change ?? undefined} state={state}
              onSwitch={(on) => switchOn([target], on)} />
            {settingsWay(target, widget.name)}
            <WidgetOpen widget={widget} isLocked={isLocked} onOpen={onOpenWidget} />
          </div>;
        })}
        {isTopfiHere && showsTopfi && <div {...row("topfi")} role="group" aria-label={`Topfi, ${topfiText}`}>
          <span className="scene-eye-space" />
          <div className="scene-list-title"><strong>Topfi</strong><span className="scene-list-sub">
            {topfiChange ? <Mark text={topfiText} /> : topfiText}</span></div>
          {settingsWay("topfi", "Topfi")}
          <a className="scene-open" href={hashOf("topfi")} aria-label="Einstellung von Topfi" title="Einstellung von Topfi" onClick={(event) => {
            event.stopPropagation();
            followView(event, onOpenTopfiSettings);
          }}><EditIcon /></a>
        </div>}
        {hereAlerts.length > 0 && <div className="scene-list-group"><h3>Alerts</h3>
          {alerts.filter(isAlertHere).length > 1 && <button type="button" className="scene-pick-several" data-scene-several aria-pressed={picksSeveral}
            title="Mehrere wählen (oder Umschalt-Klick)" onClick={() => onPicksSeveral(!picksSeveral)}>Mehrere wählen</button>}
        </div>}
        {hereAlerts.map((alert) => {
          const { id, name } = alert;
          const isOn = onTargets.has(id);
          const rule = alert.used_by?.[0] as { name: string; event?: string } | undefined;
          const ref = { kind: "alert", record_id: alert.record_id } as const;
          const change = changeOf(ref);
          const state = change && !namesSwitch(ref, isOn) ? null : isOn ? "läuft hier" : "aus";
          const nowhere = nowhereText(alert, change !== null);
          const detail = nowhere ?? rule?.name ?? "in keiner Regel";
          const isMarked = selection.includes(id) && (picksSeveral || selection.length > 1);
          return <div key={id} {...row(id)} role="group" aria-label={[name, change, state, nowhere, isMarked && "gewählt"].filter(Boolean).join(", ")}>
            <Eye isOn={isOn} isLocked={isLocked} label={`${name} ${inScene} ${isOn ? "ausschalten" : "einschalten"}`}
              onSwitch={(on) => switchOn([id], on)} />
            {rule ? <EventIcon type={rule.event} /> : <span className="ev-icon" aria-hidden="true" />}
            <div className="scene-list-title"><strong title={name}>{name}</strong>
              <span className={`scene-list-sub${nowhere ? " scene-list-wrap" : ""}`} title={[change, state, detail].filter(Boolean).join(" · ")}>
                {change ? <><Mark text={change} />{state && ` · ${state}`}</> : state}{` · ${detail}`}</span></div>
            {settingsWay(id, name)}
            <AlertOpen alert={alert} isLocked={isLocked} onOpen={onOpen} />
          </div>;
        })}
        {isEmpty && <p className="scene-list-none">{query.trim() === "" ? EMPTY_SCENE_TEXT : "Nichts gefunden."}</p>}
      </div>
      {/* Mit mehreren Szenen steht die Gruppe immer da: Dort sucht man, was hier fehlt. */}
      {(!isAwayEmpty || (query.trim() === "" && (scenes?.length ?? 1) > 1)) && <>
        <div className="scene-list-head"><h2>Nicht in dieser Szene</h2></div>
        <div className="scene-list-rows">
          {away.map((widget) => <AwayRow key={widget.id} target={widgetTarget(widget)} name={widget.name} sort="Widget" isLocked={isLocked}
            change={changeOf({ kind: "widget", record_id: widget.record_id })} detail={null}
            isTakenOut={isTakenOut({ kind: "widget", record_id: widget.record_id })}
            onAdd={() => onAddWidget(widget)} onDrop={() => putWidget(widget, false)}>
            <WidgetOpen widget={widget} isLocked={isLocked} onOpen={onOpenWidget} />
          </AwayRow>)}
          {!isTopfiHere && showsTopfi && <div className="scene-away-row" data-away-id="topfi" role="group"
            aria-label={`Topfi, nicht in dieser Szene${topfiChange ? `, ${topfiChange}` : ""}`} tabIndex={-1}>
            <div className="scene-list-title"><strong>Topfi</strong>
              <span className="scene-list-sub">{topfiChange && <><Mark text={topfiChange} /> · </>}liegt in „{nameOf(topfiScene) ?? "einer anderen Szene"}“</span></div>
            <RowAction label="Hierher legen" name="Topfi" isLocked={isLocked} onRun={onBringTopfi} />
            {/* Ohne Stift: Der Platz bleibt frei, damit die Knöpfe davor bündig stehen. */}
            <span className="scene-open" aria-hidden="true" />
          </div>}
          {awayAlerts.map((alert) => {
            const ref = { kind: "alert", record_id: alert.record_id } as const;
            const change = changeOf(ref);
            return <AwayRow key={alert.id} target={alert.id} name={alert.name} sort="Alert" isLocked={isLocked} change={change}
              detail={nowhereText(alert, change !== null)} isTakenOut={isTakenOut(ref)}
              onAdd={() => onAddAlert(alert)} onDrop={() => putAlert(alert, false)}>
              <AlertOpen alert={alert} isLocked={isLocked} onOpen={onOpen} />
            </AwayRow>;
          })}
          {isAwayEmpty && <p className="scene-list-none">Alle Alerts, Widgets und Topfi liegen hier.</p>}
        </div>
      </>}
    </div>
  </>;
}

/**
 * Eine Zeile unter „Nicht in dieser Szene“. Nebenan entfernt und hier geändert, bietet sie statt „Hinzufügen“ zwei Wege.
 * Der Stift kommt als `children`.
 */
function AwayRow({ target, name, sort, change, detail: note, isTakenOut, isLocked, onAdd, onDrop, children }: {
  target: SceneTarget; name: string; sort: string; change: string | null; detail: string | null; isTakenOut: boolean; isLocked: boolean;
  onAdd: () => void; onDrop: () => void; children: ReactNode;
}) {
  const rowRef = useRef<HTMLDivElement>(null);
  const detail = isTakenOut ? "deine Änderung ist nicht gespeichert" : note;
  const shared = { name, isLocked };
  return <div ref={rowRef} className="scene-away-row" data-away-id={target} data-taken-out={isTakenOut || undefined} role="group"
    aria-label={[name, "nicht in dieser Szene", change, detail].filter(Boolean).join(", ")} tabIndex={-1}>
    <div className="scene-list-title"><strong title={name}>{name}</strong>
      <span className={`scene-list-sub${detail ? " scene-list-wrap" : ""}`}>
        {change ? <Mark text={change} /> : sort}{detail && ` · ${detail}`}</span></div>
    {isTakenOut ? <>{children}<div className="scene-away-ways">
      <RowAction label="Wieder hinzufügen" {...shared} onRun={onAdd} />
      {/* Der Knopf verschwindet, die Zeile bleibt. */}
      <RowAction label="Änderung verwerfen" {...shared} onRun={() => { rowRef.current?.focus({ preventScroll: true }); onDrop(); }} />
    </div></> : <><RowAction label="Hinzufügen" {...shared} onRun={onAdd} />{children}</>}
  </div>;
}

function RowAction({ label, name, isLocked, onRun }: { label: string; name: string; isLocked: boolean; onRun: () => void }) {
  return <button type="button" className="scene-list-action" aria-label={`${label}: ${name}`} aria-disabled={isLocked || undefined}
    {...onceClicked(() => { if (!isLocked) onRun(); })}>{label}</button>;
}

/** Der Inhalt der Zeile eines Widgets. Lässt es sich nicht einblenden, steht dort, warum. */
function WidgetEye({ widget, isOn, isSavedOn, isLocked, inScene, change, state, onSwitch }: {
  widget: WidgetView; isOn: boolean; isSavedOn: boolean; isLocked: boolean; inScene: string;
  /** Was sich beim Speichern ändert. */
  change: string | undefined;
  /** An, aus oder der Grund; `null`, wenn `change` es schon sagt. */
  state: string | null;
  onSwitch: (on: boolean) => void;
}) {
  const stateId = useId();
  const { name } = widget;
  const reason = showBlockedText(widget);
  // Ausblenden geht immer, ebenso zurück zum gespeicherten Stand: Das schickt nichts.
  const isBlocked = !isOn && !isSavedOn && reason !== null;
  return <>
    <Eye isOn={isOn} isLocked={isLocked || isBlocked} describedBy={!isOn && reason !== null ? stateId : undefined}
      label={`${name} ${inScene} ${isOn ? "ausblenden" : "einblenden"}`} onSwitch={onSwitch} />
    <div className="scene-list-title"><strong title={name}>{name}</strong>
      {/* Der Grund hält seinen Platz auch, solange es eingeblendet ist: Sonst spränge die Liste beim Ausblenden. */}
      <span className="scene-list-sub scene-list-state" data-reserve={reason ?? undefined}><span aria-live="polite">
        {change && <Mark text={change} />}{change && state && " · "}{state && <span id={stateId}>{state}</span>}</span></span></div>
  </>;
}

/** Der Stift eines Alerts führt in den Alert-Editor. */
function AlertOpen({ alert, isLocked, onOpen }: { alert: EditorAlert; isLocked: boolean; onOpen: (alert: EditorAlert) => void }) {
  return <button type="button" className="scene-open" data-scene-open={alert.id} aria-label="Öffnen" title="Öffnen" aria-disabled={isLocked || undefined}
    onClick={(event) => { event.stopPropagation(); if (!isLocked) onOpen(alert); }}><EditIcon /></button>;
}

/** Der Stift eines Widgets führt zu seinen Einstellungen unter „Widgets“. */
function WidgetOpen({ widget, isLocked, onOpen }: { widget: WidgetView; isLocked: boolean; onOpen: (id: number) => void }) {
  const label = `${widget.name} bearbeiten`;
  return <button type="button" className="scene-open" aria-label={label} title={label} aria-disabled={isLocked || undefined}
    onClick={(event) => { event.stopPropagation(); if (!isLocked) onOpen(widget.id); }}><EditIcon /></button>;
}

/** Wie „Entwurf“ bei Regeln: ein Kästchen um die Worte, nicht nur eine Farbe. */
function Mark({ text }: { text: string }) {
  return <span className="draft-mark">{text}</span>;
}

/** Der Schalter für diese Szene, `aria-pressed` heißt an. Gesperrt bleibt er fokussierbar, damit sein Grund zu hören ist. */
function Eye({ isOn, isLocked, label, describedBy, onSwitch }: {
  isOn: boolean; isLocked: boolean; label: string; describedBy?: string; onSwitch: (on: boolean) => void;
}) {
  return <button type="button" className="scene-eye" aria-pressed={isOn} aria-label={label} title={label} aria-describedby={describedBy}
    aria-disabled={isLocked || undefined} {...onceClicked(() => { if (!isLocked) onSwitch(!isOn); })}><EyeIcon isOpen={isOn} /></button>;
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
