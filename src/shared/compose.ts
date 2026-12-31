import { GIFT_RECIPIENT_FALLBACK } from "./gift-recipient";
import { isSafeMessage, normalizePolicyText } from "../text-policy";
import type {
  AlertDocument,
  CanvasSize,
  EventRenderContext,
  RenderState,
  ResolvedLayer,
  ResolvedScene,
  SceneAfterVoice,
  SceneEarlyEnd,
  ScenePlace,
  TextLayer,
  VoicePosition
} from "./types";
import {
  certainLengths, EXACT_MAX_MS, EXACT_MIN_MS, EXACT_START_WAIT_MS, EXACT_VISIBLE_MAX_MS, MEDIA_LIST_MAX, primaryMediaId, resolveDuration,
  VOICE_ORDER_VISIBLE_MAX_MS, VOICE_ORDER_WAIT_MS, VOICE_START_MAX_MS
} from "./media-list";
import type { MediaChoice, MediaKind } from "./media-list";
import type { ClipLength, MediaTrim } from "./media-trim";
import { voiceOrderLengths, voiceTransition, type VoiceOrderLengths } from "./voice-order";
import { voiceOrderIssue } from "./voice-parts";
import { voicePartsTiming, withoutVideoAnchors, type SceneSampleVoice, type SceneVoiceInput } from "./voice-parts-plan";
import { EFFECT_CATALOGUE, validateLayerFx } from "./effects";
import { fillTemplate, renderTemplate } from "./inserted-text";

export { renderTemplate };

export interface CompositionIssue {
  path: string;
  code: string;
}

export interface CompositionValidation {
  valid: boolean;
  errors: CompositionIssue[];
}

export interface ResolveSceneOptions {
  canvas?: CanvasSize;
  visualMs?: number;
  ttsMs?: number;
  /** Editor only: length of an example voice, used when the document speaks and no real voice is given. */
  sampleVoiceMs?: number;
  /** Nur im Editor: Beispielteile nach `tts.order`, statt `sampleVoiceMs`. Eine Stimme aus `voice` geht vor. */
  sampleVoice?: SceneSampleVoice | null;
  mediaDurations?: ReadonlyMap<number, number>;
  /** Clip lengths for the order after the voice; without them `mediaDurations` count as certain. */
  clipLengths?: ReadonlyMap<number, ClipLength>;
  /** The media choice already applied to the document. */
  choice?: MediaChoice | null;
  mediaUrls?: ReadonlyMap<number, { url: string; kind: "image" | "video"; volume?: number }>;
  /** Trims by media id; only video layers showing a video carry them. */
  mediaTrims?: ReadonlyMap<number, MediaTrim>;
  /** The clip that decides an exact duration may end earlier (see `exactVisual`). */
  endUncertain?: boolean;
  /** With `endUncertain`: the layers that may end the visible phase early (see `exactVisual`). */
  earlyEnd?: SceneEarlyEnd;
  soundUrl?: string | null;
  ttsUrl?: string | null;
  /** Sprachteile nach `tts.order`; ersetzt `ttsUrl` und `ttsMs`. Ohne Teil mit Audio hat die Szene keine Stimme. */
  voice?: SceneVoiceInput | null;
  textOverride?: string | null;
  aiText?: string | null;
  availableMediaIds?: ReadonlySet<number>;
}

const VOICE_POSITIONS: VoicePosition[] = ["before", "with", "after"];
export const FONT_FAMILIES = new Set(["Schibsted Grotesk", "Commit Mono"]);
const COLOR_PATTERN = /^#[\da-f]{6}(?:[\da-f]{2})?$/iu;
const ID_PATTERN = /^[a-z0-9_]{1,12}$/u;
const STATES = new Set<RenderState>(["normal", "neutral"]);
const ANIMATION_TYPES = new Set(["none", "fade", "slide", "scale"]);
const SLIDE_DIRECTIONS = new Set(["left", "right", "top", "bottom"]);
const LAYER_TYPES = new Set(["video", "image", "text", "avatar", "speaking", "shape"]);
const DURATION_MODES = new Set(["media", "fixed"]);
const SHAPES = new Set(["square", "circle", "rounded"]);
const FITS = new Set(["cover", "contain"]);
const ALIGNMENTS = new Set(["left", "center", "right"]);
const VERTICAL_ALIGNMENTS = new Set(["top", "middle", "bottom"]);
const SPEAKING_STYLES = new Set(["bars", "pulse", "ring"]);
const SHAPE_TYPES = new Set(["rect", "rounded", "pill", "circle"]);

/**
 * Layer types that show no medium, so `media_id` does nothing on them. Not "everything but image and video": a type this
 * version does not know may well use one, and its medium must stay in use.
 */
const LAYERS_WITHOUT_MEDIA: ReadonlySet<unknown> = new Set(["text", "avatar", "speaking", "shape"]);

export function showsNoMedia(layer: Record<string, unknown>): boolean {
  return LAYERS_WITHOUT_MEDIA.has(layer.type);
}

