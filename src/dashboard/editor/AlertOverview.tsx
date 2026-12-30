import { memo, useMemo, useState, type ReactNode } from "react";
import type { OverlayInfo } from "../../shared/overlays";
import type { CanvasSize } from "../../shared/types";
import { scenesOfAlert } from "../scenes/scene-places";
import { ALERT_NOWHERE_TEXT, sceneNamesText } from "../scenes/scene-texts";
import { Icon as ShellIcon } from "../shell/icons";
import { ScenePreview } from "./ScenePreview";
import { TopfiWidgetPreview } from "./TopfiWidgetPreview";
import { resolveEditorScene, tilePreviewType, type EditorAlert, type EditorMedia } from "./preview";
import { useEditor } from "./hooks";
import type { EditorStore } from "./store";
import { eventLabels } from "../labels";
import "../styles/gallery.css";
import { EventIcon } from "../event-log/icons";
import { topfiWidgetStatusLabel, type TopfiWidgetStatus } from "./topfi-status";

interface AlertOverviewProps {
  store: EditorStore;
  active: boolean;
  /** Der Alert-Editor. */
  children?: ReactNode;
  alerts: readonly EditorAlert[];
  /** Fehlt, solange die Liste nicht geladen ist. */
  scenes: readonly OverlayInfo[] | undefined;
  media: readonly EditorMedia[];
  savedSceneSize: CanvasSize;
  pendingIds: ReadonlySet<number>;
  /** Alerts, deren Platz in der Szene gerade gespeichert wird. */
  placingIds: ReadonlySet<number>;
  deletePending: boolean;
  alertsLoadError: boolean;
  alertsLoading: boolean;
  topfiSubtitles: boolean;
  topfiPreviewUrl?: string;
  topfiWidgetStatus: TopfiWidgetStatus;
  alertReloading: boolean;
  onCreate: () => void;
  onOpen: (alert: EditorAlert) => void;
  onDuplicate: (alert: EditorAlert) => void;
  onDelete: (alert: EditorAlert) => void;
  onReloadAlert: () => void;
  onRetryAlerts: () => void;
  onPlaceTopfi: () => void;
  onOpenTopfiSettings: () => void;
  /** Zur ersten Szene, dort mit diesem Alert markiert. */
  onShowInScene: (alert: EditorAlert) => void;
}

