import type { CanvasSize, LayerAnimation, ResolvedLayer, ResolvedScene, ScenePlace } from "./shared/types";
import { EFFECT_RENDERER_CATALOGUE, MAX_CSS_EFFECT_SURFACE_PIXELS, validateLayerFx } from "./shared/effects";
import { obsAuthentication } from "./actions/obs_scene";
import { isCounterName } from "./actions/counter";

export interface StageEmbed {
  x: number;
  foot: number;
  size: number;
  subtitles: boolean;
}

export function topfiScenePlacement(embed: StageEmbed, scene: CanvasSize): ScenePlace {
  return {
    scene: { ...scene },
    x: embed.x / 1920 * 100,
    y: (embed.foot - embed.size) / 1080 * 100,
    sw: embed.size / 1920 * 100
  };
}

export function overlaySceneFit(viewport: { width: number; height: number },
  scene: { w: number; h: number }): { left: number; top: number; scale: number } {
  const scale = Math.min(viewport.width / scene.w, viewport.height / scene.h);
  return {
    left: (viewport.width - scene.w * scale) / 2,
    top: (viewport.height - scene.h * scale) / 2,
    scale
  };
}

export function overlayPlacement(viewport: { width: number; height: number }, canvas: { w: number; h: number },
  place?: ScenePlace | null): { left: number; top: number; scale: number } {
  const scene = place ? place.scene : canvas;
  const fit = overlaySceneFit(viewport, scene);
  if (!place) return fit;
  return {
    left: fit.left + place.x / 100 * scene.w * fit.scale,
    top: fit.top + place.y / 100 * scene.h * fit.scale,
    scale: place.sw / 100 * scene.w * fit.scale / canvas.w
  };
}

export function overlayCanvasFit(viewport: { width: number; height: number },
  canvas: { w: number; h: number }): { scale: number; centerX: number; centerY: number } {
  return {
    scale: Math.min(viewport.width / canvas.w, viewport.height / canvas.h),
    centerX: viewport.width / 2,
    centerY: viewport.height / 2
  };
}

export function renderStageHtml(
  origin: string | null,
  widgetKey: string | undefined,
  stageToken: string,
  debug: boolean,
  workerOrigin: string,
  embed: StageEmbed = { x: 1_245, foot: 818, size: 510, subtitles: true },
  scene: CanvasSize = { w: 1920, h: 1080 }
): {
  body: string;
  contentSecurityPolicy: string;
} {
  const nonce = makeNonce();
  const configured = origin !== null && typeof widgetKey === "string" && widgetKey.length > 0;
  const frameSrc = configured ? makeWidgetSrc(origin, widgetKey, embed, scene) : null;
  const frame = frameSrc
    ? `<iframe id="topfi" title="Topfi" src="${escapeAttribute(frameSrc)}" allow="autoplay" referrerpolicy="no-referrer"></iframe>`
    : "";
  const originScriptValue = safeScriptJson(origin ?? "");
  const debugScriptValue = debug ? "true" : "false";
  const layout = `const stageCanvas=document.getElementById('stage-canvas');const resizeStage=()=>{const fit=Math.min(innerWidth/${scene.w},innerHeight/${scene.h});stageCanvas.style.transform='translate(-50%,-50%) scale('+fit+')';};addEventListener('resize',resizeStage);resizeStage();`;
  const script = `${layout}${configured ? `${socketClientRuntime()}${stageScript(stageToken, originScriptValue, debugScriptValue, scene)}` : ""}`;
  const style = `<style nonce="${nonce}">html,body{width:100%;height:100%;margin:0;background:transparent;overflow:hidden}#stage-canvas{position:absolute;left:50%;top:50%;width:${scene.w}px;height:${scene.h}px;overflow:hidden;transform-origin:center center}iframe{position:absolute;inset:0;width:100%;height:100%;border:0;background:transparent}#debug{position:fixed;z-index:2;left:8px;top:8px;max-width:40vw;max-height:30vh;overflow:auto;padding:8px;background:#111d;color:#fff;font:12px monospace;white-space:pre-wrap}#debug[hidden]{display:none}</style>`;
  const body = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Alertwerk Stage</title>${style}</head><body><div id="stage-canvas">${frame}</div><pre id="debug" hidden></pre><script nonce="${nonce}">${script}</script></body></html>`;
  const frameDirective = origin ? `frame-src ${origin}` : "frame-src 'none'";
  return {
    body,
    contentSecurityPolicy: `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self' ${getWebSocketOrigin(workerOrigin)}; ${frameDirective}; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'`
  };
}

export function renderOverlayHtml(token: string, workerOrigin: string): { body: string; contentSecurityPolicy: string } {
  const nonce = makeNonce();
  const body = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Alertwerk Overlay</title><style nonce="${nonce}">@font-face{font-family:"Schibsted Grotesk";font-style:normal;font-weight:100 900;font-display:swap;src:url('/fonts/SchibstedGrotesk-latin.woff2') format('woff2')}@font-face{font-family:"Commit Mono";font-style:normal;font-weight:400;font-display:swap;src:url('/fonts/CommitMono-400-latin.woff2') format('woff2')}@font-face{font-family:"Commit Mono";font-style:normal;font-weight:700;font-display:swap;src:url('/fonts/CommitMono-700-latin.woff2') format('woff2')}html,body{width:100%;height:100%;margin:0;background:transparent;overflow:hidden;font-family:"Schibsted Grotesk",Arial,sans-serif}#root{position:absolute;left:0;top:0;display:block;overflow:hidden;transform-origin:0 0}#canvas{position:absolute;left:0;top:0;overflow:hidden;transform-origin:0 0}.aw-layer{position:absolute;box-sizing:border-box;transform-origin:center center}.aw-speaking{display:flex;align-items:center;justify-content:center;gap:7%;}.aw-speaking i{display:block;width:12%;height:38%;border-radius:99px;animation:aw-bars 500ms ease-in-out infinite alternate}.aw-speaking i:nth-child(2){animation-delay:90ms}.aw-speaking i:nth-child(3){animation-delay:180ms}.aw-speaking i:nth-child(4){animation-delay:270ms}.aw-speaking.pulse{border:5px solid currentColor;border-radius:50%;animation:aw-pulse 700ms ease-in-out infinite alternate}.aw-speaking.ring{border:5px solid currentColor;border-radius:50%;box-shadow:0 0 18px currentColor;animation:aw-pulse 700ms ease-in-out infinite alternate}@keyframes aw-bars{to{transform:scaleY(.35)}}@keyframes aw-pulse{to{transform:scale(.78);opacity:.5}}</style></head><body><div id="root"><div id="canvas"></div></div><script nonce="${nonce}">${socketClientRuntime()}${overlayScript(token)}</script></body></html>`;
  return {
    body,
    contentSecurityPolicy: `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'nonce-${nonce}'; font-src 'self'; img-src 'self' data: https://static-cdn.jtvnw.net; media-src 'self'; connect-src 'self' ${getWebSocketOrigin(workerOrigin)} ws:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'`
  };
}

