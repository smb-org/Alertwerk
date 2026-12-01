import { memo, useMemo, useState } from "react";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import { BoxSettings } from "./BoxSettings";
import { SceneView } from "./SceneView";
import type { SceneBackground } from "./SceneBackground";
import { ScenePreview } from "./ScenePreview";
import { resolveEditorScene, tilePreviewType, type EditorAlert, type EditorMedia } from "./preview";
import { useEditor } from "./hooks";
import type { EditorStore } from "./store";

interface AlertOverviewProps {
  store: EditorStore;
  alerts: readonly EditorAlert[];
  media: readonly EditorMedia[];
  sceneBox: CanvasSize;
  overlayUrl: string;
  pendingIds: ReadonlySet<number>;
  deletePending: boolean;
  alertsLoadError: boolean;
  onCreate: () => void;
  onOpen: (alert: EditorAlert) => void;
  onDuplicate: (alert: EditorAlert) => void;
  onDelete: (alert: EditorAlert) => void;
  onReloadConfig: () => void;
  onRetryAlerts: () => void;
  configReloading: boolean;
  pendingSceneFrames: Readonly<Record<number, AlertFrame>>;
  scenePlacementReady: boolean;
  scenePlacementMessage?: string;
  scenePlacementError: boolean;
  scenePlacementRetrying: boolean;
  scenePlacementBusyIds: ReadonlySet<number>;
  topfiPlacementPending: boolean;
  topfiFrame: { x: number; y: number; sw: number };
  topfiSubtitles: boolean;
  topfiPreviewUrl?: string;
  sceneBackground?: SceneBackground;
  backgroundPending: boolean;
  onBackgroundChange: (value: SceneBackground) => void;
  onRetryPlacements: () => void;
  onAlertPlacementCommit: (alert: EditorAlert, frame: AlertFrame) => void;
  onTopfiPlacementCommit: (start: { x: number; y: number; sw: number }, frame: { x: number; y: number; sw: number }) => void;
}

export function AlertOverview({ store, alerts, media, sceneBox, overlayUrl, pendingIds, onCreate, onOpen, onDuplicate,
  onDelete, onReloadConfig, onRetryAlerts, alertsLoadError, configReloading, pendingSceneFrames, topfiFrame, topfiSubtitles, sceneBackground, backgroundPending,
  topfiPreviewUrl, deletePending, scenePlacementReady, scenePlacementMessage, scenePlacementError, scenePlacementRetrying, scenePlacementBusyIds, topfiPlacementPending,
  onBackgroundChange, onRetryPlacements, onAlertPlacementCommit, onTopfiPlacementCommit }: AlertOverviewProps) {
  const box = useEditor(store, (snapshot) => snapshot.box);
  const editorOpen = useEditor(store, (snapshot) => snapshot.editorOpen);
  const [view, setView] = useState<"tiles" | "scene">("tiles");
  const [selectedSceneId, setSelectedSceneId] = useState<number | "topfi" | null>(null);

  return <div className="alert-overview" data-alert-overview hidden={editorOpen}>
    <div className="overview-head"><div>
      <h1 className="panel-title" data-panel-heading="alerts">Alerts</h1>
      <p className="panel-intro">Alert-Kacheln zeigen die Komposition und wo sie verwendet wird.</p>
    </div><div className="overview-actions"><div className="segmented" aria-label="Ansicht">
      <button type="button" data-alert-view="tiles" aria-pressed={view === "tiles"} onClick={() => setView("tiles")}>Übersicht</button>
      <button type="button" data-alert-view="scene" aria-pressed={view === "scene"} onClick={() => setView("scene")}>Szene</button>
    </div><button type="button" className="btn-primary" data-alert-create onClick={onCreate}>+ Alert</button></div></div>
    <div data-box-settings-home>{!editorOpen && <BoxSettings store={store} overlayUrl={overlayUrl} onReload={onReloadConfig} reloading={configReloading} />}</div>
    <div className="alert-tiles" data-alert-list aria-label="Alerts" role="list" hidden={view !== "tiles"}>
      {alerts.map((alert) => <AlertTile key={alert.id} alert={alert} media={media} box={box} pending={pendingIds.has(alert.id)}
        deletePending={deletePending} active={!editorOpen && view === "tiles"}
        onOpen={() => onOpen(alert)} onDuplicate={() => onDuplicate(alert)} onDelete={() => onDelete(alert)} />)}
      {alerts.length === 0 && (alertsLoadError
        ? <p className="muted" role="alert">Alerts konnten nicht geladen werden. <button type="button" className="btn-small" onClick={onRetryAlerts}>Erneut laden</button></p>
        : <p className="muted">Noch keine Alerts. Lege einen Alert an.</p>)}
    </div>
    <div hidden={view !== "scene"}>
      <SceneView alerts={alerts} media={media} box={sceneBox} pendingFrames={pendingSceneFrames} selectedId={selectedSceneId}
        placementReady={scenePlacementReady} placementMessage={scenePlacementMessage} placementError={scenePlacementError}
        placementRetrying={scenePlacementRetrying} onRetryPlacements={onRetryPlacements}
        disabledAlertIds={scenePlacementBusyIds} topfiDisabled={topfiPlacementPending}
        active={!editorOpen && view === "scene"}
        topfiFrame={topfiFrame} topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl}
        background={sceneBackground} backgroundPending={backgroundPending}
        onBackgroundChange={onBackgroundChange} onSelect={setSelectedSceneId} onOpen={onOpen}
        onAlertPlacementCommit={onAlertPlacementCommit} onTopfiPlacementCommit={onTopfiPlacementCommit} />
    </div>
  </div>;
}

