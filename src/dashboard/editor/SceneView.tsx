import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clampGeometry, resizeGeometry, snapGeometry, snapResizeGeometry, type Geometry, type PositionedLayer } from "../../editor";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import { SceneBackgroundControl, sceneBackgroundStyle, type SceneBackground } from "./SceneBackground";
import { ScenePreview } from "./ScenePreview";
import { resolveEditorScene, tilePreviewType, type EditorAlert, type EditorMedia } from "./preview";

export interface SceneViewProps {
  alerts: readonly EditorAlert[];
  media: readonly EditorMedia[];
  box: CanvasSize;
  pendingFrames: Readonly<Record<number, AlertFrame>>;
  placementReady: boolean;
  placementMessage?: string;
  placementError?: boolean;
  placementRetrying?: boolean;
  disabledAlertIds: ReadonlySet<number>;
  topfiDisabled: boolean;
  selectedId: number | "topfi" | null;
  active?: boolean;
  topfiFrame: { x: number; y: number; sw: number };
  topfiSubtitles?: boolean;
  topfiPreviewUrl?: string;
  background?: SceneBackground;
  backgroundPending?: boolean;
  onBackgroundChange: (background: SceneBackground) => void;
  onRetryPlacements: () => void;
  onSelect: (id: number | "topfi") => void;
  onOpen: (alert: EditorAlert) => void;
  onAlertPlacementCommit: (alert: EditorAlert, frame: AlertFrame) => void;
  onTopfiPlacementCommit: (start: { x: number; y: number; sw: number }, frame: { x: number; y: number; sw: number }) => void;
}

interface SceneGeometry extends Geometry { id: string }

interface ActiveDrag {
  id: string;
  handle: string;
  pointerId: number;
  startX: number;
  startY: number;
  original: Geometry;
  current: Geometry;
  alert: EditorAlert | null;
  frame: AlertFrame | null;
  topfiFrame: { x: number; y: number; sw: number } | null;
  captureElement: HTMLElement;
  captured: boolean;
}

