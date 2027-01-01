import { fileLength } from "../../shared/media-trim";
import type { ResolvedScene } from "../../shared/types";
import type { LayerWindow } from "../../shared/voice-order";
import type { VoiceClipEnd } from "../../shared/voice-parts-plan";
import type { EditorMedia, PreviewSpeech } from "./preview";
import { createPreviewVoice, type PreviewIssue, type PreviewVoiceService } from "./preview-voice";
import type { EditorStore } from "./store";
import { clipEndOf, clipMark, clipRepeats, layerEnded, layerLocalMs, layerWindowOf, previewClipOver, previewStartWaitMs, previewVideoSeconds, waitForVideoStart } from "./video-clip";

/**
 * Sound, voice and videos of the playing preview. The timeline drives the clock; this follows it: videos start with their
 * layer, the sound with the round, the voice where the scene speaks, and a change of the document moves only what it concerns.
 */

export interface PlaybackInput {
  scene: ResolvedScene;
  /** `sceneWindows` of the scene. */
  windows: ReadonlyMap<string, LayerWindow | null>;
  /** `clips` aus `sceneVoiceTimes`, wenn die Szene Sprachteile hat. */
  clips?: ReadonlyMap<string, VoiceClipEnd>;
  media: readonly EditorMedia[];
  speech: PreviewSpeech;
}

export interface PreviewPlayback {
  /** Call after every change of the scene, the media or the preview switches. */
  update: (input: PlaybackInput | null) => void;
  dispose: () => void;
}

/** A sound starting closer than this to its beginning starts at 0; a seek would only delay it. */
const SOUND_SEEK_MIN_MS = 50;

const BLOCKED = "Der Browser hat den Ton blockiert. Klick noch einmal auf „Abspielen“.";

