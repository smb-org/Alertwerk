/**
 * Trimmed version of a stored scene. An event stores only the untrimmed scene (`render.scene`) plus this small
 * record of what the trim changes (`render.trim`); the version for an overlay page that can trim is derived from
 * both when it is sent, also for a replay.
 */
import { VOICE_START_MAX_MS } from "./media-list";
import type {
  ResolvedLayer, ResolvedScene, SceneAfterVoice, SceneEarlyEnd, SceneVoicePlan, SceneVoiceVideo
} from "./types";

/** Trim of one video layer of the scene; `ms` is the effective length of the clip, `null` when unknown. */
export interface SceneTrimLayer {
  id: string;
  start_ms: number;
  end_ms: number | null;
  ms: number | null;
}

/** `render.trim`: the trimmed layers and the time values of the trimmed scene, always complete. */
export interface SceneTrim {
  layers: SceneTrimLayer[];
  visual_ms: number;
  visible_ms: number;
  start_wait_ms: number | null;
  audio_end_ms: number | null;
  end_uncertain: true | null;
  /** Missing in a record stored before the field existed; then the scene never ends early. */
  early_end: SceneEarlyEnd | null;
  deadline_ms: number;
  /** Times of the order after the voice. Missing, never `null`, for a scene without an order. */
  after_voice?: SceneAfterVoice;
  /** Plan der Sprachteile in der zugeschnittenen Fassung, ohne Adressen. Nur bei Szenen mit `voice_order`. */
  voice_plan?: SceneVoicePlan;
}

/**
 * What `applySceneTrim` needs from a directly resolved trimmed scene, or `null` when no layer of it is trimmed.
 * `layerMs` gives the effective clip length of a layer.
 */
export function sceneTrimFromScene(trimmed: ResolvedScene, deadlineMs: number,
  layerMs: (layerId: string) => number | null): SceneTrim | null {
  const layers: SceneTrimLayer[] = [];
  for (const layer of trimmed.layers) {
    const trim = layer.type === "video" ? layer.media?.trim : undefined;
    if (trim) layers.push({ id: layer.id, start_ms: trim.start_ms, end_ms: trim.end_ms, ms: layerMs(layer.id) });
  }
  if (layers.length === 0) return null;
  return {
    layers,
    visual_ms: trimmed.visual_ms,
    visible_ms: trimmed.visible_ms,
    start_wait_ms: trimmed.start_wait_ms ?? null,
    audio_end_ms: trimmed.audio_end_ms ?? null,
    end_uncertain: trimmed.end_uncertain ?? null,
    early_end: trimmed.early_end ? { layers: [...trimmed.early_end.layers], min_ms: trimmed.early_end.min_ms } : null,
    deadline_ms: deadlineMs,
    ...(trimmed.after_voice ? { after_voice: { ...trimmed.after_voice } } : {}),
    ...(trimmed.voice_order ? { voice_plan: { ...trimmed.voice_order.plan } } : {})
  };
}

/**
 * The trimmed scene from the stored untrimmed one. Equal to the scene `resolveScene` gives directly with the trimmed
 * lengths, also after serialization: sets `media.trim` on the named video layers, replaces the time values and sets
 * `sound.ms` to the new visible length exactly when the stored scene has one (exact duration). Speech keeps its
 * times; an image never gets a trim. A record without `after_voice` gives a scene without any order. Does not change
 * its input.
 *
 * Eine Szene mit `voice_order` behält ihre Teile und bekommt den Plan und den Start der Stimme aus dem Eintrag. Fehlt
 * dort der Plan, entfallen Block und Anker: Zeiten beider Fassungen werden nie gemischt.
 */
export function applySceneTrim(scene: ResolvedScene, trim: SceneTrim): ResolvedScene {
  const edges = new Map(trim.layers.map((layer) => [layer.id, layer]));
  const ordered = scene.voice_order ? trim.voice_plan !== undefined : trim.after_voice !== undefined;
  const layers = Array.isArray(scene.layers) ? scene.layers.map((stored): ResolvedLayer => {
    const layer = ordered ? stored : withoutOrder(stored);
    const edge = edges.get(layer.id);
    if (!edge || layer.type !== "video" || !layer.media || layer.media.kind !== "video") return layer;
    return { ...layer, media: { ...layer.media, trim: { start_ms: edge.start_ms, end_ms: edge.end_ms } } };
  }) : scene.layers;
  const result: ResolvedScene = { ...scene, layers, visual_ms: trim.visual_ms, visible_ms: trim.visible_ms };
  delete result.start_wait_ms;
  delete result.audio_end_ms;
  delete result.end_uncertain;
  delete result.early_end;
  delete result.after_voice;
  delete result.voice_order;
  if (scene.voice_order && trim.voice_plan) {
    result.voice_order = { parts: scene.voice_order.parts, plan: { ...trim.voice_plan } };
    if (scene.tts) result.tts = { ...scene.tts, start_ms: trim.voice_plan.first_ms };
  }
  if (trim.start_wait_ms !== null) result.start_wait_ms = trim.start_wait_ms;
  if (trim.audio_end_ms !== null) result.audio_end_ms = trim.audio_end_ms;
  if (trim.end_uncertain !== null) result.end_uncertain = trim.end_uncertain;
  if (trim.end_uncertain !== null && trim.early_end !== null) {
    result.early_end = { layers: [...trim.early_end.layers], min_ms: trim.early_end.min_ms };
  }
  if (trim.after_voice && !scene.voice_order) result.after_voice = { ...trim.after_voice };
  if (scene.sound && scene.sound.ms !== undefined) result.sound = { ...scene.sound, ms: trim.visible_ms };
  return result;
}