export function SceneView({ alerts, media, box, pendingFrames, placementReady, placementMessage, placementError = false,
  placementRetrying = false, disabledAlertIds, topfiDisabled, selectedId, active = true, topfiFrame, topfiSubtitles = true,
  topfiPreviewUrl, background, backgroundPending = false, onBackgroundChange, onRetryPlacements, onSelect, onOpen,
  onAlertPlacementCommit, onTopfiPlacementCommit }: SceneViewProps) {
  const sceneStageRef = useRef<HTMLDivElement>(null);
  const activeDrag = useRef<ActiveDrag | null>(null);
  const image = useMemo(() => sceneBackgroundStyle(background, media), [background, media]);

  const frameForAlert = useCallback((alert: EditorAlert): AlertFrame =>
    pendingFrames[alert.id] ?? alert.doc.frame ?? defaultAlertFrame(undefined, box), [box, pendingFrames]);

  const geometryForAlert = useCallback((alert: EditorAlert): SceneGeometry => {
    const frame = frameForAlert(alert);
    return { id: String(alert.id), x: frame.x, y: frame.y, w: frame.sw,
      h: frame.sw * (box.w / box.h) * (frame.h / frame.w) };
  }, [box, frameForAlert]);

  const allPositions = useCallback((): PositionedLayer[] => [
    ...alerts.map((alert) => geometryForAlert(alert)),
    { id: "topfi", x: topfiFrame.x, y: topfiFrame.y, w: topfiFrame.sw, h: topfiFrame.sw * box.w / box.h }
  ], [alerts, box, geometryForAlert, topfiFrame]);

  useEffect(() => {
    const stage = sceneStageRef.current;
    if (!stage) return;

    const pointerDown = (event: PointerEvent): void => {
      if (!placementReady || (stage.ownerDocument.defaultView?.innerWidth ?? 1440) < 900) return;
      const target = event.target as HTMLElement;
      const element = target.closest<HTMLElement>("[data-scene-id]");
      const id = element?.dataset.sceneId;
      if (!element || !id) return;
      if (id === "topfi" ? topfiDisabled : /^\d+$/u.test(id) && disabledAlertIds.has(Number(id))) return;
      const handle = target.closest<HTMLElement>("[data-scene-resize]")?.dataset.sceneResize ?? "";
      const geometry = allPositions().find((item) => item.id === id);
      if (!geometry) return;
      if (id === "topfi") onSelect("topfi");
      const alert = /^\d+$/u.test(id) ? alerts.find((item) => item.id === Number(id)) ?? null : null;
      if (alert) onSelect(alert.id);
      const frame = alert ? frameForAlert(alert) : null;
      const startTopfi = id === "topfi" ? { ...topfiFrame } : null;
      activeDrag.current = { id, handle, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
        original: { x: geometry.x, y: geometry.y, w: geometry.w, h: geometry.h },
        current: { x: geometry.x, y: geometry.y, w: geometry.w, h: geometry.h }, alert, frame,
        topfiFrame: startTopfi, captureElement: element, captured: false };
    };

    const pointerMove = (event: PointerEvent): void => {
      const drag = activeDrag.current;
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (!drag.captured && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) >= 3) {
        try { drag.captureElement.setPointerCapture(event.pointerId); drag.captured = true; }
        catch { /* Pointer capture is optional in test environments. */ }
        event.preventDefault();
      }
      const bounds = stage.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return;
      const dx = (event.clientX - drag.startX) / bounds.width * 100;
      const dy = (event.clientY - drag.startY) / bounds.height * 100;
      const positions = allPositions();
      const ratio = drag.id === "topfi" ? box.h / box.w :
        (drag.frame!.w / drag.frame!.h) * (box.h / box.w);
      const proposed = drag.handle
        ? resizeGeometry(drag.original, drag.handle, dx, dy, true, ratio)
        : { ...drag.original, x: drag.original.x + dx, y: drag.original.y + dy };
      const result = drag.handle
        ? snapResizeGeometry(positions, drag.id, drag.original, drag.handle, proposed, true, event.altKey, 1, ratio)
        : snapGeometry(positions, drag.id, proposed, event.altKey);
      const next = clampGeometry(result.geometry);
      const element = stage.querySelector<HTMLElement>(`[data-scene-id="${drag.id}"]`);
      if (!element) return;
      Object.assign(element.style, { left: `${String(next.x)}%`, top: `${String(next.y)}%`, width: `${String(next.w)}%` });
      const guideLayer = stage.querySelector<HTMLElement>("[data-scene-guides]");
      if (guideLayer) {
        guideLayer.replaceChildren();
        for (const guide of result.guides) {
          const line = stage.ownerDocument.createElement("i");
          line.className = guide.axis === "x" ? "snap-guide snap-guide-x" : "snap-guide snap-guide-y";
          line.style[guide.axis === "x" ? "left" : "top"] = `${String(guide.value)}%`;
          guideLayer.appendChild(line);
        }
      }
      drag.current = next;
    };

    const pointerUp = (event: PointerEvent): void => {
      const current = activeDrag.current;
      if (!current || event.pointerId !== current.pointerId) return;
      activeDrag.current = null;
      stage.querySelector<HTMLElement>("[data-scene-guides]")?.replaceChildren();
      if (JSON.stringify(current.current) === JSON.stringify(current.original)) return;
      if (current.id === "topfi" && current.topfiFrame) {
        onTopfiPlacementCommit(current.topfiFrame,
          { x: current.current.x, y: current.current.y, sw: current.current.w });
      } else if (current.alert && current.frame) {
        onAlertPlacementCommit(current.alert, { ...current.frame, x: current.current.x, y: current.current.y,
          sw: current.current.w });
      }
    };

    const pointerCancel = (event: PointerEvent): void => {
      const current = activeDrag.current;
      if (!current || event.pointerId !== current.pointerId) return;
      activeDrag.current = null;
      stage.querySelector<HTMLElement>("[data-scene-guides]")?.replaceChildren();
      const element = stage.querySelector<HTMLElement>(`[data-scene-id="${current.id}"]`);
      if (element) Object.assign(element.style, { left: `${String(current.original.x)}%`, top: `${String(current.original.y)}%`,
        width: `${String(current.original.w)}%` });
    };

    stage.addEventListener("pointerdown", pointerDown);
    stage.ownerDocument.addEventListener("pointermove", pointerMove);
    stage.ownerDocument.addEventListener("pointerup", pointerUp);
    stage.ownerDocument.addEventListener("pointercancel", pointerCancel);
    return () => {
      stage.removeEventListener("pointerdown", pointerDown);
      stage.ownerDocument.removeEventListener("pointermove", pointerMove);
      stage.ownerDocument.removeEventListener("pointerup", pointerUp);
      stage.ownerDocument.removeEventListener("pointercancel", pointerCancel);
    };
  }, [alerts, allPositions, box, disabledAlertIds, frameForAlert, onAlertPlacementCommit, onSelect,
    onTopfiPlacementCommit, placementReady, topfiDisabled, topfiFrame]);

  useEffect(() => {
    const drag = activeDrag.current;
    if (!drag || !(drag.id === "topfi" ? topfiDisabled : /^\d+$/u.test(drag.id) && disabledAlertIds.has(Number(drag.id)))) return;
    activeDrag.current = null;
    const stage = sceneStageRef.current;
    if (!stage) return;
    stage.querySelector<HTMLElement>("[data-scene-guides]")?.replaceChildren();
    const geometry = allPositions().find((item) => item.id === drag.id);
    const element = stage.querySelector<HTMLElement>(`[data-scene-id="${drag.id}"]`);
    if (geometry && element) Object.assign(element.style, {
      left: `${String(geometry.x)}%`, top: `${String(geometry.y)}%`, width: `${String(geometry.w)}%`
    });
    if (drag.captured) {
      try { drag.captureElement.releasePointerCapture(drag.pointerId); }
      catch { /* Pointer capture is optional in test environments. */ }
    }
  }, [allPositions, disabledAlertIds, topfiDisabled]);

  return <section className="scene-view" data-scene-view aria-label="Szene">
    <div className="scene-view-head">
      <div className="scene-view-controls">
        <SceneBackgroundControl value={background ?? { kind: "checker" }} media={media} disabled={backgroundPending} onChange={onBackgroundChange} />
        <p className="scene-hint" role="status" aria-live="polite">{placementMessage ??
          "Ziehen zum Platzieren · Ecken skalieren · Doppelklick öffnet den Editor · Alt deaktiviert Einrasten."}
          {placementError && <button type="button" className="btn-small" disabled={placementRetrying}
            onClick={onRetryPlacements}>Erneut laden</button>}
        </p>
      </div>
    </div>
    <div className="scene-view-layout">
      <div className="scene-stage-wrap">
        <div ref={sceneStageRef} className="scene-stage" data-scene-stage data-bg={image.dataBg}
          aria-label="Konfigurierte Szene" style={{ aspectRatio: `${String(box.w)} / ${String(box.h)}`, ...image.style }}>
          {alerts.map((alert) => {
            const frame = frameForAlert(alert);
            const geometry = geometryForAlert(alert);
            const scene = resolveEditorScene(alert.doc, media, box, tilePreviewType(alert), "normal");
            const selected = selectedId === alert.id;
            const frameDisabled = !placementReady || disabledAlertIds.has(alert.id);
            return <div key={alert.id} className={`scene-frame${selected ? " is-selected" : ""}`} data-scene-id={alert.id}
              data-scene-alert={alert.id} role="group" aria-label={`${alert.name} in der Szene`}
              aria-disabled={frameDisabled}
              style={{ left: `${String(frame.x)}%`, top: `${String(frame.y)}%`, width: `${String(frame.sw)}%`,
                aspectRatio: `${String(frame.w)} / ${String(frame.h)}`, zIndex: selected ? 5 : 1 }}
              onClick={() => onSelect(alert.id)} onDoubleClick={() => onOpen(alert)}>
              <span className="scene-frame-name">{alert.name}</span>
              {active && <ScenePreview scene={scene} canvasSize={scene.canvas} className="scene-frame-preview"
                canvasClassName="alert-preview-canvas" ariaLabel={`Vorschau: ${alert.name}`} active />}
              {selected && <CornerHandles name={alert.name} disabled={frameDisabled} />}
              <span className="sr-only" data-scene-frame-geometry>{geometry.x},{geometry.y},{geometry.w},{geometry.h}</span>
            </div>;
          })}
          <div className={`scene-topfi${selectedId === "topfi" ? " is-selected" : ""}`} data-scene-id="topfi" data-scene-topfi
            role="group" aria-label="Topfi in der Szene" title="Topfi · festes Widget" aria-disabled={!placementReady || topfiDisabled}
            style={{ left: `${String(topfiFrame.x)}%`, top: `${String(topfiFrame.y)}%`, width: `${String(topfiFrame.sw)}%`, aspectRatio: "1 / 1",
              zIndex: selectedId === "topfi" ? 8 : 3 }} onClick={() => onSelect("topfi")}>
            <div className="topfi-widget-preview" data-topfi-widget-preview aria-hidden="true">
              {topfiPreviewUrl
                ? <img className="topfi-preview-image" data-topfi-preview-image src={topfiPreviewUrl} alt="" />
                : <span className="topfi-preview-avatar" data-topfi-preview-avatar />}
              <span className="topfi-preview-audio" aria-hidden="true"><i /><i /><i /><i /><i /></span>
              {topfiSubtitles && <span className="topfi-preview-subtitles" data-topfi-preview-subtitles>Beispiel-Untertitel</span>}
            </div>
            <span className="scene-frame-name">Topfi</span>
            {selectedId === "topfi" && <CornerHandles name="Topfi" disabled={!placementReady || topfiDisabled} />}
          </div>
          <div className="scene-guides" data-scene-guides aria-hidden="true" />
        </div>
      </div>
      <div className="scene-list" aria-label="Szenenplatzierungen">
        <h2>Platzierungen</h2>
        <div className="scene-list-scroll">
          {alerts.map((alert) => {
            const frame = frameForAlert(alert);
            const rowDisabled = !placementReady || disabledAlertIds.has(alert.id);
            const placementBusy = disabledAlertIds.has(alert.id);
            return <div key={alert.id} className={`scene-list-row${selectedId === alert.id ? " is-selected" : ""}${rowDisabled ? " is-disabled" : ""}`}
              onClick={() => { if (!rowDisabled) onSelect(alert.id); }}>
              <div className="scene-list-title"><strong>{alert.name}</strong><button type="button" className="btn-small" data-scene-open={alert.id}
                aria-disabled={placementBusy || undefined}
                onClick={(event) => { event.stopPropagation(); if (!placementBusy) onOpen(alert); }}>Öffnen</button></div>
              <div data-scene-placement-controls aria-disabled={rowDisabled}>
                <SceneNumber label={`${alert.name} X %`} field="x" id={String(alert.id)} value={frame.x} disabled={rowDisabled}
                  snapshot={{ kind: "alert", alert, frame }} onCommit={(version, field, value) => {
                    if (version.kind === "alert") onAlertPlacementCommit(version.alert, { ...version.frame, [field]: value });
                  }} />
                <SceneNumber label={`${alert.name} Y %`} field="y" id={String(alert.id)} value={frame.y} disabled={rowDisabled}
                  snapshot={{ kind: "alert", alert, frame }} onCommit={(version, field, value) => {
                    if (version.kind === "alert") onAlertPlacementCommit(version.alert, { ...version.frame, [field]: value });
                  }} />
                <SceneNumber label={`${alert.name} Breite %`} field="width" id={String(alert.id)} value={frame.sw} disabled={rowDisabled}
                  snapshot={{ kind: "alert", alert, frame }} onCommit={(version, field, value) => {
                    if (version.kind === "alert") onAlertPlacementCommit(version.alert, { ...version.frame, [field]: value });
                  }} />
              </div>
            </div>;
          })}
          {(() => {
            const topfiPlacementDisabled = !placementReady || topfiDisabled;
            return <div className={`scene-list-row scene-list-topfi${selectedId === "topfi" ? " is-selected" : ""}${topfiPlacementDisabled ? " is-disabled" : ""}`}
              onClick={() => { if (!topfiPlacementDisabled) onSelect("topfi"); }}>
              <div className="scene-list-title"><strong>Topfi</strong><span className="scene-fixed-badge">Festes Widget</span></div>
              <div data-scene-placement-controls aria-disabled={topfiPlacementDisabled}>
                <SceneNumber label="Topfi X %" field="x" id="topfi" value={topfiFrame.x} disabled={topfiPlacementDisabled}
                  snapshot={{ kind: "topfi", frame: topfiFrame }} onCommit={(version, field, value) => {
                    if (version.kind === "topfi") onTopfiPlacementCommit(version.frame, { ...version.frame, [field]: value });
                  }} />
                <SceneNumber label="Topfi Y %" field="y" id="topfi" value={topfiFrame.y} disabled={topfiPlacementDisabled}
                  snapshot={{ kind: "topfi", frame: topfiFrame }} onCommit={(version, field, value) => {
                    if (version.kind === "topfi") onTopfiPlacementCommit(version.frame, { ...version.frame, [field]: value });
                  }} />
                <SceneNumber label="Topfi Breite %" field="width" id="topfi" value={topfiFrame.sw} disabled={topfiPlacementDisabled}
                  snapshot={{ kind: "topfi", frame: topfiFrame }} onCommit={(version, field, value) => {
                    if (version.kind === "topfi") onTopfiPlacementCommit(version.frame, { ...version.frame, [field]: value });
                  }} />
              </div>
            </div>;
          })()}
        </div>
      </div>
    </div>
  </section>;
}

