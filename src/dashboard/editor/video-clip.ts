import { useEffect, useState, type RefObject } from "react";
import { clipTimeSeconds, fileLength } from "../../shared/media-trim";
import type { ResolvedScene } from "../../shared/types";
import type { LayerWindow } from "../../shared/voice-order";
import type { VoiceClipEnd } from "../../shared/voice-parts-plan";
import { readVideoTrim, videoStartReady } from "../../stage";
import type { EditorMedia } from "./preview";

/**
 * Previews follow the overlay for trimmed videos: scrubbing, still frame, start readiness and the hint for an empty
 * clip. Free functions on the `<video>` elements that `renderScene` marked. Times are local: they count from the start
 * of the layer, not of the scene.
 */

/** The same events the overlay checks readiness on. */
export const VIDEO_READY_EVENTS = ["canplay", "error", "seeked", "loadedmetadata", "durationchange"] as const;

/** Window of the layer a video belongs to; `null` for a layer that never plays. */
export function layerWindowOf(video: HTMLVideoElement, windows: ReadonlyMap<string, LayerWindow | null>): LayerWindow | null {
  return windows.get(video.parentElement?.dataset.layerId ?? "") ?? null;
}

/** Wann der Ablauf ein Video anhält und stumm schaltet; `null` für jedes Video ohne einen Ablauf nach `tts.order`. */
export function clipEndOf(video: HTMLVideoElement, clips: ReadonlyMap<string, VoiceClipEnd> | undefined): VoiceClipEnd | null {
  return clips?.get(video.parentElement?.dataset.layerId ?? "") ?? null;
}

/**
 * Time since the start of a layer, negative before it; a layer that never plays stays at its start. A video held by the
 * order (`end`) stays at the place where it stopped.
 */
export function layerLocalMs(window: LayerWindow | null, sceneMs: number, end: VoiceClipEnd | null = null): number {
  return window ? Math.min(sceneMs, end?.holdMs ?? Infinity) - window.startMs : 0;
}

/** Whether a layer that leaves before the end of the scene is gone; the end of the scene itself still shows its layers. */
export function layerEnded(window: LayerWindow | null, visibleMs: number, sceneMs: number): boolean {
  const endMs = window?.endMs ?? null;
  return endMs !== null && endMs < visibleMs && sceneMs >= endMs;
}

/**
 * Real end of the file in ms: the video metadata, else the known stored length of the shown medium, else `null`.
 * A recorded WebM reports `Infinity` until its end was reached once.
 */
export function videoFileEndMs(video: HTMLVideoElement, media: readonly EditorMedia[]): number | null {
  if (Number.isFinite(video.duration) && video.duration > 0) return video.duration * 1_000;
  const src = video.getAttribute("src");
  const item = src === null ? undefined : media.find((entry) => entry.url === src);
  const length = item ? fileLength(item) : null;
  return length?.state === "known" ? length.ms : null;
}

/** Video time in seconds for a local time, inside the clip; before the start it is the start of the clip. */
export function previewVideoSeconds(video: HTMLVideoElement, localMs: number, media: readonly EditorMedia[]): number {
  const trim = readVideoTrim(video);
  return clipTimeSeconds(trim, localMs, clipRepeats(video), videoFileEndMs(video, media));
}

/**
 * Whether a video without repetition has played its whole clip at the local time. It then holds its last frame:
 * `play()` would start an ended video again at 0.
 */
export function previewClipOver(video: HTMLVideoElement, localMs: number, media: readonly EditorMedia[]): boolean {
  const trim = readVideoTrim(video);
  if (clipRepeats(video)) return false;
  const ends = [trim?.end_ms ?? null, videoFileEndMs(video, media)].filter((end): end is number => end !== null);
  if (ends.length === 0) return video.ended;
  return (trim?.start_ms ?? 0) + Math.max(0, localMs) >= Math.min(...ends);
}

/**
 * Time of the still frame, shortly behind the start of the clip; `null` while it cannot be set yet (no metadata)
 * or for an empty clip.
 */
export function previewFrameSeconds(video: HTMLVideoElement, media: readonly EditorMedia[]): number | null {
  if (video.getAttribute("data-trim-error") === "empty") return null;
  if (!readVideoTrim(video)) return Number.isFinite(video.duration) && video.duration > 0 ? Math.min(0.05, video.duration / 2) : null;
  return previewVideoSeconds(video, 50, media);
}

/** Trim and repetition of a video as one value: when it changes, the video belongs at another place. */
export function clipMark(video: HTMLVideoElement): string {
  const trim = readVideoTrim(video);
  return trim ? `${String(trim.start_ms)}:${String(trim.end_ms)}:${String(trim.loop)}` : `untrimmed:${String(video.loop)}`;
}

