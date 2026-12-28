import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import type { WidgetPlace, WidgetView } from "../../shared/widgets";
import { BoxSettings } from "./BoxSettings";
import { EventIcon, SceneView } from "./SceneView";
import type { SceneRequest, SceneTarget } from "./SceneView";
import { SceneBackgroundControl, type SceneBackground } from "./SceneBackground";
import { ScenePreview } from "./ScenePreview";
import { TopfiWidgetPreview } from "./TopfiWidgetPreview";
import { resolveEditorScene, tilePreviewType, type EditorAlert, type EditorMedia } from "./preview";
import { useEditor } from "./hooks";
import type { EditorStore } from "./store";
import { eventLabels } from "../labels";
import "../styles/gallery.css";
import "../styles/scene.css";
import { copyText } from "../shell/clipboard";
import { topfiWidgetStatusLabel, type TopfiWidgetStatus } from "./topfi-status";
import { CloseButton, closeDetailsOnEscape } from "../shell/close-details";

interface AlertOverviewProps {
  store: EditorStore;
  activeSection: "inactive" | "alerts" | "scene";
  children?: ReactNode;
  sceneRequest?: SceneRequest;
  /** Ob noch offen ist, wann und ob das verlangte Ziel bereit wird. */
  sceneRequestLoading: boolean;
  alerts: readonly EditorAlert[];
  media: readonly EditorMedia[];
  savedSceneSize: CanvasSize;
  overlayUrl: string;
  pendingIds: ReadonlySet<number>;
  deletePending: boolean;
  alertsLoadError: boolean;
  alertsLoading: boolean;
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
  widgets: readonly WidgetView[];
  pendingWidgetPlace: { id: number; place: WidgetPlace } | null;
  widgetPlacementReady: boolean;
  widgetPlacementPending: boolean;
  sceneBackground?: SceneBackground;
  backgroundPending: boolean;
  onBackgroundChange: (value: SceneBackground) => void;
  onRetryPlacements: () => void;
  onAlertPlacementCommit: (alert: EditorAlert, frame: AlertFrame, doc?: EditorAlert["doc"], confirmed?: true) => unknown;
  onTopfiPlacementCommit: (start: { x: number; y: number; sw: number }, frame: { x: number; y: number; sw: number }) => unknown;
  onWidgetPlacementCommit: (start: WidgetView, place: WidgetPlace) => unknown;
  /** A keyboard move that still rests: `flush` writes it at once, `null` once nothing waits. */
  onNudgeChange: (flush: (() => unknown) | null) => void;
  onSceneSelect: () => void;
  onOpenTopfiSettings: () => void;
}

