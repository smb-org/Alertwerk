import { flushSync } from "react-dom";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { addsToSelection } from "../editor/layer-actions";
import { Icon } from "../shell/icons";
import { onceClicked } from "./once-clicked";
import { isSavedShown, widgetSwitch } from "./scene-chosen";
import { focusRow } from "./scene-focus";
import { parseTarget, type SceneTarget } from "./scene-geometry";
import { neighbourOf } from "./scene-places";
import { rowLabel, rowTitle, type SceneRow } from "./scene-rows";
import type { SceneSelection } from "./scene-selection";
import { ADD_BACK_LABEL, DROP_CHANGE_LABEL, EMPTY_SCENE_TEXT, REMOVE_LABEL, RESTORE_LABEL } from "./scene-texts";
import { SceneIcon } from "./SceneIcon";
import type { SceneEdits } from "./use-scene-draft";

interface SceneListProps {
  sceneKey: string;
  /** „in Gaming“ */
  inScene: string;
  /** Alles, was hier liegt, samt Entferntem. */
  rows: readonly SceneRow[];
  /** Das zuletzt Gewählte. */
  selectedId: SceneTarget | null;
  selection: SceneSelection;
  /** Jeder Klick nimmt einen Alert dazu oder heraus, auch ohne Umschalt. */
  picksSeveral: boolean;
  edits: Pick<SceneEdits, "isReady" | "isLocked" | "saved">;
  onSelect: (target: SceneTarget) => void;
  onToggle: (alertId: number) => void;
  /** Umschalt mit Pfeil von einem Alert zum nächsten. */
  onExtend: (from: number, to: number) => void;
  onPicksSeveral: (picksSeveral: boolean) => void;
  onSwitch: (target: SceneTarget, on: boolean) => void;
  /** `at`: die Zeile, von der es ausging. */
  onTakeOut: (targets: readonly SceneTarget[], at: SceneTarget) => void;
  /** „Zurückholen“ und „Wieder hinzufügen“. */
  onPutBack: (target: SceneTarget) => void;
  /** Die Änderung an etwas, das nebenan entfernt wurde. */
  onDropChange: (target: SceneTarget) => void;
  /** Nur in einer Spalte: Dort stehen die Einstellungen weit unter der Zeile. */
  onOpenSettings?: () => void;
  /** Der Knopf „Hinzufügen“ am Kopf. */
  addAction: ReactNode;
  /** Die Suche über der Liste. */
  query: string;
  onQuery: (query: string) => void;
}

const isAlertHere = ({ target, status }: SceneRow): boolean => typeof target === "number" && status === "here";

/**
 * Was in der Szene liegt. Alles ändert nur den Entwurf; ein Klick auf die Zeile wählt aus. Für die Tabulatortaste ist die Liste
 * ein Ziel: Darin führen die Pfeile, die Leertaste schaltet, Entf entfernt.
 */