/**
 * A document without the `media_id` of layers that show no medium; the given value itself if there is none. Older
 * documents can have one, so whatever takes a document over or hands it out runs it through here before checking it.
 */
export function stripInertMedia(doc: unknown): unknown {
  if (!isRecord(doc) || !Array.isArray(doc.layers)) return doc;
  let isChanged = false;
  const layers = (doc.layers as unknown[]).map((layer) => {
    if (!isRecord(layer) || !showsNoMedia(layer) || !hasOwn(layer, "media_id")) return layer;
    isChanged = true;
    const rest = { ...layer };
    delete rest.media_id;
    return rest;
  });
  return isChanged ? { ...doc, layers } : doc;
}

/** `json` as `JSON.stringify` writes the document, which is how it is stored. */
export function isDocumentTooLarge(json: string): boolean {
  return new TextEncoder().encode(json).byteLength > 64 * 1024;
}

export function validateComposition(value: unknown, mediaKinds?: ReadonlyMap<number, string>): CompositionValidation {
  const errors: CompositionIssue[] = [];
  const add = (path: string, code: string): void => { errors.push({ path, code }); };
  if (!isRecord(value)) return { valid: false, errors: [{ path: "$", code: "object_required" }] };

  const json = JSON.stringify(value);
  if (isDocumentTooLarge(json)) add("$", "document_too_large");
  if (value.v !== 2) add("v", "version");
  if (hasOwn(value, "frame") && (!isRecord(value.frame) || Object.keys(value.frame).length !== 5 ||
      !Number.isInteger(value.frame.w) || !inRange(value.frame.w, 50, 4096) ||
      !Number.isInteger(value.frame.h) || !inRange(value.frame.h, 50, 4096) ||
      !inRange(value.frame.x, -50, 150) || !inRange(value.frame.y, -50, 150) ||
      !inRange(value.frame.sw, 1, 150))) add("frame", "frame");
  if (!inRange(value.volume, 0, 1)) add("volume", "range");
  if (value.sound_media_id !== null && !positiveInteger(value.sound_media_id)) add("sound_media_id", "media_id");
  if (value.sound_media_id !== null && mediaKinds && mediaKinds.get(value.sound_media_id as number) !== "audio") {
    add("sound_media_id", "media_kind");
  }
  if (!isRecord(value.ai) || typeof value.ai.enabled !== "boolean" || typeof value.ai.prompt !== "string") add("ai", "shape");
  if (!isRecord(value.tts) || typeof value.tts.enabled !== "boolean" || value.tts.provider !== "google" ||
      typeof value.tts.voice !== "string" || typeof value.tts.read_user_text !== "boolean") add("tts", "shape");
  if (isRecord(value.tts) && hasOwn(value.tts, "text") && value.tts.text !== null &&
      (typeof value.tts.text !== "string" || value.tts.text.length > 200)) add("tts.text", "text_length");
  if (isRecord(value.tts) && hasOwn(value.tts, "order")) {
    const issue = voiceOrderIssue(value.tts.order);
    if (issue) add("tts.order", issue);
  }
  if (!isRecord(value.duration) || !isStringMember(value.duration.mode, DURATION_MODES) ||
      !positiveInteger(value.duration.min_ms) || !positiveInteger(value.duration.max_ms) ||
      (typeof value.duration.min_ms === "number" && typeof value.duration.max_ms === "number" &&
        value.duration.min_ms > value.duration.max_ms)) add("duration", "shape");
  if (isRecord(value.duration) && value.duration.mode === "fixed" && value.duration.min_ms !== value.duration.max_ms) {
    add("duration.max_ms", "fixed_duration");
  }
  if (isRecord(value.duration) && hasOwn(value.duration, "exact")) {
    const duration = value.duration;
    if (duration.exact !== true) add("duration.exact", "exact_duration");
    else if (duration.mode === "media" && (!Number.isSafeInteger(duration.min_ms) ||
        (duration.min_ms as number) < EXACT_MIN_MS || (duration.min_ms as number) > EXACT_MAX_MS ||
        duration.max_ms !== EXACT_MAX_MS)) add("duration", "exact_duration");
  }
  if (!Array.isArray(value.layers)) {
    add("layers", "array_required");
    return { valid: false, errors };
  }
  if (value.layers.length > 24) add("layers", "too_many_layers");

  const ids = new Set<string>();
  let videoCount = 0;
  let audibleVideoCount = 0;
  let mainCount = 0;
  let listCount = 0;
  for (const [index, candidate] of value.layers.entries()) {
    const path = `layers[${index}]`;
    if (!isRecord(candidate)) {
      add(path, "object_required");
      continue;
    }
    if (typeof candidate.id !== "string" || !ID_PATTERN.test(candidate.id)) add(`${path}.id`, "id");
    else if (ids.has(candidate.id)) add(`${path}.id`, "duplicate_id");
    else ids.add(candidate.id);
    if (!isStringMember(candidate.type, LAYER_TYPES)) {
      add(`${path}.type`, "type");
      continue;
    }
    if (typeof candidate.name !== "string") add(`${path}.name`, "text_required");
    for (const property of ["x", "y", "w", "h"] as const) {
      const minimum = property === "x" || property === "y" ? -50 : 0.1;
      if (!inRange(candidate[property], minimum, 150)) add(`${path}.${property}`, "geometry");
    }
    if (!Number.isInteger(candidate.z)) add(`${path}.z`, "integer");
    if (hasOwn(candidate, "group") && (typeof candidate.group !== "string" || !ID_PATTERN.test(candidate.group))) add(`${path}.group`, "group");
    if (!inRange(candidate.opacity, 0, 1)) add(`${path}.opacity`, "range");
    validateAnimation(candidate.enter, `${path}.enter`, add);
    validateAnimation(candidate.exit, `${path}.exit`, add);
    if (!Array.isArray(candidate.states) || candidate.states.length === 0 ||
        candidate.states.some((state) => typeof state !== "string" || !STATES.has(state as RenderState))) {
      add(`${path}.states`, "states");
    }
    if (hasOwn(candidate, "fx")) {
      if (candidate.type === "text" || candidate.type === "shape") {
        for (const issue of validateLayerFx(candidate.fx, candidate.type, EFFECT_CATALOGUE)) {
          add(`${path}.${issue.path}`, issue.code);
        }
      } else add(`${path}.fx`, "unsupported");
    }
    validateLayerTiming(candidate, path, add);

    if (candidate.type === "video" || candidate.type === "image" || candidate.type === "avatar") {
      if (candidate.type === "video") {
        videoCount += 1;
        if (candidate.audio === true) audibleVideoCount += 1;
        if (typeof candidate.audio !== "boolean" || typeof candidate.loop !== "boolean") add(path, "video_options");
      }
      if (candidate.type === "avatar" && !isStringMember(candidate.shape, SHAPES)) {
        add(`${path}.shape`, "shape");
      }
      if (candidate.type === "avatar" && hasOwn(candidate, "ring") && !validRing(candidate.ring)) {
        add(`${path}.ring`, "ring");
      }
      if (candidate.type !== "avatar" && !positiveInteger(candidate.media_id)) add(`${path}.media_id`, "media_id");
      else if (candidate.type !== "avatar" && mediaKinds) {
        if (mediaKinds.get(candidate.media_id as number) !== candidate.type) add(`${path}.media_id`, "media_kind");
      }
      if (!isStringMember(candidate.fit, FITS)) add(`${path}.fit`, "fit");
      if (candidate.type !== "avatar" && hasOwn(candidate, "media_list")) {
        listCount += 1;
        if (listCount > 1) add(`${path}.media_list`, "multiple_media_lists");
        validateMediaList(candidate, path, mediaKinds, add);
      }
    }
    if (candidate.type !== "video" && candidate.type !== "image" && hasOwn(candidate, "media_list")) {
      add(`${path}.media_list`, "media_list_type");
    }
    if (showsNoMedia(candidate) && hasOwn(candidate, "media_id")) add(`${path}.media_id`, "unexpected");
    if (candidate.type === "shape") validateShape(candidate, path, add);
    if (candidate.type === "text") {
      if (typeof candidate.text !== "string" || candidate.text.length > 200) add(`${path}.text`, "text_length");
      if (candidate.role !== null && candidate.role !== "main") add(`${path}.role`, "role");
      if (candidate.role === "main") {
        mainCount += 1;
        if (!Array.isArray(candidate.states) || !candidate.states.includes("normal")) add(`${path}.states`, "main_requires_normal");
      }
      if (typeof candidate.font !== "string" || !FONT_FAMILIES.has(candidate.font)) add(`${path}.font`, "font");
      if (!Number.isInteger(candidate.weight) || (candidate.weight as number) < 100 || (candidate.weight as number) > 900) {
        add(`${path}.weight`, "weight");
      }
      if (!inRange(candidate.size_pct, 1, 50)) add(`${path}.size_pct`, "range");
      if (!isColor(candidate.color)) add(`${path}.color`, "color");
      if (hasOwn(candidate, "value_color") && !isColor(candidate.value_color)) add(`${path}.value_color`, "color");
      if (!validStroke(candidate.stroke)) add(`${path}.stroke`, "stroke");
      if (!validShadow(candidate.shadow)) add(`${path}.shadow`, "shadow");
      if (!isStringMember(candidate.align, ALIGNMENTS)) add(`${path}.align`, "align");
      if (!isStringMember(candidate.valign, VERTICAL_ALIGNMENTS)) add(`${path}.valign`, "valign");
      if (!Number.isInteger(candidate.max_lines) || (candidate.max_lines as number) < 1 || (candidate.max_lines as number) > 6) {
        add(`${path}.max_lines`, "range");
      }
      if (!validBackground(candidate.bg)) add(`${path}.bg`, "background");
    }
    if (candidate.type === "speaking") {
      if (!isStringMember(candidate.style, SPEAKING_STYLES)) add(`${path}.style`, "style");
      if (!isColor(candidate.color)) add(`${path}.color`, "color");
    }
  }
  if (videoCount > 4) add("layers", "too_many_videos");
  if (audibleVideoCount > 1) add("layers", "multiple_audible_videos");
  if (mainCount > 1) add("layers", "multiple_main_layers");
  return { valid: errors.length === 0, errors };
}

