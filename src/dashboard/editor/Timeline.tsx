import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { overlayTiming } from "../../stage";
import type { CanvasSize } from "../../shared/types";
import { EditorIcon } from "./EditorIcon";
import { sceneVoiceTimes, sceneWindows } from "../../shared/voice-parts-plan";
import { visibleSpan } from "./layer-state";
import { previewSpeech, resolveTimedScene, sampleVoiceRows, type EditorMedia, type SampleVoiceRow } from "./preview";
import { createDoubleClicks, isDrag } from "./drag";
import { useEditor } from "./hooks";
import { releaseFocus } from "./editor-keys";
import { addsToSelection, selectLayer } from "./layer-actions";
import type { EditorStore, RevealTarget } from "./store";
import { axisDelta, axisPercent, axisSpan, axisTime, layerBars, snapTime, timelineAxis, type AxisSpan } from "./timeline-geometry";
import { previewStartWaitMs } from "./video-clip";
import { videoRests } from "./video-rest";

const VOICE_NAMES: Record<SampleVoiceRow["kind"], string> = { sample: "Beispielstimme", announcement: "Ansage", message: "Nachricht" };
/** Where a row of the voice is set, and what that is called. */
const VOICE_SETTINGS: Record<SampleVoiceRow["kind"], { target: RevealTarget; name: string }> = {
  sample: { target: "announcement", name: "Sprachausgabe" },
  announcement: { target: "announcement", name: "Ansage" },
  message: { target: "message", name: "Nachricht" }
};
/** Room the word at a dashed line needs beside it. */
const LINE_LABEL_PX = 72;

interface TimelineProps {
  store: EditorStore;
  media: readonly EditorMedia[];
  savedSceneSize: CanvasSize;
}

