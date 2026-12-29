import { useLayoutEffect, useMemo, useRef, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { concreteSubType } from "../../shared/subscription";
import type { AlertDocument, EventType, ResolvedScene, RuleConditions, RuleEventType } from "../../shared/types";
import { overlayPlacement, renderStaticScenePreview } from "../../stage";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { neutralPreview } from "../rules/rule-preview";
import type { TestSample } from "../rules/rule-test-values";
import { sceneRatioStyle, useSceneSizeState } from "../data/scene-size";
import { resolveEditorScene, type EditorMedia } from "../editor/preview";
import { EMPTY_CLIP_HINT, useEmptyClip } from "../editor/video-clip";

/**
 * Ein Alert an seiner Stelle in der Szene, mit Beispielwerten des Ereignisses. Aus einer Medienliste
 * steht hier immer ihr Standardeintrag, wie im Editor. `textOverride` ist der eigene Text der Regel,
 * `variant` nennt die gezeigte Variante, `caption` ersetzt die Bildunterschrift. `forRule` markiert die
 * Vorschau einer Regel: Verlangen ihre Bedingungen gesperrt oder anonym, steht die neutrale Szene da, und
 * bei einem Alert mit KI ist unter dem Bild Platz für den Hinweis zum eigenen Text. `sample` sind die Testwerte der Regel.
 */
export function AlertPreview({ channelId, alert, eventType, conditions, textOverride, variant, caption, forRule = false, sample }: {
  channelId: string; alert: { name: string; doc: AlertDocument }; eventType: RuleEventType; conditions: RuleConditions;
  textOverride: string | null; variant?: string | null; caption?: string | null; forRule?: boolean;
  sample?: TestSample | undefined;
}) {
  const mediaQuery = useQuery<{ media: EditorMedia[] }>({
    queryKey: keys.media(channelId),
    queryFn: ({ signal }) => request(`/api/c/${encodeURIComponent(channelId)}/media`, { signal })
  });
  const { size, loading: sizeLoading } = useSceneSizeState(channelId);
  const media = mediaQuery.data?.media;
  const loading = sizeLoading || mediaQuery.isPending;
  const type: EventType = sample?.type ?? (eventType === "alertwerk.sub" ? concreteSubType({ conditions }) : eventType);
  const { doc } = alert;
  // Über den Text verglichen: Beim Tippen wird nur neu gezeichnet, wenn sich die Szene wirklich ändert.
  const state = forRule && neutralPreview(eventType, conditions) ? "neutral" : "normal";
  const sceneText = useMemo(() => media && size
    ? JSON.stringify(resolveEditorScene(doc, media, size, type, state, undefined, undefined, textOverride, forRule, 0, false,
      forRule ? sample?.conditions ?? conditions : undefined, sample?.values)) : null,
  [doc, media, size, type, state, textOverride, forRule, conditions, sample]);
  const scene = useMemo(() => sceneText === null ? null : JSON.parse(sceneText) as ResolvedScene, [sceneText]);
  const ttsActive = doc.tts.enabled;
  const canvasRef = useStaticScene(scene, ttsActive);
  const emptyClip = useEmptyClip(canvasRef);

  return <>
    <div className="aside-preview scene-ratio-preview" data-sidebar-preview style={sceneRatioStyle(size)}
      {...(scene ? { role: "img", "aria-label": "Alert-Vorschau" } : {})}>
      <div className="aside-preview-canvas" data-sidebar-preview-canvas ref={canvasRef} style={{ overflow: "hidden" }} />
      {!scene && <p>{loading ? "Vorschau wird geladen …" : "Die Vorschau ist nicht verfügbar."}</p>}
    </div>
    <PreviewText variant={variant} caption={caption ?? (scene ? `${alert.name} · Vorschau mit Beispielwerten` : null)}
      clipNote={Boolean(scene) && emptyClip}
      {...(forRule && doc.ai.enabled && scene ? { aiNote: Boolean(textOverride?.trim()) && state === "normal" } : {})} />
  </>;
}

/** Zeichnet die Szene stumm und stehend in das Element und passt sie in dessen Elternelement ein. */
export function useStaticScene(scene: ResolvedScene | null, ttsActive: boolean): RefObject<HTMLDivElement | null> {
  const hasScene = scene !== null;
  const canvasRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    const preview = canvas?.parentElement;
    if (!canvas || !preview || !scene) return;
    let rendered: ReturnType<typeof renderStaticScenePreview> | null = null;
    let drawnSize = "";
    const dispose = (): void => {
      rendered?.disposeEffects();
      rendered = null;
    };
    const draw = (): void => {
      const width = preview.clientWidth;
      const height = preview.clientHeight;
      // Der Beobachter meldet sich auch gleich nach dem Anmelden. Ohne neue Größe bleibt das Bild stehen.
      if (!width || !height || drawnSize === `${String(width)}x${String(height)}`) return;
      drawnSize = `${String(width)}x${String(height)}`;
      const placement = overlayPlacement({ width, height }, scene.canvas, scene.place);
      Object.assign(canvas.style, { width: `${String(scene.canvas.w)}px`, height: `${String(scene.canvas.h)}px`,
        left: `${String(placement.left)}px`, top: `${String(placement.top)}px`, transform: `scale(${String(placement.scale)})` });
      dispose();
      rendered = renderStaticScenePreview(canvas, scene, { canvasHeight: scene.canvas.h, muted: true,
        autoplay: false, videoPreload: "metadata", ttsActive });
    };
    draw();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(draw);
    observer?.observe(preview);
    // Die Kinder bleiben stehen: `renderScene` übernimmt vorhandene Videos, statt sie neu zu laden.
    return () => { observer?.disconnect(); dispose(); };
  }, [scene, ttsActive]);
  // Ohne Szene (andere Regel, Laden, Fehler) soll nichts vom letzten Bild übrig bleiben.
  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!hasScene) canvas?.replaceChildren();
    return () => { canvas?.replaceChildren(); };
  }, [hasScene]);
  return canvasRef;
}

/**
 * Die Zeilen unter der Vorschau. Die Bildunterschrift behält ihren Platz auch ohne Text. `aiNote` gibt es
 * nur bei einem Alert mit KI: Die Zeile ist dann immer da, aber unsichtbar, solange es nichts zu sagen gibt.
 * `clipNote` nennt einen Ausschnitt, der hinter dem Ende seines Videos liegt.
 */
export function PreviewText({ variant, caption, aiNote, clipNote = false }: {
  variant?: string | null; caption: string | null; aiNote?: boolean; clipNote?: boolean;
}) {
  return <div className="aside-preview-text">
    {variant && <p className="aside-caption" data-rule-preview-variant>{variant}</p>}
    <p className="aside-caption" data-sidebar-caption>{caption}</p>
    {clipNote && <p className="aside-caption aside-caption-note" data-sidebar-clip-hint role="status">{EMPTY_CLIP_HINT}</p>}
    {aiNote !== undefined && <p className="aside-caption aside-caption-note" data-rule-preview-ai-note
      {...(aiNote ? {} : { "aria-hidden": true })}>
      Dieser Alert zeigt KI-Text. Der eigene Text erscheint nur, wenn die KI ausfällt.</p>}
  </div>;
}
