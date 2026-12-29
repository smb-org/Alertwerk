import { useState } from "react";
import type { WidgetView } from "../../shared/widgets";
import type { EditorAlert } from "../editor/preview";
import { EventIcon } from "../event-log/icons";
import { widgetTarget, type SceneTarget } from "./scene-geometry";
import { selectOnKey } from "./SceneStage";

interface SceneListProps {
  alerts: readonly EditorAlert[];
  hasTopfi: boolean;
  widgets: readonly WidgetView[];
  selectedId: SceneTarget | null;
  hiddenTargets: ReadonlySet<SceneTarget>;
  visibleTargetCount: number;
  isReady: (target: SceneTarget) => boolean;
  isBusy: (target: SceneTarget) => boolean;
  onSelect: (target: SceneTarget) => void;
  onOpen: (alert: EditorAlert) => void;
  onToggleVisibility: (target: SceneTarget) => void;
  onShowAll: () => void;
  onShowOnly: (target: SceneTarget) => void;
}

/** Alle Ziele der Szene mit Suche; das Auge blendet nur hier im Editor aus. */
export function SceneList({ alerts, hasTopfi, widgets, selectedId, hiddenTargets, visibleTargetCount, isReady, isBusy, onSelect, onOpen,
  onToggleVisibility, onShowAll, onShowOnly }: SceneListProps) {
  const [listQuery, setListQuery] = useState("");
  return <>
    <div className="scene-list-head"><h2>Platzierungen</h2><button type="button" className={`btn-small scene-show-all${hiddenTargets.size === 0 ? " is-empty" : ""}`}
      aria-label="Alle einblenden" aria-hidden={hiddenTargets.size === 0} disabled={hiddenTargets.size === 0}
      onClick={onShowAll}>Alle einblenden</button></div>
    <div className="scene-list-tools">
      <input type="search" aria-label="Platzierungen suchen" placeholder="Suchen" value={listQuery}
        onChange={(event) => setListQuery(event.currentTarget.value)} />
      <button type="button" className="btn-small" data-scene-solo disabled={selectedId === null || visibleTargetCount <= 1}
        onClick={() => { if (selectedId !== null) onShowOnly(selectedId); }}>Nur diesen zeigen</button>
    </div>
    <div className="scene-list-rows">
      {[...alerts, ...(hasTopfi ? ["topfi" as const] : []), ...widgets].map((item) => {
        if (item === "topfi") return { id: item, name: "Topfi", alert: null };
        return "kind" in item ? { id: widgetTarget(item), name: item.name, alert: null } : { id: item.id, name: item.name, alert: item };
      }).filter(({ name }) => name.toLocaleLowerCase("de").includes(listQuery.trim().toLocaleLowerCase("de"))).map(({ id, name, alert }) => {
        const busy = isBusy(id);
        const disabled = !isReady(id) || busy;
        const hidden = hiddenTargets.has(id);
        const usage = alert?.used_by?.[0]?.name;
        return <div key={id} className={`scene-list-row${id === "topfi" ? " scene-list-topfi" : ""}${selectedId === id ? " is-selected" : ""}${disabled ? " is-disabled" : ""}${hidden ? " is-hidden" : ""}`}
          data-target-id={id} aria-current={selectedId === id ? "true" : undefined}
          tabIndex={hidden ? -1 : 0}
          onClick={() => { if (!hidden) onSelect(id); }}
          onKeyDown={(event) => { if (!hidden) selectOnKey(event, () => onSelect(id)); }}>
          {alert?.used_by?.[0] ? <EventIcon type={(alert.used_by[0] as { event?: string }).event} /> : <span className="ev-icon" aria-hidden="true" />}
          <div className="scene-list-title"><strong title={name}>{name}</strong>
            {alert ? <span className="scene-list-sub">{usage ?? "In keiner Regel"}</span>
              : <span className="scene-list-sub scene-fixed-badge">{id === "topfi" ? "Festes Widget" : "Widget"}</span>}
          </div>
          <div className="scene-list-title-actions">
            <button type="button" className="btn-small scene-visibility-toggle" aria-pressed={hidden}
              disabled={!hidden && visibleTargetCount <= 1}
              aria-label={`${name} in der Szene ${hidden ? "einblenden" : "ausblenden"}`} onClick={(event) => {
                event.stopPropagation(); onToggleVisibility(id);
              }}><VisibilityIcon hidden={hidden} /></button>
            {alert ? <button type="button" className="scene-open" data-scene-open={alert.id}
              aria-label="Öffnen" title="Öffnen" aria-disabled={busy || undefined}
              onClick={(event) => { event.stopPropagation(); if (!busy) onOpen(alert); }}><EditIcon /></button>
              : <span className="scene-open" aria-hidden="true" />}
          </div>
        </div>;
      })}
    </div>
  </>;
}

function EditIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16Z" /><path d="m13.5 6.5 4 4" />
  </svg>;
}

function VisibilityIcon({ hidden }: { hidden: boolean }) {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true" focusable="false">
    {hidden ? <>
      <path d="M3 3l18 18" />
      <path d="M10.6 6.2A10.7 10.7 0 0 1 12 6c6.5 0 10 6 10 6a16 16 0 0 1-3 3.6" />
      <path d="M6.2 6.9C3.5 8.4 2 12 2 12s3.5 6 10 6c1.3 0 2.4-.2 3.4-.7" />
    </> : <>
      <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
      <circle cx="12" cy="12" r="2.5" />
    </>}
  </svg>;
}