/** The place of an alert as the page gets it: in percent, with the size of the scene they refer to. */
export function placeInScene(scene: CanvasSize, { x, y, sw }: Pick<ScenePlace, "x" | "y" | "sw">): ScenePlace {
  return { scene: { ...scene }, x, y, sw };
}

export function resolveScene(
  doc: AlertDocument,
  requestedState: RenderState,
  event: EventRenderContext,
  options: ResolveSceneOptions = {}
): ResolvedScene {
  const state: RenderState = event.blocked || (event.type === "channel.cheer" && event.isAnonymous)
    ? "neutral"
    : requestedState;
  const sceneSize = options.canvas ?? { w: 1920, h: 1080 };
  const canvas = doc.frame ? { w: doc.frame.w, h: doc.frame.h } : sceneSize;
  const placeholders: Record<string, string> = {};
  for (const [key, value] of Object.entries(event.placeholders ?? {})) {
    placeholders[key] = value == null ? "" : String(value);
  }
  if (state === "neutral") {
    placeholders.name = "";
    placeholders.message = "";
    placeholders.args = "";
    placeholders.command = "";
    placeholders.category = "";
    if (placeholders.recipient) placeholders.recipient = GIFT_RECIPIENT_FALLBACK;
  } else {
    placeholders.name = placeholders.name ?? "";
  }
  placeholders.channel = placeholders.channel ?? "";
  // Ein mitgegebener Satz ist schon fertig und geprüft; im neutralen Zustand entsteht er neu ohne Zuschauertext.
  placeholders.event = (state === "normal" && placeholders.event) || eventPhrase(event.type, placeholders);

  const visualMs = options.visualMs ?? resolveDuration(doc, state, options.mediaDurations);
  const voice = resolveVoice(doc, options);
  const exact = doc.duration.exact === true && doc.duration.mode === "media";
  const hasViewerText = state === "neutral";
  const layers: Array<{ layer: ResolvedLayer; arrayIndex: number }> = [];
  for (const [arrayIndex, layer] of doc.layers.entries()) {
    if (!layer.states.includes(state)) continue;
    if (state === "neutral" && layer.type === "avatar") continue;
    if (hasViewerText && layer.type === "text" && /\{(?:message|args|command)\}/u.test(layer.text)) continue;
    if (layer.type === "avatar" && (!event.avatarUrl || event.blocked || state === "neutral")) continue;
    if ((layer.type === "video" || layer.type === "image") && options.availableMediaIds &&
        !options.availableMediaIds.has(layer.media_id)) continue;
    if ((layer.type === "video" || layer.type === "image") && options.mediaUrls &&
        !options.mediaUrls.has(layer.media_id)) continue;

    const needsSquareBounds = layer.type === "avatar" || (layer.type === "shape" && layer.shape === "circle");
    const geometry = needsSquareBounds ? squareBoundsOnCanvas(layer, canvas) : layer;
    const resolved: ResolvedLayer = {
      id: layer.id,
      type: layer.type,
      x: geometry.x,
      y: geometry.y,
      w: geometry.w,
      h: geometry.h,
      z: layer.z,
      opacity: layer.opacity,
      enter: layer.enter,
      exit: layer.exit
    };
    if ((layer.type === "text" || layer.type === "shape") && layer.fx) resolved.fx = { ...layer.fx };
    if (layer.type === "video" || layer.type === "image") {
      resolved.fit = layer.fit;
      resolved.media = options.mediaUrls?.get(layer.media_id) ?? null;
      const trim = layer.type === "video" && resolved.media?.kind === "video" ? options.mediaTrims?.get(layer.media_id) : undefined;
      if (resolved.media && trim) resolved.media = { ...resolved.media, trim: { start_ms: trim.start_ms, end_ms: trim.end_ms } };
    }
    if (layer.type === "video") {
      resolved.audio = layer.audio;
      resolved.loop = layer.loop;
    }
    if (layer.type === "avatar") {
      resolved.fit = layer.fit;
      resolved.shape = layer.shape;
      if (layer.ring !== undefined) resolved.ring = layer.ring;
      if (state === "normal" && event.avatarUrl) resolved.avatar_url = event.avatarUrl;
    }
    if (layer.type === "shape") {
      resolved.shape = layer.shape;
      if (layer.shape === "rounded") resolved.radius_pct = layer.radius_pct;
      resolved.fill = layer.fill;
      resolved.border = layer.border;
      resolved.glow = layer.glow;
    }
    if (layer.type === "text") {
      let template = layer.text;
      if (state === "normal" && layer.role === "main" && options.textOverride != null) template = options.textOverride;
      if (state === "normal" && layer.role === "main" && doc.ai.enabled && options.aiText != null) {
        resolved.text = options.aiText;
      } else {
        resolved.text = renderTemplate(template, placeholders);
        const inserted = layer.value_color === undefined ? [] : fillTemplate(template, placeholders).inserted;
        if (layer.value_color !== undefined && inserted.length > 0) {
          resolved.inserted = { color: layer.value_color, ranges: inserted };
        }
      }
      resolved.style = textStyle(layer);
    }
    if (layer.type === "speaking") resolved.speaking = { style: layer.style, color: layer.color };
    layers.push({ layer: resolved, arrayIndex });
  }
  layers.sort((a, b) => a.layer.z - b.layer.z || a.arrayIndex - b.arrayIndex);

  const choice = options.choice ?? null;
  const voiceParts = resolveVoiceParts(doc, options);
  const orderedDoc = voiceParts ? withoutVideoAnchors(doc, choice) : doc;
  const lengthInput = {
    doc: orderedDoc, choice, state, visualMs,
    layerIds: new Set(layers.map(({ layer }) => layer.id)),
    lengths: options.clipLengths ?? certainLengths(options.mediaDurations ?? new Map())
  };
  const soundMs = doc.sound_media_id === null ? 0 : options.mediaDurations?.get(doc.sound_media_id) ?? 0;
  const order = voice ? voiceOrderLengths(lengthInput) : null;
  const partsTiming = voiceParts ? voicePartsTiming({ ...lengthInput, exact, soundMs, voice: voiceParts }) : null;
  const resolvedLayers = layers.map(({ layer, arrayIndex }): ResolvedLayer => {
    const { start, end } = orderedDoc.layers[arrayIndex]!;
    if (!order && !partsTiming) return layer;
    // An exit without an animation takes no time, whatever is stored with it; scenes without an order stay as they are.
    const exit = layer.exit.type === "none" ? { ...layer.exit, delay_ms: 0, duration_ms: 0 } : layer.exit;
    return { ...layer, exit, ...(start ? { start } : {}), ...(end ? { end } : {}) };
  });
  const immediate = resolvedLayers.filter((layer) => layer.start === undefined);
  const timing: SceneTiming = voiceParts && partsTiming ? {
    voice_start_ms: partsTiming.plan.first_ms, ...partsTiming
  } : sceneTiming({
    exact, visualMs, order,
    voiceMs: voice?.ms ?? null,
    soundMs,
    hasVideo: immediate.some((layer) => layer.type === "video"),
    trimmedStart: immediate.some((layer) => (layer.media?.trim?.start_ms ?? 0) > 0),
    endUncertain: options.endUncertain === true
  });
  const spoken = voiceParts ? voiceParts.parts[0]! : voice;
  return {
    canvas: { ...canvas },
    ...(doc.frame ? { place: placeInScene(sceneSize, doc.frame) } : {}),
    state,
    visual_ms: timing.visual_ms,
    visible_ms: timing.visible_ms,
    volume: doc.volume,
    sound: doc.sound_media_id !== null && options.soundUrl
      ? { url: options.soundUrl, ...(exact ? { ms: timing.visible_ms } : {}) }
      : null,
    tts: spoken ? { url: spoken.url, start_ms: timing.voice_start_ms, ms: spoken.ms } : null,
    layers: resolvedLayers,
    ...(timing.start_wait_ms !== undefined ? { start_wait_ms: timing.start_wait_ms } : {}),
    ...(timing.audio_end_ms !== undefined ? { audio_end_ms: timing.audio_end_ms } : {}),
    ...(timing.end_uncertain ? { end_uncertain: true as const } : {}),
    ...(timing.end_uncertain && options.earlyEnd
      ? { early_end: { layers: [...options.earlyEnd.layers], min_ms: options.earlyEnd.min_ms } } : {}),
    ...(timing.after_voice ? { after_voice: timing.after_voice } : {}),
    ...(voiceParts && partsTiming ? { voice_order: { parts: voiceParts.parts, plan: partsTiming.plan } } : {})
  };
}