/** Whether the video repeats; a trimmed one repeats its clip without the native `loop`. */
export function clipRepeats(video: HTMLVideoElement): boolean {
  return readVideoTrim(video)?.loop ?? video.loop;
}

/**
 * Keeps a reused video on the playhead when its trim or its repetition changed: paused at 0
 * it shows the still frame like a fresh preview (once the metadata are there), otherwise the position of the
 * playhead in the clip. The state last seen is kept at the element; a new element and an unchanged state are left
 * alone. `elapsedMs` is local. Static previews pass 0 and `playing: false`.
 */
export function syncTrimChange(video: HTMLVideoElement, elapsedMs: number, playing: boolean,
  media: readonly EditorMedia[]): void {
  const mark = clipMark(video);
  const previous = video.dataset.previewTrim;
  video.dataset.previewTrim = mark;
  if (previous === undefined || previous === mark || video.getAttribute("data-trim-error") === "empty") return;
  if (elapsedMs <= 0 && !playing) {
    // Without metadata the still frame follows once they are there.
    const frame = previewFrameSeconds(video, media);
    if (frame === null) requestPreviewFrame(video, media);
    else try { video.currentTime = frame; } catch { /* Preview seeking is optional. */ }
    return;
  }
  try { video.currentTime = previewVideoSeconds(video, elapsedMs, media); } catch { /* Metadata may not be ready. */ }
}

/**
 * Sets the still frame once the metadata are there. `position` gives another place when the preview no longer rests at
 * its beginning by then; `null` keeps the still frame.
 */
export function requestPreviewFrame(video: HTMLVideoElement, media: readonly EditorMedia[],
  position?: () => number | null): void {
  const seek = (): void => {
    const seconds = position?.() ?? previewFrameSeconds(video, media);
    if (seconds === null) return;
    try { video.currentTime = seconds; } catch { /* Preview seeking is optional. */ }
  };
  if (video.readyState >= video.HAVE_METADATA) seek();
  else video.addEventListener("loadedmetadata", seek, { once: true });
}

/**
 * Longest wait before a preview starts its clock, or `null` when it starts at once. Like the overlay the preview
 * waits only for scenes with a start reserve and only for videos that start with the scene. Without parts of speech
 * (`voice_order`) it starts at once unless one of them is trimmed; with them a video is held at its planned end, so a
 * late start would cost its last seconds.
 */
export function previewStartWaitMs(scene: Pick<ResolvedScene, "start_wait_ms" | "layers" | "voice_order">): number | null {
  if (!Number.isFinite(scene.start_wait_ms)) return null;
  if (!scene.layers.some((layer) => layer.type === "video" && layer.start === undefined &&
    (scene.voice_order || layer.media?.trim))) return null;
  return Math.max(0, Math.min(2_000, scene.start_wait_ms!));
}

/**
 * Calls `onStart` once, when every video stands at the start of its clip (`videoStartReady`, the overlay's rule) or
 * after `waitMs` at the latest. Returns a function that cancels the wait.
 */
export function waitForVideoStart(videos: readonly HTMLVideoElement[], waitMs: number, onStart: () => void,
  timers: Pick<Window, "setTimeout" | "clearTimeout"> = window): () => void {
  let done = false;
  const stop = (): void => {
    done = true;
    timers.clearTimeout(timer);
    for (const video of videos) for (const type of VIDEO_READY_EVENTS) video.removeEventListener(type, check);
  };
  const start = (): void => { if (done) return; stop(); onStart(); };
  const check = (): void => { if (videos.every((video) => videoStartReady(video))) start(); };
  const timer = timers.setTimeout(start, waitMs);
  for (const video of videos) for (const type of VIDEO_READY_EVENTS) video.addEventListener(type, check);
  check();
  return stop;
}

/** Whether a video below `ref` carries an empty clip (`data-trim-error="empty"`); follows the renderer's marks. */
export function useEmptyClip(ref: RefObject<HTMLElement | null>, within = ""): boolean {
  const [empty, setEmpty] = useState(false);
  useEffect(() => {
    const root = ref.current;
    if (!root || typeof MutationObserver === "undefined") return;
    const update = (): void => setEmpty(root.querySelector(`${within} video[data-trim-error="empty"]`.trim()) !== null);
    const observer = new MutationObserver(update);
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["data-trim-error"] });
    update();
    return () => observer.disconnect();
  }, [ref, within]);
  return empty;
}

export const EMPTY_CLIP_HINT = "Der Ausschnitt liegt hinter dem Ende des Videos.";
