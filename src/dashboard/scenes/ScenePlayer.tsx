/** Ein Alert, der im Szenenbild spielt: an seinem Platz, einmal, mit Ton und Stimme. */
import { useEffect, useLayoutEffect, useRef } from "react";
import { fitCanvasPreview } from "../../composition-editor-utils";
import type { AlertFrame, CanvasSize } from "../../shared/types";
import { renderScene, RENDER_SCENE_EFFECTS } from "../../stage";
import { useEditor } from "../editor/hooks";
import type { EditorMedia } from "../editor/preview";
import type { PreviewIssue } from "../editor/preview-voice";
import { showSceneAt } from "../editor/show-time";
import type { EditorStore } from "../editor/store";
import { startPreview, usePreviewClock, waitsAtStart } from "../editor/use-preview-clock";
import { usePreviewInput, usePreviewPlayback } from "../editor/use-preview-playback";

/** Beginnt mit dem ersten Zeichnen und räumt alles weg, wenn sie verschwindet. Das Dokument steht schon im `store`. */
export function ScenePlayer({ store, media, mainSize, frame, channelId, name, onIssue, onEnd }: {
  store: EditorStore;
  media: readonly EditorMedia[];
  /** Leinwand eines Alerts ohne eigenen Rahmen. */
  mainSize: CanvasSize;
  frame: AlertFrame;
  channelId: string;
  name: string;
  onIssue: PreviewIssue;
  onEnd: () => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const input = usePreviewInput(store, media, mainSize);
  const { playing, waiting, sound } = useEditor(store, (snapshot) => snapshot.preview);
  const scene = input?.scene ?? null;
  const speech = input?.speech ?? null;

  useLayoutEffect(() => {
    const [root, canvas] = [rootRef.current, canvasRef.current];
    if (!root || !canvas || !scene) return;
    const { w, h } = scene.canvas;
    const fit = (): void => {
      const { scale, left, top } = fitCanvasPreview(w, h, root.clientWidth, root.clientHeight);
      Object.assign(canvas.style, { width: `${String(w)}px`, height: `${String(h)}px`, left: `${String(left)}px`, top: `${String(top)}px`,
        transform: `scale(${String(scale)})` });
    };
    fit();
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(fit);
    resize?.observe(root);
    return () => resize?.disconnect();
  }, [scene]);

  // Zuerst zeichnen: Was danach abspielt, sucht die Videos in der Leinwand.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !input) return;
    const drawn = renderScene(canvas, input.scene, { canvasHeight: input.scene.canvas.h, muted: !sound, ttsActive: true, autoplay: false,
      holdLate: true }, RENDER_SCENE_EFFECTS);
    const show = (): void => showSceneAt(drawn, input, store.getTimeSnapshot(), sound);
    show();
    const unsubscribe = store.subscribeTime(show);
    return () => { unsubscribe(); drawn.disposeEffects(); };
  }, [input, sound, store]);

  usePreviewPlayback(store, rootRef, input, { channelId, onIssue });
  usePreviewClock(store, { playing, waiting, loop: false, visibleMs: scene?.visible_ms ?? 0, waitsForStart: waitsAtStart(scene, speech, sound) });

  const ended = useRef(onEnd);
  useLayoutEffect(() => { ended.current = onEnd; });
  const first = useRef({ scene, speech });
  useEffect(() => {
    const unsubscribe = store.subscribe(() => { if (!store.getSnapshot().preview.playing) ended.current(); });
    startPreview(store, first.current.scene, first.current.speech);
    // Ohne sichtbare Zeit liefe die Uhr nie los.
    if (!first.current.scene?.visible_ms) store.actions.setPreview({ playing: false });
    return () => { unsubscribe(); store.actions.setPreview({ playing: false }); };
  }, [store]);

  return <div ref={rootRef} className="scene-player" data-scene-player role="img" aria-label={`${name} spielt`}
    style={{ left: `${String(frame.x)}%`, top: `${String(frame.y)}%`, width: `${String(frame.sw)}%`,
      aspectRatio: `${String(frame.w)} / ${String(frame.h)}` }}>
    <div ref={canvasRef} className="alert-preview-canvas" data-canvas />
  </div>;
}