/** Die Teile mit Audio (im Editor die Beispielteile) in Abspielreihenfolge, oder `null`, wenn die Szene keine hat. */
function resolveVoiceParts(doc: AlertDocument, options: ResolveSceneOptions): SceneVoiceInput | null {
  // Beispielteile haben Zeiten, aber wie die Beispielstimme eine leere Adresse.
  const voice = options.voice ? { ...options.voice, parts: options.voice.parts.filter((part) => part.url) }
    : options.sampleVoice ? { ...options.sampleVoice, parts: options.sampleVoice.parts.map((part) => ({ ...part, url: "" })) } : null;
  if (!doc.tts.enabled || !voice) return null;
  const parts = voice.parts.filter((part) => part.ms > 0)
    .map(({ url, ms, at }) => ({ url, ms, at }))
    .sort((a, b) => VOICE_POSITIONS.indexOf(a.at) - VOICE_POSITIONS.indexOf(b.at));
  return parts.length > 0 ? { parts, last_at: voice.last_at } : null;
}

function resolveVoice(doc: AlertDocument, options: ResolveSceneOptions): { url: string; ms: number } | null {
  if (!doc.tts.enabled || options.voice || options.sampleVoice) return null;
  if (options.ttsUrl && (options.ttsMs ?? 0) > 0) return { url: options.ttsUrl, ms: options.ttsMs! };
  // An empty URL: the example voice has times, but there is nothing to hear.
  return (options.sampleVoiceMs ?? 0) > 0 ? { url: "", ms: options.sampleVoiceMs! } : null;
}

