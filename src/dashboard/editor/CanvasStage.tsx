import { useEffect, useRef } from "react";
import { overlayCanvasFit, overlayAnimationStyle, overlayTiming, renderScene, RENDER_SCENE_EFFECTS } from "../../stage";
import type { CanvasSize } from "../../shared/types";
import { resolveEditorScene, type EditorMedia } from "./preview";
import { sceneBackgroundStyle, type SceneBackground } from "./SceneBackground";
import { attachDragResize } from "./drag";
import type { EditorStore } from "./store";
import { previewVideoSeconds, requestPreviewFrame, syncTrimChange } from "./video-clip";

interface CanvasStageProps {
  store: EditorStore;
  media: readonly EditorMedia[];
  savedSceneSize: CanvasSize;
  background?: SceneBackground;
}

export function CanvasStage({ store, media, savedSceneSize, background }: CanvasStageProps) {
  const frameRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const sceneWidth = savedSceneSize.w;
  const sceneHeight = savedSceneSize.h;

  useEffect(() => {
    const frame = frameRef.current;
    const stage = stageRef.current;
    if (!frame || !stage) return;
    const viewport = frame.parentElement;
    const area = frame.closest<HTMLElement>(".canvas-stage-area");
    let rendered: ReturnType<typeof renderScene> | null = null;
    let exitStartMs = 0;

    const draw = (): void => {
      const current = store.getSnapshot();
      if (!current.doc) { rendered?.disposeEffects(); rendered = null; stage.replaceChildren(); return; }
      const renderSceneSize = { w: sceneWidth, h: sceneHeight };
      const canvasSize = current.doc.frame ? { w: current.doc.frame.w, h: current.doc.frame.h } : renderSceneSize;
      const frameBackground = sceneBackgroundStyle(background, media, current.doc.frame, renderSceneSize);
      frame.dataset.bg = frameBackground.dataBg;
      frame.style.backgroundColor = "";
      frame.style.backgroundImage = "";
      frame.style.backgroundSize = "";
      frame.style.backgroundPosition = "";
      frame.style.backgroundRepeat = "";
      Object.assign(frame.style, frameBackground.style);
      if (area && frame && area.clientWidth > 0 && area.clientHeight > 0) {
        const areaStyle = stage.ownerDocument.defaultView?.getComputedStyle(area);
        const available = {
          width: area.clientWidth - Number.parseFloat(areaStyle?.paddingLeft ?? "0") - Number.parseFloat(areaStyle?.paddingRight ?? "0"),
          height: area.clientHeight - Number.parseFloat(areaStyle?.paddingTop ?? "0") - Number.parseFloat(areaStyle?.paddingBottom ?? "0")
        };
        const fitArea = { width: Math.min(1040, available.width), height: available.height };
        const viewportFit = overlayCanvasFit(fitArea, renderSceneSize);
        const sceneViewport = { width: renderSceneSize.w * viewportFit.scale, height: renderSceneSize.h * viewportFit.scale };
        const canvasFit = overlayCanvasFit(sceneViewport, canvasSize);
        const width = canvasSize.w * canvasFit.scale;
        const height = canvasSize.h * canvasFit.scale;
        if (viewport) {
          viewport.style.width = `${String(sceneViewport.width)}px`;
          viewport.style.height = `${String(sceneViewport.height)}px`;
          viewport.style.aspectRatio = `${String(renderSceneSize.w)} / ${String(renderSceneSize.h)}`;
        }
        frame.style.inset = "auto";
        frame.style.left = "50%";
        frame.style.top = "50%";
        frame.style.translate = "-50% -50%";
        frame.style.width = `${String(width)}px`;
        frame.style.height = `${String(height)}px`;
        frame.style.aspectRatio = `${String(canvasSize.w)} / ${String(canvasSize.h)}`;
        stage.style.width = `${String(width)}px`;
        stage.style.height = `${String(height)}px`;
      }
      frame.dataset.zoom = current.zoom;
      stage.style.aspectRatio = `${String(canvasSize.w)} / ${String(canvasSize.h)}`;
      stage.style.setProperty("--canvas-height", String(canvasSize.h));
      const scene = resolveEditorScene(current.doc, media, canvasSize, current.preview.type, current.preview.state,
        new Set(), current.preview.media);
      exitStartMs = overlayTiming(scene.visible_ms, scene.layers.map((layer) => layer.exit)).exitStartMs;
      rendered?.disposeEffects();
      rendered = renderScene(stage, scene, { canvasHeight: frame.offsetHeight || canvasSize.h,
        muted: !current.preview.sound, ttsActive: current.doc.tts.enabled, autoplay: false,
        hiddenLayerIds: current.hiddenLayers }, RENDER_SCENE_EFFECTS);
      for (const result of rendered.layers) {
        const layer = current.doc.layers.find((item) => item.id === result.geometry.id);
        if (!layer) continue;
        result.element.classList.add("editor-layer");
        result.element.classList.toggle("is-selected", current.selectedLayerId === layer.id);
        result.element.classList.toggle("is-locked", current.lockedLayers.has(layer.id));
        result.element.classList.toggle("is-invalid", current.invalidLayerIds.has(layer.id));
        if (current.selectedLayerId === layer.id) {
          for (const handle of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
            const button = stage.ownerDocument.createElement("button");
            button.type = "button";
            button.className = `resize-handle resize-${handle}`;
            button.dataset.resize = handle;
            button.setAttribute("aria-label", `${layer.name} skalieren ${handle}`);
            result.element.appendChild(button);
          }
        }
        if (current.preview.playing && store.getTimeSnapshot() === 0) {
          const initial = overlayAnimationStyle(result.geometry.enter, true, result.opacity, result.geometry);
          result.element.style.transition = "none";
          result.element.style.transform = initial.transform;
          result.element.style.opacity = initial.opacity;
        }
      }
      const selected = current.doc.layers.find((layer) => layer.id === current.selectedLayerId);
      if (selected) {
        const renderedGeometry = rendered.layers.find((layer) => layer.geometry.id === selected.id)?.geometry ?? selected;
        const label = stage.ownerDocument.createElement("div");
        label.className = "selection-label";
        label.textContent = `${selected.name} · ${renderedGeometry.w.toFixed(1).replace(".", ",")} × ${renderedGeometry.h.toFixed(1).replace(".", ",")} %`;
        label.style.left = `clamp(0px, ${String(renderedGeometry.x)}%, calc(100% - 240px))`;
        label.style.top = `${String(renderedGeometry.y)}%`;
        stage.appendChild(label);
      }
      const guides = stage.ownerDocument.createElement("div");
      guides.className = "canvas-guides";
      guides.dataset.guides = "true";
      guides.setAttribute("aria-hidden", "true");
      stage.appendChild(guides);
      for (const video of rendered.media) {
        if (video instanceof stage.ownerDocument.defaultView!.HTMLVideoElement) {
          syncTrimChange(video, store.getTimeSnapshot(), current.preview.playing, media);
        }
      }
      for (const video of rendered.media) {
        if (!(video instanceof stage.ownerDocument.defaultView!.HTMLVideoElement) || video.dataset.previewFrameRequested === "true") continue;
        video.dataset.previewFrameRequested = "true";
        requestPreviewFrame(video, media);
      }
      rendered.seekEffects(store.getTimeSnapshot());
    };

    const detachDrag = attachDragResize(frame, {
      getLayers: () => {
        const current = store.getSnapshot();
        return current.doc?.layers.map((layer) => ({ ...layer, id: layer.id, x: layer.x, y: layer.y,
          w: layer.w, h: layer.h, locked: current.lockedLayers.has(layer.id) })) ?? [];
      },
      getCanvasSize: () => {
        const current = store.getSnapshot();
        return current.doc?.frame ? { w: current.doc.frame.w, h: current.doc.frame.h } : { w: sceneWidth, h: sceneHeight };
      },
      onSelect: (id) => store.actions.setSelectedLayer(id),
      onChange: (id, geometry, display, nextGuides) => {
        store.actions.setGeometry(id, geometry, { transient: true });
        const element = [...stage.querySelectorAll<HTMLElement>("[data-layer-id]")].find((candidate) => candidate.dataset.layerId === id);
        if (element) Object.assign(element.style, { left: `${String(display.x)}%`, top: `${String(display.y)}%`,
          width: `${String(display.w)}%`, height: `${String(display.h)}%` });
        const selected = stage.ownerDocument.querySelector<HTMLElement>("[data-properties]");
        const layer = store.getSnapshot().doc?.layers.find((item) => item.id === id);
        for (const input of selected?.querySelectorAll<HTMLInputElement>("[data-property]") ?? []) {
          const key = input.dataset.property;
          if (layer && (key === "x" || key === "y" || key === "w" || key === "h")) input.value = String(layer[key]);
        }
        const guides = stage.querySelector<HTMLElement>("[data-guides]");
        if (guides) {
          guides.replaceChildren();
          for (const guide of nextGuides) {
            const line = stage.ownerDocument.createElement("i");
            line.className = guide.axis === "x" ? "snap-guide snap-guide-x" : "snap-guide snap-guide-y";
            line.style[guide.axis === "x" ? "left" : "top"] = `${String(guide.value)}%`;
            const label = stage.ownerDocument.createElement("span");
            label.className = "snap-guide-label";
            label.textContent = `${guide.axis} ${guide.value.toFixed(1).replace(".", ",")} %`;
            line.appendChild(label);
            guides.appendChild(line);
          }
        }
      },
      onCommit: () => store.actions.commitGeometryDrag()
    });

    const unsubscribe = store.subscribe(draw);
    const unsubscribeTime = store.subscribeTime(() => {
      const milliseconds = store.getTimeSnapshot();
      for (const layer of rendered?.layers ?? []) {
        const entering = layer.geometry.enter;
        const exit = layer.exit;
        const entryProgress = entering.type === "none" ? 1 : Math.max(0, Math.min(1,
          (milliseconds - entering.delay_ms) / Math.max(1, entering.duration_ms)));
        let transform = "none";
        let opacity = layer.opacity;
        const entryOffset = overlayAnimationStyle(entering, true, layer.opacity, layer.geometry).transform;
        if (entering.type === "fade") opacity = layer.opacity * entryProgress;
        else if (entering.type === "scale") transform = `scale(${String(0.8 + 0.2 * entryProgress)})`;
        else if (entering.type === "slide" && entryProgress < 1) {
          const direction = entering.from ?? "left";
          const xRatio = 100 / Math.max(1, layer.geometry.w);
          const yRatio = 100 / Math.max(1, layer.geometry.h);
          const offsets: Record<string, [string, number]> = {
            left: ["X", -layer.geometry.x * xRatio], right: ["X", (100 - layer.geometry.x - layer.geometry.w) * xRatio],
            top: ["Y", -layer.geometry.y * yRatio], bottom: ["Y", (100 - layer.geometry.y - layer.geometry.h) * yRatio]
          };
          const [axis, offset] = offsets[direction] ?? offsets.left!;
          transform = `translate${axis}(${String(offset * (1 - entryProgress))}%)`;
        }
        if (milliseconds < entering.delay_ms) transform = entryOffset;
        const exitAt = exitStartMs + exit.delay_ms;
        if (exit.type !== "none" && milliseconds >= exitAt) {
          const exitProgress = Math.max(0, Math.min(1, (milliseconds - exitAt) / Math.max(1, exit.duration_ms)));
          if (exit.type === "fade") opacity = layer.opacity * (1 - exitProgress);
          else if (exit.type === "scale") transform = `scale(${String(1 - 0.2 * exitProgress)})`;
          else if (exit.type === "slide") {
            const direction = exit.from ?? "left";
            const xRatio = 100 / Math.max(1, layer.geometry.w);
            const yRatio = 100 / Math.max(1, layer.geometry.h);
            const offsets: Record<string, [string, number]> = {
              left: ["X", -layer.geometry.x * xRatio], right: ["X", (100 - layer.geometry.x - layer.geometry.w) * xRatio],
              top: ["Y", -layer.geometry.y * yRatio], bottom: ["Y", (100 - layer.geometry.y - layer.geometry.h) * yRatio]
            };
            const [axis, offset] = offsets[direction] ?? offsets.left!;
            transform = `translate${axis}(${String(offset * exitProgress)}%)`;
          }
        }
        layer.element.style.transition = "none";
        layer.element.style.transform = transform;
        layer.element.style.opacity = String(opacity);
        const video = layer.element.querySelector<HTMLVideoElement>("video");
        if (video && !store.getSnapshot().preview.playing) {
          // A trimmed video stays inside its clip, like on the overlay.
          try { video.currentTime = previewVideoSeconds(video, milliseconds, media); } catch { /* Metadata may not be ready. */ }
        }
      }
      rendered?.seekEffects(milliseconds);
    });
    const resize = typeof ResizeObserver === "undefined" || !area ? undefined : new ResizeObserver(draw);
    if (area) resize?.observe(area);
    draw();
    return () => { unsubscribe(); unsubscribeTime(); resize?.disconnect(); detachDrag(); rendered?.disposeEffects(); };
  }, [background, store, media, sceneWidth, sceneHeight]);

  return <div ref={frameRef} className="canvas-stage" data-canvas-stage>
    <div ref={stageRef} data-canvas aria-label="Kompositionsvorschau" />
  </div>;
}