export interface RenderSceneClock {
  canvasHeight?: number;
  muted?: boolean;
  ttsActive?: boolean;
  autoplay?: boolean;
  videoPreload?: "none" | "metadata" | "auto";
  reducedMotion?: boolean;
  hiddenLayerIds?: ReadonlySet<string>;
}

export interface RenderedSceneLayer {
  element: HTMLElement;
  exit: ResolvedLayer["exit"];
  opacity: number;
  type: ResolvedLayer["type"];
  geometry: ResolvedLayer;
}

export interface RenderSceneResult {
  layers: RenderedSceneLayer[];
  media: HTMLMediaElement[];
  seekEffects: (elapsedMs: number) => boolean;
  disposeEffects: () => void;
}

export interface LayerEffectController {
  seek: (elapsedMs: number) => boolean;
  dispose: () => void;
}

export interface RenderSceneEffects {
  factory: typeof createLayerEffectFactory;
  catalogue: typeof EFFECT_RENDERER_CATALOGUE;
  validate: typeof validateLayerFx;
  maxCssSurfacePixels: number;
}

/** Shared DOM layer renderer used by the live overlay and the composition preview. */
export function renderScene(canvasEl: HTMLElement, scene: ResolvedScene, clock: RenderSceneClock = {},
  effects?: RenderSceneEffects): RenderSceneResult {
  const doc = canvasEl.ownerDocument;
  const canvasHeight = clock.canvasHeight ?? scene.canvas.h;
  const canvasWidth = canvasHeight * scene.canvas.w / scene.canvas.h;
  const media: HTMLMediaElement[] = [];
  const layers: RenderedSceneLayer[] = [];
  const effectControllers: LayerEffectController[] = [];
  const existingVideos = new Map([...canvasEl.querySelectorAll<HTMLVideoElement>(".aw-layer[data-layer-id] video")]
    .map((video) => [video.parentElement?.dataset.layerId ?? "", video]));
  canvasEl.replaceChildren();
  const supportedTypes = new Set(["video", "image", "text", "avatar", "speaking", "shape"]);
  const validLayers = (scene.layers as unknown[]).filter((layer): layer is ResolvedLayer =>
    typeof layer === "object" && layer !== null && supportedTypes.has((layer as { type?: unknown }).type as string));
  for (const layer of validLayers.sort((left, right) => left.z - right.z)) {
    if (clock.hiddenLayerIds?.has(layer.id)) continue;
    const element = doc.createElement("div");
    element.className = "aw-layer";
    element.dataset.layerId = layer.id;
    Object.assign(element.style, {
      left: `${String(layer.x)}%`, top: `${String(layer.y)}%`, width: `${String(layer.w)}%`,
      height: `${String(layer.h)}%`, zIndex: String(layer.z), opacity: String(layer.opacity)
    });
    if (layer.type === "image" || layer.type === "avatar") {
      const source = layer.type === "avatar" ? layer.avatar_url : layer.media?.url;
      if (!source) continue;
      const image = doc.createElement("img");
      image.src = source;
      image.alt = "";
      image.draggable = false;
      image.referrerPolicy = "no-referrer";
      Object.assign(image.style, { width: "100%", height: "100%", objectFit: layer.fit ?? "contain", display: "block" });
      if (layer.type === "avatar" && layer.shape === "circle") image.style.borderRadius = "50%";
      if (layer.type === "avatar" && layer.shape === "rounded") image.style.borderRadius = "12%";
      if (layer.type === "avatar" && layer.ring) {
        const borderWidth = `${String(canvasHeight * layer.ring.width_pct / 100)}px`;
        element.style.border = `${borderWidth} solid ${layer.ring.color}`;
        element.style.borderRadius = layer.shape === "circle" ? "50%" : layer.shape === "rounded" ? "12%" : "0";
        element.style.overflow = "hidden";
      }
      element.appendChild(image);
    } else if (layer.type === "video") {
      if (!layer.media?.url) continue;
      const previousVideo = existingVideos.get(layer.id);
      const video = previousVideo?.getAttribute("src") === layer.media.url ? previousVideo : doc.createElement("video");
      if (video !== previousVideo) video.src = layer.media.url;
      video.playsInline = true;
      video.autoplay = clock.autoplay !== false;
      video.loop = layer.loop === true;
      video.muted = clock.muted === true || layer.audio !== true;
      video.volume = scene.volume;
      video.preload = clock.videoPreload ?? "auto";
      Object.assign(video.style, { width: "100%", height: "100%", objectFit: layer.fit ?? "contain" });
      element.appendChild(video);
      media.push(video);
    } else if (layer.type === "text") {
      const style = layer.style;
      const text = doc.createElement("span");
      text.textContent = layer.text ?? "";
      Object.assign(text.style, {
        display: "-webkit-box", WebkitBoxOrient: "vertical", overflow: "hidden", width: "100%",
        WebkitLineClamp: String(style?.max_lines ?? 1)
      });
      element.appendChild(text);
      Object.assign(element.style, {
        display: "flex",
        alignItems: style?.valign === "top" ? "flex-start" : style?.valign === "bottom" ? "flex-end" : "center",
        justifyContent: style?.align === "left" ? "flex-start" : style?.align === "right" ? "flex-end" : "center",
        textAlign: style?.align ?? "center", whiteSpace: "pre-wrap", overflow: "hidden",
        fontFamily: style?.font ?? "Schibsted Grotesk, Arial, sans-serif", fontWeight: String(style?.weight ?? 700),
        fontSize: `${String(canvasHeight * (style?.size_pct ?? 5) / 100)}px`, lineHeight: "1.1",
        color: style?.color ?? "#fff"
      });
      if (style?.stroke) text.style.webkitTextStroke = `${String(canvasHeight * style.stroke.width_pct / 100)}px ${style.stroke.color}`;
      if (style?.shadow) element.style.textShadow = `${String(canvasWidth * style.shadow.dx_pct / 100)}px ` +
        `${String(canvasHeight * style.shadow.dy_pct / 100)}px ${String(canvasHeight * style.shadow.blur_pct / 100)}px ${style.shadow.color}`;
      if (style?.bg) {
        element.style.background = style.bg.color;
        element.style.borderRadius = `${String(canvasHeight * style.bg.radius_pct / 100)}px`;
        element.style.padding = `${String(canvasHeight * style.bg.pad_pct / 100)}px`;
      }
    } else if (layer.type === "speaking") {
      element.classList.add("aw-speaking");
      element.style.visibility = clock.ttsActive ? "visible" : "hidden";
      Object.assign(element.style, { display: "flex", alignItems: "center", justifyContent: "center", gap: "7%" });
      const speaking = layer.speaking;
      element.style.color = speaking?.color ?? "#fff";
      if (speaking?.style === "bars") {
        for (let index = 0; index < 4; index += 1) {
          const bar = doc.createElement("i");
          Object.assign(bar.style, { display: "block", width: "12%", height: "38%", borderRadius: "999px",
            background: speaking.color });
          element.appendChild(bar);
        }
      } else {
        const style = speaking?.style === "ring" ? "ring" : "pulse";
        const effectScale = canvasHeight / scene.canvas.h;
        element.classList.add(style);
        element.style.border = `${String(5 * effectScale)}px solid currentColor`;
        element.style.borderRadius = "50%";
        if (style === "ring") element.style.boxShadow = `0 0 ${String(18 * effectScale)}px currentColor`;
      }
    } else if (layer.type === "shape") {
      if (layer.shape === "circle") element.style.borderRadius = "50%";
      else if (layer.shape === "pill") element.style.borderRadius = "9999px";
      else if (layer.shape === "rounded") {
        const width = canvasWidth * layer.w / 100;
        const height = canvasHeight * layer.h / 100;
        const radius = Math.min(width, height) * (layer.radius_pct ?? 0) / 100;
        element.style.borderRadius = `${String(radius)}px`;
      }
      if (layer.fill && "color" in layer.fill) element.style.background = layer.fill.color;
      else if (layer.fill && "gradient" in layer.fill) {
        const gradient = layer.fill.gradient;
        element.style.background = `linear-gradient(${String(gradient.angle)}deg, ${gradient.from}, ${gradient.to})`;
      }
      if (layer.border) {
        const borderWidth = `${String(canvasHeight * layer.border.width_pct / 100)}px`;
        element.style.border = `${borderWidth} solid ${layer.border.color}`;
      }
      if (layer.glow) {
        const blur = canvasHeight * layer.glow.blur_pct / 100;
        const spread = canvasHeight * layer.glow.spread_pct / 100;
        element.style.boxShadow = `0 0 ${String(blur)}px ${String(spread)}px ${layer.glow.color}`;
      }
    }
    if (effects && layer.fx && (layer.type === "text" || layer.type === "shape")) {
      let reducedMotion = clock.reducedMotion ?? false;
      if (clock.reducedMotion === undefined) {
        try { reducedMotion = doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true; }
        catch { reducedMotion = false; }
      }
      const controller = effects.factory(doc, layer, scene, element, effects.catalogue, effects.validate,
        effects.maxCssSurfacePixels, reducedMotion);
      if (controller) effectControllers.push(controller);
    }
    canvasEl.appendChild(element);
    layers.push({ element, exit: layer.exit, opacity: layer.opacity, type: layer.type, geometry: layer });
  }
  let disposed = false;
  return {
    layers,
    media,
    seekEffects(elapsedMs) {
      if (disposed) return true;
      let settled = true;
      for (const controller of effectControllers) if (!controller.seek(elapsedMs)) settled = false;
      return settled;
    },
    disposeEffects() {
      if (disposed) return;
      disposed = true;
      for (const controller of effectControllers) controller.dispose();
      effectControllers.length = 0;
    }
  };
}