export interface SceneTimingInput {
  /** Exact duration ("genaue Dauer"), only with `duration.mode = "media"`. */
  exact: boolean;
  visualMs: number;
  /** Length of the voice, `null` without one. */
  voiceMs: number | null;
  /** Length of the fixed sound, 0 without one. */
  soundMs: number;
  /** Result of `voiceOrderLengths`; only with a voice. */
  order: VoiceOrderLengths | null;
  /** Here and in `trimmedStart` only videos that start with the scene count; the overlay waits for no others. */
  hasVideo: boolean;
  /** A video layer of the scene starts later than at 0. */
  trimmedStart: boolean;
  endUncertain: boolean;
}

export interface SceneTiming {
  visual_ms: number;
  visible_ms: number;
  /** Start of the voice, if there is one: after the fixed sound. */
  voice_start_ms: number;
  after_voice?: SceneAfterVoice;
  start_wait_ms?: number;
  audio_end_ms?: number;
  end_uncertain?: true;
}

/**
 * Time values of a scene, the one calculation for server and editor. 60 s bound the whole stage time from
 * receipt: a scene with a start reserve (exact duration with a video, or a video with a trimmed start) shows
 * at most `EXACT_VISIBLE_MAX_MS`, so the reserve comes out of that budget. Outside the exact duration such a
 * scene also gets `audio_end_ms`, where sound and speech end at the latest; in the exact duration the sound
 * already ends with `sound.ms`. A scene with layers that start after the voice or end with it has times of its own
 * (`voiceOrderTiming`).
 */