function withoutOrder(layer: ResolvedLayer): ResolvedLayer {
  const copy = { ...layer };
  delete copy.start;
  delete copy.end;
  return copy;
}

/** A stored `render.trim`, or `null` when it is missing or malformed; then the scene plays untrimmed. */
export function parseSceneTrim(value: unknown): SceneTrim | null {
  if (!isRecord(value) || !Array.isArray(value.layers) || value.layers.length === 0) return null;
  const layers: SceneTrimLayer[] = [];
  for (const layer of value.layers) {
    if (!isRecord(layer) || typeof layer.id !== "string" || !wholeMs(layer.start_ms) ||
        !(layer.end_ms === null || wholeMs(layer.end_ms)) || !(layer.ms === null || wholeMs(layer.ms))) return null;
    layers.push({ id: layer.id, start_ms: layer.start_ms, end_ms: layer.end_ms, ms: layer.ms });
  }
  const { visual_ms: visual, visible_ms: visible, start_wait_ms: wait, audio_end_ms: audioEnd,
    end_uncertain: uncertain, deadline_ms: deadline } = value;
  if (!wholeMs(visual) || !stageMs(visible) || !stageMs(deadline) || deadline === 0 ||
      !(wait === null || stageMs(wait)) || !(audioEnd === null || stageMs(audioEnd)) ||
      !(uncertain === null || uncertain === true)) return null;
  const earlyEnd = value.early_end === undefined ? null : parseEarlyEnd(value.early_end);
  if (earlyEnd === undefined) return null;
  const order = value.after_voice === undefined ? undefined : parseAfterVoice(value.after_voice);
  if (order === null) return null;
  const voicePlan = value.voice_plan === undefined ? undefined : parseVoicePlan(value.voice_plan);
  if (voicePlan === null) return null;
  return { layers, visual_ms: visual, visible_ms: visible, start_wait_ms: wait, audio_end_ms: audioEnd,
    end_uncertain: uncertain, early_end: earlyEnd, deadline_ms: deadline,
    ...(order ? { after_voice: order } : {}), ...(voicePlan ? { voice_plan: voicePlan } : {}) };
}

/** `null` for none, `undefined` for a malformed value. */
function parseEarlyEnd(value: unknown): SceneEarlyEnd | null | undefined {
  if (value === null) return null;
  if (!isRecord(value) || !Array.isArray(value.layers) || value.layers.length === 0 ||
      !value.layers.every((id) => typeof id === "string") || !stageMs(value.min_ms)) return undefined;
  return { layers: [...value.layers as string[]], min_ms: value.min_ms };
}

/** `null` for a malformed value. The voice may end after the 60 s of the stage. */
function parseAfterVoice(value: unknown): SceneAfterVoice | null {
  if (!isRecord(value)) return null;
  const { voice_end_ms: voiceEnd, wait_ms: wait, min_visible_ms: minVisible, rest_ms: rest } = value;
  if (!wholeMs(voiceEnd) || !wholeMs(wait) || !wholeMs(minVisible) || !wholeMs(rest)) return null;
  return { voice_end_ms: voiceEnd, wait_ms: wait, min_visible_ms: minVisible, rest_ms: rest };
}

/** `null` bei einem defekten Plan. Wie bei `after_voice` darf die Stimme nach den 60 s der Bühne enden. */
function parseVoicePlan(value: unknown): SceneVoicePlan | null {
  if (!isRecord(value)) return null;
  const { first_ms: first, sound_wait_ms: soundWait, wait_ms: wait, last_at: lastAt, min_visible_ms: minVisible,
    late_ms: late } = value;
  if (!wholeMs(first) || !wholeMs(soundWait) || soundWait > VOICE_START_MAX_MS || !wholeMs(wait) || !wholeMs(minVisible) ||
      !wholeMs(late) || !(lastAt === "before" || lastAt === "with" || lastAt === "after")) return null;
  const video = value.video === null ? null : parseVoiceVideo(value.video);
  if (video === undefined) return null;
  return { first_ms: first, sound_wait_ms: soundWait, wait_ms: wait, last_at: lastAt, min_visible_ms: minVisible,
    late_ms: late, video };
}

/** `undefined` for a malformed value. Only a clip end may have an unknown length. */
function parseVoiceVideo(value: unknown): SceneVoiceVideo | undefined {
  if (!isRecord(value) || !Array.isArray(value.layers) || value.layers.length === 0 ||
      !value.layers.every((id) => typeof id === "string") || !Array.isArray(value.ends) || value.ends.length === 0 ||
      !wholeMs(value.ms) || !wholeMs(value.cap_ms)) return undefined;
  const ends: SceneVoiceVideo["ends"] = [];
  for (const end of value.ends) {
    if (!isRecord(end)) return undefined;
    const { id, ms, by } = end;
    if (typeof id !== "string" || !(by === "clip" || by === "time") || !(wholeMs(ms) || (ms === null && by === "clip"))) {
      return undefined;
    }
    ends.push({ id, ms, by });
  }
  return { layers: [...value.layers as string[]], ends, ms: value.ms, cap_ms: value.cap_ms };
}

function wholeMs(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function stageMs(value: unknown): value is number {
  return wholeMs(value) && value <= 60_000;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
