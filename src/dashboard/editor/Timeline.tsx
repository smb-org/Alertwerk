import { useCallback, useEffect, useMemo, useRef } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { overlayTiming } from "../../stage";
import type { CanvasSize } from "../../shared/types";
import { resolveEditorScene, type EditorMedia } from "./preview";
import { useEditor } from "./hooks";
import type { EditorStore } from "./store";
import { previewStartWaitMs } from "./video-clip";

interface TimelineProps {
  store: EditorStore;
  media: readonly EditorMedia[];
  savedSceneSize: CanvasSize;
}

export function Timeline({ store, media, savedSceneSize }: TimelineProps) {
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const selectedLayerId = useEditor(store, (snapshot) => snapshot.selectedLayerId);
  const preview = useEditor(store, (snapshot) => snapshot.preview);
  const rootRef = useRef<HTMLElement>(null);
  const milliseconds = store.getTimeSnapshot();
  const scene = useMemo(() => doc ? resolveEditorScene(doc, media, savedSceneSize, preview.type, preview.state, undefined, preview.media) : null,
    [doc, media, preview.media, preview.state, preview.type, savedSceneSize]);
  const visibleMs = scene?.visible_ms ?? 0;
  const waitsForStart = scene !== null && previewStartWaitMs(scene) !== null;
  const scaleMs = Math.max(1, visibleMs);
  const soundDuration = doc?.sound_media_id === null ? 0 : media.find((item) => item.id === doc?.sound_media_id)?.duration_ms ?? 0;
  const ttsAt = doc?.tts.enabled ? (soundDuration > 0 ? Math.min(4_000, soundDuration) : 1_200) : null;
  const exitStartMs = overlayTiming(visibleMs, doc?.layers.map((layer) => layer.exit) ?? []).exitStartMs;

  const updatePlayheadDom = useCallback((value: number): void => {
    const root = rootRef.current;
    const playhead = root?.querySelector<HTMLElement>("[data-timeline-playhead]");
    if (playhead) {
      playhead.style.left = `${String(Math.min(100, Math.max(0, value) / scaleMs * 100))}%`;
      playhead.setAttribute("aria-valuenow", String(Math.round(value)));
      playhead.setAttribute("aria-label", `Abspielkopf ${String(Math.round(value))} Millisekunden`);
    }
    const readout = root?.querySelector<HTMLElement>("[data-timeline-readout]");
    if (readout) readout.textContent = `${(value / 1_000).toFixed(2).replace(".", ",")} s · sichtbar ${formatSeconds(visibleMs)} s${ttsAt === null ? "" : ` · TTS ab ${formatSeconds(ttsAt)} s`}`;
  }, [scaleMs, ttsAt, visibleMs]);

  useEffect(() => {
    // While the preview waits for a trimmed video to reach its start, the clock holds (see AlertEditor).
    if (!preview.playing || preview.waiting || !visibleMs) return;
    let frame = 0;
    let started: number | null = null;
    if (store.getTimeSnapshot() >= visibleMs) {
      // A shorter scene ends before the playhead: it starts again at 0 through the start phase, which also moves
      // the videos to the new playhead (see AlertEditor).
      store.actions.setPreviewTime(0);
      updatePlayheadDom(0);
      store.actions.setPreview({ waiting: true });
      return;
    }
    const initial = store.getTimeSnapshot();
    const tick = (time: number): void => {
      started ??= time;
      let next = initial + time - started;
      if (next >= visibleMs) {
        // A repetition that waits for the start again is restarted by AlertEditor; until then the clock holds at the end.
        if (preview.loop && waitsForStart) next = visibleMs;
        else if (preview.loop) next %= visibleMs;
        else { next = visibleMs; store.actions.setPreview({ playing: false }); }
      }
      store.actions.setPreviewTime(next);
      updatePlayheadDom(next);
      if (store.getSnapshot().preview.playing) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [preview.loop, preview.playing, preview.waiting, store, updatePlayheadDom, visibleMs, waitsForStart]);

  function setPlayhead(value: number): void {
    const next = Math.max(0, Math.min(visibleMs, Math.round(value / 50) * 50));
    store.actions.setPreviewTime(next);
    updatePlayheadDom(next);
  }

  function onTimelinePointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    const target = event.target as HTMLElement;
    const marker = target.closest<HTMLElement>("[data-timeline-playhead]");
    if (marker) {
      if (store.getSnapshot().preview.playing) store.actions.setPreview({ playing: false });
      const column = marker.closest<HTMLElement>(".timeline-track-column");
      const rect = column?.getBoundingClientRect();
      const timeline = event.currentTarget;
      if (!rect || rect.width <= 0) return;
      const setFromPointer = (clientX: number): void => setPlayhead((clientX - rect.left) / rect.width * visibleMs);
      setFromPointer(event.clientX);
      try { timeline.setPointerCapture(event.pointerId); } catch { /* Pointer capture is optional in test environments. */ }
      const move: EventListener = (raw) => { const next = raw as globalThis.PointerEvent; if (next.pointerId === event.pointerId) setFromPointer(next.clientX); };
      const up: EventListener = (raw) => {
        const next = raw as globalThis.PointerEvent;
        if (next.pointerId !== event.pointerId) return;
        timeline.removeEventListener("pointermove", move);
        timeline.removeEventListener("pointerup", up);
        timeline.removeEventListener("pointercancel", up);
      };
      timeline.addEventListener("pointermove", move);
      timeline.addEventListener("pointerup", up);
      timeline.addEventListener("pointercancel", up);
      event.preventDefault();
      return;
    }
    const bar = target.closest<HTMLElement>("[data-timeline-layer]");
    const layerId = bar?.dataset.timelineLayer;
    const field = bar?.dataset.timelineField as "enter" | "exit" | undefined;
    const layer = doc?.layers.find((item) => item.id === layerId);
    const track = bar?.closest<HTMLElement>("[data-timeline-track]");
    const rect = track?.getBoundingClientRect();
    const timeline = event.currentTarget;
    if (!bar || !layer || !field || !rect || rect.width <= 0) return;
    const durationHandle = target.closest(".timeline-end-handle") !== null;
    const mode = durationHandle ? "duration" : "delay";
    const original = layer[field][mode === "duration" ? "duration_ms" : "delay_ms"];
    store.actions.beginHistoryTransaction();
    const updateFromPointer = (clientX: number): void => {
      const delta = Math.round(((clientX - event.clientX) / rect.width * visibleMs) / 50) * 50;
      store.actions.mutate((next) => {
        const animation = next.layers.find((item) => item.id === layer.id)?.[field];
        if (!animation) return;
        if (mode === "duration") animation.duration_ms = Math.min(5_000 - animation.delay_ms, Math.max(0, original + delta));
        else animation.delay_ms = Math.min(5_000 - animation.duration_ms, Math.max(0, original + delta));
      }, "none");
    };
    const move: EventListener = (raw) => { const next = raw as globalThis.PointerEvent; if (next.pointerId === event.pointerId) updateFromPointer(next.clientX); };
    const up: EventListener = (raw) => {
      const next = raw as globalThis.PointerEvent;
      if (next.pointerId !== event.pointerId) return;
      timeline.removeEventListener("pointermove", move);
      timeline.removeEventListener("pointerup", up);
      timeline.removeEventListener("pointercancel", up);
      store.actions.commitHistoryTransaction();
    };
    timeline.addEventListener("pointermove", move);
    timeline.addEventListener("pointerup", up);
    timeline.addEventListener("pointercancel", up);
    try { timeline.setPointerCapture(event.pointerId); } catch { /* Pointer capture is optional in test environments. */ }
    event.preventDefault();
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const next = event.key === "Home" ? 0 : event.key === "End" ? visibleMs :
      store.getTimeSnapshot() + (event.key === "ArrowRight" ? 50 : -50) * (event.shiftKey ? 10 : 1);
    setPlayhead(next);
    event.preventDefault();
  }

  return <section ref={rootRef} className="editor-column timeline-panel">
    <div className="timeline-head"><h3>Zeitleiste</h3>
      <button type="button" className="btn-small" data-editor-play onClick={() => {
        if (preview.playing) store.actions.setPreview({ playing: false });
        else {
          if (milliseconds >= visibleMs) { store.actions.setPreviewTime(0); updatePlayheadDom(0); }
          store.actions.setPreview({ playing: true, waiting: waitsForStart });
        }
      }}>{preview.playing ? "Stoppen" : "Abspielen"}</button>
      <button type="button" className="icon-toggle" data-preview-sound aria-label={preview.sound ? "Ton ausschalten" : "Ton einschalten"}
        title={preview.sound ? "Ton ausschalten" : "Ton einschalten"} aria-pressed={preview.sound}
        onClick={() => store.actions.setPreview({ sound: !preview.sound })}>
        <svg viewBox="0 0 24 24" aria-hidden="true" data-sound-icon={preview.sound ? "on" : "off"}>
          <path d="M4 10v4h4l5 4V6l-5 4H4Z" />
          {preview.sound ? <path d="M16 9a5 5 0 0 1 0 6M18.5 6.5a8.5 8.5 0 0 1 0 11" /> : <path d="M3 3l18 18" />}
        </svg>
      </button>
      <label><input type="checkbox" data-preview-loop checked={preview.loop}
        onChange={(event) => store.actions.setPreview({ loop: event.currentTarget.checked })} />Schleife</label>
      <span className="timeline-readout" data-timeline-readout>{(milliseconds / 1_000).toFixed(2).replace(".", ",")} s · sichtbar {formatSeconds(visibleMs)} s{ttsAt === null ? "" : ` · TTS ab ${formatSeconds(ttsAt)} s`}</span>
    </div>
    <div className="editor-column-scroll timeline-list" data-timeline aria-label="Animations-Zeitleiste"
      onPointerDown={onTimelinePointerDown}>
      <div className="timeline-label-column">
        {ttsAt !== null && <span className="timeline-row-label" title="Sprachausgabe">Sprachausgabe</span>}
        {doc?.layers.map((layer) => <span key={layer.id} className={`timeline-row-label${selectedLayerId === layer.id ? " is-selected" : ""}`}
          title={layer.name} data-layer-id={layer.id}>{layer.name}</span>)}
      </div>
      <div className="timeline-track-column">
        <div className="timeline-markers">
          <button type="button" className="timeline-marker timeline-playhead" data-timeline-playhead role="slider" tabIndex={0}
            aria-label={`Abspielkopf ${milliseconds} Millisekunden`} aria-valuemin={0} aria-valuemax={visibleMs} aria-valuenow={milliseconds}
            style={{ left: `${String(Math.min(100, milliseconds / scaleMs * 100))}%` }} onKeyDown={onKeyDown} />
        </div>
        {ttsAt !== null && <div className="timeline-track" data-timeline-track="tts">
          <i className="timeline-tts" aria-label={`Sprachausgabe ab ${ttsAt} Millisekunden`}
            style={{ left: `${String(Math.min(100, ttsAt / scaleMs * 100))}%`, width: `${String(Math.max(0, 100 - ttsAt / scaleMs * 100))}%` }} />
        </div>}
        {doc?.layers.map((layer) => <div key={layer.id} className={`timeline-track${selectedLayerId === layer.id ? " is-selected" : ""}`}
          data-timeline-track={layer.id} onClick={() => store.actions.setSelectedLayer(layer.id)}>
          {(["enter", "exit"] as const).map((field) => {
            const animation = layer[field];
            if (animation.type === "none" || animation.duration_ms === 0) return null;
            const start = (field === "exit" ? exitStartMs : 0) + animation.delay_ms;
            return <button type="button" key={field} className={`timeline-bar timeline-${field}`}
              data-timeline-layer={layer.id} data-timeline-field={field} data-timeline-mode="delay"
              aria-label={`${layer.name} ${field === "enter" ? "Eingang" : "Ausgang"} verschieben`}
              style={{ left: `${String(Math.min(100, start / scaleMs * 100))}%`, width: `${String(Math.max(0, Math.min(100, animation.duration_ms / scaleMs * 100)))}%` }}>
              <i className="timeline-end-handle" data-timeline-mode="duration" data-timeline-field={field} data-timeline-layer={layer.id} aria-hidden="true" />
            </button>;
          })}
          {!([layer.enter, layer.exit].some((animation) => animation.type !== "none" && animation.duration_ms > 0)) &&
            <i className="timeline-visible" aria-hidden="true" />}
        </div>)}
      </div>
    </div>
  </section>;
}

function formatSeconds(value: number): string {
  return (value / 1_000).toFixed(1).replace(".", ",");
}