function CornerHandles({ name, disabled }: { name: string; disabled?: boolean }) {
  return <>{(["nw", "ne", "se", "sw"] as const).map((handle) => <button key={handle} type="button"
    className={`scene-resize-handle resize-${handle}`} data-scene-resize={handle} aria-label={`${name} skalieren ${handle}`}
    disabled={disabled} />)}</>;
}

type PlacementSnapshot = { kind: "alert"; alert: EditorAlert; frame: AlertFrame } |
  { kind: "topfi"; frame: { x: number; y: number; sw: number } };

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

  useEffect(() => {
    if (!editing.current) setDraft(numberText(value));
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
    commitValue(baseline, fieldName, Number(draft));
  }

  function change(value: string, input: HTMLInputElement): void {
    setDraft(value);
    // Autofill and other browser supplied values can arrive without a focus event.
    // Treat that change as a committed value; normal keyboard edits still commit on blur/Enter.
    if (!editing.current && document.activeElement !== input) {
      const fieldName = field === "width" ? "sw" : field;
      commitValue(structuredClone(snapshot), fieldName, Number(value));
      committed.current = true;
      return;
    }
    if (!editing.current) begin();
    edited.current = true;
  }

  function commitValue(baseline: PlacementSnapshot, fieldName: "x" | "y" | "sw", entered: number): void {
    const next = baseline.kind === "topfi"
      ? clampSceneTopfi({ ...baseline.frame, [fieldName]: entered })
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

function clampSceneAlert(frame: AlertFrame): AlertFrame {
  return { ...frame, x: Math.max(-50, Math.min(150, frame.x)), y: Math.max(-50, Math.min(150, frame.y)),
    sw: Math.max(1, Math.min(150, frame.sw)) };
}

function clampSceneTopfi(frame: { x: number; y: number; sw: number }): { x: number; y: number; sw: number } {
  const sw = Math.max(100 / 1920 * 100, Math.min(100, frame.sw));
  const heightPct = sw * 1920 / 1080;
  return { x: Math.max(0, Math.min(100, frame.x)), y: Math.max(-heightPct, Math.min(100 - heightPct, frame.y)), sw };
}

function defaultAlertFrame(frame: AlertFrame | undefined, scene: CanvasSize): AlertFrame {
  return frame ?? { w: scene.w, h: scene.h, x: 0, y: 0, sw: 100 };
}