export function overlayTiming(visibleMs: number, exits: Array<Pick<LayerAnimation, "delay_ms" | "duration_ms">>): {
  visibleMs: number; exitWindowMs: number; exitStartMs: number;
} {
  const exitWindowMs = exits.reduce((maximum, exit) => Math.max(maximum, exit.delay_ms + exit.duration_ms), 0);
  return {
    visibleMs,
    exitWindowMs,
    exitStartMs: Math.max(0, visibleMs - exitWindowMs)
  };
}

/** Self-contained effect mount used by the editor and serialized into the overlay page. */
export function createLayerEffectFactory(
  doc: Document,
  layer: ResolvedLayer,
  scene: ResolvedScene,
  element: HTMLElement,
  catalogue: typeof EFFECT_RENDERER_CATALOGUE,
  validate: typeof validateLayerFx,
  maxCssSurfacePixels: number,
  reducedMotion: boolean
): LayerEffectController | null {
  if (!layer.fx || (layer.type !== "text" && layer.type !== "shape")) return null;
  const target = layer.type;
  const fx = layer.fx as unknown as Record<string, unknown>;
  const effectName = typeof fx.type === "string" ? fx.type : "";
  const targetCatalogue = (catalogue as unknown as Record<string, Record<string, { surface_scale: number }>>)[target];
  const definition = targetCatalogue?.[effectName];
  const fallback = (reason: string): null => {
    element.dataset.fxFallback = reason;
    return null;
  };
  if (!definition) return fallback("unsupported");
  if (validate(fx, target, catalogue).length) return fallback("invalid_fx");
  if (reducedMotion) return fallback("reduced_motion");

  const start = !layer.enter || layer.enter.type === "none" ? 0 : layer.enter.delay_ms;
  const visualMs = Number.isFinite(scene.visual_ms) ? scene.visual_ms : 0;
  const visibleMs = Number.isFinite(scene.visible_ms) ? scene.visible_ms : visualMs;
  let exitWindowMs = 0;
  for (const candidate of scene.layers) {
    const exit = candidate?.exit;
    if (!exit || !Number.isFinite(exit.delay_ms) || !Number.isFinite(exit.duration_ms)) continue;
    exitWindowMs = Math.max(exitWindowMs, exit.delay_ms + exit.duration_ms);
  }
  const exitStartMs = Math.max(0, visibleMs - exitWindowMs);
  const baseEnd = Math.min(visualMs, visibleMs);
  const end = layer.exit && layer.exit.type !== "none"
    ? Math.min(baseEnd, exitStartMs + layer.exit.delay_ms) : baseEnd;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return fallback("empty_window");

  const width = scene.canvas.w * layer.w / 100;
  const height = scene.canvas.h * layer.h / 100;
  const surfacePixels = width * height * definition.surface_scale;
  if (!Number.isFinite(surfacePixels) || width <= 0 || height <= 0 || surfacePixels > maxCssSurfacePixels) {
    return fallback("surface_limit");
  }
  const view = doc.defaultView as (Window & {
    CSS?: { supports?: (property: string, value: string) => boolean };
  }) | null;
  const supports = (property: string, value: string): boolean => {
    try { return view?.CSS?.supports?.(property, value) === true; }
    catch { return false; }
  };
  const readPhase = (elapsedMs: number, periodMs: number): { phase: number; settled: boolean } => {
    const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
    const localMs = Math.min(Math.max(0, elapsed - start), end - start);
    const phase = Number(((localMs / periodMs) % 1).toFixed(4));
    return { phase, settled: elapsed >= end };
  };

  if (layer.type === "text" && effectName === "shiny") {
    if (!supports("background-clip", "text") && !supports("-webkit-background-clip", "text")) {
      return fallback("unsupported");
    }
    const text = element.querySelector<HTMLElement>("span");
    if (!text) return fallback("unsupported");
    const color = typeof fx.color === "string" ? fx.color : "#e9a23b";
    const period = fx.period_ms as number;
    const direction = fx.direction === "reverse" ? "reverse" : "forward";
    const textBox = doc.defaultView?.getComputedStyle(element);
    const padding = (side: "top" | "right" | "bottom" | "left") =>
      textBox?.getPropertyValue(`padding-${side}`) || element.style.getPropertyValue(`padding-${side}`) ||
      element.style.padding || "0px";
    const contentInset = `${padding("top")} ${padding("right")} ${padding("bottom")} ${padding("left")}`;
    const viewport = doc.createElement("div");
    viewport.dataset.fxType = "shiny";
    viewport.setAttribute("aria-hidden", "true");
    Object.assign(viewport.style, {
      position: "absolute", inset: contentInset, display: "flex", alignItems: element.style.alignItems,
      justifyContent: element.style.justifyContent, textAlign: element.style.textAlign,
      whiteSpace: "pre-wrap", overflow: "hidden", pointerEvents: "none", zIndex: "1"
    });
    const highlight = text.cloneNode(true) as HTMLElement;
    highlight.style.textShadow = "none";
    highlight.style.webkitTextStroke = "0px";
    highlight.style.backgroundImage = `linear-gradient(90deg,transparent 64%,${color} 66%,${color} 67%,transparent 69%)`;
    highlight.style.backgroundSize = "300% 100%";
    highlight.style.backgroundRepeat = "no-repeat";
    highlight.style.backgroundClip = "text";
    highlight.style.webkitBackgroundClip = "text";
    highlight.style.setProperty("-webkit-text-fill-color", "transparent");
    viewport.appendChild(highlight);
    element.appendChild(viewport);
    const seek = (elapsedMs: number): boolean => {
      const sample = readPhase(elapsedMs, period);
      const position = direction === "reverse" ? 50 + sample.phase * 50 : 100 - sample.phase * 50;
      highlight.style.backgroundPosition = `${String(Number(position.toFixed(4)))}% 50%`;
      viewport.dataset.fxPhase = String(sample.phase);
      return sample.settled;
    };
    return {
      seek,
      dispose() {
        viewport.remove();
      }
    };
  }

  if (layer.type === "shape" && effectName === "aurora") {
    if (!supports("background-image", "radial-gradient(ellipse at center,#fff,transparent)") ||
        !supports("transform", "translateX(1px)")) return fallback("unsupported");
    const colorA = typeof fx.color_a === "string" ? fx.color_a : "#55e5b3aa";
    const colorB = typeof fx.color_b === "string" ? fx.color_b : "#7869ff99";
    const period = fx.period_ms as number;
    const direction = fx.direction === "reverse" ? "reverse" : "forward";
    const inset = Number.parseFloat(element.style.borderWidth) || 0;
    const outerRadius = element.style.borderRadius || "0px";
    const innerRadius = outerRadius.endsWith("px")
      ? `${String(Math.max(0, (Number.parseFloat(outerRadius) || 0) - inset))}px`
      : outerRadius;
    const viewport = doc.createElement("div");
    viewport.className = "aw-fx-aurora-clip";
    viewport.dataset.fxType = "aurora";
    viewport.setAttribute("aria-hidden", "true");
    Object.assign(viewport.style, {
      position: "absolute", inset: "0px", overflow: "hidden", pointerEvents: "none",
      borderRadius: innerRadius, zIndex: "1"
    });
    const sheet = doc.createElement("div");
    sheet.dataset.fxSheet = "true";
    Object.assign(sheet.style, {
      position: "absolute", left: "0", top: "0", width: "200%", height: "100%",
      backgroundImage: `radial-gradient(ellipse at 30% 45%,${colorA} 0%,transparent 62%),radial-gradient(ellipse at 70% 55%,${colorB} 0%,transparent 68%)`,
      backgroundRepeat: "no-repeat"
    });
    viewport.appendChild(sheet);
    element.appendChild(viewport);
    const seek = (elapsedMs: number): boolean => {
      const sample = readPhase(elapsedMs, period);
      const translate = direction === "reverse" ? -sample.phase * 50 : -50 + sample.phase * 50;
      sheet.style.transform = `translateX(${String(Number(translate.toFixed(4)))}%)`;
      sheet.dataset.fxPhase = String(sample.phase);
      return sample.settled;
    };
    return { seek, dispose() { viewport.remove(); } };
  }
  return fallback("unsupported");
}

