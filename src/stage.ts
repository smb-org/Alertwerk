import type { CanvasSize, LayerAnimation, ResolvedLayer, ResolvedScene, ScenePlace } from "./shared/types";
import type { MediaTrim } from "./shared/media-trim";
import { EFFECT_RENDERER_CATALOGUE, MAX_CSS_EFFECT_SURFACE_PIXELS, MAX_PARTICLE_CANVAS_PIXELS, validateLayerFx } from "./shared/effects";
import { lateWaitUntil, overlayTiming, voiceTransition, type LayerWindow } from "./shared/voice-order";
import { voicePartsEnd, voicePartsNext } from "./shared/voice-parts-run";
import { textImageAt, textImageSize } from "./shared/text-image";
import { clearWidgets, renderWidgetData, renderWidgets } from "./shared/widget-render";
import { obsAuthentication } from "./actions/obs_scene";
import { isCounterName } from "./actions/counter";

export { overlayTiming };

export interface TopfiEmbed {
  x: number;
  foot: number;
  size: number;
  subtitles: boolean;
}

export function topfiScenePlacement(embed: TopfiEmbed, scene: CanvasSize): ScenePlace {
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

export interface TopfiOverlayConfig {
  overlayUrl: string;
  embed: TopfiEmbed;
  scene: CanvasSize;
  configVersion?: number;
}

export function renderOverlayHtml(token: string, workerOrigin: string, topfi: TopfiOverlayConfig | null = null): {
  body: string; contentSecurityPolicy: string
} {
  const nonce = makeNonce();
  const topfiFrameSrc = topfi ? topfiFrameSource(topfi) : null;
  const topfiRuntime = topfi && topfiFrameSrc
    ? { expectedOrigin: new URL(topfiFrameSrc).origin, scene: topfi.scene, version: topfi.configVersion ?? 0 } : null;
  // Fremde Seiten kommen von beliebigen Hosts. Topfis Herkunft steht trotzdem da: Mit ihr ist die Seite ausgeliefert.
  const frameDirective = `frame-src https:${topfiFrameSrc ? ` ${new URL(topfiFrameSrc).origin}` : ""}`;
  const baseBody = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Alertwerk Overlay</title><style nonce="${nonce}">@font-face{font-family:"Schibsted Grotesk";font-style:normal;font-weight:100 900;font-display:swap;src:url('/fonts/SchibstedGrotesk-latin.woff2') format('woff2')}@font-face{font-family:"Commit Mono";font-style:normal;font-weight:400;font-display:swap;src:url('/fonts/CommitMono-400-latin.woff2') format('woff2')}@font-face{font-family:"Commit Mono";font-style:normal;font-weight:700;font-display:swap;src:url('/fonts/CommitMono-700-latin.woff2') format('woff2')}html,body{width:100%;height:100%;margin:0;background:transparent;overflow:hidden;font-family:"Schibsted Grotesk",Arial,sans-serif}#root{position:absolute;left:0;top:0;display:block;overflow:hidden;transform-origin:0 0}#canvas{position:absolute;left:0;top:0;overflow:hidden;transform-origin:0 0}#widgets{position:absolute;left:0;top:0;overflow:hidden;transform-origin:0 0;z-index:1;pointer-events:none}#root{z-index:2}.aw-layer{position:absolute;box-sizing:border-box;transform-origin:center center}.aw-speaking{display:flex;align-items:center;justify-content:center;gap:7%;}.aw-speaking i{display:block;width:12%;height:38%;border-radius:99px;animation:aw-bars 500ms ease-in-out infinite alternate}.aw-speaking i:nth-child(2){animation-delay:90ms}.aw-speaking i:nth-child(3){animation-delay:180ms}.aw-speaking i:nth-child(4){animation-delay:270ms}.aw-speaking.pulse{border:5px solid currentColor;border-radius:50%;animation:aw-pulse 700ms ease-in-out infinite alternate}.aw-speaking.ring{border:5px solid currentColor;border-radius:50%;box-shadow:0 0 18px currentColor;animation:aw-pulse 700ms ease-in-out infinite alternate}@keyframes aw-bars{to{transform:scaleY(.35)}}@keyframes aw-pulse{to{transform:scale(.78);opacity:.5}}</style></head><body><div id="widgets"></div><div id="root"><div id="canvas"></div></div><script nonce="${nonce}">${socketClientRuntime()}${overlayScript(token, topfiRuntime, Date.now())}</script></body></html>`;
  const topfiStyles = topfi && topfiFrameSrc
    ? `<style nonce="${nonce}">#root{pointer-events:none}#topfi-canvas{position:absolute;left:50%;top:50%;width:${topfi.scene.w}px;height:${topfi.scene.h}px;overflow:hidden;transform-origin:center center;z-index:0;transform:translate(-50%,-50%) scale(1)}#topfi{position:absolute;inset:0;width:100%;height:100%;border:0;background:transparent}</style>`
    : "";
  const topfiLayer = topfi && topfiFrameSrc
    ? `<div id="topfi-canvas"><iframe id="topfi" title="Topfi" src="${escapeAttribute(topfiFrameSrc)}" allow="autoplay" referrerpolicy="no-referrer"></iframe></div>`
    : "";
  const body = baseBody.replace("</head>", `${topfiStyles}</head>`).replace("<body>", () => `<body>${topfiLayer}`);
  return {
    body,
    contentSecurityPolicy: `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'nonce-${nonce}'; font-src 'self'; img-src 'self' data: https://static-cdn.jtvnw.net https://cdn.7tv.app; media-src 'self'; connect-src 'self' ${getWebSocketOrigin(workerOrigin)} ws:; ${frameDirective}; base-uri 'none'; object-src 'none'; frame-ancestors 'none'`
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
  /**
   * Layers that start after the voice are built hidden, their videos muted and without `autoplay`; they load and seek
   * to their start all the same. Whoever sets it releases them: `visibility` of the element, `muted` by `layer.audio`.
   * This holds for new elements. A video taken over from the previous drawing (editor) keeps playing at its position;
   * whoever draws again pauses it and moves it to its start.
   * Dasselbe gilt für die Ebenen „des Videos“, wenn ein Sprachteil davor steht (`voice_order`).
   */
  holdLate?: boolean;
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
  /**
   * Shows every effect at scene time `elapsedMs`; true once none of them changes any more. `windowOf` gives the window
   * a layer really has, `null` before its start; without it the window planned at mount applies.
   */
  seekEffects: (elapsedMs: number, windowOf?: (layerId: string) => LayerWindow | null) => boolean;
  disposeEffects: () => void;
}

export interface LayerEffectController {
  seek: (elapsedMs: number, live?: LayerWindow | null) => boolean;
  dispose: () => void;
}

/** State of the trim guard that `renderScene` keeps on a trimmed `<video>`; it lives as long as the element. */
interface VideoTrimGuard {
  /**
   * Start the video reached last; the video is visible only while it equals the current start. A position before the
   * start (a restart from 0, a scrubbed or changed start) clears it.
   */
  reachedStart: number | null;
  /** A seek to the start that `renderScene` set and that has not finished yet. */
  ownSeek: boolean;
  /** A frame behind the end of the clip was shown; the video stays hidden until the seek back has finished. */
  behindEnd: boolean;
  frameHandle: number | null;
  /** Last position sampled during playback; a seek, `pause` or `play` starts a new chain, scrubbing never samples. */
  lastMediaTime: number | null;
  check: (mediaTime?: number) => void;
  seekStart: (startMs: number) => void;
}

/**
 * Trim of a video as `renderScene` marked it at the element, or `null` for an untrimmed video. Reads only the
 * attributes. Self-contained: it is copied into the overlay script with `toString()`.
 */
export function readVideoTrim(video: HTMLVideoElement): (MediaTrim & { loop: boolean }) | null {
  const start = video.getAttribute("data-trim-start-ms");
  if (start === null) return null;
  const startMs = Number(start);
  const end = video.getAttribute("data-trim-end-ms");
  const endMs = end === null ? null : Number(end);
  if (!Number.isFinite(startMs) || startMs < 0 || (endMs !== null && !(Number.isFinite(endMs) && endMs > startMs))) return null;
  return { start_ms: startMs, end_ms: endMs, loop: video.getAttribute("data-trim-loop") === "true" };
}

/**
 * The one start rule for overlay and editor: a video is ready when it can play, no seek runs and it stands at the
 * start of its clip (0 without a trim). A video with an error or an empty clip counts as ready, so it never holds
 * the scene. Self-contained: it is copied into the overlay script with `toString()`.
 */
export function videoStartReady(video: HTMLVideoElement): boolean {
  if (video.error || video.getAttribute("data-trim-error") === "empty") return true;
  if (video.readyState < 3 || video.seeking) return false;
  const start = Number(video.getAttribute("data-trim-start-ms") ?? 0);
  return !(start > 0) || video.currentTime * 1_000 >= start - 1;
}

export interface RenderSceneEffects {
  factory: typeof createLayerEffectFactory;
  catalogue: typeof EFFECT_RENDERER_CATALOGUE;
  validate: typeof validateLayerFx;
  maxCssSurfacePixels: number;
  maxParticleCanvasPixels: number;
}

/** Shared DOM layer renderer used by the live overlay and the composition preview. */
export function renderScene(canvasEl: HTMLElement, scene: ResolvedScene, clock: RenderSceneClock = {},
  effects?: RenderSceneEffects): RenderSceneResult {
  const doc = canvasEl.ownerDocument;
  const canvasHeight = clock.canvasHeight ?? scene.canvas.h;
  const canvasWidth = canvasHeight * scene.canvas.w / scene.canvas.h;
  const media: HTMLMediaElement[] = [];
  const layers: RenderedSceneLayer[] = [];
  const effectControllers: Array<{ layerId: string; controller: LayerEffectController }> = [];
  const existingVideos = new Map([...canvasEl.querySelectorAll<HTMLVideoElement>(".aw-layer[data-layer-id] video")]
    .map((video) => [video.parentElement?.dataset.layerId ?? "", video]));
  canvasEl.replaceChildren();
  const spoken = scene.voice_order;
  const afterPart = spoken?.parts[0]?.at === "before" ? spoken.plan.video?.layers ?? [] : [];
  // Trim of a video layer. Everything up to `markTrim` is inline on purpose: this function is copied into the overlay
  // script with `toString()` and may not call other module functions.
  function validTrim(value: unknown): MediaTrim | null {
    if (typeof value !== "object" || value === null) return null;
    const { start_ms: start, end_ms: end } = value as { start_ms?: unknown; end_ms?: unknown };
    if (typeof start !== "number" || !Number.isFinite(start) || start < 0) return null;
    if (end === null || end === undefined) return { start_ms: start, end_ms: null };
    if (typeof end !== "number" || !Number.isFinite(end) || end <= start) return null;
    return { start_ms: start, end_ms: end };
  }
  function trimGuard(video: HTMLVideoElement): VideoTrimGuard {
    const host = video as HTMLVideoElement & { awTrimGuard?: VideoTrimGuard };
    if (host.awTrimGuard) return host.awTrimGuard;
    const guard: VideoTrimGuard = { reachedStart: null, ownSeek: false, behindEnd: false, frameHandle: null, lastMediaTime: null,
      check: () => undefined, seekStart: () => undefined };
    host.awTrimGuard = guard;
    const edges = () => {
      const start = video.getAttribute("data-trim-start-ms");
      if (start === null) return null;
      const end = video.getAttribute("data-trim-end-ms");
      return { start: Number(start), end: end === null ? null : Number(end), loop: video.getAttribute("data-trim-loop") === "true" };
    };
    const seekStart = (start: number) => {
      guard.ownSeek = true;
      guard.lastMediaTime = null;
      try { video.currentTime = start / 1_000; } catch { guard.ownSeek = false; }
    };
    guard.seekStart = seekStart;
    // A clip is over: held at the end of the trim or at the end of the file, or found empty.
    const reportEnd = () => {
      const EventType = video.ownerDocument.defaultView?.Event;
      if (EventType) video.dispatchEvent(new EventType("aw-clip-end"));
    };
    const markEmpty = () => {
      const marked = video.getAttribute("data-trim-error") === "empty";
      video.setAttribute("data-trim-error", "empty");
      video.style.visibility = "hidden";
      if (!video.paused) video.pause();
      if (!marked) reportEnd();
    };
    // Reads the attributes on every call, so a reused element follows a changed trim and an untrimmed one is left alone.
    guard.check = (mediaTime = video.currentTime) => {
      const clip = edges();
      if (!clip) { video.style.visibility = ""; return; }
      const fileEnd = Number.isFinite(video.duration) && video.duration > 0 ? video.duration * 1_000 : null;
      if (fileEnd !== null && clip.start >= fileEnd) markEmpty();
      if (video.getAttribute("data-trim-error") === "empty") { markEmpty(); return; }
      const ms = mediaTime * 1_000;
      // The start is the lower bound at all times: before it the video is hidden, and a playing one goes back to it.
      if (ms < clip.start - 1) {
        guard.reachedStart = null;
        if (!video.paused && !guard.ownSeek && video.readyState >= 1) seekStart(clip.start);
      } else if (guard.reachedStart !== clip.start && !video.seeking && video.readyState >= 2) {
        guard.reachedStart = clip.start;
      }
      video.style.visibility = guard.reachedStart === clip.start && !guard.behindEnd ? "" : "hidden";
      if (clip.end === null || video.seeking) return;
      // Frame-exact where the browser reports frames: act before a frame behind the end would be shown. The step
      // comes only from consecutive samples during playback; a scrubbed position is checked as it is.
      const sampling = !video.paused;
      const last = sampling ? guard.lastMediaTime : null;
      const step = last !== null && mediaTime > last && mediaTime - last < 0.25 ? (mediaTime - last) * 1_000 : 0;
      guard.lastMediaTime = sampling ? mediaTime : null;
      if (ms + step < clip.end) return;
      if (!clip.loop && !video.paused) { video.pause(); reportEnd(); }
      // A late callback: the shown frame already lies behind the end. It is hidden until the seek has finished, and a
      // held video goes back to a frame just before the end, so the still frame comes from inside the clip.
      const behind = Math.max(ms, video.currentTime * 1_000) >= clip.end;
      if (behind) {
        guard.behindEnd = true;
        video.style.visibility = "hidden";
      }
      if (clip.loop) {
        seekStart(clip.start);
        if (!guard.ownSeek) guard.behindEnd = false;
      } else if (behind) {
        guard.lastMediaTime = null;
        try { video.currentTime = Math.max(clip.start, clip.end - 1) / 1_000; } catch { guard.behindEnd = false; }
      }
    };
    const requestFrame = () => {
      if (typeof video.requestVideoFrameCallback !== "function") return;
      if (guard.frameHandle !== null) video.cancelVideoFrameCallback(guard.frameHandle);
      guard.frameHandle = video.requestVideoFrameCallback((_now, metadata) => {
        guard.frameHandle = null;
        guard.check(metadata.mediaTime);
        if (!video.paused && !video.ended) requestFrame();
      });
    };
    video.addEventListener("loadedmetadata", () => {
      const clip = edges();
      // Some browsers drop a seek that was set before the metadata; set it once more.
      if (clip && Math.abs(video.currentTime * 1_000 - clip.start) > 1 && !(guard.reachedStart === clip.start)) seekStart(clip.start);
      guard.check();
    });
    video.addEventListener("seeked", () => {
      const clip = edges();
      // A seek to the start that lands before it hit the end of a file whose length was not known.
      if (clip && guard.ownSeek && video.currentTime * 1_000 < clip.start - 1) markEmpty();
      guard.ownSeek = false;
      guard.behindEnd = false;
      guard.check();
    });
    video.addEventListener("ended", () => {
      const clip = edges();
      if (!clip || video.getAttribute("data-trim-error") === "empty") return;
      // The end of the file is the end of the clip: open end, or an end behind the end of the file.
      if (!clip.loop) { reportEnd(); return; }
      seekStart(clip.start);
      try { void video.play().catch(() => undefined); } catch { /* Playback restarts with the next play. */ }
    });
    video.addEventListener("play", () => { guard.lastMediaTime = null; requestFrame(); guard.check(); });
    for (const type of ["seeking", "pause"]) video.addEventListener(type, () => { guard.lastMediaTime = null; });
    for (const type of ["durationchange", "loadeddata", "canplay", "timeupdate", "playing"]) {
      video.addEventListener(type, () => { guard.check(); });
    }
    return guard;
  }
  function markTrim(video: HTMLVideoElement, trim: MediaTrim | null, loop: boolean, reused: boolean): void {
    const previousStart = Number(video.getAttribute("data-trim-start-ms") ?? 0);
    if (!trim) {
      for (const name of ["data-trim-start-ms", "data-trim-end-ms", "data-trim-loop", "data-trim-error"]) video.removeAttribute(name);
      video.style.visibility = "";
      // Like a changed start: a reused, paused video goes back to the start, which is now the start of the file.
      if (reused && previousStart > 0 && video.paused) { try { video.currentTime = 0; } catch { /* Metadata may not be ready. */ } }
      return;
    }
    video.setAttribute("data-trim-start-ms", String(trim.start_ms));
    if (trim.end_ms === null) video.removeAttribute("data-trim-end-ms");
    else video.setAttribute("data-trim-end-ms", String(trim.end_ms));
    video.setAttribute("data-trim-loop", loop ? "true" : "false");
    const guard = trimGuard(video);
    if (previousStart !== trim.start_ms) video.removeAttribute("data-trim-error");
    // A new element starts at the start of its clip; a reused one (editor) jumps only for a changed start while paused.
    const seek = reused ? previousStart !== trim.start_ms && video.paused : trim.start_ms > 0;
    if (seek) guard.seekStart(trim.start_ms);
    guard.check();
  }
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
    const held = clock.holdLate === true && ((Boolean(scene.after_voice ?? spoken) && layer.start === "after_voice") ||
      afterPart.includes(layer.id));
    if (held) element.style.visibility = "hidden";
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
      const reused = video === previousVideo;
      if (!reused) video.src = layer.media.url;
      video.playsInline = true;
      video.autoplay = clock.autoplay !== false && !held;
      const trim = validTrim(layer.media.trim);
      // A trimmed video repeats only its clip: the native loop would jump to 0, the guard repeats instead.
      video.loop = layer.loop === true && trim === null;
      video.muted = clock.muted === true || layer.audio !== true || held;
      // The video's own volume on top of that of the alert; sound and voice keep the alert's.
      const own = layer.media.volume;
      video.volume = scene.volume * (typeof own === "number" && own >= 0 && own <= 1 ? own : 1);
      video.preload = clock.videoPreload ?? "auto";
      Object.assign(video.style, { width: "100%", height: "100%", objectFit: layer.fit ?? "contain" });
      markTrim(video, trim, layer.loop === true, reused);
      element.appendChild(video);
      media.push(video);
    } else if (layer.type === "text") {
      const style = layer.style;
      const text = doc.createElement("span");
      if (layer.inserted) {
        const source = layer.text ?? "";
        let written = 0;
        for (const [start, end] of layer.inserted.ranges) {
          const value = doc.createElement("span");
          value.textContent = source.slice(start, end);
          value.style.color = layer.inserted.color;
          if (start > written) text.appendChild(doc.createTextNode(source.slice(written, start)));
          text.appendChild(value);
          written = end;
        }
        if (written < source.length) text.appendChild(doc.createTextNode(source.slice(written)));
      } else text.textContent = layer.text ?? "";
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
    canvasEl.appendChild(element);
    if (effects && layer.fx && (layer.type === "text" || layer.type === "shape")) {
      let reducedMotion = clock.reducedMotion ?? false;
      if (clock.reducedMotion === undefined) {
        try { reducedMotion = doc.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true; }
        catch { reducedMotion = false; }
      }
      const controller = effects.factory(doc, layer, scene, element, effects.catalogue, effects.validate,
        effects.maxCssSurfacePixels, reducedMotion, effects.maxParticleCanvasPixels);
      if (controller) effectControllers.push({ layerId: layer.id, controller });
    }
    layers.push({ element, exit: layer.exit, opacity: layer.opacity, type: layer.type, geometry: layer });
  }
  let disposed = false;
  return {
    layers,
    media,
    seekEffects(elapsedMs, windowOf) {
      if (disposed) return true;
      let settled = true;
      for (const { layerId, controller } of effectControllers) {
        if (!controller.seek(elapsedMs, windowOf?.(layerId))) settled = false;
      }
      return settled;
    },
    disposeEffects() {
      if (disposed) return;
      disposed = true;
      for (const { controller } of effectControllers) controller.dispose();
      effectControllers.length = 0;
    }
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
  reducedMotion: boolean,
  maxParticleCanvasPixels: number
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
  // With an order after the voice the real window is known only during playback, so an empty plan decides nothing.
  if (!Number.isFinite(start) || !Number.isFinite(end) || (end <= start && !scene.after_voice && !scene.voice_order)) return fallback("empty_window");

  const width = scene.canvas.w * layer.w / 100;
  const height = scene.canvas.h * layer.h / 100;
  const surfacePixels = width * height * definition.surface_scale;
  if (!Number.isFinite(surfacePixels) || width <= 0 || height <= 0 ||
      (effectName !== "particles" && surfacePixels > maxCssSurfacePixels)) {
    return fallback("surface_limit");
  }
  const view = doc.defaultView as (Window & {
    CSS?: { supports?: (property: string, value: string) => boolean };
    ResizeObserver?: typeof ResizeObserver;
  }) | null;
  const supports = (property: string, value: string): boolean => {
    try { return view?.CSS?.supports?.(property, value) === true; }
    catch { return false; }
  };
  // Time since the effect began, held at its end. `live` is the real window of the layer, `null` before its start;
  // without it the planned one applies. `open`: the end is not certain yet, so the effect never counts as settled.
  const readWindow = (elapsedMs: number, live?: LayerWindow | null): { localMs: number; lengthMs: number; ended: boolean; open: boolean } => {
    if (live === null) return { localMs: 0, lengthMs: Infinity, ended: false, open: true };
    const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0;
    let from = start;
    let to = end;
    if (live) {
      from = live.startMs + start;
      const layerEnd = live.endMs ?? Infinity;
      to = !layer.exit || layer.exit.type === "none" ? layerEnd
        : live.exitStartMs === null ? Infinity : Math.min(layerEnd, live.exitStartMs + layer.exit.delay_ms);
    }
    const lengthMs = Math.max(0, to - from);
    return { localMs: Math.min(Math.max(0, elapsed - from), lengthMs), lengthMs, ended: elapsed >= to, open: to === Infinity };
  };
  const readPhase = (elapsedMs: number, periodMs: number, live?: LayerWindow | null): { phase: number; settled: boolean } => {
    const { localMs, ended } = readWindow(elapsedMs, live);
    return { phase: Number(((localMs / periodMs) % 1).toFixed(4)), settled: ended };
  };

  if (layer.type === "text" && (effectName === "split" || effectName === "decrypt" || effectName === "wave")) {
    const text = element.querySelector<HTMLElement>("span");
    const sourceNodes = [...text?.childNodes ?? []];
    const windowWithIntl = view as (Window & { Intl?: typeof Intl }) | null;
    const Segmenter = windowWithIntl?.Intl?.Segmenter;
    if (!text || !sourceNodes.length || !Segmenter) return fallback("unsupported");
    const source = text.textContent ?? "";
    // The text is one node, or several where inserted values have a color of their own.
    type TextRun = { node: Node; start: number; end: number; color: string };
    const readRuns = (nodes: Node[], offset: number): TextRun[] => nodes.flatMap((child) => {
      const node = child.nodeType === 1 ? child.firstChild : child;
      if (!node) return [];
      const start = offset;
      offset += node.textContent?.length ?? 0;
      return [{ node, start, end: offset, color: child.nodeType === 1 ? (child as HTMLElement).style.color : "" }];
    });
    const sourceRuns = readRuns(sourceNodes, 0);
    const rtlScripts = ["Arabic", "Hebrew", "Syriac", "Thaana", "Nko", "Adlam", "Samaritan", "Mandaic",
      "Old_South_Arabian", "Old_North_Arabian", "Imperial_Aramaic", "Palmyrene", "Nabataean", "Hatran",
      "Phoenician", "Lydian", "Old_Hungarian", "Old_Turkic", "Hanifi_Rohingya", "Yezidi", "Chorasmian",
      "Elymaic", "Sogdian", "Old_Sogdian", "Manichaean", "Psalter_Pahlavi", "Inscriptional_Pahlavi",
      "Inscriptional_Parthian", "Avestan", "Kharoshthi", "Meroitic_Cursive"];
    const rtlScriptProperties = rtlScripts.flatMap((script) => {
      const property = `\\p{Script=${script}}`;
      try { new RegExp(property, "u"); return [property]; }
      catch { return []; }
    });
    const rtlCharacters = new RegExp(`[${rtlScriptProperties.join("")}\\u0590-\\u08ff\\ufb1d-\\ufdff\\ufe70-\\ufeff\\u{10a00}-\\u{10a5f}\\u{10d00}-\\u{10fff}\\u{1e800}-\\u{1e95f}\\u200e\\u200f\\u202a-\\u202e\\u2066-\\u2069]`, "u");
    if (!source || rtlCharacters.test(source)) {
      return fallback("unsupported");
    }
    const graphemes = [...new Segmenter(undefined, { granularity: "grapheme" }).segment(source)];
    if (!graphemes.length) return fallback("unsupported");
    const animatedCount = Math.min(48, graphemes.length);
    const textStyle = view?.getComputedStyle(text);
    const prefixSource = graphemes.slice(0, animatedCount).map((part) => part.segment).join("");
    // Isolated graphemes cannot reproduce ligatures or contextual alternates, even at equal advances.
    // The layer therefore drops them for the native text too, before, during, and after the effect.
    const setLigatures = (enabled: boolean): void => {
      element.style.fontVariantLigatures = enabled ? "" : "none";
    };
    // Kerning only moves glyph origins, which the slots already follow. Any other advance difference
    // (joining scripts, required ligatures) means an isolated grapheme would not match the native glyph.
    const measureNativeShaping = (container: HTMLElement): boolean | null => {
      // The preview shrinks the font itself, so compare in scene pixels rather than CSS pixels.
      const sceneScale = element.getBoundingClientRect().width / width;
      if (!Number.isFinite(sceneScale) || sceneScale <= 0) return null;
      const meter = doc.createElement("span");
      meter.dataset.fxShapeMeasure = "true";
      Object.assign(meter.style, { position: "absolute", left: "0px", top: "0px", visibility: "hidden",
        display: "inline-block", whiteSpace: "pre", font: "inherit" });
      meter.style.fontKerning = "none";
      container.appendChild(meter);
      const setText = (value: string, purpose: string): void => {
        meter.dataset.fxShapeMeasure = purpose;
        meter.textContent = value;
      };
      const readAdvance = (from: number, to: number): number | null => {
        const node = meter.firstChild;
        if (!node) return null;
        const range = doc.createRange();
        range.setStart(node, from);
        range.setEnd(node, to);
        const measured = range.getBoundingClientRect().width / sceneScale;
        return Number.isFinite(measured) && measured >= 0 ? measured : null;
      };
      try {
        const parts = graphemes.slice(0, animatedCount);
        setText(source, "native");
        const nativeAdvances = parts.map((part) => readAdvance(part.index, part.index + part.segment.length));
        for (const [index, part] of parts.entries()) {
          const native = nativeAdvances[index] ?? null;
          setText(part.segment, "grapheme");
          const isolated = readAdvance(0, part.segment.length);
          if (native === null || isolated === null) return null;
          if (Math.abs(native - isolated) > 0.5) return false;
        }
        return true;
      } catch {
        return null;
      } finally {
        meter.remove();
      }
    };
    type GlyphSlot = { value: string; index: number; left: number; top: number; width: number; height: number };
    const measureSlots = (measuredText: HTMLElement,
      runs: TextRun[]): GlyphSlot[] | null => {
      const layerBounds = element.getBoundingClientRect();
      const textBounds = measuredText.getBoundingClientRect();
      const clipBounds = {
        left: Math.max(layerBounds.left, textBounds.left),
        top: Math.max(layerBounds.top, textBounds.top),
        right: Math.min(layerBounds.right, textBounds.right),
        bottom: Math.min(layerBounds.bottom, textBounds.bottom)
      };
      const scaleX = element.offsetWidth > 0 ? layerBounds.width / element.offsetWidth : 1;
      const scaleY = element.offsetHeight > 0 ? layerBounds.height / element.offsetHeight : 1;
      const computedStyle = view?.getComputedStyle(measuredText);
      const fontSize = Number.parseFloat(computedStyle?.fontSize || element.style.fontSize) || 16;
      const computedLineHeight = computedStyle?.lineHeight;
      const lineHeightValue = !computedLineHeight || computedLineHeight === "normal"
        ? element.style.lineHeight : computedLineHeight;
      const parsedLineHeight = Number.parseFloat(lineHeightValue);
      const lineHeight = lineHeightValue.endsWith("px") ? parsedLineHeight
        : lineHeightValue.endsWith("em") ? parsedLineHeight * fontSize
          : lineHeightValue.endsWith("%") ? parsedLineHeight * fontSize / 100
            : Number.isFinite(parsedLineHeight) ? parsedLineHeight * fontSize : fontSize * 1.2;
      const lineBoxHeight = lineHeight * scaleY;
      const clipToleranceX = scaleX;
      const clipToleranceY = scaleY;
      if (![layerBounds.left, layerBounds.top, layerBounds.right, layerBounds.bottom,
        textBounds.left, textBounds.top, textBounds.right, textBounds.bottom, scaleX, scaleY, lineBoxHeight].every(Number.isFinite) ||
        clipBounds.right <= clipBounds.left || clipBounds.bottom <= clipBounds.top || scaleX <= 0 || scaleY <= 0 || lineBoxHeight <= 0) {
        return null;
      }
      const measuredSlots: GlyphSlot[] = [];
      try {
        for (let index = 0; index < graphemes.length; index += 1) {
          const part = graphemes[index]!;
          const partEnd = part.index + part.segment.length;
          const first = runs.find((run) => part.index >= run.start && part.index < run.end);
          const last = runs.find((run) => partEnd > run.start && partEnd <= run.end);
          if (!first || !last) return null;
          const range = doc.createRange();
          range.setStart(first.node, part.index - first.start);
          range.setEnd(last.node, partEnd - last.start);
          const rect = range.getBoundingClientRect();
          if (![rect.left, rect.top, rect.width, rect.height].every(Number.isFinite)) return null;
          const whitespace = /^\s+$/u.test(part.segment);
          if (!whitespace && (rect.width <= 0 || rect.height <= 0)) return null;
          if (!whitespace) {
            // Range boxes include font metrics; use the computed line box for vertical clipping checks.
            const lineTop = rect.top + rect.height / 2 - lineBoxHeight / 2;
            const lineBottom = lineTop + lineBoxHeight;
            if (rect.left < clipBounds.left - clipToleranceX || rect.left + rect.width > clipBounds.right + clipToleranceX ||
              lineTop < clipBounds.top - clipToleranceY || lineBottom > clipBounds.bottom + clipToleranceY) return null;
          }
          measuredSlots.push({ value: part.segment, index,
            left: (rect.left - layerBounds.left) / scaleX, top: (rect.top - layerBounds.top) / scaleY,
            width: Math.max(1, rect.width / scaleX), height: Math.max(1, rect.height / scaleY) });
        }
      } catch {
        return null;
      }
      return measuredSlots;
    };
    const fallbackWithLigatures = (reason: string): null => {
      setLigatures(true);
      return fallback(reason);
    };
    setLigatures(false);
    const slots = measureSlots(text, sourceRuns);
    if (!slots) return fallbackWithLigatures("unsupported");
    const shapingMatches = measureNativeShaping(text);
    if (shapingMatches === null) return fallbackWithLigatures("unsupported");
    if (!shapingMatches) return fallbackWithLigatures("shaping");

    const originalTextShadow = element.style.textShadow;
    const viewport = doc.createElement("div");
    viewport.dataset.fxType = effectName;
    viewport.dataset.fxGraphemeCount = String(graphemes.length);
    viewport.dataset.fxAnimatedGraphemes = String(animatedCount);
    viewport.setAttribute("aria-hidden", "true");
    Object.assign(viewport.style, {
      position: "absolute", inset: "0px", overflow: "hidden", pointerEvents: "none", zIndex: "1",
      color: textStyle?.color || element.style.color || "#fff",
      fontFamily: textStyle?.fontFamily || element.style.fontFamily,
      fontSize: textStyle?.fontSize || element.style.fontSize,
      fontWeight: textStyle?.fontWeight || element.style.fontWeight,
      fontStyle: textStyle?.fontStyle || "normal",
      letterSpacing: textStyle?.letterSpacing || "normal",
      lineHeight: textStyle?.lineHeight || "normal",
      textShadow: originalTextShadow
    });
    const replacementMeasure = doc.createElement("span");
    replacementMeasure.dataset.fxMeasure = "true";
    Object.assign(replacementMeasure.style, {
      position: "absolute", left: "0px", top: "0px", visibility: "hidden", display: "inline-block",
      whiteSpace: "pre", font: "inherit"
    });
    viewport.appendChild(replacementMeasure);
    const replacementWidths = new Map<string, number>();
    const colorAt = (index: number): string => sourceRuns.find((run) => index >= run.start && index < run.end)?.color ?? "";
    let geometryRevision = 0;
    const glyphs: Array<{ element: HTMLElement; content: HTMLElement; slot: typeof slots[number];
      fittedValue: string | null; fittedRevision: number; fittedReplacement: boolean }> = [];
    for (const slot of slots.slice(0, animatedCount)) {
      if (/^\s+$/u.test(slot.value)) continue;
      const glyph = doc.createElement("span");
      const content = doc.createElement("span");
      glyph.dataset.fxGlyph = "true";
      glyph.dataset.fxAnimated = "true";
      content.textContent = slot.value;
      Object.assign(glyph.style, {
        position: "absolute", left: `${String(slot.left)}px`, top: `${String(slot.top)}px`,
        width: `${String(slot.width)}px`, height: `${String(slot.height)}px`, boxSizing: "border-box",
        display: "flex", alignItems: "center", justifyContent: "flex-start", whiteSpace: "pre",
        textAlign: "center", color: colorAt(graphemes[slot.index]!.index) || "inherit", font: "inherit",
        // The slot is the glyph's font box; a matching line height keeps the native baseline rounding.
        lineHeight: `${String(slot.height)}px`
      });
      Object.assign(content.style, { display: "inline-block", whiteSpace: "pre", font: "inherit",
        transformOrigin: "center center" });
      if (textStyle?.webkitTextStroke) glyph.style.webkitTextStroke = textStyle.webkitTextStroke;
      glyph.appendChild(content);
      glyphs.push({ element: glyph, content, slot, fittedValue: null, fittedRevision: -1, fittedReplacement: false });
      viewport.appendChild(glyph);
    }
    const prefix = doc.createElement("span");
    prefix.style.color = "transparent";
    prefix.style.setProperty("-webkit-text-fill-color", "transparent");
    prefix.style.webkitTextStroke = "0px transparent";
    prefix.style.textShadow = "none";
    prefix.textContent = prefixSource;
    const suffixNode = doc.createElement("span");
    for (const run of sourceRuns) {
      if (run.end <= prefixSource.length) continue;
      const value = doc.createTextNode(source.slice(Math.max(run.start, prefixSource.length), run.end));
      if (!run.color) { suffixNode.appendChild(value); continue; }
      const colored = doc.createElement("span");
      colored.style.color = run.color;
      colored.appendChild(value);
      suffixNode.appendChild(colored);
    }
    suffixNode.style.textShadow = originalTextShadow;
    text.replaceChildren(prefix, suffixNode);
    element.style.textShadow = "none";
    element.appendChild(viewport);
    let disposed = false;
    let active = true;
    // A failed measurement stands until the layout changes, so the effect is not measured again with every frame.
    let measureFailed = false;
    const restoreNative = (): void => {
      if (!active) return;
      active = false;
      viewport.remove();
      element.style.textShadow = originalTextShadow;
      text.replaceChildren(...sourceNodes);
    };
    const restoreForFallback = (reason: string): void => {
      element.dataset.fxFallback = reason;
      measureFailed = true;
      restoreNative();
      setLigatures(true);
    };
    const remeasure = (): void => {
      const prefixText = prefix.firstChild;
      if (disposed || !active || !prefixText) return;
      const nextSlots = measureSlots(text, readRuns([prefixText, ...suffixNode.childNodes], 0));
      if (!nextSlots) {
        restoreForFallback("unsupported");
        return;
      }
      const shapingMatches = measureNativeShaping(prefix);
      if (shapingMatches === null) {
        restoreForFallback("unsupported");
        return;
      }
      if (!shapingMatches) {
        restoreForFallback("shaping");
        return;
      }
      for (const glyph of glyphs) {
        const nextSlot = nextSlots[glyph.slot.index];
        if (!nextSlot) {
          restoreForFallback("unsupported");
          return;
        }
        Object.assign(glyph.slot, nextSlot);
        Object.assign(glyph.element.style, {
          left: `${String(glyph.slot.left)}px`, top: `${String(glyph.slot.top)}px`,
          width: `${String(glyph.slot.width)}px`, height: `${String(glyph.slot.height)}px`,
          lineHeight: `${String(glyph.slot.height)}px`
        });
      }
      delete element.dataset.fxFallback;
      geometryRevision += 1;
      replacementWidths.clear();
    };
    const activate = (): void => {
      if (disposed || active || measureFailed) return;
      active = true;
      setLigatures(false);
      text.replaceChildren(prefix, suffixNode);
      element.style.textShadow = "none";
      element.appendChild(viewport);
      remeasure();
    };
    remeasure();
    const layoutChanged = (): void => {
      measureFailed = false;
      remeasure();
    };
    const fonts = (doc as Document & { fonts?: FontFaceSet }).fonts;
    const resizeObserver = view?.ResizeObserver ? new view.ResizeObserver(layoutChanged) : null;
    resizeObserver?.observe(element);
    view?.addEventListener("resize", layoutChanged);
    fonts?.addEventListener("loadingdone", layoutChanged);
    const fontReady = fonts?.ready;
    if (fontReady) void fontReady.then(layoutChanged).catch(() => {});

    const clampUnit = (value: number): number => Math.min(1, Math.max(0, value));
    const hash = (value: string): number => {
      let state = 7919;
      for (let index = 0; index < value.length; index += 1) state = Math.imul(state ^ value.charCodeAt(index), 31) >>> 0;
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      return state >>> 0;
    };
    const symbols = "!#$%&*+-=?";
    const fitReplacement = (glyph: typeof glyphs[number], value: string, replacement: boolean): void => {
      if (glyph.fittedValue === value && glyph.fittedRevision === geometryRevision &&
        glyph.fittedReplacement === replacement) return;
      glyph.content.textContent = value;
      glyph.content.style.transform = "none";
      glyph.element.style.overflow = replacement ? "hidden" : "";
      glyph.element.style.justifyContent = replacement ? "center" : "flex-start";
      if (replacement && value) {
        let width = replacementWidths.get(value);
        if (width === undefined) {
          replacementMeasure.textContent = value;
          const node = replacementMeasure.firstChild;
          if (node) {
            try {
              const range = doc.createRange();
              range.setStart(node, 0);
              range.setEnd(node, value.length);
              const rect = range.getBoundingClientRect();
              const layerBounds = element.getBoundingClientRect();
              const measurementScaleX = element.offsetWidth > 0 ? layerBounds.width / element.offsetWidth : 1;
              width = rect.width / measurementScaleX;
              if ([rect.width, measurementScaleX, width].every(Number.isFinite) &&
                measurementScaleX > 0 && width > 0) replacementWidths.set(value, width);
            } catch { /* The slot's overflow clip contains text if measurement is unavailable. */ }
          }
        }
        if (width !== undefined && width > glyph.slot.width) {
          const fittedScale = Number((glyph.slot.width / width).toFixed(4));
          glyph.content.style.transform = `scaleX(${String(fittedScale)})`;
        }
      }
      glyph.fittedValue = value;
      glyph.fittedRevision = geometryRevision;
      glyph.fittedReplacement = replacement;
    };
    const seek = (elapsedMs: number, live?: LayerWindow | null): boolean => {
      const { localMs, lengthMs, ended, open } = readWindow(elapsedMs, live);
      const duration = fx.type === "wave" ? lengthMs : Math.min(fx.duration_ms as number, lengthMs);
      if (fx.type !== "wave" && localMs >= duration) {
        restoreNative();
        return !open;
      }
      activate();
      if (!active) return !open;
      const progress = clampUnit(localMs / duration);
      const phase = ((localMs / (fx.type === "wave" ? fx.period_ms as number : 1)) % 1) * Math.PI * 2;
      for (const glyph of glyphs) {
        const glyphOrder = fx.direction === "reverse" ? animatedCount - glyph.slot.index - 1 : glyph.slot.index;
        if (fx.type === "split") {
          const reveal = clampUnit(progress * animatedCount - glyphOrder);
          glyph.element.style.opacity = String(Number(reveal.toFixed(4)));
          glyph.element.style.transform = "none";
        } else if (fx.type === "decrypt") {
          const reveal = clampUnit(progress * animatedCount - glyphOrder);
          if (reveal >= 1) fitReplacement(glyph, glyph.slot.value, false);
          else {
            const frame = Math.floor(localMs / 100);
            const symbol = hash(`${layer.id}:${glyph.slot.index}:${frame}`) % symbols.length;
            fitReplacement(glyph, symbols[symbol]!, true);
          }
          glyph.element.style.opacity = "1";
          glyph.element.style.transform = "none";
        } else {
          const directionIndex = fx.direction === "reverse" ? animatedCount - glyph.slot.index - 1 : glyph.slot.index;
          const offset = (phase - directionIndex * Math.PI / 4) % (Math.PI * 2);
          const amplitude = (fx.amplitude_em as number) * (Number.parseFloat(textStyle?.fontSize ?? "16") || 16);
          glyph.element.style.transform = `translateY(${String(Number((Math.sin(offset) * amplitude).toFixed(4)))}px)`;
          glyph.element.style.opacity = "1";
        }
      }
      return fx.type === "wave" && ended;
    };
    return {
      seek,
      dispose() {
        disposed = true;
        resizeObserver?.disconnect();
        view?.removeEventListener("resize", layoutChanged);
        fonts?.removeEventListener("loadingdone", layoutChanged);
        restoreNative();
      }
    };
  }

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
    const seek = (elapsedMs: number, live?: LayerWindow | null): boolean => {
      const sample = readPhase(elapsedMs, period, live);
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
    const seek = (elapsedMs: number, live?: LayerWindow | null): boolean => {
      const sample = readPhase(elapsedMs, period, live);
      const translate = direction === "reverse" ? -sample.phase * 50 : -50 + sample.phase * 50;
      sheet.style.transform = `translateX(${String(Number(translate.toFixed(4)))}%)`;
      sheet.dataset.fxPhase = String(sample.phase);
      return sample.settled;
    };
    return { seek, dispose() { viewport.remove(); } };
  }
  if (layer.type === "shape" && effectName === "particles") {
    const width = scene.canvas.w * layer.w / 100;
    const height = scene.canvas.h * layer.h / 100;
    const inset = Number.parseFloat(element.style.borderWidth) || 0;
    const outerRadius = element.style.borderRadius || "0px";
    const innerRadius = outerRadius.endsWith("px")
      ? `${String(Math.max(0, (Number.parseFloat(outerRadius) || 0) - inset))}px`
      : outerRadius;
    const canvas = doc.createElement("canvas");
    const viewport = doc.createElement("div");
    viewport.dataset.fxType = "particles";
    viewport.setAttribute("aria-hidden", "true");
    Object.assign(viewport.style, {
      position: "absolute", inset: "0px", overflow: "hidden", pointerEvents: "none",
      borderRadius: innerRadius, zIndex: "1"
    });
    Object.assign(canvas.style, { display: "block", width: "100%", height: "100%" });
    const scale = Math.min(1, Math.sqrt(maxParticleCanvasPixels / Math.max(1, width * height)));
    canvas.width = Math.max(1, Math.floor(width * scale));
    canvas.height = Math.max(1, Math.floor(height * scale));
    let context: CanvasRenderingContext2D | null = null;
    try { context = canvas.getContext("2d"); }
    catch { context = null; }
    if (!context) return fallback("missing_canvas_context");
    const color = fx.color as string;
    const count = fx.count as number;
    const period = fx.period_ms as number;
    const direction = fx.direction === "down" ? 1 : -1;
    const stableUnit = (value: string): number => {
      let seed = 7919;
      for (let index = 0; index < value.length; index += 1) seed = Math.imul(seed ^ value.charCodeAt(index), 31) >>> 0;
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return (seed >>> 0) / (2 ** 32);
    };
    const particles = Array.from({ length: count }, (_, index) => ({
      x: stableUnit(`${layer.id}:${index}:x`),
      y: stableUnit(`${layer.id}:${index}:y`),
      radius: 0.7 + stableUnit(`${layer.id}:${index}:size`) * 1.1
    }));
    viewport.appendChild(canvas);
    element.appendChild(viewport);
    const seek = (elapsedMs: number, live?: LayerWindow | null): boolean => {
      const sample = readPhase(elapsedMs, period, live);
      const pixelScaleX = canvas.width / width;
      const pixelScaleY = canvas.height / height;
      context!.clearRect(0, 0, canvas.width, canvas.height);
      context!.fillStyle = color;
      for (const particle of particles) {
        const rawY = particle.y + direction * sample.phase;
        const y = ((rawY % 1) + 1) % 1;
        const x = particle.x * canvas.width;
        const centerY = y * canvas.height;
        const radius = particle.radius * Math.min(pixelScaleX, pixelScaleY);
        context!.beginPath();
        context!.arc(x, centerY, radius, 0, Math.PI * 2);
        context!.fill();
      }
      viewport.dataset.fxPhase = String(sample.phase);
      return sample.settled;
    };
    return {
      seek,
      dispose() {
        canvas.width = 0;
        canvas.height = 0;
        viewport.remove();
      }
    };
  }
  return fallback("unsupported");
}

export const RENDER_SCENE_EFFECTS: RenderSceneEffects = {
  factory: createLayerEffectFactory,
  catalogue: EFFECT_RENDERER_CATALOGUE,
  validate: validateLayerFx,
  maxCssSurfacePixels: MAX_CSS_EFFECT_SURFACE_PIXELS,
  maxParticleCanvasPixels: MAX_PARTICLE_CANVAS_PIXELS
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

export function overlayCanReload(hasActivePlayback: boolean, pendingObsReturns: number,
  hasActiveTopfiJob = false): boolean {
  return !hasActivePlayback && pendingObsReturns <= 0 && !hasActiveTopfiJob;
}

export function createOverlayReloadGuard(canReloadNow: () => boolean, reloadAfterGuard: () => void,
  schedule: (callback: () => void) => ReturnType<typeof setTimeout> = (callback) => setTimeout(callback, 0),
  cancel: (timer: ReturnType<typeof setTimeout>) => void = (timer) => clearTimeout(timer)) {
  let deferredReload: (() => void) | null = null;
  let deferredCspReload = false;
  let reloadCheckTimer: ReturnType<typeof setTimeout> | null = null;
  const attemptDeferredReload = () => {
    if ((!deferredReload && !deferredCspReload) || reloadCheckTimer !== null) return;
    reloadCheckTimer = schedule(() => {
      reloadCheckTimer = null;
      if (!canReloadNow()) return;
      if (deferredReload) {
        const reload = deferredReload;
        deferredReload = null;
        reload();
        return;
      }
      if (deferredCspReload) {
        deferredCspReload = false;
        reloadAfterGuard();
      }
    });
  };
  const requestSafeReload = (reload: () => void) => {
    if (deferredReload) return;
    deferredReload = reload;
    attemptDeferredReload();
  };
  const requestCspReload = () => {
    deferredCspReload = true;
    attemptDeferredReload();
  };
  const cancelCspReload = () => {
    deferredCspReload = false;
    if (!deferredReload && reloadCheckTimer !== null) {
      cancel(reloadCheckTimer);
      reloadCheckTimer = null;
    }
  };
  return { attemptDeferredReload, requestSafeReload, requestCspReload, cancelCspReload };
}

export function createOverlayTopfiExpectation(onExpire: () => void,
  schedule: (callback: () => void, delay?: number) => ReturnType<typeof setTimeout> = (callback, delay = 0) => setTimeout(callback, delay),
  cancel: (timer: ReturnType<typeof setTimeout>) => void = (timer) => clearTimeout(timer),
  now: () => number = Date.now) {
  let expectation: { event_id: string; job_id: string | null; deadline_at?: number } | null = null;
  let expiryTimer: ReturnType<typeof setTimeout> | null = null;
  let generation = 0;
  const clearTimer = () => {
    if (expiryTimer !== null) cancel(expiryTimer);
    expiryTimer = null;
  };
  return {
    get: () => expectation,
    set: (value: { event_id: string; job_id: string | null; deadline_at?: number }) => {
      generation++;
      clearTimer();
      expectation = value;
      if (!Number.isSafeInteger(value.deadline_at)) return;
      const currentGeneration = generation;
      expiryTimer = schedule(() => {
        if (generation !== currentGeneration) return;
        expiryTimer = null;
        expectation = null;
        onExpire();
      }, Math.max(0, value.deadline_at! - now()));
    },
    clear: () => {
      generation++;
      clearTimer();
      expectation = null;
    }
  };
}

interface OverlayTopfiRuntimeState {
  version: number;
  cspOrigin: string;
  expectedOrigin: string;
  frame: HTMLIFrameElement | null;
  canvas: HTMLElement | null;
  scene: CanvasSize;
  pendingSrc?: string | null;
  sourceVisible?: boolean;
  sourceActive?: boolean;
}

/** Sets `sichtbar` in the fragment and leaves every other parameter untouched; an unreported OBS state counts as visible. */
export function overlayTopfiSource(src: string,
  state: Pick<OverlayTopfiRuntimeState, "sourceVisible" | "sourceActive">): string {
  const value = state.sourceVisible !== false && state.sourceActive !== false ? "1" : "0";
  const hashAt = src.indexOf("#");
  const params = hashAt < 0 ? [] : src.slice(hashAt + 1).split("&").filter((param) => param !== "");
  const index = params.findIndex((param) => param.startsWith("sichtbar="));
  if ((index < 0 ? "sichtbar=1" : params[index]) === `sichtbar=${value}`) return src;
  params.splice(index < 0 ? params.length : index, 1, `sichtbar=${value}`);
  return `${hashAt < 0 ? src : src.slice(0, hashAt)}#${params.join("&")}`;
}

export function overlayApplyTopfiVisibility(type: string, detail: unknown, state: OverlayTopfiRuntimeState): void {
  if (!detail || typeof detail !== "object") return;
  const { visible, active } = detail as { visible?: unknown; active?: unknown };
  if (type === "obsSourceVisibleChanged" && typeof visible === "boolean") state.sourceVisible = visible;
  else if (type === "obsSourceActiveChanged" && typeof active === "boolean") state.sourceActive = active;
  else return;
  if (!state.frame) return;
  const src = overlayTopfiSource(state.frame.src, state);
  if (state.frame.src !== src) state.frame.src = src;
}

/** Puts the widget back into a page that was loaded with one, with the same elements as `renderOverlayHtml`. */
export function overlayCreateTopfiFrame(src: string, state: OverlayTopfiRuntimeState): void {
  const canvas = document.createElement("div");
  canvas.id = "topfi-canvas";
  canvas.style.width = `${state.scene.w}px`;
  canvas.style.height = `${state.scene.h}px`;
  const frame = document.createElement("iframe");
  frame.id = "topfi";
  frame.setAttribute("title", "Topfi");
  frame.setAttribute("allow", "autoplay");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.src = overlayTopfiSource(src, state);
  canvas.appendChild(frame);
  document.body.insertBefore(canvas, document.body.firstChild);
  state.frame = frame;
  state.canvas = canvas;
}

export function overlayApplyTopfiConfig(value: unknown, state: OverlayTopfiRuntimeState,
  resizeTopfi: () => void, requestReload: () => void, cancelReload: () => void = () => {},
  hasActiveTopfiJob = false): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const config = value as { version?: unknown; src?: unknown; scene?: unknown };
  if (!Number.isSafeInteger(config.version) || (config.version as number) < 0 ||
      !config.scene || typeof config.scene !== "object" || Array.isArray(config.scene)) return false;
  const scene = config.scene as { w?: unknown; h?: unknown };
  if (!Number.isSafeInteger(scene.w) || (scene.w as number) < 200 || (scene.w as number) > 4_096 ||
      !Number.isSafeInteger(scene.h) || (scene.h as number) < 200 || (scene.h as number) > 4_096) return false;
  if ((config.version as number) < state.version) return false;
  let nextUrl: URL | null = null;
  if (config.src !== null) {
    if (typeof config.src !== "string" || config.src.length > 16_384) return false;
    try { nextUrl = new URL(config.src); } catch { return false; }
    if (nextUrl.protocol !== "https:" || nextUrl.username || nextUrl.password) return false;
  }

  state.version = config.version as number;
  state.scene = { w: scene.w as number, h: scene.h as number };
  if (state.canvas) {
    state.canvas.style.width = `${state.scene.w}px`;
    state.canvas.style.height = `${state.scene.h}px`;
  }
  resizeTopfi();
  if (!nextUrl) {
    cancelReload();
    if (hasActiveTopfiJob && state.frame) {
      state.pendingSrc = null;
      return true;
    }
    state.pendingSrc = undefined;
    state.expectedOrigin = "";
    state.frame?.remove();
    state.canvas?.remove();
    state.frame = null;
    state.canvas = null;
    return true;
  }
  if (nextUrl.origin !== state.cspOrigin) {
    state.pendingSrc = undefined;
    requestReload();
    return true;
  }
  cancelReload();
  state.expectedOrigin = nextUrl.origin;
  if (!state.frame) {
    state.pendingSrc = undefined;
    overlayCreateTopfiFrame(nextUrl.href, state);
    resizeTopfi();
    return true;
  }
  const currentUrl = new URL(state.frame.src);
  const replacesDocument = nextUrl.origin !== currentUrl.origin || nextUrl.pathname !== currentUrl.pathname ||
    nextUrl.search !== currentUrl.search;
  if (hasActiveTopfiJob && replacesDocument) state.pendingSrc = nextUrl.href;
  else {
    state.pendingSrc = undefined;
    const nextSrc = overlayTopfiSource(nextUrl.href, state);
    if (state.frame.src !== nextSrc) state.frame.src = nextSrc;
  }
  return true;
}

export function overlayFlushTopfiConfig(state: OverlayTopfiRuntimeState): void {
  if (state.pendingSrc === undefined) return;
  const pendingSrc = state.pendingSrc;
  state.pendingSrc = undefined;
  if (pendingSrc === null) {
    state.expectedOrigin = "";
    state.frame?.remove();
    state.canvas?.remove();
    state.frame = null;
    state.canvas = null;
    return;
  }
  if (!state.frame) return;
  state.expectedOrigin = new URL(pendingSrc).origin;
  const nextSrc = overlayTopfiSource(pendingSrc, state);
  if (state.frame.src !== nextSrc) state.frame.src = nextSrc;
}

/**
 * Ob die Seite fremde Seiten einbetten darf. OBS gibt jedem Rahmen `window.obsstudio` und prüft dessen Aufrufe nur gegen
 * die Seitenberechtigungen der Browserquelle: Über Stufe 1, „Lesezugriff auf OBS-Statusinformation“, könnte eine fremde
 * Seite mehr als lesen. `decide` läuft genau einmal, ohne OBS noch im selben Schritt; ohne Antwort in 2 s heißt es nein.
 */
export function overlayWebPagesAllowed(obsstudio: unknown, decide: (allowed: boolean) => void): void {
  if (obsstudio === undefined) {
    decide(true);
    return;
  }
  let decided = false;
  const settle = (level: unknown): void => {
    if (decided) return;
    decided = true;
    clearTimeout(timer);
    decide(level === 0 || level === 1);
  };
  const timer = setTimeout(() => settle(null), 2_000);
  try { (obsstudio as { getControlLevel: (answer: (level: unknown) => void) => void }).getControlLevel(settle); }
  catch { settle(null); }
}

function socketClientRuntime(): string {
  return `const createSocketClient=(token,route,handlers)=>{
    let socket=null,retry=0,failures=0,stopped=false,reloadRequested=false,reconnectTimer=null,heartbeatTimer=null,watchdogTimer=null,stableTimer=null;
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
    const performReload=()=>{
      if(stopped||reloadRequested)return;
      reloadRequested=true;stopped=true;clearTimers();
      if(reconnectTimer!==null)clearTimeout(reconnectTimer);reconnectTimer=null;location.reload();
    };
    const requestReload=(markerRequired=false)=>{
      if(stopped||reloadRequested)return;const marked=markReload();if(markerRequired&&!marked)return;
      if(handlers.beforeReload)handlers.beforeReload(performReload);else performReload();
    };
    const ping=()=>{
      if(!socket||socket.readyState!==WebSocket.OPEN)return;
      if(Date.now()-lastPong>45000){try{socket.close(4000,'heartbeat_timeout');}catch{}return;}
      try{socket.send('ping');}catch{try{socket.close();}catch{}}
    };
    const checkPong=()=>{if(socket&&socket.readyState===WebSocket.OPEN&&Date.now()-lastPong>45000){try{socket.close(4000,'heartbeat_timeout');}catch{}}};
    // Fragt, ob es die Seite noch gibt. Nur die erste Nachfrage darf neu laden oder das Verbinden beenden. Die übrigen melden
    // allein das 404, und nur, solange die Seite nicht wieder verbunden ist.
    const probeReload=async(mayReload)=>{
      if(stopped)return;
      try{
        const response=await fetch(location.href,{cache:'no-store'});
        if(response.status===404){
          if(mayReload)stopped=true;else if(socket&&socket.readyState===WebSocket.OPEN)return;
          if(handlers.onGone)handlers.onGone();return;
        }
        if(!mayReload)return;
        if(response.status===200)requestReload(true);
      }catch{}
    };
    const scheduleRetry=()=>{
      if(stopped||reconnectTimer!==null)return;
      failures++;if(failures%5===0)void probeReload(failures===5&&!hasMarker());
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
        const ended=event.code===1008&&(event.reason==='link_rotated'||event.reason==='channel_suspended');
        clearTimers();if(socket===current)socket=null;if(handlers.onClose)handlers.onClose(event,ended);
        if(ended){stopped=true;return;}
        scheduleRetry();
      });
      current.addEventListener('error',()=>{try{current.close();}catch{}});
    };
    connect();
    return {send,requestReload:()=>requestReload(),requestReloadNow:()=>{if(stopped||reloadRequested)return;markReload();performReload();},stop:()=>{stopped=true;clearTimers();if(reconnectTimer!==null)clearTimeout(reconnectTimer);try{socket&&socket.close();}catch{}}};
  };`;
}

function overlayScript(token: string, topfi: { expectedOrigin: string; scene: CanvasSize; version: number } | null,
  renderedAt: number): string {
  const topfiConfig = safeScriptJson(JSON.stringify({
    cspOrigin: topfi?.expectedOrigin ?? "", expectedOrigin: topfi?.expectedOrigin ?? "",
    scene: topfi?.scene ?? { w: 1920, h: 1080 }, version: topfi?.version ?? 0
  }));
  return `(()=>{
    const token=${safeScriptJson(token)};
    const __name=(fn,name)=>{try{Object.defineProperty(fn,'name',{value:name,configurable:true});}catch{}return fn;};
    const overlayTiming=${overlayTiming.toString()};
    const lateWaitUntil=${lateWaitUntil.toString()};
    const voiceTransition=${voiceTransition.toString()};
    const voicePartsNext=${voicePartsNext.toString()};
    const voicePartsEnd=${voicePartsEnd.toString()};
    const overlayAnimationStyle=${overlayAnimationStyle.toString()};
    const overlayCanFinish=${overlayCanFinish.toString()};
    const videoStartReady=${videoStartReady.toString()};
    const readVideoTrim=${readVideoTrim.toString()};
    const overlayPlacement=${overlayPlacement.toString()};
    const overlaySceneFit=${overlaySceneFit.toString()};
    const createLayerEffectFactory=${createLayerEffectFactory.toString()};
    const validateLayerFx=${validateLayerFx.toString()};
    const overlayCanReload=${overlayCanReload.toString()};
    const createOverlayReloadGuard=${createOverlayReloadGuard.toString()};
    const createOverlayTopfiExpectation=${createOverlayTopfiExpectation.toString()};
    const overlayTopfiSource=${overlayTopfiSource.toString()};
    const overlayApplyTopfiVisibility=${overlayApplyTopfiVisibility.toString()};
    const overlayCreateTopfiFrame=${overlayCreateTopfiFrame.toString()};
    const overlayApplyTopfiConfig=${overlayApplyTopfiConfig.toString()};
    const overlayFlushTopfiConfig=${overlayFlushTopfiConfig.toString()};
    const EFFECT_RENDERER_CATALOGUE=JSON.parse(${safeScriptJson(JSON.stringify(EFFECT_RENDERER_CATALOGUE))});
    const effectOptions={factory:createLayerEffectFactory,catalogue:EFFECT_RENDERER_CATALOGUE,validate:validateLayerFx,maxCssSurfacePixels:${MAX_CSS_EFFECT_SURFACE_PIXELS},maxParticleCanvasPixels:${MAX_PARTICLE_CANVAS_PIXELS}};
    const renderScene=${renderScene.toString()};
    const obsAuthentication=${obsAuthentication.toString()};
    const renderWidgets=${renderWidgets.toString()};
    const renderWidgetData=${renderWidgetData.toString()};
    const clearWidgets=${clearWidgets.toString()};
    const overlayWebPagesAllowed=${overlayWebPagesAllowed.toString()};
    const textImageAt=${textImageAt.toString()};
    const textImageSize=${textImageSize.toString()};
    // Einmal gefragt, bevor es einen fremden Rahmen gibt; null, solange die Antwort aussteht. So lange wartet das erste hello.
    let webPages=null,waitingHello=null;
    overlayWebPagesAllowed(globalThis.obsstudio,allowed=>{webPages=allowed;const hello=waitingHello;waitingHello=null;if(hello)hello();});
    const root=document.getElementById('root');
    const canvas=document.getElementById('canvas');
    const topfiState=JSON.parse(${topfiConfig});
    topfiState.frame=document.getElementById('topfi');topfiState.canvas=document.getElementById('topfi-canvas');
    let client=null,pendingDone=null,canvasSize={w:1920,h:1080},canvasPlace=null,active=null,topfiExpectation=null,pendingObsReturns=0;
    const canReloadNow=()=>overlayCanReload(active!==null,pendingObsReturns,topfiExpectation!==null);
    const reloadGuard=createOverlayReloadGuard(canReloadNow,()=>client&&client.requestReloadNow());
    const {attemptDeferredReload,requestSafeReload,requestCspReload,cancelCspReload}=reloadGuard;
    const topfiExpectationDeadline=createOverlayTopfiExpectation(()=>{topfiExpectation=null;overlayFlushTopfiConfig(topfiState);attemptDeferredReload();});
    const resizeTopfi=()=>{if(!topfiState.canvas)return;const fit=Math.min(innerWidth/topfiState.scene.w,innerHeight/topfiState.scene.h);topfiState.canvas.style.transform='translate(-50%,-50%) scale('+fit+')';};
    const applyTopfiConfig=(value)=>overlayApplyTopfiConfig(value,topfiState,resizeTopfi,requestCspReload,cancelCspReload,topfiExpectation!==null);
    addEventListener('resize',resizeTopfi);resizeTopfi();
    const obsSettings=(()=>{try{const fragment=new URLSearchParams(location.hash.slice(1));const raw=fragment.get('obs');if(!raw)return null;const endpoint=new URL('ws://'+raw);if(endpoint.username||endpoint.password||endpoint.pathname!=='/'||endpoint.search||endpoint.hash)return null;return{url:endpoint.href,password:fragment.get('pw')||''};}catch{return null;}})();
    const send=(value)=>{
      if(client&&client.send(value))return true;
      if(value&&value.t==='done')pendingDone=value;
      return false;
    };
    const stringField=(data,key)=>data[key]===undefined||(typeof data[key]==='string'&&data[key].length<=256);
    const handleTopfiMessage=(event)=>{
      if(event.origin!==topfiState.expectedOrigin)return;
      if(!topfiState.frame||event.source!==topfiState.frame.contentWindow)return;
      const data=event.data;
      const types=['ready','offline','accepted','speaking','done','discarded'];
      if(!data||typeof data!=='object'||Array.isArray(data)||data.source!=='topfi'||data.version!==1||!types.includes(data.type))return;
      if(!stringField(data,'job_id')||!stringField(data,'event_id')||!stringField(data,'reason'))return;
      if(data.duration_ms!==undefined&&(!Number.isSafeInteger(data.duration_ms)||data.duration_ms<0))return;
      if(data.latest_end_at!==undefined&&(typeof data.latest_end_at!=='string'||!Number.isFinite(Date.parse(data.latest_end_at))))return;
      if(data.type==='discarded'&&typeof data.sent_to_widget!=='boolean')return;
      if(['accepted','speaking','done','discarded'].includes(data.type)){
        if(!topfiExpectation||data.event_id!==topfiExpectation.event_id||
          (topfiExpectation.job_id!==null&&data.job_id!==topfiExpectation.job_id))return;
      }
      if(client){const relay={t:'topfi_msg',type:data.type};for(const key of ['job_id','event_id','duration_ms','latest_end_at','reason','sent_to_widget'])if(data[key]!==undefined)relay[key]=data[key];client.send(relay);}
    };
    if(topfiState.frame)window.addEventListener('message',handleTopfiMessage);
    for(const type of ['obsSourceVisibleChanged','obsSourceActiveChanged'])addEventListener(type,event=>overlayApplyTopfiVisibility(type,event.detail,topfiState));
      const changeObsScene=(message)=>{
      if(!obsSettings){send({t:'fx_result',id:message.id,ok:false,error:'obs_not_configured'});return;}
      let socket;let settled=false;let acknowledged=false;let returning=false;let returnDelayTimer=null;let returnTimer=null;let returnPending=false;let returnSettled=false;let requestId='aw-'+message.id;
      returnPending=!!(message.return_scene&&Number.isSafeInteger(message.after_ms)&&message.after_ms>=0);if(returnPending)pendingObsReturns++;
      const settleReturn=()=>{if(!returnPending||returnSettled)return;returnSettled=true;pendingObsReturns--;attemptDeferredReload();};
      const fail=(error)=>{if(settled)return;settled=true;settleReturn();send({t:'fx_result',id:message.id,ok:false,error});try{socket&&socket.close();}catch{}};
      const timer=setTimeout(()=>fail('obs_timeout'),2600);
      try{socket=new WebSocket(obsSettings.url);}catch{clearTimeout(timer);fail('obs_unavailable');return;}
      socket.onerror=()=>{if(acknowledged){try{socket.close();}catch{}}else fail('obs_unavailable');};
      socket.onclose=()=>{if(returnPending){if(returnDelayTimer!==null)clearTimeout(returnDelayTimer);if(returnTimer!==null)clearTimeout(returnTimer);settleReturn();}if(!acknowledged)fail('obs_disconnected');};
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
          if(returning){if(returnTimer!==null)clearTimeout(returnTimer);try{socket.close();}catch{}settleReturn();return;}
          if(!status||status.result!==true){fail(status&&status.comment?'obs_rejected':'obs_request_failed');return;}
          if(!acknowledged){acknowledged=true;settled=true;send({t:'fx_result',id:message.id,ok:true});}
          if(message.return_scene&&Number.isSafeInteger(message.after_ms)&&message.after_ms>=0){
            returning=true;requestId='aw-return-'+message.id;returnDelayTimer=setTimeout(()=>{returnDelayTimer=null;try{socket.send(JSON.stringify({op:6,d:{requestType:'SetCurrentProgramScene',requestId,requestData:{sceneName:message.return_scene}}}));returnTimer=setTimeout(()=>{try{socket.close();}catch{}settleReturn();},2600);}catch{try{socket.close();}catch{}settleReturn();}},Math.min(10*60*1000,message.after_ms));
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
    addEventListener('resize',()=>{sizeCanvas(canvasSize,canvasPlace);resizeTopfi();});sizeCanvas(canvasSize,null);
    // hide_at is server time, and the clock of this computer may be wrong. The page therefore counts on from the time the
    // server rendered it; that lags by the loading time, so a widget never disappears too early.
    // It also lags after the computer has slept. Each message about the widgets names the server time, which sets the clock
    // forward, never back.
    const pageRenderedAt=${renderedAt},pageStartedAt=performance.now();
    let clockAhead=0;
    const serverNow=()=>pageRenderedAt+performance.now()-pageStartedAt+clockAhead;
    const widgetLayer=document.getElementById('widgets');
    let widgetScene=canvasSize,widgetTimer=null;
    const sizeWidgets=()=>{
      const fit=overlaySceneFit({width:innerWidth,height:innerHeight},widgetScene);
      widgetLayer.style.width=widgetScene.w+'px';widgetLayer.style.height=widgetScene.h+'px';
      widgetLayer.style.transform='translate('+fit.left+'px,'+fit.top+'px) scale('+fit.scale+')';
    };
    addEventListener('resize',sizeWidgets);sizeWidgets();
    // Removes what is due, shows the entry whose turn it is, and waits for the next change, with or without a connection.
    // Never longer than an hour: a timer beyond 2^31-1 ms fires at once, and hide_at can be years away.
    const hideDueWidgets=()=>{
      if(widgetTimer!==null)clearTimeout(widgetTimer);widgetTimer=null;
      const now=serverNow();let next=now+60*60*1000;
      for(const element of [...widgetLayer.children]){
        const hideAt=Number(element.dataset.hideAt);
        if(hideAt<=now){element.remove();continue;}
        for(const at of [hideAt,element.showWidgetAt?.(now)])if(at>now&&at<next)next=at;
      }
      if(widgetLayer.children.length>0)widgetTimer=setTimeout(hideDueWidgets,Math.ceil(next-now));
    };
    const dropWidgets=()=>{clearWidgets(widgetLayer);hideDueWidgets();};
    const showWidgets=(scene,items,now)=>{
      if(!scene||!(scene.w>0)||!(scene.h>0)||!Array.isArray(items))return;
      widgetScene={w:scene.w,h:scene.h};sizeWidgets();
      if(Number.isFinite(now))clockAhead+=Math.max(0,now-serverNow());
      renderWidgets(widgetLayer,widgetScene,items,serverNow(),{at:textImageAt,size:textImageSize},
        webPages?{blockedOrigin:topfiState.cspOrigin||null}:null);hideDueWidgets();
    };
    const later=(playing,callback,atMs)=>{const remaining=Math.max(0,atMs-(performance.now()-playing.playbackStartedAt));const timer=setTimeout(()=>{playing.timers=playing.timers.filter(item=>item!==timer);if(active===playing)callback();},remaining);playing.timers.push(timer);return timer;};
    const dropEntrance=(playing,state)=>{
      if(state.pendingEntranceTimer!==null){clearTimeout(state.pendingEntranceTimer);playing.timers=playing.timers.filter(item=>item!==state.pendingEntranceTimer);state.pendingEntranceTimer=null;}
      if(state.pendingEntranceFrame!==null){cancelAnimationFrame(state.pendingEntranceFrame);state.pendingEntranceFrame=null;}
    };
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
          dropEntrance(playing,state);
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
    const readyEvents=['canplay','error','seeked','loadedmetadata','durationchange'];
    const endWait=(playing)=>{
      if(!playing.waiting)return false;playing.waiting=false;clearTimeout(playing.waitTimer);
      for(const video of playing.media)for(const type of readyEvents)video.removeEventListener(type,playing.onReady);
      canvas.style.visibility='';return true;
    };
    const teardown=(playing)=>{
      active=null;endWait(playing);if(playing.voice)playing.voice.release();if(playing.endLateWait)playing.endLateWait();if(playing.releaseVideo)playing.releaseVideo();for(const timer of playing.timers)clearTimeout(timer);
      if(playing.effectFrame){cancelAnimationFrame(playing.effectFrame);playing.effectFrame=0;}
      playing.rendered.disposeEffects();
      for(const media of playing.media){try{media.pause();media.removeAttribute('src');media.load();}catch{}}
      try{playing.sound&&playing.sound.pause();playing.tts&&playing.tts.pause();}catch{}
      for(const voice of playing.voices)stopVoice(voice);
      canvas.replaceChildren();
    };
    const finish=(playing,reason)=>{
      if(active!==playing)return;teardown(playing);const done={t:'done',id:playing.id,delivery_id:playing.deliveryId,reason};
      if(!send(done))pendingDone=done;else pendingDone=null;
      attemptDeferredReload();
    };
    const discard=(playing)=>{if(active!==playing)return;teardown(playing);attemptDeferredReload();};
    const maybeFinish=(playing)=>{if(overlayCanFinish(playing.visualComplete,playing.pendingAudio))finish(playing,'ok');};
    const completeVisual=(playing)=>{
      if(playing.visualComplete)return;
      for(const media of playing.media){try{media.pause();media.removeAttribute('src');media.load();}catch{}}
      if(active===playing){playing.rendered.disposeEffects();canvas.replaceChildren();}playing.visualComplete=true;maybeFinish(playing);
    };
    const playAudio=(url,volume,onFinish,limit)=>{
      const audio=new Audio(url);let settled=false;const complete=()=>{if(settled)return;settled=true;onFinish();};
      audio.volume=Math.max(0,Math.min(1,volume));audio.preload='auto';audio.addEventListener('ended',complete,{once:true});audio.addEventListener('error',complete,{once:true});audio.play().catch(complete);if(limit)limit(()=>{try{audio.pause();}catch{}complete();});return audio;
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
    const startsLate=(layer)=>layer.geometry.start==='after_voice';
    const elapsedIn=(playing)=>performance.now()-playing.playbackStartedAt;
    const showSpeaking=(playing,visibility)=>{for(const layer of playing.layers)if(layer.type==='speaking')layer.element.style.visibility=visibility;};
    const videoOf=(playing,layer)=>playing.media.find(video=>video.parentElement===layer.element);
    // Nur Szenen mit Sprachteilen fragen, ob play() abgelehnt wurde.
    const playVideo=(playing,video)=>{video.play().catch(()=>{if(playing.onPlayRejected)playing.onPlayRejected(video);});};
    const noExit={delay_ms:0,duration_ms:0};
    const playAlert=(message)=>{
      if(active)finish(active,'stopped');const scene=message.scene;if(!scene||!scene.canvas||!Array.isArray(scene.layers))return;
      // Without a voice nothing waits for one: the scene then plays without an order.
      const receivedAt=performance.now(),order=scene.after_voice&&scene.tts&&scene.tts.url?scene.after_voice:null;
      // Sprachteile nach tts.order; eine solche Szene hat kein after_voice.
      const spoken=!order&&scene.voice_order&&scene.voice_order.parts.length>0&&scene.tts&&scene.tts.url?scene.voice_order:null;
      const afterPart=spoken&&spoken.parts[0].at==='before'&&spoken.plan.video?spoken.plan.video.layers:[];
      // Ebenen, die nicht mit der Uhr starten: nach der Sprachausgabe oder als Video nach einem Teil davor.
      const isHeld=(layer)=>(order||spoken)&&startsLate(layer)||afterPart.includes(layer.geometry.id);
      const startWait=Number.isFinite(scene.start_wait_ms)?Math.max(0,Math.min(2000,scene.start_wait_ms)):null;
      sizeCanvas(scene.canvas,scene.place);const playing={id:message.id,deliveryId:message.delivery_id,scene,media:[],layers:[],timers:[],sound:null,stopSound:null,tts:null,rendered:null,effectFrame:0,lastEffectFrame:-Infinity,visualComplete:false,waiting:false,waitTimer:null,onReady:null,voice:null,voices:[],lateVideos:[],windows:null,endLateWait:null,releaseVideo:null,onPlayRejected:null,pendingAudio:(scene.sound&&scene.sound.url?1:0)+(scene.tts&&scene.tts.url?1:0)};active=playing;
      const rendered=renderScene(canvas,scene,{canvasHeight:canvasSize.h,autoplay:startWait===null,holdLate:order!==null||spoken!==null},effectOptions);playing.rendered=rendered;playing.media=rendered.media;playing.layers=rendered.layers;playing.animationStates=new Map(playing.layers.map(layer=>[layer.element,{exitStarted:false,pendingEntranceTimer:null,pendingEntranceFrame:null}]));
      if(order||spoken){
        // Real window of each layer for the effects; the times that are still open follow in playVoiceOrder or playVoiceParts.
        playing.windows=new Map(playing.layers.map(layer=>[layer.geometry.id,isHeld(layer)?null:{startMs:0,exitStartMs:null,endMs:null}]));
        playing.rendered={...rendered,seekEffects:(ms)=>rendered.seekEffects(ms,(id)=>playing.windows.get(id)??null)};
        playing.lateVideos=playing.media.filter(video=>playing.layers.some(layer=>isHeld(layer)&&layer.element===video.parentElement));
        // Der erste Teil kommt immer aus tts.url: Nur diese Adresse erneuert auch ein älterer Worker beim Replay.
        if(spoken)playing.voices=spoken.parts.map((part,index)=>loadVoice(playing,index===0?scene.tts.url:part.url));
        else{playing.voice=loadVoice(playing,scene.tts.url);playing.tts=playing.voice.audio;}
      }
      const visible=Number.isSafeInteger(scene.visible_ms)?Math.max(0,Math.min(60000,scene.visible_ms)):Math.max(0,scene.visual_ms||0);
      const deadline=Number.isSafeInteger(message.deadline_ms)?Math.max(0,Math.min(60000,message.deadline_ms)):visible;
      // Scene time at which sound and speech end at the latest and count as finished; only scenes with a start reserve.
      const audioEnd=Number.isSafeInteger(scene.audio_end_ms)?Math.max(0,Math.min(60000,scene.audio_end_ms)):null;
      const soundMs=scene.sound&&Number.isFinite(scene.sound.ms)?Math.max(0,Math.min(60000,scene.sound.ms)):null;
      const soundEnd=soundMs===null?audioEnd:audioEnd===null?soundMs:Math.min(soundMs,audioEnd);
      const begin=()=>{
        playing.playbackStartedAt=performance.now();seekEffects(playing);
        for(const layer of playing.layers)if(!isHeld(layer))animate(playing,layer.element,layer.geometry.enter,true,layer.opacity,layer.geometry,0);
        for(const video of playing.media){if(playing.lateVideos.includes(video))continue;if(video.getAttribute('data-trim-error')==='empty')continue;if(startWait!==null||!video.muted)playVideo(playing,video);}
        // With an order the sound ends with the picture; sound.ms and audio_end_ms hold only the planned end.
        if(scene.sound&&scene.sound.url)playing.sound=playAudio(scene.sound.url,scene.volume,()=>{playing.pendingAudio--;maybeFinish(playing);},
          (stop)=>{playing.stopSound=stop;if(!order&&!spoken&&soundEnd!==null)later(playing,stop,soundEnd);});
        if(!order&&!spoken&&scene.tts&&scene.tts.url){
          const start=Math.max(0,scene.tts.start_ms||0),end=start+Math.max(0,scene.tts.ms||0);
          later(playing,()=>{
            if(audioEnd!==null&&start>=audioEnd){playing.pendingAudio--;maybeFinish(playing);return;}
            for(const layer of playing.layers)if(layer.type==='speaking')layer.element.style.visibility='visible';playing.tts=playAudio(scene.tts.url,scene.volume,()=>{playing.pendingAudio--;maybeFinish(playing);},audioEnd!==null?(stop)=>later(playing,stop,audioEnd):null);
          },audioEnd!==null?Math.min(start,audioEnd):start);
          later(playing,()=>{for(const layer of playing.layers)if(layer.type==='speaking')layer.element.style.visibility='hidden';},audioEnd!==null?Math.min(end,audioEnd):end);
        }
        const timing=overlayTiming(visible,scene.layers.map(layer=>layer.exit||{delay_ms:0,duration_ms:0}));
        // The exit window ends with the visible phase; an early end schedules both again, the exit in its full length.
        let ending=[];
        const endVisibleAt=(endMs,stopSound)=>{
          for(const timer of ending){clearTimeout(timer);playing.timers=playing.timers.filter(item=>item!==timer);}
          const exitStart=Math.max(0,endMs-timing.exitWindowMs);
          ending=[later(playing,()=>{for(const layer of playing.layers)animate(playing,layer.element,layer.exit,false,layer.opacity,layer.geometry,exitStart);},exitStart),
            later(playing,()=>{if(stopSound&&playing.stopSound)playing.stopSound();completeVisual(playing);},endMs)];
        };
        let settleEarly=null;
        // Exact duration with an uncertain end: when the clips of the layers named in early_end end before the
        // estimated end, the visible phase ends one exit window later (the sound with it), no sooner than the other
        // deciding videos need (min_ms), instead of holding the stage up to the estimate. Speech keeps its own tail.
        // Without named layers, or when one of them is not shown or repeats, it never ends early.
        const early=scene.end_uncertain===true&&scene.early_end&&Array.isArray(scene.early_end.layers)?scene.early_end:null;
        const earlyIds=early?early.layers.filter(id=>typeof id==='string'):[];
        const watched=playing.media.filter(video=>earlyIds.includes(video.parentElement&&video.parentElement.dataset.layerId));
        if(early&&earlyIds.length>0&&watched.length===earlyIds.length&&watched.every(video=>{const trim=readVideoTrim(video);return trim!==null&&!trim.loop;})){
          const minMs=Number.isSafeInteger(early.min_ms)?Math.max(0,early.min_ms):visible;
          // The guard reports the end of each clip: held at the end of its trim or at the end of its file.
          // A load error or an empty clip counts as ended, too; the check runs on each of these and once at the start.
          const ended=new Set();
          const onEnded=(event)=>{
            if(event)ended.add(event.target);
            if(active!==playing||playing.visualComplete)return;
            if(!watched.every(video=>ended.has(video)||video.error||video.getAttribute('data-trim-error')==='empty'))return;
            const elapsed=performance.now()-playing.playbackStartedAt;
            const speech=scene.tts&&scene.tts.url?Math.max(0,scene.tts.start_ms||0)+Math.max(0,scene.tts.ms||0)+2000:0;
            const endAt=Math.min(visible,Math.max(elapsed+timing.exitWindowMs,minMs,speech));
            if(endAt>=visible)return;
            for(const video of watched){video.removeEventListener('aw-clip-end',onEnded);video.removeEventListener('error',onEnded);}
            endVisibleAt(endAt,true);
          };
          for(const video of watched){video.addEventListener('aw-clip-end',onEnded);video.addEventListener('error',onEnded);}
          settleEarly=()=>onEnded(null);
        }
        const acknowledged=send({t:'started',id:message.id,delivery_id:message.delivery_id});
        if(startWait!==null&&!acknowledged){discard(playing);return;}
        // The time the start reserve used comes out of the budget: the alert ends 2 s before its deadline at the latest.
        const limitMs=Math.max(0,deadline-2000-(playing.playbackStartedAt-receivedAt));
        if(order)playVoiceOrder(playing,order,limitMs);
        else if(spoken)playVoiceParts(playing,spoken,limitMs);
        else endVisibleAt(timing.visibleMs,false);
        if(settleEarly)settleEarly();
        if(startWait===null)later(playing,()=>finish(playing,'timeout'),deadline);
      };
      if(startWait===null){begin();return;}
      const start=()=>{if(active===playing&&endWait(playing))begin();};
      playing.waiting=true;canvas.style.visibility='hidden';
      playing.timers.push(setTimeout(()=>finish(playing,'timeout'),deadline));
      // Clock, sound and speech start when every video stands at the start of its clip, at the latest after the wait;
      // a video that is still seeking then appears as soon as it reaches its start.
      playing.onReady=()=>{if(playing.media.every(video=>videoStartReady(video)))start();};
      // Videos that start after the voice load during it and hold nothing up here. Assigned a second time, so that the
      // rule above stays word for word the one of scenes without an order.
      if(playing.lateVideos.length>0)playing.onReady=()=>{if(playing.media.every(video=>playing.lateVideos.includes(video)||videoStartReady(video)))start();};
      for(const video of playing.media)for(const type of readyEvents)video.addEventListener(type,playing.onReady);
      playing.waitTimer=setTimeout(start,startWait);playing.onReady();
    };
    // The voice of a scene with an order loads from the receipt of the alert, so an error may come before the clock runs.
    // It reports its result once: 'spoken' or, when it was never heard, 'failed'.
    const loadVoice=(playing,url)=>{
      const audio=new Audio(url);audio.volume=Math.max(0,Math.min(1,playing.scene.volume));audio.preload='auto';
      const voice={audio,heard:false,result:null,onResult:null,play:null,release:null};
      const report=(result)=>{if(voice.result!==null||active!==playing)return;voice.result=result;if(voice.onResult)voice.onResult(result);};
      const listeners={playing:()=>{voice.heard=true;},ended:()=>report('spoken'),error:()=>report(voice.heard?'spoken':'failed')};
      for(const type of Object.keys(listeners))audio.addEventListener(type,listeners[type]);
      voice.play=()=>{audio.play().catch(listeners.error);};
      voice.release=()=>{voice.onResult=null;for(const type of Object.keys(listeners))audio.removeEventListener(type,listeners[type]);};
      return voice;
    };
    const stopVoice=(voice)=>{voice.release();try{voice.audio.pause();}catch{}};
    // A layer leaves with the voice; returns the length of the exit it really plays.
    const leaveWithVoice=(playing,layer,atMs)=>{
      const exit=layer.exit||noExit,state=playing.animationStates.get(layer.element);
      // Waiting for a fade in, the layer has not been seen yet; waiting for a slide in, it stands at the edge of the
      // stage. Both go at once: an exit would first flash the layer up at its place.
      const unseen=(state.pendingEntranceTimer!==null||state.pendingEntranceFrame!==null)&&layer.geometry.enter.type!=='scale';
      const exitMs=unseen?0:exit.delay_ms+exit.duration_ms,endMs=atMs+exitMs;
      state.exitStarted=true;dropEntrance(playing,state);
      playing.windows.set(layer.geometry.id,{startMs:0,exitStartMs:atMs,endMs});
      if(!unseen)animate(playing,layer.element,layer.exit,false,layer.opacity,layer.geometry,atMs);
      later(playing,()=>{layer.element.style.visibility='hidden';const video=videoOf(playing,layer);if(video)video.pause();},endMs);
      return exitMs;
    };
    // Shows a layer that was held back, with its entrance; a video starts with its sound.
    const releaseLayer=(playing,layer,atMs)=>{
      layer.element.style.visibility='';
      animate(playing,layer.element,layer.geometry.enter,true,layer.opacity,layer.geometry,atMs);
      const video=videoOf(playing,layer);
      if(video){video.muted=layer.geometry.audio!==true;if(video.getAttribute('data-trim-error')!=='empty')playVideo(playing,video);}
    };
    // Waits until every video can start, but no longer than untilMs; go gets the scene time.
    const waitForVideos=(playing,videos,untilMs,go)=>{
      const done=()=>{playing.endLateWait();go(Math.min(elapsedIn(playing),untilMs));};
      const onReady=()=>{if(videos.every(video=>videoStartReady(video)))done();};
      const timer=later(playing,done,untilMs);
      playing.endLateWait=()=>{playing.endLateWait=null;clearTimeout(timer);for(const video of videos)for(const type of readyEvents)video.removeEventListener(type,onReady);};
      for(const video of videos)for(const type of readyEvents)video.addEventListener(type,onReady);
    };
    // Order after the voice: voice, layers that end with it, wait for the late videos, transition, end. All times are
    // scene times; limitMs is the latest regular end. Called when the clock starts, only for scenes with after_voice.
    const playVoiceOrder=(playing,order,limitMs)=>{
      const {scene,voice,lateVideos}=playing;
      // Longest exit the layers that end with the voice really played, set when it is completed.
      let playedExitMs=0;
      const transit=(result,transitionMs)=>{
        // When every layer but the speaking one left with the voice, rest_ms is their longest exit as planned. A skipped
        // exit must not hold the empty stage, so the ones really played count.
        const allLeft=result==='spoken'&&scene.layers.every(layer=>layer.end==='with_voice'||layer.type==='speaking');
        const {endMs,playLate}=voiceTransition({order:allLeft?{...order,rest_ms:Math.min(order.rest_ms,playedExitMs)}:order,visualMs:scene.visual_ms,result,transitionMs,limitMs,
          hasLate:scene.layers.some(layer=>layer.start==='after_voice'),exitMs:overlayTiming(0,playing.layers.map(layer=>layer.exit||noExit)).exitWindowMs});
        // Layers that left with the voice and late ones that drop out have no part in the common exit window.
        const staying=playing.layers.filter(layer=>startsLate(layer)?playLate:result!=='spoken'||layer.geometry.end!=='with_voice');
        const {exitStartMs}=overlayTiming(endMs,staying.map(layer=>layer.exit||noExit),transitionMs);
        for(const layer of staying){
          const isLate=startsLate(layer);
          playing.windows.set(layer.geometry.id,{startMs:isLate?transitionMs:0,exitStartMs,endMs});
          if(isLate)releaseLayer(playing,layer,transitionMs);
          animate(playing,layer.element,layer.exit,false,layer.opacity,layer.geometry,exitStartMs);
        }
        later(playing,()=>{if(playing.stopSound)playing.stopSound();completeVisual(playing);},endMs);
      };
      const hangMs=Math.min(order.voice_end_ms+order.wait_ms,limitMs);
      // A timer passes its planned time: called a little late, it must not take the last second from the late layers.
      const complete=(result,plannedMs)=>{
        const completedMs=Math.min(elapsedIn(playing),plannedMs);
        stopVoice(voice);
        showSpeaking(playing,'hidden');playing.pendingAudio--;
        if(result==='spoken')for(const layer of playing.layers)if(layer.geometry.end==='with_voice')playedExitMs=Math.max(playedExitMs,leaveWithVoice(playing,layer,completedMs));
        const ready=()=>lateVideos.every(video=>videoStartReady(video));
        const untilMs=lateWaitUntil({order,completedMs,limitMs});
        if(untilMs===null||untilMs<=completedMs||ready()){transit(result,completedMs);return;}
        waitForVideos(playing,lateVideos,untilMs,(atMs)=>transit(result,atMs));
      };
      const settle=(result,plannedMs)=>{if(voice.result===null){voice.result=result;complete(result,plannedMs);}};
      if(voice.result!==null){complete(voice.result,0);return;}
      voice.onResult=(result)=>complete(result,hangMs);
      const startMs=Math.max(0,scene.tts.start_ms||0),heardMs=startMs+order.wait_ms;
      later(playing,()=>{if(voice.result!==null)return;showSpeaking(playing,'visible');voice.play();},startMs);
      later(playing,()=>{if(!voice.heard)settle('failed',heardMs);},heardMs);
      later(playing,()=>settle('spoken',hangMs),hangMs);
    };
    // Ansage und Nachricht vor, zum oder nach dem Video (scene.voice_order). Was als Nächstes geschieht und wann die Szene
    // endet, sagen voicePartsNext und voicePartsEnd. Hier melden Medien und Zeitgeber über settlePart, startVideo und
    // endClip, was geschehen ist; danach rechnet advance den nächsten Schritt. Zeiten zählen ab Start der Uhr.
    const playVoiceParts=(playing,{parts,plan},limitMs)=>{
      const {scene,voices,layers}=playing,video=plan.video;
      const state={plan,parts:parts.map(({at})=>({at,state:'waiting',endedMs:null,heard:false})),videoStartedMs:null,videoEndedMs:null};
      const videoLayers=video?layers.filter(layer=>video.layers.includes(layer.geometry.id)):[];
      const leaving=layers.filter(layer=>layer.geometry.end==='with_voice'),hasLate=layers.some(startsLate);
      let closed=false,videoDue=false,partDue=-1,anchorMs=null,playLate=false,playedExitMs=0,endPlanned=false;
      // Die Ebenen, die das Ende bestimmen und noch laufen. Eine, die nicht auf der Bühne steht, hält nichts auf.
      const running=new Map();
      const close=()=>{
        if(closed)return;closed=true;
        if(playing.endLateWait)playing.endLateWait();
        for(const voice of voices)stopVoice(voice);
        showSpeaking(playing,'hidden');playing.pendingAudio--;
        if(playing.stopSound)playing.stopSound();
        completeVisual(playing);
      };
      // Fristen zählen ab dem tatsächlichen Beginn: Liegt der Ablauf hinter dem Plan, wären sie sonst sofort vorbei.
      const notBefore=(atMs)=>Math.max(atMs,elapsedIn(playing));
      const settlePart=(index,result,atMs)=>{
        const part=state.parts[index];if(closed||part.state==='done')return;
        stopVoice(voices[index]);showSpeaking(playing,'hidden');
        Object.assign(part,{state:'done',endedMs:atMs,heard:result==='spoken'});
        advance();
      };
      const speak=(index,atMs)=>{
        const voice=voices[index];state.parts[index].state='speaking';
        if(voice.result!==null){settlePart(index,voice.result,atMs);return;}
        voice.onResult=(result)=>settlePart(index,result,elapsedIn(playing));
        showSpeaking(playing,'visible');voice.play();
        // Ein Teil, der nicht zu hören ist oder über seine Länge hängt, hält den nächsten nicht auf.
        const heardMs=notBefore(atMs)+plan.wait_ms,hangMs=heardMs+parts[index].ms;
        // Nach einem Stillstand der Seite kann playing noch warten; dann zählt, ob das Audio vorgerückt ist.
        later(playing,()=>{
          if(voice.heard)return;
          if(voice.audio.paused||!(voice.audio.currentTime>0))settlePart(index,'failed',heardMs);else voice.heard=true;
        },heardMs);
        later(playing,()=>settlePart(index,'spoken',hangMs),hangMs);
      };
      // Videos, die schon liefen, und solche, die ausgefallen sind.
      const began=new Set(),broken=new Set();
      const isFaulty=(element)=>Boolean(element.error)||element.getAttribute('data-trim-error')==='empty';
      const partFollows=()=>state.parts.some((part,index)=>part.at==='after'&&part.state!=='done'&&voices[index].result===null);
      // Das letzte Bild bleibt stehen, eine Wiederholung läuft stumm weiter. Was nie lief, bleibt verborgen, sonst liefe
      // sein Ton später unter der Stimme. Folgt kein Teil mehr, darf ein ausgefallenes Video nachkommen.
      const quiet=(layer)=>{
        const element=videoOf(playing,layer);if(!element)return;
        const ran=began.has(element);
        if((broken.has(element)||!ran)&&!partFollows())return;
        if(!ran)layer.element.style.visibility='hidden';
        element.muted=true;if(!ran||layer.geometry.loop!==true)element.pause();
      };
      const dropClip=(id,atMs)=>{
        const clip=running.get(id);running.delete(id);
        if(clip.end.by==='clip'||broken.has(clip.video))quiet(clip.layer);
        if(running.size===0)endVideo(atMs);
      };
      const endClip=(id,atMs)=>{if(closed||active!==playing||!running.has(id))return;dropClip(id,atMs);advance();};
      const failClip=(id,atMs)=>{const clip=running.get(id);if(!clip)return;broken.add(clip.video);endClip(id,atMs);};
      const endVideo=(atMs)=>{state.videoEndedMs=atMs;playing.releaseVideo();for(const layer of videoLayers)quiet(layer);};
      // An der Obergrenze zählt die gespielte Zeit: Liegt der Abspielkopf zurück, wird um den Rest neu gestellt.
      const watchCap=(id,atMs)=>later(playing,()=>{
        const clip=running.get(id);if(!clip)return;
        const trim=readVideoTrim(clip.video),restMs=video.cap_ms-(clip.video.currentTime*1000-(trim?trim.start_ms:0));
        if(restMs<1)endClip(id,atMs);else watchCap(id,elapsedIn(playing)+Math.max(50,restMs));
      },atMs);
      // Hängt das Video, zählt es wait_ms nach dem erwarteten Ende als zu Ende, gerechnet ab seinem ersten Bild.
      const watchHang=(id)=>{
        const clip=running.get(id);if(!clip||clip.end.by==='time'||clip.beganMs===null)return;
        clearTimeout(clip.hangTimer);
        const hangMs=notBefore(clip.beganMs+Math.min(video.cap_ms,clipMs(clip)??video.cap_ms)+plan.wait_ms);
        clip.hangTimer=later(playing,()=>failClip(id,hangMs),hangMs);
      };
      const watchVideo=(atMs)=>{
        for(const end of video.ends){
          const layer=layers.find(item=>item.geometry.id===end.id),element=layer&&videoOf(playing,layer);
          if(layer&&(element||end.by==='time'))running.set(end.id,{end,layer,video:element,beganMs:null,hangTimer:null});
        }
        const listened=[],listen=(element,type,listener)=>{element.addEventListener(type,listener);listened.push(()=>element.removeEventListener(type,listener));};
        playing.releaseVideo=()=>{playing.releaseVideo=()=>{};for(const release of listened)release();};
        playing.onPlayRejected=(element)=>{for(const [id,clip] of running)if(clip.video===element)failClip(id,elapsedIn(playing));};
        for(const layer of videoLayers){const element=videoOf(playing,layer);if(element)listen(element,'playing',()=>began.add(element));}
        for(const [id,clip] of running){
          const {end,video:element}=clip;
          if(end.by==='time')later(playing,()=>endClip(id,atMs+end.ms),atMs+end.ms);
          if(!element)continue;
          const startedByMs=atMs+plan.wait_ms;
          // Wie bei den Teilen, gerechnet ab dem Anfang des Ausschnitts: Dort steht der Abspielkopf schon vor dem Start.
          later(playing,()=>{
            if(clip.beganMs!==null)return;
            const trim=readVideoTrim(element);
            if(element.paused||!(element.currentTime*1000>(trim?trim.start_ms:0)+1)){failClip(id,startedByMs);return;}
            began.add(element);clip.beganMs=startedByMs;watchHang(id);
          },startedByMs);
          listen(element,'playing',()=>{if(clip.beganMs===null){clip.beganMs=elapsedIn(playing);watchHang(id);}});
          listen(element,'error',()=>failClip(id,elapsedIn(playing)));
          // Der Wächter meldet auch einen Ausschnitt, der sich beim Laden als leer erweist.
          listen(element,'aw-clip-end',()=>{if(isFaulty(element))failClip(id,elapsedIn(playing));else if(end.by==='clip')endClip(id,elapsedIn(playing));});
          if(end.by==='time')continue;
          listen(element,'ended',()=>endClip(id,elapsedIn(playing)));
          for(const type of ['loadedmetadata','durationchange'])listen(element,type,()=>{watchHang(id);planEnd();});
          watchCap(id,atMs+video.cap_ms);
        }
        for(const [id,{video:element}] of [...running])if(element&&(broken.has(element)||isFaulty(element))){broken.add(element);dropClip(id,atMs);}
        if(state.videoEndedMs===null&&running.size===0)endVideo(atMs);
      };
      // Videos ohne einen Teil davor hat schon der Start der Uhr gestartet. Eines, das nach dem Warten nicht bereit ist, ist
      // ausgefallen; folgt noch ein Teil, bleibt es zurückgehalten.
      const startVideo=(dueMs)=>{
        const atMs=notBefore(dueMs);state.videoStartedMs=atMs;
        if(parts[0].at==='before')for(const layer of videoLayers){
          const element=videoOf(playing,layer);
          if(element&&(isFaulty(element)||!videoStartReady(element))){broken.add(element);if(partFollows())continue;}
          playing.windows.set(layer.geometry.id,{startMs:atMs,exitStartMs:null,endMs:null});
          releaseLayer(playing,layer,atMs);
        }
        watchVideo(atMs);
      };
      // Länge aus der geladenen Datei, sonst die gespeicherte; null, wenn beide fehlen.
      const clipMs=({end,video:element})=>{
        if(end.by==='time')return end.ms;
        const fileMs=element.duration*1000;if(!Number.isFinite(fileMs)||fileMs<=0)return end.ms;
        const trim=readVideoTrim(element);
        return Math.min(video.cap_ms,trim?Math.max(0,Math.min(trim.end_ms??fileMs,fileMs)-trim.start_ms):fileMs);
      };
      // Ein früheres Ende verkürzt die Szene nicht unter die geplante Länge; null, solange das Ende offen ist.
      const videoEndMs=()=>{
        if(!video)return 0;
        const startedMs=state.videoStartedMs??state.videoEndedMs;if(startedMs===null)return null;
        const lengths=[...running.values()].map(clipMs);if(lengths.includes(null))return null;
        return Math.max(startedMs+video.ms,state.videoEndedMs??0,...lengths.map(ms=>startedMs+ms));
      };
      const spokenEndMs=()=>{const heard=state.parts.filter(part=>part.heard);return heard.length>0?heard[heard.length-1].endedMs:null;};
      const sceneEnd=(videoEnd,atMs)=>voicePartsEnd({spokenEndMs:spokenEndMs(),videoEndMs:videoEnd,anchorMs:atMs,lateMs:plan.late_ms,hasLate,
        minVisibleMs:plan.min_visible_ms,visualMs:scene.visual_ms,leaveExitMs:playedExitMs,
        allLeave:leaving.length>0&&layers.every(layer=>layer.geometry.end==='with_voice'||layer.type==='speaking'),limitMs});
      const reachAnchor=(atMs)=>{
        anchorMs=atMs;
        if(spokenEndMs()!==null)for(const layer of leaving)playedExitMs=Math.max(playedExitMs,leaveWithVoice(playing,layer,atMs));
        playLate=sceneEnd(0,atMs).playLate;
        if(playLate)for(const layer of layers)if(startsLate(layer)){
          playing.windows.set(layer.geometry.id,{startMs:atMs,exitStartMs:null,endMs:null});
          releaseLayer(playing,layer,atMs);
        }
      };
      // Plant das Ende und die Ausgänge, sobald beide feststehen: alle Teile erledigt, der Einsatz erreicht oder von keiner
      // Ebene gebraucht, die Länge des Videos bekannt.
      const planEnd=()=>{
        if(closed||endPlanned||state.parts.some(part=>part.state!=='done'))return;
        if(anchorMs===null&&(hasLate||(leaving.length>0&&spokenEndMs()!==null)))return;
        const videoEnd=videoEndMs();if(videoEnd===null)return;
        endPlanned=true;
        const {endMs}=sceneEnd(videoEnd,anchorMs??Math.max(videoEnd,...state.parts.map(part=>part.endedMs)));
        const staying=layers.filter(layer=>startsLate(layer)?playLate:spokenEndMs()===null||layer.geometry.end!=='with_voice');
        const {exitStartMs}=overlayTiming(endMs,staying.map(layer=>layer.exit||noExit),elapsedIn(playing));
        for(const layer of staying){
          playing.windows.set(layer.geometry.id,{...playing.windows.get(layer.geometry.id),exitStartMs,endMs});
          animate(playing,layer.element,layer.exit,false,layer.opacity,layer.geometry,exitStartMs);
        }
        later(playing,close,endMs);
      };
      const advance=()=>{
        if(closed)return;
        let next=voicePartsNext(state);
        if(video&&!videoDue&&next.startVideoMs!==null){
          videoDue=true;const dueMs=next.startVideoMs;
          if(playing.lateVideos.every(element=>videoStartReady(element)))startVideo(dueMs);
          else waitForVideos(playing,playing.lateVideos,notBefore(dueMs)+plan.wait_ms,(atMs)=>{startVideo(atMs);advance();});
          next=voicePartsNext(state);
        }
        if(next.speak&&next.speak.index!==partDue){
          const {index,atMs}=next.speak;partDue=index;
          if(atMs<=elapsedIn(playing)){speak(index,atMs);return;}
          later(playing,()=>speak(index,atMs),atMs);
        }
        if(next.anchorMs!==null&&anchorMs===null)reachAnchor(next.anchorMs);
        planEnd();
      };
      // An der Grenze endet alles; was bis dahin nicht begonnen hat, entfällt.
      later(playing,close,limitMs);
      advance();
    };
    let heldPrefetch=[];
    const prefetch=(items)=>{const held=[];for(const item of items.slice(0,10)){try{const parsed=new URL(item.url,location.href);if(parsed.origin!==location.origin)continue;const kind=item.kind;if(kind==='image'){const image=new Image();image.src=parsed.href;}else if(kind==='video'||kind==='audio'){const full=kind==='video'&&item.full===true;const media=document.createElement(kind);media.preload=kind==='audio'||full?'auto':'metadata';media.src=parsed.href;if(full&&Number.isSafeInteger(item.start_ms)&&item.start_ms>0){try{media.currentTime=item.start_ms/1000;}catch{}}if(full)held.push(media);}}catch{}}heldPrefetch=held;};
    client=createSocketClient(token,'overlay',{
      onOpen:(_socket,sendSocket)=>{
        const hello=()=>{
          sendSocket({t:'hello',v:1,w:canvasSize.w,h:canvasSize.h,caps:['trim','after_voice','voice_parts','widgets','text_image','volume',webPages?'web_page':'web_page_denied',...(obsSettings?['obs']:[])]});
          if(active&&!active.waiting)sendSocket({t:'started',id:active.id,delivery_id:active.deliveryId});
          if(pendingDone&&sendSocket(pendingDone))pendingDone=null;
        };
        if(webPages===null)waitingHello=hello;else hello();
      },
      onMessage:(event)=>{
        let value;try{value=JSON.parse(event.data)}catch{return}if(!value||typeof value!=='object')return;
        if(value.t==='alert')playAlert(value);
        else if(value.t==='stop'&&active&&active.deliveryId===value.delivery_id)finish(active,'stopped');
        else if(value.t==='prefetch'&&Array.isArray(value.media))prefetch(value.media);
        else if(value.t==='obs'&&typeof value.id==='string'&&typeof value.scene==='string')changeObsScene(value);
        else if(value.t==='topfi_config')applyTopfiConfig(value);
        else if(value.t==='stage_expect'){topfiExpectation={event_id:value.event_id,job_id:value.job_id??null,deadline_at:value.deadline_at};topfiExpectationDeadline.set(topfiExpectation);}
        else if(value.t==='stage_clear'){topfiExpectationDeadline.clear();topfiExpectation=null;overlayFlushTopfiConfig(topfiState);attemptDeferredReload();}
        else if(value.t==='widgets')showWidgets(value.scene,value.items,value.now);
        else if(value.t==='widget_data')renderWidgetData(widgetLayer,value.id,value.data);
      },
      onClose:(_event,ended)=>{waitingHello=null;if(active&&active.waiting)discard(active);if(ended)dropWidgets();},
      onGone:()=>dropWidgets(),
      beforeReload:requestSafeReload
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
    contentSecurityPolicy: `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self' ${getWebSocketOrigin(workerOrigin)}; base-uri 'none'; object-src 'none'; frame-ancestors 'none'`
  };
}

export function goalValueText(value: number, goal: number | null): string {
  const current = Number.isFinite(value) ? String(value) : "0";
  return goal !== null && Number.isFinite(goal) && goal > 0 ? `${current} / ${goal}` : current;
}

export function topfiFrameSource(config: Pick<TopfiOverlayConfig, "overlayUrl" | "embed" | "scene">): string {
  const { overlayUrl, embed, scene } = config;
  const place = topfiScenePlacement(embed, scene);
  // Topfis /widget erwartet das 1920x1080-Raster und skaliert selbst mit min(w/1920, h/1080).
  const fit = Math.min(scene.w / 1920, scene.h / 1080);
  const size = Math.round(place.sw / 100 * scene.w / fit);
  const x = Math.round(place.x / 100 * scene.w / fit);
  const foot = Math.round(place.y / 100 * scene.h / fit) + size;
  const params = new URLSearchParams(new URL(overlayUrl).hash.slice(1));
  params.set("topfiX", String(x));
  params.set("topfiFuss", String(foot));
  params.set("topfiGroesse", String(size));
  params.set("untertitel", embed.subtitles ? "1" : "0");
  // Startwert; den echten Stand kennt nur die Overlay-Seite aus den OBS-Ereignissen.
  params.set("sichtbar", "1");
  const url = new URL(overlayUrl);
  url.hash = params.toString().replace(/\+/gu, "%20");
  return url.href;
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
