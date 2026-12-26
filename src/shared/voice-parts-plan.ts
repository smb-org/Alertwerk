/** Zeitplan einer Szene mit Sprachteilen (`scene.voice_order`). Die Schritte selbst stehen in `voice-parts-run.ts`. */
import {
  EXACT_START_WAIT_MS, EXACT_VISIBLE_MAX_MS, longestExitMs, VOICE_ORDER_VISIBLE_MAX_MS, VOICE_ORDER_WAIT_MS,
  VOICE_START_MAX_MS, type MediaChoice
} from "./media-list";
import type { AlertDocument, CompositionLayer, SceneVoicePart, SceneVoicePlan, SceneVoiceVideo, VoicePosition } from "./types";
import { groupLength, voiceOrderLengths, type VoiceOrderInput } from "./voice-order";
import { isVideoLayer } from "./voice-parts";
import { voicePartsEnd, voicePartsNext, type VoicePartsState } from "./voice-parts-run";

/** Teile einer Zustellung in Abspielreihenfolge und die letzte Stelle, die für sie möglich ist. */
export interface SceneVoiceInput {
  parts: SceneVoicePart[];
  last_at: VoicePosition;
}

export interface VoicePartsTimingInput extends VoiceOrderInput {
  /** Dokument mit angewandter Medienwahl und ohne Anker am Video (`withoutVideoAnchors`). */
  doc: AlertDocument;
  /** Genaue Dauer. */
  exact: boolean;
  /** Länge des festen Sounds, 0 ohne einen. */
  soundMs: number;
  /** Mit mindestens einem Teil. */
  voice: SceneVoiceInput;
}

export interface VoicePartsTiming {
  plan: SceneVoicePlan;
  /** Länge, wenn kein Teil zu hören ist. */
  visual_ms: number;
  visible_ms: number;
  start_wait_ms?: number;
  audio_end_ms?: number;
}

/** Eine Ebene „des Videos“, auch wenn die Medienliste ein Bild gewählt hat. */
function ofVideo(layer: CompositionLayer, choice: MediaChoice | null): boolean {
  return isVideoLayer(layer) || layer.id === choice?.layer_id;
}

/** Beim Abspielen zählt am Video allein `tts.order`, gleich welcher Anker gespeichert ist. */
export function withoutVideoAnchors(doc: AlertDocument, choice: MediaChoice | null): AlertDocument {
  return { ...doc, layers: doc.layers.map((layer) => {
    if (!ofVideo(layer, choice)) return layer;
    const copy = { ...layer };
    delete copy.start;
    delete copy.end;
    return copy;
  }) };
}

export function voicePartsTiming(input: VoicePartsTimingInput): VoicePartsTiming {
  const { voice } = input;
  const layers = input.doc.layers.filter((layer) => input.layerIds.has(layer.id));
  // Wie das Ende des Videos bestimmt auch die Mindestlänge allein der gewählte Eintrag. Die genaue Dauer rechnet schon so.
  const choiceDecides = !input.exact && layers.some((layer) => layer.id === input.choice?.layer_id);
  const visualMs = choiceDecides ? groupLength(input, layers) : input.visualMs;
  const lengths = voiceOrderLengths({ ...input, visualMs });
  const plan: SceneVoicePlan = {
    first_ms: 0,
    sound_wait_ms: Math.min(input.soundMs, VOICE_START_MAX_MS),
    wait_ms: VOICE_ORDER_WAIT_MS,
    last_at: voice.last_at,
    min_visible_ms: lengths?.min_visible_ms ?? visualMs,
    late_ms: lengths?.late ? lengths.rest_ms : 0,
    video: sceneVideo(input, layers)
  };
  const played = playPlan(plan, voice.parts);
  plan.first_ms = played.firstMs;

  // Ein Teil davor hält die Videos zurück; dann wartet der Start der Uhr auf keines.
  const reserve = voice.parts.every((part) => part.at !== "before") && layers.some((layer) => layer.type === "video");
  const leaving = layers.filter((layer) => layer.end === "with_voice");
  const { endMs } = voicePartsEnd({
    spokenEndMs: played.spokenEndMs,
    videoEndMs: played.videoEndMs,
    anchorMs: played.anchorMs,
    lateMs: plan.late_ms,
    hasLate: lengths?.late === true,
    minVisibleMs: plan.min_visible_ms,
    visualMs,
    leaveExitMs: longestExitMs(leaving),
    allLeave: leaving.length > 0 && layers.every((layer) => layer.end === "with_voice" || layer.type === "speaking"),
    limitMs: reserve ? EXACT_VISIBLE_MAX_MS : VOICE_ORDER_VISIBLE_MAX_MS
  });
  return {
    plan,
    visual_ms: visualMs,
    visible_ms: endMs,
    ...(reserve ? { start_wait_ms: EXACT_START_WAIT_MS } : {}),
    ...(input.exact ? {} : { audio_end_ms: endMs })
  };
}