export const RENDER_SCENE_EFFECTS: RenderSceneEffects = {
  factory: createLayerEffectFactory,
  catalogue: EFFECT_RENDERER_CATALOGUE,
  validate: validateLayerFx,
  maxCssSurfacePixels: MAX_CSS_EFFECT_SURFACE_PIXELS
};

/** Static previews render the 900 ms representative frame and do not start an effect animation loop. */
export const STATIC_PREVIEW_EFFECT_TIME_MS = 900;

export function renderStaticScenePreview(canvasEl: HTMLElement, scene: ResolvedScene,
  clock: RenderSceneClock = {}): RenderSceneResult {
  const rendered = renderScene(canvasEl, scene, { ...clock, reducedMotion: false }, RENDER_SCENE_EFFECTS);
  rendered.seekEffects(STATIC_PREVIEW_EFFECT_TIME_MS);
  return rendered;
}

export function overlayAnimationStyle(
  animation: LayerAnimation | null | undefined,
  entering: boolean,
  opacity: number,
  geometry: { x: number; y: number; w: number; h: number }
): { transform: string; opacity: string } {
  const type = animation?.type ?? "none";
  let transform = "none";
  let alpha = opacity;
  if (type === "fade") alpha = entering ? 0 : opacity;
  if (type === "scale") transform = entering ? "scale(.8)" : "scale(1)";
  if (type === "slide" && animation) {
    const direction = animation.from ?? "left";
    const xRatio = 100 / Math.max(1, geometry.w);
    const yRatio = 100 / Math.max(1, geometry.h);
    const offsets: Record<string, string> = {
      left: `translateX(${-geometry.x * xRatio}%)`,
      right: `translateX(${(100 - geometry.x - geometry.w) * xRatio}%)`,
      top: `translateY(${-geometry.y * yRatio}%)`,
      bottom: `translateY(${(100 - geometry.y - geometry.h) * yRatio}%)`
    };
    transform = entering ? offsets[direction] ?? offsets.left! : "none";
  }
  return { transform, opacity: String(alpha) };
}

