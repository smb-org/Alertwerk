import { useCallback, useEffect, useRef } from "react";
import type { CSSProperties } from "react";
import { fitCanvasPreview } from "../../composition-editor-utils";
import { renderStaticScenePreview } from "../../stage";
import type { CanvasSize, ResolvedScene } from "../../shared/types";

export interface ScenePreviewProps {
  scene: ResolvedScene;
  canvasSize: CanvasSize;
  className?: string;
  canvasClassName?: string;
  ariaLabel?: string;
  muted?: boolean;
  ttsActive?: boolean;
  active?: boolean;
  autoplay?: boolean;
  videoPreload?: "none" | "metadata" | "auto";
  style?: CSSProperties;
}

export function ScenePreview({ scene, canvasSize, className = "alert-preview", canvasClassName = "alert-preview-canvas",
  ariaLabel, muted = true, ttsActive = Boolean(scene.tts), active = true, autoplay = false, videoPreload = "metadata", style }: ScenePreviewProps) {
  const previewRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const renderedRef = useRef<ReturnType<typeof renderStaticScenePreview> | null>(null);
  const deferredRef = useRef(false);

  const draw = useCallback(() => {
    const preview = previewRef.current;
    const canvas = canvasRef.current;
    if (!preview || !canvas) return;
    const width = preview.clientWidth;
    const height = preview.clientHeight;
    if (width <= 0 || height <= 0) return;
    const fit = fitCanvasPreview(canvasSize.w, canvasSize.h, width, height);
    Object.assign(canvas.style, { width: `${String(canvasSize.w)}px`, height: `${String(canvasSize.h)}px`,
      left: `${String(fit.left)}px`, top: `${String(fit.top)}px`, transform: `scale(${String(fit.scale)})` });
    renderedRef.current?.disposeEffects();
    renderedRef.current = renderStaticScenePreview(canvas, scene,
      { canvasHeight: canvasSize.h, muted, autoplay, videoPreload, ttsActive });
    for (const video of canvas.querySelectorAll<HTMLVideoElement>("video")) {
      if (video.dataset.previewFrameRequested === "true") continue;
      video.dataset.previewFrameRequested = "true";
      const seek = (): void => {
        if (!Number.isFinite(video.duration) || video.duration <= 0) return;
        try { video.currentTime = Math.min(0.05, video.duration / 2); } catch { /* Preview seeking is optional. */ }
      };
      if (video.readyState >= video.HAVE_METADATA) seek();
      else video.addEventListener("loadedmetadata", seek, { once: true });
    }
    delete preview.dataset.previewDeferred;
  }, [autoplay, canvasSize.h, canvasSize.w, muted, scene, ttsActive, videoPreload]);

  useEffect(() => {
    const preview = previewRef.current;
    if (!preview) return;
    const bounds = preview.getBoundingClientRect();
    const viewportHeight = preview.ownerDocument.defaultView?.innerHeight ?? preview.ownerDocument.documentElement.clientHeight;
    const viewportWidth = preview.ownerDocument.defaultView?.innerWidth ?? preview.ownerDocument.documentElement.clientWidth;
    const offscreen = bounds.width === 0 || bounds.height === 0 || bounds.bottom <= 0 || bounds.right <= 0 ||
      bounds.top >= viewportHeight || bounds.left >= viewportWidth;
    if (offscreen) preview.dataset.previewDeferred = "true";
    else delete preview.dataset.previewDeferred;
    deferredRef.current = preview.dataset.previewDeferred === "true";
    if (deferredRef.current) {
      renderedRef.current?.disposeEffects();
      renderedRef.current = null;
      canvasRef.current?.replaceChildren();
      for (const property of ["width", "height", "left", "top", "transform"]) canvasRef.current?.style.removeProperty(property);
    } else draw();

    let intersection: IntersectionObserver | undefined;
    if (typeof IntersectionObserver !== "undefined") {
      intersection = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          deferredRef.current = false;
          draw();
          intersection?.unobserve(preview);
        }
      });
      intersection.observe(preview);
      if (preview.getBoundingClientRect().width <= 0 || preview.getBoundingClientRect().height <= 0) {
        preview.dataset.previewDeferred = "true";
        deferredRef.current = true;
        canvasRef.current?.replaceChildren();
      }
    }
    const resize = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => {
      if (!deferredRef.current) draw();
    });
    resize?.observe(preview);
    return () => {
      intersection?.disconnect();
      resize?.disconnect();
      renderedRef.current?.disposeEffects();
      renderedRef.current = null;
    };
  }, [active, draw]);

  return <div className={className} ref={previewRef} aria-label={ariaLabel} style={style}>
    <div className={canvasClassName} ref={canvasRef} />
  </div>;
}
