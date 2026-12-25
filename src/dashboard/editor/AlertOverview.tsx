import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import { BoxSettings } from "./BoxSettings";
import { SceneView } from "./SceneView";
import type { SceneRequest, SceneTarget } from "./SceneView";
import { SceneBackgroundControl, type SceneBackground } from "./SceneBackground";
import { ScenePreview } from "./ScenePreview";
import { TopfiWidgetPreview } from "./TopfiWidgetPreview";
import { resolveEditorScene, tilePreviewType, type EditorAlert, type EditorMedia } from "./preview";
import { useEditor } from "./hooks";
import type { EditorStore } from "./store";
import { copyText } from "../shell/clipboard";
import { topfiWidgetStatusLabel, type TopfiWidgetStatus } from "./topfi-status";

interface AlertOverviewProps {
  store: EditorStore;
  activeSection: "inactive" | "alerts" | "scene";
  children?: ReactNode;
  sceneRequest?: SceneRequest;
  alerts: readonly EditorAlert[];
  media: readonly EditorMedia[];
  savedSceneSize: CanvasSize;
  overlayUrl: string;
  pendingIds: ReadonlySet<number>;
  deletePending: boolean;
  alertsLoadError: boolean;
  onCreate: () => void;
  onOpen: (alert: EditorAlert) => void;
  onOpenSceneAlert: (alert: EditorAlert) => void;
  onOpenScene: (target?: SceneTarget) => void;
  onDuplicate: (alert: EditorAlert) => void;
  onDelete: (alert: EditorAlert) => void;
  onReloadAlert: () => void;
  alertReloading: boolean;
  onReloadConfig: () => void;
  onRetryAlerts: () => void;
  configReloading: boolean;
  pendingSceneFrames: Readonly<Record<number, AlertFrame>>;
  scenePlacementReady: boolean;
  topfiPlacementReady: boolean;
  scenePlacementMessage?: string;
  scenePlacementError: boolean;
  scenePlacementRetrying: boolean;
  scenePlacementBusyIds: ReadonlySet<number>;
  topfiPlacementPending: boolean;
  topfiFrame: { x: number; y: number; sw: number };
  topfiSubtitles: boolean;
  topfiPreviewUrl?: string;
  topfiWidgetStatus: TopfiWidgetStatus;
  sceneBackground?: SceneBackground;
  backgroundPending: boolean;
  onBackgroundChange: (value: SceneBackground) => void;
  onRetryPlacements: () => void;
  onAlertPlacementCommit: (alert: EditorAlert, frame: AlertFrame, doc?: EditorAlert["doc"]) => void;
  onTopfiPlacementCommit: (start: { x: number; y: number; sw: number }, frame: { x: number; y: number; sw: number }) => void;
  onOpenTopfiSettings: () => void;
}

