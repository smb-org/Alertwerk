import { useEffect } from "react";
import type { ResolvedScene } from "../../shared/types";
import type { PreviewSpeech } from "./preview";
import type { EditorStore } from "./store";
import { previewStartWaitMs } from "./video-clip";

/** Starting and running the clock of a preview. `playback.ts` follows it with sound, voice and videos. */

/** Whether a round begins with the start phase, in which the clock holds. */
export function waitsAtStart(scene: ResolvedScene | null, speech: PreviewSpeech | null, sound: boolean): boolean {
  // Fehlt noch eine Stimme, geht jeder Durchlauf über die Startphase (`preview-voice.ts`).
  const voiceOpen = sound && speech !== null && (speech.rejected || speech.parts.some((part) => !part.audio));
  return scene !== null && (previewStartWaitMs(scene) !== null || voiceOpen);
}

/** Call it within the click: only then the browser lets sound and voice through. */
export function startPreview(store: EditorStore, scene: ResolvedScene | null, speech: PreviewSpeech | null): void {
  const { sound } = store.getSnapshot().preview;
  if (store.getTimeSnapshot() >= (scene?.visible_ms ?? 0)) store.actions.setPreviewTime(0);
  // Auch eine schon geholte Stimme muss erst spielbar sein.
  store.actions.setPreview({ playing: true, waiting: waitsAtStart(scene, speech, sound) || (sound && Boolean(speech?.parts.length)) });
}

export function usePreviewClock(store: EditorStore, { playing, waiting, loop, visibleMs, waitsForStart }: {
  playing: boolean; waiting: boolean; loop: boolean; visibleMs: number;
  /** `waitsAtStart` of the scene. */
  waitsForStart: boolean;
}): void {
  useEffect(() => {
    // While the preview waits for the videos at its start, the clock holds (see `playback.ts`).
    if (!playing || waiting || !visibleMs) return;
    let frame = 0;
    let started: number | null = null;
    if (store.getTimeSnapshot() >= visibleMs) {
      // A shorter scene ends before the playhead: it starts again at 0 through the start phase, which also moves
      // the videos to the new playhead (see `playback.ts`).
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
        // A repetition that waits for the start again is restarted by `playback.ts`; until then the clock holds at the end.
        if (loop && waitsForStart) next = visibleMs;
        else if (loop) next %= visibleMs;
        else { next = visibleMs; store.actions.setPreview({ playing: false }); }
      }
      last = next;
      store.actions.setPreviewTime(next);
      if (store.getSnapshot().preview.playing) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [loop, playing, store, visibleMs, waiting, waitsForStart]);
}