export function AlertOverview({ store, activeSection, children, alerts, media, savedSceneSize, overlayUrl, pendingIds, sceneRequest, sceneRequestLoading, onCreate, onOpen,
  onOpenSceneAlert, onOpenScene, onDuplicate,
  onDelete, onReloadAlert, alertReloading, onReloadConfig, onRetryAlerts, alertsLoadError, alertsLoading, configReloading, pendingSceneFrames,
  topfiFrame, topfiSubtitles, sceneBackground, backgroundPending,
  topfiPreviewUrl, topfiWidgetStatus, deletePending, scenePlacementReady, topfiPlacementReady, scenePlacementMessage, scenePlacementError, scenePlacementRetrying, scenePlacementBusyIds, topfiPlacementPending,
  widgets, pendingWidgetPlace, widgetPlacementReady, widgetPlacementPending, onWidgetPlacementCommit,
  onBackgroundChange, onRetryPlacements, onAlertPlacementCommit, onTopfiPlacementCommit, onNudgeChange, onSceneSelect, onOpenTopfiSettings }: AlertOverviewProps) {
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
  const [selectedSceneId, setSelectedSceneId] = useState<SceneTarget | null>(null);
  const [visibilityState, setVisibilityState] = useState<{ alerts: readonly EditorAlert[]; widgets: readonly WidgetView[];
    hiddenKeys: ReadonlySet<string> }>(() => ({ alerts, widgets, hiddenKeys: new Set() }));
  /** Jedes Ziel in der Reihenfolge der Liste mit dem Schlüssel, unter dem es ausgeblendet ist. */
  const visibilityKeys = useMemo(() => new Map<SceneTarget, string>([
    ...alerts.map((alert) => [alert.id, alertVisibilityKey(alert)] as const),
    ["topfi", topfiVisibilityKey],
    ...widgets.map((widget) => [`widget:${widget.id}`, `widget:${widget.record_id}`] as const)
  ]), [alerts, widgets]);
  if (visibilityState.alerts !== alerts || visibilityState.widgets !== widgets) {
    const keys = [...visibilityKeys.values()];
    let hiddenKeys = visibilityState.hiddenKeys;
    if (keys.every((key) => hiddenKeys.has(key))) {
      const next = new Set(hiddenKeys);
      next.delete(keys[0]!);
      hiddenKeys = next;
    }
    setVisibilityState({ alerts, widgets, hiddenKeys });
  }
  const [shownRequestId, setShownRequestId] = useState<number | undefined>();
  if (sceneRequest && sceneRequest.id !== shownRequestId) {
    setShownRequestId(sceneRequest.id);
    setSelectedSceneId(sceneRequest.target);
    if (typeof sceneRequest.target !== "number") {
      const shownKey = visibilityKeys.get(sceneRequest.target);
      setVisibilityState((current) => ({ ...current,
        hiddenKeys: new Set([...current.hiddenKeys].filter((key) => key !== shownKey)) }));
    }
  }
  const hiddenVisibilityKeys = visibilityState.hiddenKeys;
  const hiddenTargets = useMemo<ReadonlySet<SceneTarget>>(() => new Set([...visibilityKeys]
    .filter(([, key]) => hiddenVisibilityKeys.has(key)).map(([target]) => target)), [hiddenVisibilityKeys, visibilityKeys]);
  const focusedRequestId = useRef<number | undefined>(undefined);
  const waitingRequestId = useRef<number | undefined>(undefined);
  const sceneHeadingRef = useRef<HTMLHeadingElement>(null);
  const sceneTargets = useMemo(() => [...visibilityKeys.keys()], [visibilityKeys]);
  const visibleTargets = useMemo(() => sceneTargets.filter((target) => !hiddenTargets.has(target)), [hiddenTargets, sceneTargets]);
  const focusedTarget = selectedSceneId !== null && visibleTargets.includes(selectedSceneId)
    ? selectedSceneId : visibleTargets[0] ?? null;

  function toggleSceneVisibility(target: SceneTarget): void {
    const visibilityKey = visibilityKeys.get(target);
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
    if (activeSection !== "scene" || !sceneRequest || typeof sceneRequest.target === "number" ||
        focusedRequestId.current === sceneRequest.id) return;
    // Solange das Ziel lädt, hält die Überschrift den Fokus. Steht er danach woanders, bleibt er dort.
    const isTaken = waitingRequestId.current === sceneRequest.id && document.activeElement !== sceneHeadingRef.current;
    if (sceneRequestLoading) waitingRequestId.current = sceneRequest.id;
    if (!sceneRequestLoading || isTaken) focusedRequestId.current = sceneRequest.id;
    if (isTaken) return;
    const frame = document.querySelector<HTMLElement>(`[data-scene-stage] [data-scene-id="${sceneRequest.target}"]`);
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
    const locked = !frame || frame.getAttribute("aria-disabled") === "true";
    (locked ? sceneHeadingRef.current : frame)?.focus({ preventScroll: true });
  }, [activeSection, sceneRequest, sceneRequestLoading]);

  async function copyOverlayUrl(): Promise<void> {
    if (!overlayUrl) return;
    await copyText(overlayUrl, { success: "Overlay-URL kopiert.", failure: "Die Overlay-URL konnte nicht kopiert werden." });
  }

  return <>
    <section className="panel alerts-route-panel" id="panel-alerts" aria-label="Galerie"
      data-panel="alerts" hidden={activeSection !== "alerts"}>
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
            deletePending={deletePending} active={!editorOpen && activeSection === "alerts"} placementBusy={scenePlacementBusyIds.has(alert.id)}
            onOpen={() => onOpen(alert)} onDuplicate={() => onDuplicate(alert)} onDelete={() => onDelete(alert)} />)}
          {showTopfi && <TopfiTile savedSceneSize={savedSceneSize} widgetStatus={topfiWidgetStatus} previewUrl={topfiPreviewUrl} subtitles={topfiSubtitles}
            onOpenScene={() => onOpenScene("topfi")} onOpenSettings={onOpenTopfiSettings} />}
          {alerts.length === 0 && (alertsLoadError
            ? <p className="muted gallery-empty" role="alert">Alerts konnten nicht geladen werden. <button type="button" className="btn-small" onClick={onRetryAlerts}>Erneut laden</button></p>
            : <p className="muted gallery-empty">{alertsLoading ? "Alerts werden geladen …" : "Noch keine Alerts. Lege einen Alert an."}</p>)}
          {alerts.length > 0 && shownAlerts.length === 0 && !showTopfi && <p className="muted gallery-empty">Kein Alert passt zu Suche und Filter.</p>}
        </div>
      </div>
      {children}
    </section>
    <section className="panel scene-route-panel" id="panel-scene" aria-label="Szene"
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
            <details className="scene-help" data-scene-help onKeyDown={closeDetailsOnEscape}>
              <summary className="float-trigger" aria-label="Hilfe zur Szenenplatzierung">?</summary>
              <div className="scene-help-popover float">
                <CloseButton />
                <h3 className="float-title">Platzieren</h3>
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
          widgets={widgets} pendingWidgetPlace={pendingWidgetPlace} widgetPlacementReady={widgetPlacementReady}
          widgetsDisabled={widgetPlacementPending} onWidgetPlacementCommit={onWidgetPlacementCommit}
          background={sceneBackground}
          onSelect={(target) => {
            onSceneSelect();
            if (!hiddenTargets.has(target)) setSelectedSceneId(target);
          }} onToggleVisibility={toggleSceneVisibility} onShowAll={() => setVisibilityState((current) => ({ ...current, hiddenKeys: new Set() }))}
          onShowOnly={(only) => setVisibilityState((current) => ({ ...current, hiddenKeys: new Set([...visibilityKeys]
            .filter(([target]) => target !== only).map(([, key]) => key)) }))}
          onOpen={onOpenSceneAlert} onAlertPlacementCommit={onAlertPlacementCommit} onTopfiPlacementCommit={onTopfiPlacementCommit}
          onNudgeChange={onNudgeChange} />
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
  const usedBy = usageOf(alert);
  const first = usedBy[0];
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
      </p></div>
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