export function overlayCanFinish(visualComplete: boolean, pendingAudio: number): boolean {
  return visualComplete && pendingAudio <= 0;
}

function socketClientRuntime(): string {
  return `const createSocketClient=(token,route,handlers)=>{
    let socket=null,retry=0,failures=0,stopped=false,reconnectTimer=null,heartbeatTimer=null,watchdogTimer=null,stableTimer=null;
    let lastPong=0,visiblePing=null;
    const key='alertwerk.reload.'+route.split('&')[0];
    const send=(value)=>{if(socket&&socket.readyState===WebSocket.OPEN){try{socket.send(JSON.stringify(value));return true;}catch{}}return false;};
    const clearMarker=()=>{try{sessionStorage.removeItem(key);}catch{}};
    const hasMarker=()=>{try{const value=Number(sessionStorage.getItem(key));return Number.isFinite(value)&&value>0&&Date.now()-value<5*60_000;}catch{return false;}};
    const markReload=()=>{try{sessionStorage.setItem(key,String(Date.now()));return true;}catch{return false;}};
    const clearTimers=()=>{
      if(heartbeatTimer!==null)clearInterval(heartbeatTimer);if(watchdogTimer!==null)clearInterval(watchdogTimer);
      if(stableTimer!==null)clearTimeout(stableTimer);heartbeatTimer=watchdogTimer=stableTimer=null;
      if(visiblePing)document.removeEventListener('visibilitychange',visiblePing);visiblePing=null;
    };
    const ping=()=>{
      if(!socket||socket.readyState!==WebSocket.OPEN)return;
      if(Date.now()-lastPong>45000){try{socket.close(4000,'heartbeat_timeout');}catch{}return;}
      try{socket.send('ping');}catch{try{socket.close();}catch{}}
    };
    const checkPong=()=>{if(socket&&socket.readyState===WebSocket.OPEN&&Date.now()-lastPong>45000){try{socket.close(4000,'heartbeat_timeout');}catch{}}};
    const probeReload=async()=>{
      if(stopped||hasMarker())return;
      try{
        const response=await fetch(location.href,{cache:'no-store'});
        if(response.status===404){stopped=true;return;}
        if(response.status===200&&markReload()){location.reload();}
      }catch{}
    };
    const scheduleRetry=()=>{
      if(stopped||reconnectTimer!==null)return;
      failures++;if(failures===5)void probeReload();
      const wait=Math.min(30000,750*Math.pow(2,retry++))+Math.floor(Math.random()*400);
      reconnectTimer=setTimeout(()=>{reconnectTimer=null;connect();},wait);
    };
    const connect=()=>{
      if(stopped)return;
      const protocol=location.protocol==='https:'?'wss:':'ws:';
      let current;
      try{current=new WebSocket(protocol+'//'+location.host+'/ws?r='+route,['alertwerk.v1','tok.'+token]);}
      catch{scheduleRetry();return;}
      socket=current;
      current.addEventListener('open',()=>{
        if(socket!==current)return;lastPong=Date.now();handlers.onOpen&&handlers.onOpen(current,send);
        heartbeatTimer=setInterval(ping,20000);watchdogTimer=setInterval(checkPong,5000);
        visiblePing=()=>{if(document.visibilityState==='visible')ping();};document.addEventListener('visibilitychange',visiblePing);
        stableTimer=setTimeout(()=>{retry=0;failures=0;clearMarker();stableTimer=null;},20000);
      });
      current.addEventListener('message',(event)=>{
        if(socket!==current)return;if(event.data==='pong'){lastPong=Date.now();return;}
        if(handlers.onMessage)handlers.onMessage(event,send,current);
      });
      current.addEventListener('close',(event)=>{
        clearTimers();if(socket===current)socket=null;if(handlers.onClose)handlers.onClose(event);
        if(event.code===1008&&(event.reason==='link_rotated'||event.reason==='channel_suspended')){stopped=true;return;}
        scheduleRetry();
      });
      current.addEventListener('error',()=>{try{current.close();}catch{}});
    };
    connect();
    return {send,stop:()=>{stopped=true;clearTimers();if(reconnectTimer!==null)clearTimeout(reconnectTimer);try{socket&&socket.close();}catch{}}};
  };`;
}