export function sceneTiming(input: SceneTimingInput): SceneTiming {
  const reserve = (input.exact && input.hasVideo) || input.trimmedStart;
  const voiceStartMs = Math.min(input.soundMs, VOICE_START_MAX_MS);
  if (input.order && input.voiceMs !== null) {
    return voiceOrderTiming(input, input.order, voiceStartMs, voiceStartMs + input.voiceMs, reserve);
  }
  const limit = input.exact || reserve ? EXACT_VISIBLE_MAX_MS : 60_000;
  const visibleMs = Math.min(limit, input.voiceMs !== null
    ? Math.max(input.visualMs, voiceStartMs + input.voiceMs + 2_000)
    : input.visualMs);
  return {
    visual_ms: input.visualMs,
    visible_ms: visibleMs,
    voice_start_ms: voiceStartMs,
    ...(reserve ? { start_wait_ms: EXACT_START_WAIT_MS } : {}),
    ...(reserve && !input.exact ? { audio_end_ms: visibleMs } : {}),
    ...(input.exact && input.endUncertain ? { end_uncertain: true as const } : {})
  };
}

/**
 * Times of a scene with an order: the transition is planned at the end of the voice and ends the scene by the same
 * rule as in the overlay. Such a scene never ends early. Outside the exact duration it always carries
 * `audio_end_ms`; only overlay pages that do not know the order read it.
 */
function voiceOrderTiming(input: SceneTimingInput, order: VoiceOrderLengths, voiceStartMs: number, voiceEndMs: number,
  reserve: boolean): SceneTiming {
  const block: SceneAfterVoice = { voice_end_ms: voiceEndMs, wait_ms: VOICE_ORDER_WAIT_MS,
    min_visible_ms: order.min_visible_ms, rest_ms: order.rest_ms };
  const { endMs } = voiceTransition({ order: block, visualMs: input.visualMs, result: "spoken", transitionMs: voiceEndMs,
    limitMs: reserve ? EXACT_VISIBLE_MAX_MS : VOICE_ORDER_VISIBLE_MAX_MS, hasLate: order.late, exitMs: 0 });
  return {
    visual_ms: input.visualMs,
    visible_ms: endMs,
    voice_start_ms: voiceStartMs,
    after_voice: block,
    ...(reserve ? { start_wait_ms: EXACT_START_WAIT_MS } : {}),
    ...(input.exact ? {} : { audio_end_ms: endMs })
  };
}