/** `onIssue` hears why something stays silent, a refusal by the browser once per playback. Without `loadVoice` the voice stays silent. */
export function createPreviewPlayback(store: EditorStore, canvas: HTMLElement, onIssue: PreviewIssue,
  loadVoice?: PreviewVoiceService["load"]): PreviewPlayback {
  const view = canvas.ownerDocument.defaultView ?? window;
  let input: PlaybackInput | null = null;
  /** The clock runs; `false` while stopped and while waiting for the start. */
  let running = false;
  /** Playing, also while it waits for the start. */
  let active = false;
  let lastMs = 0;
  let sound: { element: HTMLAudioElement; url: string } | null = null;
  let soundTimer: number | undefined;
  let repeatTimer: number | undefined;
  let cancelWait: (() => void) | undefined;
  /** The browser refused something since the last click on play, and it is told. */
  let toldBlocked = false;
  const report: PreviewIssue = (text, isBlocked) => {
    if (isBlocked && toldBlocked) return;
    toldBlocked ||= isBlocked;
    onIssue(text, isBlocked);
  };
  const voice = loadVoice && createPreviewVoice(store, { load: loadVoice, onIssue: report }, canvas.ownerDocument, () => {
    if (input && store.getSnapshot().preview.waiting) hold(input);
  });
  /** Start, clip and state of each video as last seen; a missing entry is a new element. */
  let placed = new Map<HTMLVideoElement, { startMs: number | null; holdMs: number | null; clip: string; started: boolean; ended: boolean }>();

  const videos = (): HTMLVideoElement[] => [...canvas.querySelectorAll<HTMLVideoElement>("video")];
  // An empty clip stays hidden and still, like on the overlay.
  const playable = (video: HTMLVideoElement): boolean => video.getAttribute("data-trim-error") !== "empty";

  /** A start broken off by the own `pause()` is no issue. */
  function play(element: HTMLMediaElement): void {
    void element.play().catch((error: unknown) => {
      if (active && error instanceof Error && error.name === "NotAllowedError") report(BLOCKED, true);
    });
  }

  function place(video: HTMLVideoElement, localMs: number, media: readonly EditorMedia[]): void {
    const target = previewVideoSeconds(video, localMs, media);
    if (Math.abs(video.currentTime - target) <= 0.001) return;
    try { video.currentTime = target; } catch { /* Metadata may not be ready. */ }
  }

  /** `round`: every video goes to its place. Otherwise only new ones, moved ones and those that start or end now. */
  function syncVideos(current: PlaybackInput, round: boolean, changed: boolean): void {
    const now = store.getTimeSnapshot();
    const next: typeof placed = new Map();
    for (const video of videos()) {
      const window = layerWindowOf(video, current.windows);
      const startMs = window?.startMs ?? null;
      const started = startMs !== null && now >= startMs;
      const end = clipEndOf(video, current.clips);
      const holdMs = end?.holdMs ?? null;
      const held = holdMs !== null && now >= holdMs;
      const ended = held || layerEnded(window, current.scene.visible_ms, now);
      const known = placed.get(video);
      const clip = clipMark(video);
      next.set(video, { startMs, holdMs, clip, started, ended });
      if (!playable(video)) continue;
      // Back in its window a video stood still since its layer ended, so it counts as moved.
      const moved = round || !known || known.startMs !== startMs || known.clip !== clip || (known.ended && !ended) ||
        // Bild am Ende des Ablaufs: dieselbe Stelle wie beim Vorspulen, auch wenn sich dieses Ende verschiebt.
        (held && (!known.ended || known.holdMs !== holdMs));
      const localMs = layerLocalMs(window, now, end);
      if (moved) place(video, localMs, current.media);
      if (!started || ended) { if (!video.paused) video.pause(); }
      // A clip that is already over at the playhead holds its last frame.
      else if (previewClipOver(video, localMs, current.media)) { if (moved && !video.paused) video.pause(); }
      // The file may end before its known length: `play()` would start it again at 0. After a move `ended` can be stale.
      else if (!moved && known.started && video.ended && !clipRepeats(video)) continue;
      else if ((moved || changed || !known.started) && video.paused) play(video);
    }
    placed = next;
  }

  function dropSound(): void {
    view.clearTimeout(soundTimer);
    sound?.element.pause();
    sound = null;
  }

  function syncSound(current: PlaybackInput, round: boolean): void {
    const wanted = store.getSnapshot().preview.sound ? current.scene.sound : null;
    const now = store.getTimeSnapshot();
    if (round || sound?.url !== wanted?.url) dropSound();
    if (!wanted) return;
    if (!sound) {
      const item = current.media.find((entry) => entry.kind === "audio" && entry.url === wanted.url);
      const length = item ? fileLength(item) : null;
      if (length?.state === "known" && now >= length.ms) return;
      const element = canvas.ownerDocument.createElement("audio");
      element.src = wanted.url;
      if (now >= SOUND_SEEK_MIN_MS) element.currentTime = now / 1_000;
      sound = { element, url: wanted.url };
      element.volume = current.scene.volume;
      play(element);
    }
    const { element } = sound;
    element.volume = current.scene.volume;
    // With `exact` the fixed sound ends with the visible end, like on the overlay.
    view.clearTimeout(soundTimer);
    if (wanted.ms !== undefined) soundTimer = view.setTimeout(() => element.pause(), Math.max(1, wanted.ms - now));
  }

  function scheduleRepeat(current: PlaybackInput): void {
    view.clearTimeout(repeatTimer);
    const { visible_ms: visibleMs } = current.scene;
    if (!store.getSnapshot().preview.loop || visibleMs <= 0) return;
    repeatTimer = view.setTimeout(() => {
      if (previewStartWaitMs(current.scene) !== null || voice?.needsPrepare(current.speech)) {
        dropSound();
        voice?.silence();
        store.actions.setPreview({ waiting: true });
        store.actions.setPreviewTime(0);
        return;
      }
      // The time below is not followed on its own: `startRound` starts everything exactly once.
      running = false;
      store.actions.setPreviewTime(0);
      running = true;
      startRound(current);
    }, Math.max(1, visibleMs - store.getTimeSnapshot()));
  }

  function startRound(current: PlaybackInput): void {
    lastMs = store.getTimeSnapshot();
    syncVideos(current, true, false);
    syncSound(current, true);
    voice?.sync(current.speech, current.scene.volume, true);
    scheduleRepeat(current);
  }

  /**
   * Clock and sound start when the voice is there or fails to come and then every immediate video stands at its place,
   * at the latest after the start reserve. With the voice at hand the scene has its real lengths before it starts.
   */
  function hold(current: PlaybackInput): void {
    halt();
    if (store.getTimeSnapshot() >= current.scene.visible_ms) store.actions.setPreviewTime(0);
    const now = store.getTimeSnapshot();
    const all = videos();
    for (const video of all) {
      video.pause();
      if (playable(video)) place(video, layerLocalMs(layerWindowOf(video, current.windows), now, clipEndOf(video, current.clips)), current.media);
    }
    // Die geholte Stimme ergibt eine neue Szene, die über `update` wieder hierher kommt.
    if (voice?.prepare(current.speech)) return;
    // Welche Videos warten, sagt ihr Fenster: Eines hinter einem Teil davor hat in der Szene keinen Anker.
    const waitMs = previewStartWaitMs(current.scene);
    cancelWait = waitForVideoStart(waitMs === null ? [] : all.filter((video) => layerWindowOf(video, current.windows)?.startMs === 0),
      waitMs ?? 0, () => store.actions.setPreview({ waiting: false }), view);
  }

  function halt(): void {
    running = false;
    cancelWait?.();
    cancelWait = undefined;
    view.clearTimeout(repeatTimer);
    dropSound();
    voice?.silence();
    placed = new Map();
  }

  function stop(): void {
    const wasActive = active;
    active = false;
    toldBlocked = false;
    halt();
    if (wasActive) voice?.end();
    if (wasActive) for (const video of videos()) video.pause();
  }

  // Runs within the click on play or on the sound switch, the only time the browser lets a later sound through.
  let wasAudible = false;
  const unsubscribeStore = store.subscribe(() => {
    const { preview } = store.getSnapshot();
    const audible = preview.playing && preview.sound;
    if (audible && !wasAudible && input?.speech.parts.length) voice?.unlock();
    wasAudible = audible;
  });

  const unsubscribe = store.subscribeTime(() => {
    const { preview } = store.getSnapshot();
    if (!running || !input || !preview.playing || preview.waiting) return;
    const now = store.getTimeSnapshot();
    // The clock never runs backwards within a round.
    if (now < lastMs) startRound(input);
    else {
      lastMs = now;
      syncVideos(input, false, false);
      voice?.sync(input.speech, input.scene.volume, false);
    }
  });

  return {
    update(next) {
      input = next;
      const { preview } = store.getSnapshot();
      if (!input || !preview.playing) { stop(); return; }
      active = true;
      voice?.follow(input.speech);
      if (preview.waiting) { hold(input); return; }
      if (!running) {
        halt();
        running = true;
        startRound(input);
        return;
      }
      lastMs = store.getTimeSnapshot();
      syncVideos(input, false, true);
      syncSound(input, false);
      voice?.sync(input.speech, input.scene.volume, false);
      scheduleRepeat(input);
    },
    dispose() {
      unsubscribe();
      unsubscribeStore();
      stop();
      voice?.dispose();
    }
  };
}