/** Die Ebenen „des Videos“ und wann sie zu Ende sind, oder `null`, wenn die Szene keine zeigt. */
function sceneVideo(input: VoicePartsTimingInput, layers: CompositionLayer[]): SceneVoiceVideo | null {
  const { min_ms: minMs, max_ms: maxMs, mode } = input.doc.duration;
  const shown = layers.filter((layer) => ofVideo(layer, input.choice));
  if (shown.length === 0) return null;
  const capMs = mode === "fixed" ? minMs : maxMs;
  const chosen = shown.filter((layer) => layer.id === input.choice?.layer_id);
  const ends = (chosen.length > 0 ? chosen : shown).map((layer): SceneVoiceVideo["ends"][number] => {
    if (layer.type !== "video") return { id: layer.id, ms: Math.min(capMs, minMs), by: "time" };
    const length = input.lengths.get(layer.media_id);
    const ms = length && length.state !== "unknown" && length.ms > 0 ? length.ms : null;
    // Wie `exactVisual`: Bei genauer Dauer hebt die Mindestdauer eine bloße Obergrenze nicht an.
    const floorMs = input.exact && ms !== null && length?.state === "at_most" ? 0 : minMs;
    if (layer.loop) return { id: layer.id, ms: Math.min(capMs, Math.max(floorMs, ms ?? 0)), by: "time" };
    return { id: layer.id, ms: ms === null ? null : Math.min(capMs, ms), by: "clip" };
  });
  return {
    layers: shown.map((layer) => layer.id),
    ends,
    ms: Math.max(...ends.map((end) => end.ms ?? Math.min(capMs, minMs))),
    cap_ms: capMs
  };
}

/** Spielt den Ablauf mit geplanten Enden durch, nach denselben Schritten wie das Overlay. */
function playPlan(plan: SceneVoicePlan, parts: SceneVoicePart[]): {
  firstMs: number; spokenEndMs: number; videoEndMs: number; anchorMs: number;
} {
  const state: VoicePartsState = {
    plan, videoStartedMs: null, videoEndedMs: null,
    parts: parts.map(({ at }) => ({ at, state: "waiting", endedMs: null, heard: false }))
  };
  let firstMs: number | null = null;
  let spokenEndMs = 0;
  // Jede Runde startet das Video oder erledigt einen Teil, die letzte liefert den Einsatz.
  for (let round = 0; round < parts.length + 2; round += 1) {
    const { startVideoMs, speak, anchorMs } = voicePartsNext(state);
    if (plan.video && state.videoStartedMs === null && startVideoMs !== null) {
      state.videoStartedMs = startVideoMs;
      state.videoEndedMs = startVideoMs + plan.video.ms;
    } else if (speak) {
      firstMs ??= speak.atMs;
      spokenEndMs = speak.atMs + parts[speak.index]!.ms;
      Object.assign(state.parts[speak.index]!, { state: "done", endedMs: spokenEndMs, heard: true });
    } else if (anchorMs !== null) {
      return { firstMs: firstMs ?? 0, spokenEndMs, videoEndMs: state.videoEndedMs ?? 0, anchorMs };
    }
  }
  throw new Error("voice parts never settle");
}