/** Die Galerie der Alerts, dazu der offene Alert-Editor. */
export function AlertOverview({ store, active, children, alerts, media, savedSceneSize, pendingIds, placingIds, deletePending, alertsLoadError,
  alertsLoading, topfiSubtitles, topfiPreviewUrl, topfiWidgetStatus, alertReloading, onCreate, onOpen, onDuplicate, onDelete, onReloadAlert,
  onRetryAlerts, onPlaceTopfi, onOpenTopfiSettings, scenes, onShowInScene }: AlertOverviewProps) {
  const editorOpen = useEditor(store, (snapshot) => snapshot.editorOpen);
  const [query, setQuery] = useState("");
  const [eventFilter, setEventFilter] = useState("");
  const usedEvents = useMemo(() => {
    const used = new Set(alerts.flatMap((alert) => usageOf(alert).map((entry) => entry.event)));
    return Object.keys(eventLabels).filter((type) => used.has(type));
  }, [alerts]);
  // Ein Filter ohne Treffer in den Regeln (z. B. nach dem Löschen) gilt als „Alle“.
  const activeFilter = usedEvents.includes(eventFilter) ? eventFilter : "";
  const needle = query.trim().toLocaleLowerCase("de");
  const matches = (name: string): boolean => name.toLocaleLowerCase("de").includes(needle);
  const shownAlerts = alerts.filter((alert) => matches(alert.name) &&
    (!activeFilter || usageOf(alert).some((entry) => entry.event === activeFilter)));
  const showTopfi = !activeFilter && matches("Topfi");
  const editorConflict = useEditor(store, (snapshot) => snapshot.editorConflict);
  // Wo etwas liegt, ist erst ab zwei Szenen eine Frage.
  const several = scenes && scenes.length > 1 ? scenes : undefined;
  const topfiScene = several?.find(({ topfi }) => topfi)?.name;
  return <section className="panel alerts-route-panel" id="panel-alerts" aria-label="Alerts"
    data-panel="alerts" hidden={!active}>
    <div className="alert-overview" data-alert-overview hidden={editorOpen}>
      <div className="overview-head"><h1 className="panel-title" data-panel-heading="alerts">Alerts</h1>
        <div className="overview-actions">
          <button type="button" className="btn-primary" data-alert-create onClick={onCreate}>Neuer Alert</button>
          <input type="search" className="gallery-search" aria-label="Alerts suchen" placeholder="Alerts suchen"
            value={query} onChange={(event) => setQuery(event.currentTarget.value)} />
          <span className="gallery-count" role="status">{alerts.length > 0 ? `${String(shownAlerts.length)} von ${String(alerts.length)}` : ""}</span>
        </div>
        <div className="gallery-row">
        <div className="gallery-filter" role="group" aria-label="Nach Ereignis filtern">
          {["", ...usedEvents].map((type) => <button key={type} type="button" aria-pressed={activeFilter === type}
            onClick={() => setEventFilter(type)}>{type && <EventIcon type={type} />}{type ? eventLabels[type] : "Alle"}</button>)}
        </div>
          <div className="overview-alert-conflict" data-editor-conflict-overview role="status" aria-live="polite" hidden={!editorConflict}>
            <span className="overview-alert-conflict-icon" aria-hidden="true">⚠</span>
            <span className="overview-alert-conflict-label-long">Entwurf im Konflikt</span>
            <span className="overview-alert-conflict-label-short">Konflikt</span>
            <button type="button" aria-label="Entwurf neu laden" disabled={alertReloading} onClick={onReloadAlert}>Neu laden</button>
          </div>
        </div>
      </div>
      <div className="alert-tiles" data-alert-list aria-label="Alerts" role="list">
        {shownAlerts.map((alert) => <AlertTile key={alert.id} alert={alert} media={media} savedSceneSize={savedSceneSize} pending={pendingIds.has(alert.id)}
          deletePending={deletePending} active={!editorOpen && active} placementBusy={placingIds.has(alert.id)}
          scenes={several} onShowInScene={() => onShowInScene(alert)}
          onOpen={() => onOpen(alert)} onDuplicate={() => onDuplicate(alert)} onDelete={() => onDelete(alert)} />)}
        {showTopfi && <TopfiTile savedSceneSize={savedSceneSize} widgetStatus={topfiWidgetStatus} previewUrl={topfiPreviewUrl} subtitles={topfiSubtitles}
          sceneName={topfiScene} onOpenScene={onPlaceTopfi} onOpenSettings={onOpenTopfiSettings} />}
        {alerts.length === 0 && (alertsLoadError
          ? <p className="muted gallery-empty" role="alert">Alerts konnten nicht geladen werden. <button type="button" className="btn-small" onClick={onRetryAlerts}>Erneut laden</button></p>
          : <p className="muted gallery-empty">{alertsLoading ? "Alerts werden geladen …" : "Noch keine Alerts. Lege einen Alert an."}</p>)}
        {alerts.length > 0 && shownAlerts.length === 0 && !showTopfi && <p className="muted gallery-empty">Kein Alert passt zu Suche und Filter.</p>}
      </div>
    </div>
    {children}
  </section>;
}

interface TopfiTileProps {
  savedSceneSize: CanvasSize;
  widgetStatus: TopfiWidgetStatus;
  previewUrl?: string;
  subtitles: boolean;
  /** Erst ab zwei Szenen. */
  sceneName?: string;
  onOpenScene: () => void;
  onOpenSettings: () => void;
}

/** Verwendung eines Alerts, wie AlertsSection sie aus den Regeln ableitet. */
function usageOf(alert: EditorAlert): Array<{ name: string; event?: string }> {
  return alert.used_by ?? [];
}