function overlayScript(token: string): string {
  return `(()=>{
    const token=${safeScriptJson(token)};
    const __name=(fn,name)=>{try{Object.defineProperty(fn,'name',{value:name,configurable:true});}catch{}return fn;};
    const overlayTiming=${overlayTiming.toString()};
    const overlayAnimationStyle=${overlayAnimationStyle.toString()};
    const overlayCanFinish=${overlayCanFinish.toString()};
    const overlayPlacement=${overlayPlacement.toString()};
    const overlaySceneFit=${overlaySceneFit.toString()};
    const createLayerEffectFactory=${createLayerEffectFactory.toString()};
    const validateLayerFx=${validateLayerFx.toString()};
    const EFFECT_RENDERER_CATALOGUE=JSON.parse(${safeScriptJson(JSON.stringify(EFFECT_RENDERER_CATALOGUE))});
    const effectOptions={factory:createLayerEffectFactory,catalogue:EFFECT_RENDERER_CATALOGUE,validate:validateLayerFx,maxCssSurfacePixels:${MAX_CSS_EFFECT_SURFACE_PIXELS}};
    const renderScene=${renderScene.toString()};
    const obsAuthentication=${obsAuthentication.toString()};
    const root=document.getElementById('root');
    const canvas=document.getElementById('canvas');
    let client=null,pendingDone=null,canvasSize={w:1920,h:1080},canvasPlace=null,active=null;
    const obsSettings=(()=>{try{const fragment=new URLSearchParams(location.hash.slice(1));const raw=fragment.get('obs');if(!raw)return null;const endpoint=new URL('ws://'+raw);if(endpoint.username||endpoint.password||endpoint.pathname!=='/'||endpoint.search||endpoint.hash)return null;return{url:endpoint.href,password:fragment.get('pw')||''};}catch{return null;}})();
    const send=(value)=>{
      if(client&&client.send(value))return true;
      if(value&&value.t==='done')pendingDone=value;
      return false;
    };
    const changeObsScene=(message)=>{
      if(!obsSettings){send({t:'fx_result',id:message.id,ok:false,error:'obs_not_configured'});return;}
      let socket;let settled=false;let acknowledged=false;let returning=false;let returnTimer=null;let requestId='aw-'+message.id;
      const fail=(error)=>{if(settled)return;settled=true;send({t:'fx_result',id:message.id,ok:false,error});try{socket&&socket.close();}catch{}};
      const timer=setTimeout(()=>fail('obs_timeout'),2600);
      try{socket=new WebSocket(obsSettings.url);}catch{clearTimeout(timer);fail('obs_unavailable');return;}
      socket.onerror=()=>{if(acknowledged){try{socket.close();}catch{}}else fail('obs_unavailable');};
      socket.onclose=()=>{if(!acknowledged)fail('obs_disconnected');};
      socket.onmessage=async(event)=>{
        let packet;try{packet=JSON.parse(event.data);}catch{fail('obs_protocol');return;}
        if(packet.op===0){
          const authData=packet.d&&packet.d.authentication;
          let authentication;
          try{if(authData&&authData.challenge&&authData.salt)authentication=await obsAuthentication(obsSettings.password,authData.salt,authData.challenge);}catch{}
          socket.send(JSON.stringify({op:1,d:{rpcVersion:1,...(authentication?{authentication}:{}),eventSubscriptions:0}}));
        }else if(packet.op===2){
          socket.send(JSON.stringify({op:6,d:{requestType:'SetCurrentProgramScene',requestId,requestData:{sceneName:message.scene}}}));
        }else if(packet.op===7&&packet.d&&packet.d.requestId===requestId){
          clearTimeout(timer);const status=packet.d.requestStatus;
          if(returning){if(returnTimer!==null)clearTimeout(returnTimer);try{socket.close();}catch{}return;}
          if(!status||status.result!==true){fail(status&&status.comment?'obs_rejected':'obs_request_failed');return;}
          if(!acknowledged){acknowledged=true;settled=true;send({t:'fx_result',id:message.id,ok:true});}
          if(message.return_scene&&Number.isSafeInteger(message.after_ms)&&message.after_ms>=0){
            returning=true;requestId='aw-return-'+message.id;setTimeout(()=>{try{socket.send(JSON.stringify({op:6,d:{requestType:'SetCurrentProgramScene',requestId,requestData:{sceneName:message.return_scene}}}));returnTimer=setTimeout(()=>{try{socket.close();}catch{}},2600);}catch{try{socket.close();}catch{}}},Math.min(10*60*1000,message.after_ms));
          }else try{socket.close();}catch{}
        }
      };
    };
    const sizeCanvas=(size,nextPlace)=>{
      if(Number.isFinite(size.w)&&Number.isFinite(size.h)&&size.w>0&&size.h>0)canvasSize={w:size.w,h:size.h};
      const scene=nextPlace&&nextPlace.scene;
      canvasPlace=scene&&Number.isFinite(scene.w)&&scene.w>0&&Number.isFinite(scene.h)&&scene.h>0&&
        Number.isFinite(nextPlace.x)&&Number.isFinite(nextPlace.y)&&Number.isFinite(nextPlace.sw)&&nextPlace.sw>0?nextPlace:null;
      const fittedScene=canvasPlace?canvasPlace.scene:canvasSize;
      const clip=overlaySceneFit({width:innerWidth,height:innerHeight},fittedScene);
      root.style.width=fittedScene.w+'px';root.style.height=fittedScene.h+'px';
      root.style.transform='translate('+clip.left+'px,'+clip.top+'px) scale('+clip.scale+')';
      const placement=overlayPlacement({width:fittedScene.w,height:fittedScene.h},canvasSize,canvasPlace);
      canvas.style.width=canvasSize.w+'px';canvas.style.height=canvasSize.h+'px';canvas.style.transformOrigin='0 0';
      canvas.style.transform='translate('+placement.left+'px,'+placement.top+'px) scale('+placement.scale+')';
    };
    addEventListener('resize',()=>sizeCanvas(canvasSize,canvasPlace));sizeCanvas(canvasSize,null);
    const later=(playing,callback,atMs)=>{const remaining=Math.max(0,atMs-(performance.now()-playing.playbackStartedAt));const timer=setTimeout(()=>{playing.timers=playing.timers.filter(item=>item!==timer);if(active===playing)callback();},remaining);playing.timers.push(timer);return timer;};
    const animate=(playing,element,animation,entering,opacity,geometry,startAtMs)=>{
      if(!animation||animation.type==='none')return;
      const state=playing.animationStates.get(element);if(!state)return;
      if(entering&&state.exitStarted)return;
      const initial=overlayAnimationStyle(animation,entering,opacity,geometry);
      if(entering){element.style.transition='none';element.style.transform=initial.transform;element.style.opacity=initial.opacity;}
      let delayed;delayed=later(playing,()=>{
        if(entering&&state.pendingEntranceTimer===delayed)state.pendingEntranceTimer=null;
        if(active!==playing||(entering&&state.exitStarted))return;
        if(!entering){
          state.exitStarted=true;
          if(state.pendingEntranceTimer!==null){clearTimeout(state.pendingEntranceTimer);playing.timers=playing.timers.filter(item=>item!==state.pendingEntranceTimer);state.pendingEntranceTimer=null;}
          if(state.pendingEntranceFrame!==null){cancelAnimationFrame(state.pendingEntranceFrame);state.pendingEntranceFrame=null;}
          element.style.transition='none';element.style.transform=initial.transform;element.style.opacity=initial.opacity;
        }
        const timer=setTimeout(()=>{
          playing.timers=playing.timers.filter(item=>item!==timer);
          if(entering&&state.pendingEntranceTimer===timer)state.pendingEntranceTimer=null;
          if(active!==playing||(entering&&state.exitStarted))return;
          const frame=requestAnimationFrame(()=>{
            if(entering&&state.pendingEntranceFrame===frame)state.pendingEntranceFrame=null;
            if(active!==playing||(entering&&state.exitStarted))return;
            element.style.transition='transform '+animation.duration_ms+'ms ease,opacity '+animation.duration_ms+'ms ease';
            const final=overlayAnimationStyle(animation,!entering,opacity,geometry);
            element.style.transform=final.transform;element.style.opacity=final.opacity;
          });
          if(entering)state.pendingEntranceFrame=frame;
        },0);
        playing.timers.push(timer);
        if(entering)state.pendingEntranceTimer=timer;
      },startAtMs+animation.delay_ms);
      if(entering)state.pendingEntranceTimer=delayed;
    };
    const finish=(playing,reason)=>{
      if(active!==playing)return;active=null;for(const timer of playing.timers)clearTimeout(timer);
      if(playing.effectFrame){cancelAnimationFrame(playing.effectFrame);playing.effectFrame=0;}
      playing.rendered.disposeEffects();
      for(const media of playing.media){try{media.pause();media.removeAttribute('src');media.load();}catch{}}
      try{playing.sound&&playing.sound.pause();playing.tts&&playing.tts.pause();}catch{}
      canvas.replaceChildren();const done={t:'done',id:playing.id,delivery_id:playing.deliveryId,reason};
      if(!send(done))pendingDone=done;else pendingDone=null;
    };
    const maybeFinish=(playing)=>{if(overlayCanFinish(playing.visualComplete,playing.pendingAudio))finish(playing,'ok');};
    const playAudio=(url,volume,onFinish)=>{
      const audio=new Audio(url);let settled=false;const complete=()=>{if(settled)return;settled=true;onFinish();};
      audio.volume=Math.max(0,Math.min(1,volume));audio.preload='auto';audio.addEventListener('ended',complete,{once:true});audio.addEventListener('error',complete,{once:true});audio.play().catch(complete);return audio;
    };
    const seekEffects=(playing)=>{
      if(playing.rendered.seekEffects(0))return;
      const tick=(timestamp)=>{
        if(active!==playing)return;
        if(timestamp-playing.lastEffectFrame>=1000/30){
          playing.lastEffectFrame=timestamp;
          if(playing.rendered.seekEffects(Math.max(0,timestamp-playing.playbackStartedAt))){playing.effectFrame=0;return;}
        }
        playing.effectFrame=requestAnimationFrame(tick);
      };
      playing.lastEffectFrame=-Infinity;
      playing.effectFrame=requestAnimationFrame(tick);
    };
    const playAlert=(message)=>{
      if(active)finish(active,'stopped');const scene=message.scene;if(!scene||!scene.canvas||!Array.isArray(scene.layers))return;
      sizeCanvas(scene.canvas,scene.place);const playing={id:message.id,deliveryId:message.delivery_id,scene,media:[],layers:[],timers:[],sound:null,tts:null,rendered:null,effectFrame:0,lastEffectFrame:-Infinity,visualComplete:false,pendingAudio:(scene.sound&&scene.sound.url?1:0)+(scene.tts&&scene.tts.url?1:0)};active=playing;
      const rendered=renderScene(canvas,scene,{canvasHeight:canvasSize.h},effectOptions);playing.rendered=rendered;playing.media=rendered.media;playing.layers=rendered.layers;playing.animationStates=new Map(playing.layers.map(layer=>[layer.element,{exitStarted:false,pendingEntranceTimer:null,pendingEntranceFrame:null}]));playing.playbackStartedAt=performance.now();seekEffects(playing);
      for(const layer of playing.layers)animate(playing,layer.element,layer.geometry.enter,true,layer.opacity,layer.geometry,0);
      for(const video of playing.media)if(!video.muted)video.play().catch(()=>{});
      if(scene.sound&&scene.sound.url)playing.sound=playAudio(scene.sound.url,scene.volume,()=>{playing.pendingAudio--;maybeFinish(playing);});
      if(scene.tts&&scene.tts.url){
        const start=Math.max(0,scene.tts.start_ms||0),end=start+Math.max(0,scene.tts.ms||0);
        later(playing,()=>{for(const layer of playing.layers)if(layer.type==='speaking')layer.element.style.visibility='visible';playing.tts=playAudio(scene.tts.url,scene.volume,()=>{playing.pendingAudio--;maybeFinish(playing);});},start);
        later(playing,()=>{for(const layer of playing.layers)if(layer.type==='speaking')layer.element.style.visibility='hidden';},end);
      }
      send({t:'started',id:message.id,delivery_id:message.delivery_id});
      const visible=Number.isSafeInteger(scene.visible_ms)?Math.max(0,Math.min(60000,scene.visible_ms)):Math.max(0,scene.visual_ms||0);
      const timing=overlayTiming(visible,scene.layers.map(layer=>layer.exit||{delay_ms:0,duration_ms:0}));
      later(playing,()=>{for(const layer of playing.layers)animate(playing,layer.element,layer.exit,false,layer.opacity,layer.geometry,timing.exitStartMs);},timing.exitStartMs);
      later(playing,()=>{
        for(const media of playing.media){try{media.pause();media.removeAttribute('src');media.load();}catch{}}
        if(active===playing){playing.rendered.disposeEffects();canvas.replaceChildren();}playing.visualComplete=true;maybeFinish(playing);
      },timing.visibleMs);
      const deadline=Number.isSafeInteger(message.deadline_ms)?Math.max(0,Math.min(60000,message.deadline_ms)):visible;
      later(playing,()=>finish(playing,'timeout'),deadline);
    };
    const prefetch=(items)=>{for(const item of items.slice(0,10)){try{const parsed=new URL(item.url,location.href);if(parsed.origin!==location.origin)continue;const kind=item.kind;if(kind==='image'){const image=new Image();image.src=parsed.href;}else if(kind==='video'||kind==='audio'){const media=document.createElement(kind);media.preload=kind==='video'?'metadata':'auto';media.src=parsed.href;}}catch{}}};
    client=createSocketClient(token,'overlay',{
      onOpen:(socket,sendSocket)=>{
        sendSocket({t:'hello',v:1,w:canvasSize.w,h:canvasSize.h});
        if(active)sendSocket({t:'started',id:active.id,delivery_id:active.deliveryId});
        if(pendingDone&&sendSocket(pendingDone))pendingDone=null;
      },
      onMessage:(event)=>{
        let value;try{value=JSON.parse(event.data)}catch{return}if(!value||typeof value!=='object')return;
        if(value.t==='alert')playAlert(value);
        else if(value.t==='stop'&&active&&active.deliveryId===value.delivery_id)finish(active,'stopped');
        else if(value.t==='prefetch'&&Array.isArray(value.media))prefetch(value.media);
         else if(value.t==='obs'&&typeof value.id==='string'&&typeof value.scene==='string')changeObsScene(value);
      }
    });
  })();`;
}