export function AlertOverview({ store, activeSection, children, alerts, media, savedSceneSize, overlayUrl, pendingIds, sceneRequest, onCreate, onOpen,
  onOpenSceneAlert, onOpenScene, onDuplicate,
  onDelete, onReloadAlert, alertReloading, onReloadConfig, onRetryAlerts, alertsLoadError, configReloading, pendingSceneFrames,
  topfiFrame, topfiSubtitles, sceneBackground, backgroundPending,
  topfiPreviewUrl, topfiWidgetStatus, deletePending, scenePlacementReady, topfiPlacementReady, scenePlacementMessage, scenePlacementError, scenePlacementRetrying, scenePlacementBusyIds, topfiPlacementPending,
  onBackgroundChange, onRetryPlacements, onAlertPlacementCommit, onTopfiPlacementCommit, onOpenTopfiSettings }: AlertOverviewProps) {
  const editorOpen = useEditor(store, (snapshot) => snapshot.editorOpen);
  const editorConflict = useEditor(store, (snapshot) => snapshot.editorConflict);
  const [selectedSceneId, setSelectedSceneId] = useState<SceneTarget | null>(null);
  const [visibilityState, setVisibilityState] = useState<{ alerts: readonly EditorAlert[]; hiddenKeys: ReadonlySet<string> }>(() =>
    ({ alerts, hiddenKeys: new Set() }));
  if (visibilityState.alerts !== alerts) {
    const targets: SceneTarget[] = [...alerts.map((alert) => alert.id), "topfi"];
    const targetKey = (target: SceneTarget): string => target === "topfi" ? topfiVisibilityKey
      : alertVisibilityKey(alerts.find((alert) => alert.id === target)!);
    const hasVisibleTarget = targets.some((target) => !visibilityState.hiddenKeys.has(targetKey(target)));
    let hiddenKeys = visibilityState.hiddenKeys;
    if (!hasVisibleTarget) {
      const firstTarget = targets[0]!;
      const next = new Set(hiddenKeys);
      next.delete(targetKey(firstTarget));
      hiddenKeys = next;
    }
    setVisibilityState({ alerts, hiddenKeys });
  }
  const [shownRequestId, setShownRequestId] = useState<number | undefined>();
  if (sceneRequest && sceneRequest.id !== shownRequestId) {
    setShownRequestId(sceneRequest.id);
    setSelectedSceneId(sceneRequest.target);
    if (sceneRequest.target === "topfi") setVisibilityState((current) => ({ ...current,
      hiddenKeys: new Set([...current.hiddenKeys].filter((key) => key !== topfiVisibilityKey)) }));
  }
  const hiddenVisibilityKeys = visibilityState.hiddenKeys;
  const hiddenTargets = useMemo<ReadonlySet<SceneTarget>>(() => new Set([
    ...alerts.filter((alert) => hiddenVisibilityKeys.has(alertVisibilityKey(alert))).map((alert) => alert.id),
    ...(hiddenVisibilityKeys.has(topfiVisibilityKey) ? ["topfi" as const] : [])
  ]), [alerts, hiddenVisibilityKeys]);
  const focusedRequestId = useRef<number | undefined>(undefined);
  const sceneHeadingRef = useRef<HTMLHeadingElement>(null);
  const sceneTargets = useMemo<SceneTarget[]>(() => [...alerts.map((alert) => alert.id), "topfi"], [alerts]);
  const visibleTargets = useMemo(() => sceneTargets.filter((target) => !hiddenTargets.has(target)), [hiddenTargets, sceneTargets]);
  const focusedTarget = selectedSceneId !== null && visibleTargets.includes(selectedSceneId)
    ? selectedSceneId : visibleTargets[0] ?? null;

  function toggleSceneVisibility(target: SceneTarget): void {
    const alert = target === "topfi" ? null : alerts.find((item) => item.id === target);
    const visibilityKey = target === "topfi" ? topfiVisibilityKey : alert ? alertVisibilityKey(alert) : null;
    if (!visibilityKey) return;
    if (hiddenVisibilityKeys.has(visibilityKey)) {
      setVisibilityState((current) => ({ ...current,
        hiddenKeys: new Set([...current.hiddenKeys].filter((item) => item !== visibilityKey)) }));
      return;
    }
    if (visibleTargets.length <= 1) return;
    setVisibilityState((current) => ({ ...current, hiddenKeys: new Set([...current.hiddenKeys, visibilityKey]) }));
    if (focusedTarget === target) {
      const start = sceneTargets.indexOf(target);
      const next = [...sceneTargets.slice(start + 1), ...sceneTargets.slice(0, start)]
        .find((item) => item !== target && !hiddenTargets.has(item));
      if (next !== undefined) setSelectedSceneId(next);
    }
  }

  useEffect(() => {
    if (activeSection !== "scene" || sceneRequest?.target !== "topfi" || focusedRequestId.current === sceneRequest.id) return;
    focusedRequestId.current = sceneRequest.id;
    const topfi = document.querySelector<HTMLElement>("[data-scene-topfi]");
    const stage = document.querySelector<HTMLElement>("[data-scene-stage]");
    if (stage) {
      const bounds = stage.getBoundingClientRect();
      const tabs = document.querySelector<HTMLElement>(".side-nav [role=tablist]");
      const tabBounds = tabs?.getBoundingClientRect();
      const tabsOverlapStage = Boolean(tabBounds && tabBounds.left < bounds.right && tabBounds.right > bounds.left);
      const headerBottom = document.querySelector(".global-header")?.getBoundingClientRect().bottom ?? 0;
      const visibleTop = tabsOverlapStage ? tabBounds!.bottom : headerBottom;
      const stageVisible = bounds.top >= visibleTop && bounds.bottom <= window.innerHeight && bounds.left >= 0 &&
        bounds.right <= window.innerWidth;
      if (!stageVisible) stage.scrollIntoView({ block: "nearest", inline: "nearest" });

      const afterScroll = stage.getBoundingClientRect();
      const delta = afterScroll.top < visibleTop ? afterScroll.top - visibleTop
        : afterScroll.bottom > window.innerHeight ? afterScroll.bottom - window.innerHeight : 0;
      if (delta !== 0) window.scrollBy({ top: delta, left: 0 });
    }
    const locked = !topfi || topfi.getAttribute("aria-disabled") === "true";
    (locked ? sceneHeadingRef.current : topfi)?.focus({ preventScroll: true });
  }, [activeSection, sceneRequest]);

  async function copyOverlayUrl(): Promise<void> {
    if (!overlayUrl) return;
    await copyText(overlayUrl, { success: "Overlay-URL kopiert.", failure: "Die Overlay-URL konnte nicht kopiert werden." });
  }

  return <>
    <section className="panel alerts-route-panel" id="panel-alerts" role="tabpanel" aria-labelledby="tab-alerts"
      data-panel="alerts" hidden={activeSection !== "alerts"}>
      <div className="alert-overview" data-alert-overview hidden={editorOpen}>
        <div className="overview-head"><h1 className="panel-title" data-panel-heading="alerts">Alerts</h1>
          <div className="overview-actions">
            <div className="overview-alert-conflict" data-editor-conflict-overview role="status" aria-live="polite" hidden={!editorConflict}>
              <span className="overview-alert-conflict-icon" aria-hidden="true">⚠</span>
              <span className="overview-alert-conflict-label-long">Entwurf im Konflikt</span>
              <span className="overview-alert-conflict-label-short">Konflikt</span>
              <button type="button" aria-label="Entwurf neu laden" disabled={alertReloading} onClick={onReloadAlert}>Neu laden</button>
            </div>
            <button type="button" className="btn-primary" data-alert-create onClick={onCreate}>+ Alert</button>
          </div>
        </div>
        <div className="alert-tiles" data-alert-list aria-label="Alerts" role="list">
          {alerts.map((alert) => <AlertTile key={alert.id} alert={alert} media={media} savedSceneSize={savedSceneSize} pending={pendingIds.has(alert.id)}
            deletePending={deletePending} active={!editorOpen && activeSection === "alerts"} placementBusy={scenePlacementBusyIds.has(alert.id)}
            onOpen={() => onOpen(alert)} onDuplicate={() => onDuplicate(alert)} onDelete={() => onDelete(alert)} />)}
          <TopfiTile savedSceneSize={savedSceneSize} widgetStatus={topfiWidgetStatus} previewUrl={topfiPreviewUrl} subtitles={topfiSubtitles}
            onOpenScene={() => onOpenScene("topfi")} onOpenSettings={onOpenTopfiSettings} />
          {alerts.length === 0 && (alertsLoadError
            ? <p className="muted" role="alert">Alerts konnten nicht geladen werden. <button type="button" className="btn-small" onClick={onRetryAlerts}>Erneut laden</button></p>
            : <p className="muted">Noch keine Alerts. Lege einen Alert an.</p>)}
        </div>
      </div>
      {children}
    </section>
    <section className="panel scene-route-panel" id="panel-scene" role="tabpanel" aria-labelledby="tab-scene"
      data-panel="scene" hidden={activeSection !== "scene"}>
      <div className="scene-overview" data-scene-overview>
        <h1 className="panel-title" data-panel-heading="scene" ref={sceneHeadingRef} tabIndex={-1}>Szene</h1>
        {activeSection === "scene" && <div className="scene-toolbar" data-scene-toolbar>
          <div className="scene-toolbar-box-row">
            <BoxSettings store={store} onReload={onReloadConfig} reloading={configReloading} />
          </div>
          <div className="scene-toolbar-background-row">
            <SceneBackgroundControl value={sceneBackground ?? { kind: "checker" }} media={media}
              disabled={backgroundPending} onChange={onBackgroundChange} />
          </div>
          <div className="scene-toolbar-actions-row">
            <button type="button" className="btn-small" data-copy-overlay-url disabled={!overlayUrl}
              onClick={() => { void copyOverlayUrl(); }}>Overlay-URL kopieren</button>
            <details className="scene-help" data-scene-help>
              <summary aria-label="Hilfe zur Szenenplatzierung">?</summary>
              <div className="scene-help-popover">
                <p>Ziehen platziert ein Element. An den Ecken kannst du es skalieren.</p>
                <p>Doppelklick öffnet den Alert-Editor. „Öffnen“ tut dasselbe.</p>
                <p>Alt+Klick wechselt den Fokus zwischen überlappenden Zielen.</p>
                <p>Alt beim Ziehen deaktiviert das Einrasten.</p>
              </div>
            </details>
          </div>
        </div>}
        <div className="scene-placement-status" role="status" aria-live="polite"
          data-scene-placement-ready={String(scenePlacementReady)}>
          {scenePlacementMessage ?? <span className="sr-only">Alle Szenenplatzierungen geladen.</span>}
          {scenePlacementError && <button type="button" className="btn-small" disabled={scenePlacementRetrying}
            onClick={onRetryPlacements}>Erneut laden</button>}
        </div>
        <SceneView alerts={alerts} media={media} savedSceneSize={savedSceneSize} pendingFrames={pendingSceneFrames} selectedId={focusedTarget}
          hiddenTargets={hiddenTargets} visibleTargetCount={visibleTargets.length}
          placementReady={scenePlacementReady} topfiPlacementReady={topfiPlacementReady} disabledAlertIds={scenePlacementBusyIds} topfiDisabled={topfiPlacementPending}
          active={activeSection === "scene"} topfiFrame={topfiFrame} topfiSubtitles={topfiSubtitles} topfiPreviewUrl={topfiPreviewUrl}
          background={sceneBackground}
          onSelect={(target) => {
            if (!hiddenTargets.has(target)) setSelectedSceneId(target);
          }} onToggleVisibility={toggleSceneVisibility} onShowAll={() => setVisibilityState((current) => ({ ...current, hiddenKeys: new Set() }))}
          onOpen={onOpenSceneAlert} onAlertPlacementCommit={onAlertPlacementCommit} onTopfiPlacementCommit={onTopfiPlacementCommit} />
      </div>
    </section>
  </>;
}