/** Vorschauen stehen still; Videos laufen stumm, solange man die Kachel ansieht. */
function watch(tile: HTMLElement, on: boolean): void {
  if (on && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  for (const video of tile.querySelectorAll<HTMLVideoElement>(".alert-preview video")) {
    if (on) {
      video.muted = true;
      video.loop = true;
      void video.play()?.catch(() => undefined);
    } else video.pause();
  }
}

function TopfiTile({ savedSceneSize, widgetStatus, previewUrl, subtitles, sceneName, onOpenScene, onOpenSettings }: TopfiTileProps) {
  const lies = sceneName === undefined ? undefined : `Feste Box · liegt in „${sceneName}“`;
  return <article className="alert-tile topfi-tile" data-topfi-tile role="listitem">
    <button type="button" className="alert-tile-open" data-topfi-tile-open aria-label="Topfi in der Szene platzieren"
      title="Topfi in der Szene platzieren" onClick={onOpenScene}>
      <div className="alert-preview" aria-label="Vorschau: Topfi" style={{ aspectRatio: `${String(savedSceneSize.w)} / ${String(savedSceneSize.h)}` }}>
        <TopfiWidgetPreview previewUrl={previewUrl} subtitles={subtitles} />
      </div>
    </button>
    <div className="alert-tile-footer" data-alert-tile-footer>
      <div className="alert-tile-heading"><h2 className="alert-tile-name">Topfi</h2><div className="alert-tile-actions" aria-hidden="true">
        <span className="alert-tile-action-space" /><span className="alert-tile-action-space" />
      </div></div>
      <div className="alert-tile-body"><p className="alert-used-by topfi-tile-description">
        <span className="topfi-tile-tagline" title={lies}>{lies ?? "Feste Box · in der Szene platzierbar"}</span>
        <span className="topfi-tile-hint">{topfiWidgetStatusLabel(widgetStatus)}</span>
        <a href="#topfi" onClick={(event) => { event.preventDefault(); onOpenSettings(); }}>Einstellungen</a>
      </p></div>
    </div>
  </article>;
}

interface AlertTileProps {
  alert: EditorAlert;
  media: readonly EditorMedia[];
  savedSceneSize: CanvasSize;
  /** Erst ab zwei Szenen. */
  scenes: readonly OverlayInfo[] | undefined;
  onShowInScene: () => void;
  pending: boolean;
  placementBusy: boolean;
  deletePending: boolean;
  active: boolean;
  onOpen: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

const AlertTile = memo(function AlertTile({ alert, media, savedSceneSize, scenes, pending, placementBusy, deletePending, active, onOpen, onDuplicate, onDelete,
  onShowInScene }: AlertTileProps) {
  const scene = useMemo(() => resolveEditorScene(alert.doc, media, savedSceneSize, tilePreviewType(alert), "normal"),
    [alert, media, savedSceneSize]);
  const usedBy = usageOf(alert);
  const first = usedBy[0];
  const on = scenesOfAlert(alert);
  const names = scenes && sceneNamesText(on, scenes);
  return <article className="alert-tile" data-alert-id={alert.id} role="listitem"
    onPointerEnter={(event) => watch(event.currentTarget, true)}
    onPointerLeave={(event) => { if (!event.currentTarget.contains(document.activeElement)) watch(event.currentTarget, false); }}
    onFocus={(event) => watch(event.currentTarget, true)}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) watch(event.currentTarget, false); }}>
    <button type="button" className="alert-tile-open" data-alert-open={alert.id} aria-label={`${alert.name} öffnen`}
      title={placementBusy ? "Platzierung wird gespeichert" : `${alert.name} öffnen`} disabled={placementBusy} onClick={onOpen}>
      <ScenePreview scene={scene} canvasSize={scene.canvas} ariaLabel={`Vorschau: ${alert.name}`} muted
        ttsActive={alert.doc.tts.enabled} active={active} autoplay={false} videoPreload="metadata"
        style={{ aspectRatio: `${String(scene.canvas.w)} / ${String(scene.canvas.h)}` }} />
    </button>
    <div className="alert-tile-footer" data-alert-tile-footer>
      <div className="alert-tile-heading"><h2 className="alert-tile-name">{alert.name}</h2><div className="alert-tile-actions">
        <button type="button" data-alert-duplicate={alert.id} disabled={pending} aria-label={`${alert.name} duplizieren`}
          title={`${alert.name} duplizieren`} onClick={onDuplicate}><Icon name="duplicate" /></button>
        <button type="button" data-alert-delete={alert.id} disabled={pending || deletePending}
          aria-label={`${alert.name} löschen`} title={`${alert.name} löschen`} onClick={onDelete}><Icon name="remove" /></button>
      </div></div>
      <div className="alert-tile-body"><p className="alert-used-by" title={usedBy.map((entry) => entry.name).join(", ") || undefined}>
        {first ? <><EventIcon type={first.event} /><span>{first.name}</span>
          {usedBy.length > 1 && <span className="alert-used-more">+{usedBy.length - 1}</span>}</> : "In keiner Regel"}
      </p>
      {on.length === 0 ? <p className="alert-scenes alert-nowhere" data-alert-scenes>
        <ShellIcon name="warning" size={16} />
        <span>{ALERT_NOWHERE_TEXT} <button type="button" aria-label={`Zu den Szenen: ${alert.name}`}
          onClick={onShowInScene}>Zu den Szenen</button></span>
      </p> : names && <p className="alert-scenes" data-alert-scenes title={names}>
        {on.length > 2 ? `in ${String(on.length)} Szenen` : names}
      </p>}</div>
    </div>
  </article>;
});

