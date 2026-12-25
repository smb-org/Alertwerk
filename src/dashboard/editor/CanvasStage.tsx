import { useEffect, useRef } from "react";
import { overlayCanvasFit, overlayTiming, renderScene, RENDER_SCENE_EFFECTS } from "../../stage";
import type { CanvasSize, ResolvedScene } from "../../shared/types";
import { sceneSpans, type LayerWindow } from "../../shared/voice-order";
import { layerStateAt } from "./layer-state";
import { resolveTimedScene, type EditorMedia } from "./preview";
import { sceneBackgroundStyle, type SceneBackground } from "./SceneBackground";
import { attachDragResize } from "./drag";
import type { EditorStore } from "./store";
import { layerEnded, layerLocalMs, layerWindowOf, previewVideoSeconds, requestPreviewFrame, syncTrimChange } from "./video-clip";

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
    let scene: ResolvedScene | null = null;
    let windows = new Map<string, LayerWindow | null>();
    /** Start of the layer each video was last drawn with. */
    const drawnStarts = new WeakMap<HTMLVideoElement, number | null>();

    /** With the playhead at 0 and nothing playing the canvas is for editing and shows every layer in full. */
    const isEditing = (): boolean => !store.getSnapshot().preview.playing && store.getTimeSnapshot() === 0;
    const videoSeconds = (video: HTMLVideoElement): number =>
      previewVideoSeconds(video, layerLocalMs(layerWindowOf(video, windows), store.getTimeSnapshot()), media);
    const seekVideo = (video: HTMLVideoElement): void => {
      try { video.currentTime = videoSeconds(video); } catch { /* Metadata may not be ready. */ }
    };

    /** Shows every layer as it is at the playhead. */
    const showTime = (): void => {
      if (!rendered || !scene) return;
      const milliseconds = store.getTimeSnapshot();
      const { preview } = store.getSnapshot();
      const editing = isEditing();
      for (const { element, geometry, opacity, type } of rendered.layers) {
        const window = windows.get(geometry.id) ?? null;
        const state = editing ? { visible: true, transform: "none", opacity } : layerStateAt(scene, geometry, window, milliseconds);
        // Of a selected layer that cannot be seen the outline and the handles stay, at its place.
        const ghost = element.classList.contains("is-selected") && !editing &&
          (!state.visible || (!preview.playing && state.opacity === 0));
        element.classList.toggle("is-ghost", ghost);
        element.style.transition = "none";
        element.style.visibility = ghost || !state.visible ? "hidden" : type === "speaking" ? "visible" : "";
        element.style.transform = ghost ? "none" : state.transform;
        element.style.opacity = ghost ? "1" : String(state.opacity);
        const video = element.querySelector<HTMLVideoElement>("video");
        if (video) video.muted = !preview.sound || geometry.audio !== true || window === null || milliseconds < window.startMs ||
          layerEnded(window, scene.visible_ms, milliseconds);
      }
      rendered.seekEffects(milliseconds, scene.after_voice ? (id) => windows.get(id) ?? null : undefined);
    };

    const draw = (): void => {
      const current = store.getSnapshot();
      if (!current.doc) { rendered?.disposeEffects(); rendered = null; scene = null; stage.replaceChildren(); return; }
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
      scene = resolveTimedScene(current.doc, media, renderSceneSize, current.preview, current.box.blockTerms);
      windows = sceneSpans(scene, overlayTiming);
      rendered?.disposeEffects();
      rendered = renderScene(stage, scene, { canvasHeight: frame.offsetHeight || canvasSize.h,
        muted: !current.preview.sound, ttsActive: true, autoplay: false, holdLate: true,
        hiddenLayerIds: current.hiddenLayers }, RENDER_SCENE_EFFECTS);
      for (const result of rendered.layers) {
        const layer = current.doc.layers.find((item) => item.id === result.geometry.id);
        if (!layer) continue;
        result.element.classList.add("editor-layer");
        result.element.classList.toggle("is-selected", current.selectedLayerId === layer.id);
        result.element.classList.toggle("is-locked", current.lockedLayers.has(layer.id));
        result.element.classList.toggle("is-invalid", current.invalidLayerIds.has(layer.id));
        if (current.selectedLayerId === layer.id) {
          const outline = stage.ownerDocument.createElement("div");
          outline.className = "selection-ghost";
          result.element.appendChild(outline);
          for (const handle of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
            const button = stage.ownerDocument.createElement("button");
            button.type = "button";
            button.className = `resize-handle resize-${handle}`;
            button.dataset.resize = handle;
            button.setAttribute("aria-label", `${layer.name} skalieren ${handle}`);
            result.element.appendChild(button);
          }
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
      const milliseconds = store.getTimeSnapshot();
      for (const video of rendered.media) {
        if (!(video instanceof stage.ownerDocument.defaultView!.HTMLVideoElement)) continue;
        const window = layerWindowOf(video, windows);
        syncTrimChange(video, isEditing() ? 0 : layerLocalMs(window, milliseconds), current.preview.playing, media);
        // While playing, `createPreviewPlayback` moves the videos.
        const drawnStart = drawnStarts.get(video);
        drawnStarts.set(video, window?.startMs ?? null);
        if (!current.preview.playing && milliseconds > 0 && drawnStart !== undefined && drawnStart !== (window?.startMs ?? null)) seekVideo(video);
        if (video.dataset.previewFrameRequested === "true") continue;
        video.dataset.previewFrameRequested = "true";
        requestPreviewFrame(video, media, () => isEditing() ? null : videoSeconds(video));
      }
      showTime();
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
      showTime();
      if (store.getSnapshot().preview.playing) return;
      // The video stays inside its clip, like on the overlay.
      for (const { element } of rendered?.layers ?? []) {
        const video = element.querySelector<HTMLVideoElement>("video");
        if (video) seekVideo(video);
      }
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