interface AlertTileProps {
  alert: EditorAlert;
  media: readonly EditorMedia[];
  box: { w: number; h: number };
  pending: boolean;
  deletePending: boolean;
  active: boolean;
  onOpen: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

const AlertTile = memo(function AlertTile({ alert, media, box, pending, deletePending, active, onOpen, onDuplicate, onDelete }: AlertTileProps) {
  const scene = useMemo(() => resolveEditorScene(alert.doc, media, box, tilePreviewType(alert), "normal"),
    [alert, box, media]);
  const usedBy = alert.used_by?.map((entry) => entry.name) ?? [];
  const kind = alert.name;
  return <article className="alert-tile" data-alert-id={alert.id} role="listitem">
    <button type="button" className="alert-tile-open" data-alert-open={alert.id} aria-label={`${alert.name} öffnen`}
      title={`${alert.name} öffnen`} onClick={onOpen}>
      <ScenePreview scene={scene} canvasSize={scene.canvas} ariaLabel={`Vorschau: ${alert.name}`} muted active={active} autoplay={false} videoPreload="metadata"
        style={{ aspectRatio: `${String(scene.canvas.w)} / ${String(scene.canvas.h)}` }} />
    </button>
    <div className="alert-tile-heading"><h2 className="alert-tile-name">{alert.name}</h2><div className="alert-tile-actions">
      <button type="button" data-alert-duplicate={alert.id} disabled={pending} aria-label={`${alert.name} duplizieren`}
        title={`${alert.name} duplizieren`} onClick={onDuplicate}><Icon name="duplicate" /></button>
      <button type="button" className="danger" data-alert-delete={alert.id} disabled={pending || deletePending}
        aria-label={`${alert.name} löschen`} title={`${alert.name} löschen`} onClick={onDelete}><Icon name="remove" /></button>
    </div></div>
    <div className="alert-tile-body"><p className="alert-used-by">
      {usedBy.length ? `Verwendet von: ${usedBy.join(", ")}` : "Noch in keiner Regel verwendet"}
    </p></div>
    <span className="sr-only" data-alert-kind={alert.id}>{kind}</span>
  </article>;
});

export function Icon({ name }: { name: "duplicate" | "remove" | "up" | "down" | "eye" | "eyeOff" | "lock" | "unlock" }) {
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