export function Icon({ name }: { name: "duplicate" | "remove" | "up" | "down" | "eye" | "eyeOff" | "lock" | "unlock" | "play" | "scissors" | "chevron" }) {
  const shapes: Record<typeof name, Array<{ tag: "path" | "rect" | "circle"; value: string }>> = {
    eye: [{ tag: "path", value: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" },
      { tag: "circle", value: "cx=12 cy=12 r=2.5" }],
    eyeOff: [{ tag: "path", value: "M3 3l18 18" }, { tag: "path", value: "M10.6 6.2A10.7 10.7 0 0 1 12 6c6.5 0 10 6 10 6a16 16 0 0 1-3 3.6" },
      { tag: "path", value: "M6.2 6.9C3.5 8.4 2 12 2 12s3.5 6 10 6c1.3 0 2.4-.2 3.4-.7" }],
    lock: [{ tag: "rect", value: "x=4 y=10 width=16 height=11 rx=2" }, { tag: "path", value: "M8 10V7a4 4 0 0 1 8 0v3" }],
    unlock: [{ tag: "rect", value: "x=4 y=10 width=16 height=11 rx=2" }, { tag: "path", value: "M8 10V7a4 4 0 0 1 7.5-2" }],
    up: [{ tag: "path", value: "M12 19V5" }, { tag: "path", value: "m6 11 6-6 6 6" }],
    down: [{ tag: "path", value: "M12 5v14" }, { tag: "path", value: "m6 13 6 6 6-6" }],
    duplicate: [{ tag: "rect", value: "x=8 y=8 width=13 height=13 rx=2" }, { tag: "path", value: "M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3" }],
    chevron: [{ tag: "path", value: "m6 9 6 6 6-6" }],
    play: [{ tag: "path", value: "M8 5v14l11-7Z" }],
    scissors: [{ tag: "circle", value: "cx=6 cy=6 r=3" }, { tag: "circle", value: "cx=6 cy=18 r=3" },
      { tag: "path", value: "M20 4 8.1 15.9" }, { tag: "path", value: "m14.5 14.5 5.5 5.5" }, { tag: "path", value: "M8.1 8.1 12 12" }],
    remove: [{ tag: "path", value: "M3 6h18" }, { tag: "path", value: "M8 6V4h8v2" }, { tag: "path", value: "m6 6 1 15h10l1-15" },
      { tag: "path", value: "M10 10v7M14 10v7" }]
  };
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
    strokeLinejoin="round" aria-hidden="true" focusable="false">
    {shapes[name].map(({ tag, value }, index) => {
      if (tag === "path") return <path key={index} d={value} />;
      const attributes = Object.fromEntries(value.split(" ").map((part) => part.split("=")));
      return tag === "rect" ? <rect key={index} {...attributes} /> : <circle key={index} {...attributes} />;
    })}
  </svg>;
}