interface TopfiTileProps {
  savedSceneSize: CanvasSize;
  widgetStatus: TopfiWidgetStatus;
  previewUrl?: string;
  subtitles: boolean;
  onOpenScene: () => void;
  onOpenSettings: () => void;
}

const topfiVisibilityKey = "system:topfi";

function alertVisibilityKey(alert: Pick<EditorAlert, "record_id">): string {
  return `alert:${alert.record_id}`;
}

function TopfiTile({ savedSceneSize, widgetStatus, previewUrl, subtitles, onOpenScene, onOpenSettings }: TopfiTileProps) {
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
        <span className="topfi-tile-tagline">Feste Box · in der Szene platzierbar</span>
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
  pending: boolean;
  placementBusy: boolean;
  deletePending: boolean;
  active: boolean;
  onOpen: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
}

const AlertTile = memo(function AlertTile({ alert, media, savedSceneSize, pending, placementBusy, deletePending, active, onOpen, onDuplicate, onDelete }: AlertTileProps) {
  const scene = useMemo(() => resolveEditorScene(alert.doc, media, savedSceneSize, tilePreviewType(alert), "normal"),
    [alert, media, savedSceneSize]);
  const usedBy = alert.used_by?.map((entry) => entry.name) ?? [];
  const kind = alert.name;
  return <article className="alert-tile" data-alert-id={alert.id} role="listitem">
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
        <button type="button" className="danger" data-alert-delete={alert.id} disabled={pending || deletePending}
          aria-label={`${alert.name} löschen`} title={`${alert.name} löschen`} onClick={onDelete}><Icon name="remove" /></button>
      </div></div>
      <div className="alert-tile-body"><p className="alert-used-by">
        {usedBy.length ? `Verwendet von: ${usedBy.join(", ")}` : "Noch in keiner Regel verwendet"}
      </p></div>
    </div>
    <span className="sr-only" data-alert-kind={alert.id}>{kind}</span>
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
