import { useEffect, useMemo, useRef, type RefObject } from "react";
import type { CanvasSize } from "../../shared/types";
import { sceneVoiceTimes, sceneWindows } from "../../shared/voice-parts-plan";
import { overlayTiming } from "../../stage";
import { useEditor } from "./hooks";
import { createPreviewPlayback, type PlaybackInput, type PreviewPlayback } from "./playback";
import { previewSpeech, resolveTimedScene, type EditorMedia } from "./preview";
import { loadPreviewVoice, type PreviewIssue } from "./preview-voice";
import type { EditorStore } from "./store";

/** What the preview of the document in the store plays. */
export function usePreviewInput(store: EditorStore, media: readonly EditorMedia[], sceneSize: CanvasSize): PlaybackInput | null {
  const doc = useEditor(store, (snapshot) => snapshot.doc);
  const { type, state, media: previewMedia, extreme, testValues } = useEditor(store, (snapshot) => snapshot.preview);
  const blockTerms = useEditor(store, (snapshot) => snapshot.blockTerms);
  const audios = useEditor(store, (snapshot) => snapshot.voiceAudios);
  return useMemo(() => {
    if (!doc) return null;
    const scene = resolveTimedScene(doc, media, sceneSize, { type, state, media: previewMedia, extreme, testValues }, blockTerms, audios);
    const speech = previewSpeech(scene, doc, { type, state, extreme, testValues, blockTerms, audios });
    return { scene, speech, windows: sceneWindows(scene, overlayTiming), clips: sceneVoiceTimes(scene)?.clips, media };
  }, [audios, blockTerms, doc, extreme, media, previewMedia, sceneSize, state, testValues, type]);
}

/** Sound, voice and videos for the `[data-canvas]` below `rootRef`. `onIssue` must be stable; a new one ends the playback. */
export function usePreviewPlayback(store: EditorStore, rootRef: RefObject<HTMLElement | null>, input: PlaybackInput | null,
  { channelId, onIssue }: {
    /** Without it the voice stays silent. */
    channelId?: string;
    onIssue: PreviewIssue;
  }): void {
  const preview = useEditor(store, (snapshot) => snapshot.preview);
  const playbackRef = useRef<PreviewPlayback | null>(null);

  useEffect(() => {
    const canvas = rootRef.current?.querySelector<HTMLElement>("[data-canvas]");
    if (!canvas) return;
    const playback = createPreviewPlayback(store, canvas, onIssue,
      channelId === undefined ? undefined : (text, voice) => loadPreviewVoice(channelId, text, voice));
    playbackRef.current = playback;
    return () => { playback.dispose(); playbackRef.current = null; };
  }, [channelId, onIssue, rootRef, store]);

  useEffect(() => {
    // The clock may just have asked to wait (a shorter scene): the render that knows it follows at once.
    if (store.getSnapshot().preview.waiting === preview.waiting) playbackRef.current?.update(input);
  }, [input, preview.loop, preview.playing, preview.sound, preview.waiting, store]);
}