export function renderGoalHtml(token: string, workerOrigin: string, counter: string | null = null): {
  body: string;
  contentSecurityPolicy: string;
} {
  const nonce = makeNonce();
  const safeToken = safeScriptJson(token);
  const safeCounter = safeScriptJson(counter ?? "");
  const counterScript = counter !== null && isCounterName(counter)
    ? `${socketClientRuntime()}(()=>{const goalValueText=(value,goal)=>goal===null?String(value):String(value)+' / '+String(goal);const token=${safeToken};const counter=${safeCounter};const label=document.getElementById('goal-label');const valueLabel=document.getElementById('goal-value');const track=document.getElementById('goal-track');const fill=document.getElementById('goal-fill');createSocketClient(token,'goal&c='+encodeURIComponent(counter),{onOpen:(_socket,send)=>send({t:'hello',v:1}),onMessage:event=>{let value;try{value=JSON.parse(event.data)}catch{return}if(!value||value.name!==counter)return;if(value.t==='counter_removed'){label.textContent='';valueLabel.textContent='';track.hidden=true;track.setAttribute('aria-valuenow','0');track.removeAttribute('aria-valuemax');fill.style.transform='scaleX(0)';return}if(value.t!=='counter')return;const current=Number.isFinite(value.value)?value.value:0;const goal=Number.isFinite(value.goal)&&value.goal>0?value.goal:null;label.textContent=String(value.label||value.name);valueLabel.textContent=goalValueText(current,goal);track.hidden=goal===null;track.setAttribute('aria-valuenow',String(current));if(goal!==null)track.setAttribute('aria-valuemax',String(goal));else track.removeAttribute('aria-valuemax');fill.style.transform='scaleX('+String(goal===null?0:Math.max(0,Math.min(1,current/goal)))+')';}});})();`
    : "";
  const body = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Alertwerk Ziel</title><style nonce="${nonce}">html,body{width:100%;height:100%;margin:0;background:transparent;color:#fff;font:700 8vh system-ui}#goal{position:fixed;left:8%;right:8%;bottom:8%;height:18vh;box-sizing:border-box;display:grid;grid-template-rows:1fr 22%;gap:1.2vh;align-items:center;text-shadow:0 2px 8px #0008}#goal-label{min-height:1.1em;max-height:1.2em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:7vh}#goal-track{height:100%;position:relative;overflow:hidden;border-radius:999px;background:#ffffff55}#goal-fill{position:absolute;inset:0 auto 0 0;width:100%;transform:scaleX(0);transform-origin:left center;border-radius:inherit;background:#e9a23b;transition:transform 250ms ease}#goal-value{position:absolute;right:0;bottom:calc(22% + 1.2vh);font-size:4vh;font-variant-numeric:tabular-nums}#goal-track[hidden]{visibility:hidden}</style></head><body><section id="goal" aria-live="polite"><div id="goal-label"></div><div id="goal-track" role="progressbar" aria-valuemin="0" aria-valuenow="0"><div id="goal-fill"></div></div><div id="goal-value"></div></section>${counterScript ? `<script nonce="${nonce}">${counterScript}</script>` : ""}</body></html>`;
  return {
    body,
    contentSecurityPolicy: `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self' ${getWebSocketOrigin(workerOrigin)}; base-uri 'none'; object-src 'none'`
  };
}

export function goalValueText(value: number, goal: number | null): string {
  const current = Number.isFinite(value) ? String(value) : "0";
  return goal !== null && Number.isFinite(goal) && goal > 0 ? `${current} / ${goal}` : current;
}

function makeWidgetSrc(origin: string, widgetKey: string, embed: StageEmbed, scene: CanvasSize): string {
  const place = topfiScenePlacement(embed, scene);
  const size = Math.round(place.sw / 100 * scene.w);
  const x = Math.round(place.x / 100 * scene.w);
  const foot = Math.round(place.y / 100 * scene.h) + size;
  const params = new URLSearchParams({
    key: widgetKey,
    topfiX: String(x),
    topfiFuss: String(foot),
    topfiGroesse: String(size),
    untertitel: embed.subtitles ? "1" : "0"
  });
  const fragment = params.toString().replace(/\+/gu, "%20");
  return `${origin}/widget#${fragment}`;
}

function stageScript(stageToken: string, expectedOriginJson: string, debugEnabled: string, scene: CanvasSize): string {
  return `(()=>{
    const expectedOrigin=${expectedOriginJson};
    const debug=document.getElementById('debug');
    const debugEnabled=${debugEnabled};
    if(debugEnabled) debug.hidden=false;
    const log=(state)=>{if(!debugEnabled)return;const stamp=new Date().toISOString();debug.textContent=(debug.textContent+'\\n'+stamp+' '+state).trim().slice(-6000);};
    const frame=document.getElementById('topfi');
    const token=${safeScriptJson(stageToken)};
    let client;
    let expected=null;
    const stringField=(data,key)=>data[key]===undefined||(typeof data[key]==='string'&&data[key].length<=256);
    const handle=(event)=>{
      if(event.origin!==expectedOrigin){log('rejected origin');return;}
      if(!frame||event.source!==frame.contentWindow){log('rejected source');return;}
      const data=event.data;
      const types=['ready','offline','accepted','speaking','done','discarded'];
      if(!data||typeof data!=='object'||Array.isArray(data)||data.source!=='topfi'||data.version!==1||!types.includes(data.type)){log('rejected shape');return;}
      if(!stringField(data,'job_id')||!stringField(data,'event_id')||!stringField(data,'reason')){log('rejected fields');return;}
      if(data.duration_ms!==undefined&&(!Number.isSafeInteger(data.duration_ms)||data.duration_ms<0)){log('rejected duration');return;}
      if(data.latest_end_at!==undefined&&(typeof data.latest_end_at!=='string'||!Number.isFinite(Date.parse(data.latest_end_at)))){log('rejected deadline');return;}
      if(data.type==='discarded'&&typeof data.sent_to_widget!=='boolean'){log('rejected discarded');return;}
      if(['accepted','speaking','done','discarded'].includes(data.type)){
        if(!expected||data.event_id!==expected.event_id||(expected.job_id!==null&&data.job_id!==expected.job_id)){log('rejected job');return;}
      }
      log('topfi '+data.type);
      if(client){const relay={t:'topfi_msg',type:data.type};for(const key of ['job_id','event_id','duration_ms','latest_end_at','reason','sent_to_widget'])if(data[key]!==undefined)relay[key]=data[key];client.send(relay);}
    };
    window.addEventListener('message',handle);
    client=createSocketClient(token,'stage',{
      onOpen:(_socket,send)=>{send({t:'hello',v:1,w:${scene.w},h:${scene.h}});log('stage connected');},
      onMessage:(event)=>{let message;try{message=JSON.parse(event.data)}catch{return}if(message&&message.t==='stage_expect'){expected={event_id:message.event_id,job_id:message.job_id??null};log('expect '+String(message.event_id||''));}else if(message&&message.t==='stage_clear'){expected=null;log('stage clear');}},
      onClose:()=>{log('stage disconnected');expected=null;}
    });
  })();`;
}

function safeScriptJson(value: string): string {
  return JSON.stringify(value).replace(/</gu, "\\u003c").replace(/>/gu, "\\u003e").replace(/&/gu, "\\u0026");
}

function escapeAttribute(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/"/gu, "&quot;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}

function makeNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function getWebSocketOrigin(workerOrigin: string): string {
  const url = new URL(workerOrigin);
  return `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`;
}