export function SceneList({ sceneKey, inScene, rows, selectedId, selection, picksSeveral, edits, onSelect, onToggle, onExtend,
  onPicksSeveral, onSwitch, onTakeOut, onPutBack, onDropChange, onOpenSettings, addAction, query, onQuery }: SceneListProps) {
  const { isReady, isLocked, saved } = edits;
  const scrollRef = useRef<HTMLDivElement>(null);
  // Wer auf der Bühne wählt, sieht auch die Zeile. In einer Spalte rollte dafür die Seite.
  const isColumn = onOpenSettings === undefined;
  useEffect(() => {
    if (!isColumn || selectedId === null) return;
    scrollRef.current?.querySelector<HTMLElement>(".scene-list-row[aria-current]")?.scrollIntoView?.({ block: "nearest" });
  }, [isColumn, selectedId]);

  const needle = query.trim().toLocaleLowerCase("de");
  const shown = rows.filter(({ name }) => name.toLocaleLowerCase("de").includes(needle));
  const has = (target: SceneTarget | null): target is SceneTarget => shown.some((row) => row.target === target);
  /** Die eine Zeile, auf der die Tabulatortaste hält: wo der Fokus zuletzt war, nach einer neuen Auswahl diese. */
  const [stop, setStop] = useState(selectedId);
  const [seenSelected, setSeenSelected] = useState(selectedId);
  if (seenSelected !== selectedId) {
    setSeenSelected(selectedId);
    if (selectedId !== null) setStop(selectedId);
  }
  const tabStop = has(stop) ? stop : has(selectedId) ? selectedId : shown[0]?.target;

  // Verschwindet die Zeile mit dem Fokus, geht er zur gewählten, sonst zur nächsten.
  const held = useRef<SceneTarget | null>(null);
  const before = useRef<readonly SceneTarget[]>([]);
  useLayoutEffect(() => {
    const now = shown.map(({ target }) => target);
    const previous = before.current;
    before.current = now;
    const lost = held.current;
    if (lost === null || now.includes(lost)) return;
    held.current = null;
    const at = document.activeElement;
    if (at !== null && at !== document.body) return;
    const next = selectedId !== null && now.includes(selectedId) ? selectedId : neighbourOf(previous, lost, now);
    if (next !== null) focusRow(next);
  });

  const isBlocked = ({ widget, isOn }: SceneRow): boolean =>
    widget !== undefined && widgetSwitch(widget, isOn, isSavedShown(saved.widgets, widget, sceneKey)).isBlocked;
  const pick = (event: Parameters<typeof addsToSelection>[0], target: SceneTarget): void => {
    if (typeof target === "number" && (picksSeveral || addsToSelection(event))) onToggle(target); else onSelect(target);
  };
  const putBack = ({ target }: SceneRow): void => { if (!isLocked) onPutBack(target); };

  function moveTo(event: KeyboardEvent, row: SceneRow, step: 1 | -1): void {
    const at = shown.indexOf(row);
    const following = step === 1 ? shown.slice(at + 1) : shown.slice(0, at).reverse();
    const next = event.shiftKey ? isAlertHere(row) ? following.find(isAlertHere) : undefined : following[0];
    if (!next) return;
    if (event.shiftKey) onExtend(row.target as number, next.target as number);
    // Mit „Mehrere wählen“ nimmt erst die Eingabetaste dazu.
    else if (!picksSeveral) onSelect(next.target);
    focusRow(next.target);
  }

  function handleKey(event: KeyboardEvent<HTMLElement>): void {
    const from = event.target as HTMLElement;
    const id = from.closest<HTMLElement>("[data-target-id]")?.dataset.targetId;
    const row = id === undefined ? undefined : shown.find(({ target }) => target === parseTarget(id));
    if (!row || event.altKey) return;
    const { target, status, isOn } = row;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveTo(event, row, event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Delete") {
      event.preventDefault();
      if (event.repeat || isLocked || status !== "here" || target === "topfi") return;
      onTakeOut(selection.length > 1 && selection.includes(target) ? selection : [target], target);
    } else if (from.closest("button")) {
      // Eine Taste auf einem Knopf gehört dem Knopf.
    } else if (event.key === " ") {
      event.preventDefault();
      if (!event.repeat && !isLocked && status === "here" && target !== "topfi" && !isBlocked(row)) onSwitch(target, !isOn);
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (event.repeat) return;
      if (status === "removed") putBack(row);
      else if (onOpenSettings && !picksSeveral && !addsToSelection(event)) {
        // In einer Spalte stehen sie weiter unten; erst gezeichnet gibt es ihre Überschrift.
        flushSync(() => onSelect(target));
        onOpenSettings();
      } else pick(event, target);
    }
  }

  const groups = [["Widgets", ({ target }: SceneRow) => typeof target === "string" && target !== "topfi"],
    ["Topfi", ({ target }: SceneRow) => target === "topfi"], ["Alerts", ({ target }: SceneRow) => typeof target === "number"]] as const;

  return <>
    <div className="scene-list-head"><h2>In dieser Szene</h2>{addAction}</div>
    <div className="scene-list-tools">
      <Icon name="search" size={16} />
      <input type="search" aria-label="Platzierungen suchen" placeholder="Suchen" value={query}
        onChange={(event) => onQuery(event.currentTarget.value)} />
    </div>
    <div className="scene-list-scroll" ref={scrollRef}>
      <div className="scene-list-rows" onKeyDown={handleKey} onFocus={(event) => {
        const id = (event.target as HTMLElement).closest<HTMLElement>("[data-target-id]")?.dataset.targetId;
        held.current = id === undefined ? null : parseTarget(id);
        if (id !== undefined) setStop(parseTarget(id));
      }}>
        {groups.map(([title, isIn]) => {
          const found = shown.filter(isIn);
          return found.length > 0 && <div key={title} role="group" aria-label={title}>
            <div className="scene-list-group"><h3>{title}</h3>
              {title === "Alerts" && rows.filter(isAlertHere).length > 1 &&
                <button type="button" className="scene-pick-several" data-scene-several aria-pressed={picksSeveral}
                  title="Mehrere wählen (oder Umschalt-Klick)" onClick={() => onPicksSeveral(!picksSeveral)}>Mehrere wählen</button>}
            </div>
            {found.map((row) => {
              const { target, name, status, isOn } = row;
              const isSelected = selection.includes(target);
              const isMarked = isSelected && typeof target === "number" && (picksSeveral || selection.length > 1);
              return <div key={target} role="group" aria-label={rowLabel(row, isMarked)} data-target-id={target}
                className={`scene-list-row${isSelected ? " is-selected" : ""}${isReady(target) ? "" : " is-disabled"}`}
                data-state={status === "here" ? isOn ? undefined : "off" : status} aria-current={selectedId === target ? "true" : undefined}
                tabIndex={target === tabStop ? 0 : -1} onClick={(event: MouseEvent) => pick(event, target)}>
                {status === "here" && target !== "topfi"
                  ? <Eye row={row} isLocked={isLocked || isBlocked(row)} inScene={inScene} onSwitch={(on) => onSwitch(target, on)} />
                  : <span className="scene-eye-space" />}
                <SceneIcon icon={row.icon} size={16} />
                <div className="scene-list-title" data-removed={status === "removed" || undefined}><strong title={name}>{name}</strong><RowState row={row} /></div>
                {onOpenSettings && selectedId === target && <button type="button" className="scene-list-action" tabIndex={-1}
                  aria-label={`Einstellungen: ${name}`} onClick={(event) => { event.stopPropagation(); onOpenSettings(); }}>Einstellungen</button>}
                {status === "here" && target !== "topfi" && <RowButton icon="close" label={`${REMOVE_LABEL}: ${name}`} isLocked={isLocked}
                  onRun={() => onTakeOut([target], target)} />}
                {status === "removed" && <RowButton icon="undo" label={`${RESTORE_LABEL}: ${name}`} isLocked={isLocked} onRun={() => putBack(row)} />}
                {status === "taken_out" && <div className="scene-row-ways">
                  <RowWay label={ADD_BACK_LABEL} name={name} isLocked={isLocked} onRun={() => putBack(row)} />
                  <RowWay label={DROP_CHANGE_LABEL} name={name} isLocked={isLocked} onRun={() => onDropChange(target)} />
                </div>}
              </div>;
            })}
          </div>;
        })}
        {shown.length === 0 && <p className="scene-list-none">{needle === "" ? EMPTY_SCENE_TEXT : "Nichts gefunden."}</p>}
      </div>
    </div>
  </>;
}