function squareBoundsOnCanvas(geometry: { x: number; y: number; w: number; h: number },
  canvas: CanvasSize): { x: number; y: number; w: number; h: number } {
  const width = Math.min(geometry.w * canvas.w, geometry.h * canvas.h);
  const w = width / canvas.w;
  const h = width / canvas.h;
  return { x: geometry.x + (geometry.w - w) / 2, y: geometry.y + (geometry.h - h) / 2, w, h };
}

export function textStyle(layer: TextLayer): NonNullable<ResolvedLayer["style"]> {
  return {
    font: layer.font,
    weight: layer.weight,
    size_pct: layer.size_pct,
    color: layer.color,
    stroke: layer.stroke,
    shadow: layer.shadow,
    align: layer.align,
    valign: layer.valign,
    max_lines: layer.max_lines,
    bg: layer.bg
  };
}

/**
 * Der Satz von `{event}`, gemeinsam für Stream, Vorschau und Aktionen. Das Ergebnis ist fertig: Es wird nicht noch
 * einmal als Vorlage gelesen, denn Belohnung und Befehl sind Fremdtext. Fehlt ein Wert, kommt der Satz ohne ihn aus.
 */
export function eventPhrase(type: string, values: Record<string, string | number | null | undefined>): string {
  const value = (key: string): string => String(values[key] ?? "").replace(/\s+/gu, " ").trim();
  const amount = value("amount");
  const viewers = value("viewers") || amount;
  const months = value("months");
  const level = value("level");
  const count = value("count");
  const bits = `${amount} ${Number(amount) === 1 ? "Bit" : "Bits"}`;
  switch (type) {
    case "channel.raid":
      return viewers ? `raidet mit ${viewers} Zuschauer${Number(viewers) === 1 ? "" : "n"}` : "raidet";
    case "channel.follow": return "folgt jetzt";
    case "channel.subscribe": return value("tier") ? `hat abonniert (${value("tier")})` : "hat abonniert";
    case "channel.subscription.gift":
      if (!amount) return "verschenkt Subs";
      return Number(amount) === 1 ? "verschenkt einen Sub" : `verschenkt ${amount} Subs`;
    case "channel.subscription.message":
      if (!(Number(months) > 0)) return "hat erneut abonniert";
      return Number(months) === 1 ? "ist seit einem Monat dabei" : `ist seit ${months} Monaten dabei`;
    case "channel.cheer": return amount ? `schenkt ${bits}` : "schenkt Bits";
    case "channel.bits.use":
      if (value("type") === "power_up" || value("type") === "custom_power_up") return "nutzt Bits für ein Power-up";
      return amount ? `nutzt ${bits}` : "nutzt Bits";
    case "channel.channel_points_custom_reward_redemption.add": return `löst ${value("reward") || "eine Belohnung"} ein`;
    case "channel.shoutout.create": return "bekommt einen Shoutout";
    case "channel.shoutout.receive": return "gibt dir einen Shoutout";
    case "channel.hype_train.begin": return "Hype Train gestartet";
    case "channel.hype_train.progress": return level ? `Hype Train Level ${level}` : "Hype Train läuft";
    case "channel.hype_train.end": return level ? `Hype Train beendet bei Level ${level}` : "Hype Train beendet";
    case "channel.chat.message": return value("command") ? `schreibt ${value("command")}` : "schreibt im Chat";
    case "alertwerk.test": return "testet Alertwerk";
    case "alertwerk.follow_wave":
      if (!count) return "neue Follower";
      return Number(count) === 1 ? "1 neuer Follower" : `${count} neue Follower`;
    default: return "";
  }
}

/**
 * `{event}` für alles, was den Kanal verlässt. Der Befehl ist Zuschauertext und steht nur bereinigt im Satz: Bei
 * blockiertem Zuschauer, einem Sperrbegriff oder einer Adresse darin, oder wenn nach dem Bereinigen nur „!“ bleibt,
 * heißt es „schreibt im Chat“.
 */
export function guardedEventPhrase(type: string, values: Record<string, string | number | null | undefined>,
  { blocked, blockTerms }: { blocked: boolean; blockTerms: string[] }): string {
  const command = normalizePolicyText(String(values.command ?? ""));
  const shown = !blocked && command !== "!" && isSafeMessage(command, blockTerms);
  return eventPhrase(type, { ...values, command: shown ? command : "" });
}

function validateAnimation(value: unknown, path: string, add: (path: string, code: string) => void): void {
  if (!isRecord(value) || typeof value.type !== "string" || !ANIMATION_TYPES.has(value.type) ||
      !nonNegativeInteger(value.delay_ms) || !nonNegativeInteger(value.duration_ms) ||
      (value.delay_ms as number) + (value.duration_ms as number) > 5_000 ||
      (value.type === "slide" && (typeof value.from !== "string" || !SLIDE_DIRECTIONS.has(value.from)))) {
    add(path, "animation");
  }
}