export function Timeline({ store, media, savedSceneSize }: TimelineProps) {
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const selectedLayerIds = useEditor(store, (snapshot) => snapshot.selectedLayerIds);
  const preview = useEditor(store, (snapshot) => snapshot.preview);
  const rootRef = useRef<HTMLElement>(null);
  const [barClicks] = useState(createDoubleClicks);
  const milliseconds = store.getTimeSnapshot();
  const blockTerms = useEditor(store, (snapshot) => snapshot.box.blockTerms);
  const voiceAudios = useEditor(store, (snapshot) => snapshot.voiceAudios);
  const { type: previewType, state: previewState, media: previewMedia, extreme, testValues } = preview;
  const scene = useMemo(() => doc ? resolveTimedScene(doc, media, savedSceneSize,
    { type: previewType, state: previewState, media: previewMedia, extreme, testValues }, blockTerms, voiceAudios) : null,
  [blockTerms, doc, extreme, media, previewMedia, previewState, previewType, savedSceneSize, testValues, voiceAudios]);
  const windows = useMemo(() => scene ? sceneWindows(scene, overlayTiming) : null, [scene]);
  const visibleMs = scene?.visible_ms ?? 0;
  const [voiceRows, speech] = useMemo(() => {
    if (!scene || !doc) return [[], null];
    const input = { type: previewType, state: previewState, extreme, testValues, blockTerms, audios: voiceAudios };
    return [sampleVoiceRows(scene, doc, input), previewSpeech(scene, doc, input)];
  }, [blockTerms, doc, extreme, previewState, previewType, scene, testValues, voiceAudios]);
  // Fehlt noch eine Stimme, geht jeder Durchlauf über die Startphase (`preview-voice.ts`).
  const voiceOpen = preview.sound && speech !== null && (speech.rejected || speech.parts.some((part) => !part.audio));
  const waitsForStart = scene !== null && (previewStartWaitMs(scene) !== null || voiceOpen);
  const voiceTimes = useMemo(() => scene ? sceneVoiceTimes(scene) : null, [scene]);
  // Dort setzen die anderen Ebenen ein; `null` ohne Stimme oder an der Grenze.
  const anchorMs = voiceTimes ? voiceTimes.anchorMs : scene?.tts ? scene.tts.start_ms + scene.tts.ms : null;
  const voiceEnd = anchorMs === null ? null : axisPercent(anchorMs, visibleMs);
  const [axisPx, setAxisPx] = useState(0);
  const rests = useMemo(() => scene && windows ? videoRests(scene, windows, voiceTimes?.clips, media) : null, [media, scene, voiceTimes, windows]);
  const videoEnd = rests?.end ? axisPercent(rests.end.ms, visibleMs) : null;
  // Das Wort steht einmal, in der Zeile des Videos, das zuletzt zur Ruhe kommt.
  const videoEndLayer = rests?.end?.layerId;
  const labelSide = (percent: number): string =>
    percent > 70 || (axisPx > 0 && (100 - percent) / 100 * axisPx < LINE_LABEL_PX) ? " is-label-left" : "";

  useLayoutEffect(() => {
    const root = rootRef.current;
    const column = root?.querySelector<HTMLElement>(".timeline-track-column");
    if (!root || !column) return;
    const measure = (): void => setAxisPx(timelineAxis(root)?.width ?? 0);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    return () => observer.disconnect();
  }, []);

  const updatePlayheadDom = useCallback((value: number): void => {
    const root = rootRef.current;
    const playhead = root?.querySelector<HTMLElement>("[data-timeline-playhead]");
    if (playhead) {
      playhead.style.left = `${String(axisPercent(value, visibleMs))}%`;
      playhead.setAttribute("aria-valuenow", String(Math.round(value)));
      playhead.setAttribute("aria-label", `Abspielkopf ${String(Math.round(value))} Millisekunden`);
    }
    const readout = root?.querySelector<HTMLElement>("[data-timeline-readout]");
    if (readout) readout.textContent = readoutText(value, visibleMs);
  }, [visibleMs]);

  useEffect(() => {
    // At rest the playhead moves along to a new, earlier end.
    if (scene && !store.getSnapshot().preview.playing && store.getTimeSnapshot() > visibleMs) store.actions.setPreviewTime(visibleMs);
    const follow = (): void => updatePlayheadDom(store.getTimeSnapshot());
    follow();
    return store.subscribeTime(follow);
  }, [scene, store, updatePlayheadDom, visibleMs]);

  useEffect(() => {
    // While the preview waits for the videos at its start, the clock holds (see AlertEditor).
    if (!preview.playing || preview.waiting || !visibleMs) return;
    let frame = 0;
    let started: number | null = null;
    if (store.getTimeSnapshot() >= visibleMs) {
      // A shorter scene ends before the playhead: it starts again at 0 through the start phase, which also moves
      // the videos to the new playhead (see AlertEditor).
      store.actions.setPreview({ waiting: true });
      store.actions.setPreviewTime(0);
      return;
    }
    let initial = store.getTimeSnapshot();
    let last = initial;
    const tick = (time: number): void => {
      // Somebody else set the time (a new round): the clock runs on from there.
      if (store.getTimeSnapshot() !== last) { initial = store.getTimeSnapshot(); started = null; }
      started ??= time;
      // The parentheses matter: `initial + time - started` can round to just below the playhead, which reads as a new round.
      let next = initial + (time - started);
      if (next >= visibleMs) {
        // A repetition that waits for the start again is restarted by AlertEditor; until then the clock holds at the end.
        if (preview.loop && waitsForStart) next = visibleMs;
        else if (preview.loop) next %= visibleMs;
        else { next = visibleMs; store.actions.setPreview({ playing: false }); }
      }
      last = next;
      store.actions.setPreviewTime(next);
      if (store.getSnapshot().preview.playing) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [preview.loop, preview.playing, preview.waiting, store, visibleMs, waitsForStart]);

  function setPlayhead(value: number): void {
    store.actions.setPreviewTime(snapTime(value, visibleMs));
  }

  function onTimelinePointerDown(event: ReactPointerEvent<HTMLDivElement>): void {
    const target = event.target as HTMLElement;
    const marker = target.closest<HTMLElement>("[data-timeline-playhead]");
    if (marker) {
      if (store.getSnapshot().preview.playing) store.actions.setPreview({ playing: false });
      const timeline = event.currentTarget;
      const axis = timelineAxis(timeline);
      if (!axis) return;
      const setFromPointer = (clientX: number): void => store.actions.setPreviewTime(axisTime(axis, clientX, visibleMs));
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
    const timeline = event.currentTarget;
    const axis = timelineAxis(timeline);
    if (!bar || !layer || !field || !axis) return;
    const durationHandle = target.closest(".timeline-end-handle") !== null;
    const mode = durationHandle ? "duration" : "delay";
    const original = layer[field][mode === "duration" ? "duration_ms" : "delay_ms"];
    releaseFocus(timeline);
    store.actions.beginHistoryTransaction();
    let isMoved = false;
    const updateFromPointer = (clientX: number): void => {
      const delta = axisDelta(axis, event.clientX, clientX, visibleMs);
      store.actions.mutate((next) => {
        const animation = next.layers.find((item) => item.id === layer.id)?.[field];
        if (!animation) return;
        if (mode === "duration") animation.duration_ms = Math.min(5_000 - animation.delay_ms, Math.max(0, original + delta));
        else animation.delay_ms = Math.min(5_000 - animation.duration_ms, Math.max(0, original + delta));
      }, "none");
    };
    const move: EventListener = (raw) => { const next = raw as globalThis.PointerEvent;
      if (next.pointerId !== event.pointerId) return;
      isMoved ||= isDrag(event, next);
      if (isMoved) updateFromPointer(next.clientX);
    };
    const up: EventListener = (raw) => {
      const next = raw as globalThis.PointerEvent;
      if (next.pointerId !== event.pointerId) return;
      timeline.removeEventListener("pointermove", move);
      timeline.removeEventListener("pointerup", up);
      timeline.removeEventListener("pointercancel", up);
      store.actions.commitHistoryTransaction();
      if (isMoved || next.type !== "pointerup") { barClicks.reset(); return; }
      // The capture takes the click away from the bar, so it is chosen here.
      if (addsToSelection(next)) {
        barClicks.reset();
        selectLayer(store, layer.id, "toggle");
      } else selectLayer(store, layer.id, barClicks.click(layer.id, next) ? "single" : "pick");
    };
    timeline.addEventListener("pointermove", move);
    timeline.addEventListener("pointerup", up);
    timeline.addEventListener("pointercancel", up);
    try { timeline.setPointerCapture(event.pointerId); } catch { /* Pointer capture is optional in test environments. */ }
    event.preventDefault();
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLButtonElement>): void {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    // Like grabbing it with the pointer: whoever moves the playhead stops the playback.
    if (store.getSnapshot().preview.playing) store.actions.setPreview({ playing: false });
    const next = event.key === "Home" ? 0 : event.key === "End" ? visibleMs :
      store.getTimeSnapshot() + (event.key === "ArrowRight" ? 50 : -50) * (event.shiftKey ? 10 : 1);
    setPlayhead(next);
    event.preventDefault();
  }

  /** Visibility bar and animation bars of a layer; nothing for one the scene does not show. */
  function trackContent(layerId: string, name: string): ReactNode {
    const layer = scene?.layers.find((item) => item.id === layerId);
    const window = windows?.get(layerId);
    const spans = scene && layer && window ? visibleSpan(scene, layer, window) : [];
    const [first, last] = [spans[0], spans.at(-1)];
    if (!layer || !window || !first || !last) return null;
    const visible = { startMs: first.startMs, endMs: last.endMs };
    const within = layer.type === "speaking" ? { startMs: 0, endMs: visibleMs } : visible;
    const restMs = rests?.layers.get(layerId);
    const stillText = restMs === undefined ? undefined :
      `${name}: Das letzte Bild bleibt von ${formatSeconds(restMs)} s bis ${formatSeconds(visible.endMs)} s stehen.`;
    const bars = layerBars({ visible, within, window, enter: layer.enter, exit: layer.exit, visibleMs, axisPx });
    return <>
      {spans.map((span) => <i key={span.startMs} className="timeline-visible" data-timeline-visible aria-hidden="true"
        style={spanStyle(axisSpan(span, visibleMs))} />)}
      {restMs !== undefined && <i className="timeline-still" data-timeline-still role="img" aria-label={stillText} title={stillText}
        style={spanStyle(axisSpan({ startMs: restMs, endMs: visible.endMs }, visibleMs))} />}
      {videoEnd !== null && layerId === videoEndLayer &&
        <span className={`timeline-video-end-label${labelSide(videoEnd)}`} data-timeline-video-end-label aria-hidden="true"
          style={{ left: `${String(videoEnd)}%` }}><span>Videoende</span></span>}
      {(["enter", "exit"] as const).map((field) => {
        const bar = bars[field];
        return bar && <button type="button" key={field} className={`timeline-bar timeline-${field}`}
          data-timeline-layer={layerId} data-timeline-field={field} data-timeline-mode="delay" data-timeline-lane={bar.lane ?? undefined}
          aria-label={`${name} ${field === "enter" ? "Eingang" : "Ausgang"} verschieben`} style={spanStyle(bar)}>
          <i className="timeline-end-handle" data-timeline-mode="duration" data-timeline-field={field} data-timeline-layer={layerId} aria-hidden="true" />
        </button>;
      })}
    </>;
  }

  return <section ref={rootRef} className="editor-column timeline-panel">
    <div className="timeline-head"><h3 className="sr-only">Zeitleiste</h3>
      <button type="button" className="icon-toggle" data-editor-play title={preview.playing ? "Stoppen" : "Abspielen"} onClick={() => {
        if (preview.playing) store.actions.setPreview({ playing: false });
        else {
          if (store.getTimeSnapshot() >= visibleMs) store.actions.setPreviewTime(0);
          // Auch eine schon geholte Stimme muss erst spielbar sein.
          store.actions.setPreview({ playing: true, waiting: waitsForStart || (preview.sound && Boolean(speech?.parts.length)) });
        }
      }}><EditorIcon name={preview.playing ? "stop" : "play"} /><span className="sr-only">{preview.playing ? "Stoppen" : "Abspielen"}</span></button>
      <label className="icon-toggle" title="Schleife"><input type="checkbox" data-preview-loop checked={preview.loop}
        onChange={(event) => store.actions.setPreview({ loop: event.currentTarget.checked })} /><EditorIcon name="loop" /><span className="sr-only">Schleife</span></label>
      <button type="button" className="icon-toggle" data-preview-sound aria-label={preview.sound ? "Ton ausschalten" : "Ton einschalten"}
        title={preview.sound ? "Ton ausschalten" : "Ton einschalten"} aria-pressed={preview.sound}
        onClick={() => store.actions.setPreview({ sound: !preview.sound })}>
        <svg viewBox="0 0 24 24" aria-hidden="true" data-sound-icon={preview.sound ? "on" : "off"}>
          <path d="M4 10v4h4l5 4V6l-5 4H4Z" />
          {preview.sound ? <path d="M16 9a5 5 0 0 1 0 6M18.5 6.5a8.5 8.5 0 0 1 0 11" /> : <path d="M3 3l18 18" />}
        </svg>
      </button>
      <span className="timeline-voice-status" data-timeline-voice-status role="status">{preview.loadingVoice ? "Stimme wird geladen …" : ""}</span>
      <span className="timeline-readout" data-timeline-readout>{readoutText(milliseconds, visibleMs)}</span>
    </div>
    <div className="editor-column-scroll timeline-list" data-timeline aria-label="Animations-Zeitleiste"
      onPointerDown={onTimelinePointerDown}>
      <div className="timeline-label-column">
        <span className="timeline-ruler-space" aria-hidden="true" />
        {voiceRows.map((row) => {
          const length = ` · ${formatSeconds(row.endMs - row.startMs)} s`;
          const text = VOICE_NAMES[row.kind] + length;
          return <button type="button" key={row.kind} className="timeline-row-label timeline-voice-label" title={text}
            aria-label={`${text}, einstellen`} onClick={(event) => {
              event.currentTarget.focus();
              store.actions.reveal(VOICE_SETTINGS[row.kind].target);
            }}><span>{VOICE_NAMES[row.kind]}</span><span>{length}</span></button>;
        })}
        {doc?.layers.map((layer) => <span key={layer.id} className={`timeline-row-label${selectedLayerIds.includes(layer.id) ? " is-selected" : ""}`}
          title={layer.name} data-layer-id={layer.id}
          onClick={(event) => selectLayer(store, layer.id, addsToSelection(event) ? "toggle" : "pick")}
          onDoubleClick={() => selectLayer(store, layer.id, "single")}><EditorIcon name={layer.type} /><span>{layer.name}</span></span>)}
      </div>
      <div className="timeline-track-column">
        <div className="timeline-ruler" aria-hidden="true">
          {[0, 1, 2, 3, 4].map((step) => <span key={step} style={{ left: `${String(step * 25)}%` }}>{formatSeconds(visibleMs * step / 4)} s</span>)}
        </div>
        <div className="timeline-markers">
          {voiceEnd !== null && <i className={`timeline-voice-end${labelSide(voiceEnd)}`} data-timeline-voice-end aria-hidden="true"
            style={{ left: `${String(voiceEnd)}%` }}><span>Sprachende</span></i>}
          {videoEnd !== null && <i className="timeline-video-end" data-timeline-video-end aria-hidden="true" style={{ left: `${String(videoEnd)}%` }} />}
          <button type="button" className="timeline-marker timeline-playhead" data-timeline-playhead role="slider" tabIndex={0}
            aria-label={`Abspielkopf ${milliseconds} Millisekunden`} aria-valuemin={0} aria-valuemax={visibleMs} aria-valuenow={milliseconds}
            style={{ left: `${String(axisPercent(milliseconds, visibleMs))}%` }} onKeyDown={onKeyDown} />
        </div>
        {voiceRows.map((row) => <div key={row.kind} className="timeline-track" data-timeline-track={row.kind === "sample" ? "tts" : `tts-${row.kind}`}
          title={`${VOICE_SETTINGS[row.kind].name} einstellen`} onClick={() => store.actions.reveal(VOICE_SETTINGS[row.kind].target)}>
          <i className="timeline-tts" role="img" aria-label={`${VOICE_NAMES[row.kind]} von ${formatSeconds(row.startMs)} s bis ${formatSeconds(row.endMs)} s`}
            style={spanStyle(axisSpan(row, visibleMs))} />
        </div>)}
        {doc?.layers.map((layer) => <div key={layer.id} className={`timeline-track${selectedLayerIds.includes(layer.id) ? " is-selected" : ""}`}
          data-timeline-track={layer.id} onClick={(event) => {
            // A pointer on a bar has already chosen the layer when it was released; only the keyboard comes here.
            if (event.detail > 0 && (event.target as Element).closest("[data-timeline-layer]")) return;
            selectLayer(store, layer.id, addsToSelection(event) ? "toggle" : "pick");
          }}
          onDoubleClick={() => selectLayer(store, layer.id, "single")}>{trackContent(layer.id, layer.name)}</div>)}
      </div>
    </div>
  </section>;
}

function formatSeconds(value: number): string {
  return (value / 1_000).toFixed(1).replace(".", ",");
}

function readoutText(milliseconds: number, visibleMs: number): string {
  return `${(milliseconds / 1_000).toFixed(2).replace(".", ",")} s · sichtbar ${formatSeconds(visibleMs)} s`;
}

function spanStyle(span: AxisSpan): { left: string; width: string } {
  return { left: `${String(span.left)}%`, width: `${String(span.width)}%` };
}