/** Unter dem Namen: die erste Änderung als Marke, sonst der Zustand. Alles zusammen steht im Titel und im Namen der Zeile. */
function RowState({ row }: { row: SceneRow }) {
  const { target, marks, invalid, state, reason, nowhere, isNewlyNowhere, status } = row;
  const title = rowTitle(row);
  if (isNewlyNowhere && status !== "taken_out") {
    return <span className="scene-list-sub scene-nowhere" title={title}><Icon name="warning" size={14} />{nowhere}</span>;
  }
  if (invalid !== null) {
    return <span className="scene-list-sub scene-nowhere" title={title}><Icon name="warning" size={14} />{invalid}
      {reason && <span id={reasonId(target)} className="sr-only">{reason}</span>}</span>;
  }
  // Neben einer Marke ist für mehr kein Platz. Nur der Grund bleibt im Dokument, weil das Auge auf ihn zeigt.
  const isMarked = marks.length > 0 && status === "here";
  return <span className={`scene-list-sub${isMarked ? " is-marked" : ""}`} title={title}>
    {marks.length > 0 && <><span className="draft-mark">{marks[0]}</span>{marks.length > 1 && <span className="scene-more">+{marks.length - 1}</span>}</>}
    {!isMarked && [state, nowhere].filter(Boolean).map((text, index) => <span key={text}>{(index > 0 || marks.length > 0) && " · "}{text}</span>)}
    {reason && <>{!isMarked && " · "}<span id={reasonId(target)} className={isMarked ? "sr-only" : undefined}>{reason}</span></>}
  </span>;
}

const reasonId = (target: SceneTarget): string => `scene-reason-${String(target)}`;

function RowButton({ icon, label, isLocked, onRun }: { icon: "close" | "undo"; label: string; isLocked: boolean; onRun: () => void }) {
  return <button type="button" className={icon === "close" ? "scene-row-remove" : "scene-row-restore"} tabIndex={-1} aria-label={label} title={label}
    data-scene-restore={icon === "undo" ? "" : undefined} aria-disabled={isLocked || undefined}
    {...onceClicked(() => { if (!isLocked) onRun(); })}><Icon name={icon} size={16} /></button>;
}

function RowWay({ label, name, isLocked, onRun }: { label: string; name: string; isLocked: boolean; onRun: () => void }) {
  return <button type="button" className="scene-list-action" tabIndex={-1} aria-label={`${label}: ${name}`} aria-disabled={isLocked || undefined}
    {...onceClicked(() => { if (!isLocked) onRun(); })}>{label}</button>;
}

/** Der Schalter für diese Szene, `aria-pressed` heißt an. Gesperrt bleibt er fokussierbar, damit sein Grund zu hören ist. */
function Eye({ row: { target, name, isOn, reason }, isLocked, inScene, onSwitch }: {
  row: SceneRow; isLocked: boolean; inScene: string; onSwitch: (on: boolean) => void;
}) {
  const label = `${name} ${inScene} ${isOn ? "ausschalten" : "einschalten"}`;
  return <button type="button" className="scene-eye" tabIndex={-1} aria-pressed={isOn} aria-label={label} title={label}
    aria-describedby={reason === null ? undefined : reasonId(target)} aria-disabled={isLocked || undefined}
    {...onceClicked(() => { if (!isLocked) onSwitch(!isOn); })}><EyeIcon isOpen={isOn} /></button>;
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