/** The default of both fields is their absence; the speaking layer only shows during the voice anyway. */
function validateLayerTiming(
  layer: Record<string, unknown>,
  path: string,
  add: (path: string, code: string) => void
): void {
  if (layer.type === "speaking") {
    if (hasOwn(layer, "start")) add(`${path}.start`, "unsupported");
    if (hasOwn(layer, "end")) add(`${path}.end`, "unsupported");
    return;
  }
  if (hasOwn(layer, "start") && layer.start !== "after_voice") add(`${path}.start`, "layer_timing");
  if (hasOwn(layer, "end") && layer.end !== "with_voice") add(`${path}.end`, "layer_timing");
  // Both together would never show the layer.
  if (layer.start === "after_voice" && layer.end === "with_voice") add(path, "layer_timing_conflict");
}

function validStroke(value: unknown): boolean {
  return value === null || (isRecord(value) && isColor(value.color) && inRange(value.width_pct, 0, 10));
}

function validShadow(value: unknown): boolean {
  return value === null || (isRecord(value) && isColor(value.color) && inRange(value.blur_pct, 0, 20) &&
    inRange(value.dx_pct, -20, 20) && inRange(value.dy_pct, -20, 20));
}

function validBackground(value: unknown): boolean {
  return value === null || (isRecord(value) && isColor(value.color) && inRange(value.radius_pct, 0, 50) &&
    inRange(value.pad_pct, 0, 50));
}

function validateShape(
  candidate: Record<string, unknown>,
  path: string,
  add: (path: string, code: string) => void
): void {
  if (!isStringMember(candidate.shape, SHAPE_TYPES)) {
    add(`${path}.shape`, "shape");
  }
  if (candidate.shape === "rounded") {
    if (!inRange(candidate.radius_pct, 0, 50)) add(`${path}.radius_pct`, "range");
  } else if (hasOwn(candidate, "radius_pct")) {
    add(`${path}.radius_pct`, "unexpected");
  }
  if (!validShapeFill(candidate.fill)) add(`${path}.fill`, "fill");
  if (!validBorder(candidate.border)) add(`${path}.border`, "border");
  if (!validGlow(candidate.glow)) add(`${path}.glow`, "glow");
  if (hasOwn(candidate, "fit")) add(`${path}.fit`, "unexpected");
}

function validShapeFill(value: unknown): boolean {
  if (value === null) return true;
  if (!isRecord(value)) return false;
  if (hasOwn(value, "color")) return Object.keys(value).length === 1 && isColor(value.color);
  if (!isRecord(value.gradient) || Object.keys(value).length !== 1) return false;
  return Object.keys(value.gradient).length === 3 && isColor(value.gradient.from) && isColor(value.gradient.to) &&
    Number.isInteger(value.gradient.angle) && inRange(value.gradient.angle, 0, 359);
}

function validBorder(value: unknown): boolean {
  return value === null || (isRecord(value) && Object.keys(value).length === 2 &&
    isColor(value.color) && inRange(value.width_pct, 0.1, 10));
}

function validGlow(value: unknown): boolean {
  return value === null || (isRecord(value) && Object.keys(value).length === 3 && isColor(value.color) &&
    inRange(value.blur_pct, 0, 10) && inRange(value.spread_pct, 0, 5));
}

function validRing(value: unknown): boolean {
  return value === null || (isRecord(value) && Object.keys(value).length === 2 &&
    isColor(value.color) && inRange(value.width_pct, 0.1, 5));
}

export function isColor(value: unknown): boolean {
  return typeof value === "string" && COLOR_PATTERN.test(value);
}

function isStringMember(value: unknown, values: ReadonlySet<string>): value is string {
  return typeof value === "string" && values.has(value);
}

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function validateMediaList(
  layer: Record<string, unknown>,
  path: string,
  mediaKinds: ReadonlyMap<number, string> | undefined,
  add: (path: string, code: string) => void
): void {
  const list = layer.media_list;
  const listPath = `${path}.media_list`;
  if (!isRecord(list) || Object.keys(list).length !== 1 || !Array.isArray(list.ids) ||
      list.ids.length < 1 || list.ids.length > MEDIA_LIST_MAX ||
      list.ids.some((id) => !positiveInteger(id)) || new Set(list.ids).size !== list.ids.length) {
    add(listPath, "media_list");
    return;
  }
  if (!mediaKinds) return;
  const ids = list.ids as number[];
  if (ids.some((id) => {
    const kind = mediaKinds.get(id);
    return kind !== "video" && kind !== "image";
  })) {
    add(listPath, "media_kind");
    return;
  }
  const expected = ids.some((id) => mediaKinds.get(id) === "video") ? "video" : "image";
  if (layer.type !== expected) add(`${path}.type`, "media_list_type");
  if (layer.media_id !== primaryMediaId(ids, mediaKinds as ReadonlyMap<number, MediaKind>)) {
    add(`${path}.media_id`, "media_list_primary");
  }
}

function positiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

function nonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(value: object, property: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, property);
}
