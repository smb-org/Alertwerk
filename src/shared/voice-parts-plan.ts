/** Zeitplan einer Szene mit Sprachteilen (`scene.voice_order`). Die Schritte selbst stehen in `voice-parts-run.ts`. */
import {
  EXACT_START_WAIT_MS, EXACT_VISIBLE_MAX_MS, longestExitMs, VOICE_ORDER_VISIBLE_MAX_MS, VOICE_ORDER_WAIT_MS,
  VOICE_START_MAX_MS, type MediaChoice
} from "./media-list";
import type {
  AlertDocument, CompositionLayer, LayerAnimation, ResolvedScene, SceneVoicePart, SceneVoicePlan, SceneVoiceVideo, VoicePosition
} from "./types";
import {
  groupLength, sceneSpans, voiceOrderLengths, type LayerWindow, type overlayTiming, type VoiceOrderInput
} from "./voice-order";
import { isVideoLayer } from "./voice-parts";
import { voicePartsEnd, voicePartsNext, type VoicePartsState } from "./voice-parts-run";

/** Teile einer Zustellung in Abspielreihenfolge und die letzte Stelle, die für sie möglich ist. */
export interface SceneVoiceInput {
  parts: SceneVoicePart[];
  last_at: VoicePosition;
}

/** Beispielteile des Editors: Stelle und Länge, aber nichts zu hören. */
export interface SceneSampleVoice {
  parts: Array<Pick<SceneVoicePart, "at" | "ms">>;
  last_at: VoicePosition;
}

/** Abschnitt in ms ab Start der Uhr. */
export interface VoiceSpan {
  startMs: number;
  endMs: number;
}

/** Wann ein Video zur Ruhe kommt, wie `dropClip` und `endVideo` im Overlay. */
export interface VoiceClipEnd {
  /** Ab hier steht sein Bild und es ist stumm; `null`: Es wiederholt sich und hält nie an. */
  holdMs: number | null;
  /** Ab hier ist es stumm. */
  silentMs: number;
}

/** Geplante Zeiten eines Ablaufs, noch ohne die Grenze der Szene. */
export interface VoicePartsSchedule {
  /** In Abspielreihenfolge. */
  parts: VoiceSpan[];
  /** `null`, wenn die Szene kein Video zeigt. */
  video: VoiceSpan | null;
  /** Einsatz der anderen Ebenen. */
  anchorMs: number;
  /** Den Ebenen nach der Sprachausgabe bleibt bis zur Grenze noch genug Zeit. */
  playLate: boolean;
  /** Je Video-Ebene; ein Bild aus der Medienliste fehlt hier. */
  clips: Map<string, VoiceClipEnd>;
}

type ScheduleLayer = Pick<CompositionLayer, "id" | "type" | "start"> & { loop?: boolean };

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
  // Ein Teil davor hält die Videos zurück; dann wartet der Start der Uhr auf keines.
  const reserve = voice.parts.every((part) => part.at !== "before") && layers.some((layer) => layer.type === "video");
  const limitMs = reserve ? EXACT_VISIBLE_MAX_MS : VOICE_ORDER_VISIBLE_MAX_MS;
  const schedule = voicePartsSchedule({ plan, parts: voice.parts, layers, limitMs });
  plan.first_ms = schedule.parts[0]?.startMs ?? 0;
  const leaving = layers.filter((layer) => layer.end === "with_voice");
  const { endMs } = voicePartsEnd({
    spokenEndMs: schedule.parts.at(-1)?.endMs ?? 0,
    videoEndMs: schedule.video?.endMs ?? 0,
    anchorMs: schedule.anchorMs,
    lateMs: plan.late_ms,
    hasLate: lengths?.late === true,
    minVisibleMs: plan.min_visible_ms,
    visualMs,
    leaveExitMs: longestExitMs(leaving),
    allLeave: leaving.length > 0 && layers.every((layer) => layer.end === "with_voice" || layer.type === "speaking"),
    limitMs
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
export function voicePartsSchedule({ plan, parts, layers, limitMs }: {
  plan: SceneVoicePlan;
  /** In Abspielreihenfolge. */
  parts: ReadonlyArray<Pick<SceneVoicePart, "at" | "ms">>;
  /** Ebenen der Szene. */
  layers: readonly ScheduleLayer[];
  /** Spätestes Ende der Szene. */
  limitMs: number;
}): VoicePartsSchedule {
  const state: VoicePartsState = {
    plan, videoStartedMs: null, videoEndedMs: null,
    parts: parts.map(({ at }) => ({ at, state: "waiting", endedMs: null, heard: false }))
  };
  const spans: VoiceSpan[] = [];
  // Jede Runde startet das Video oder erledigt einen Teil, die letzte liefert den Einsatz.
  for (let round = 0; round < parts.length + 2; round += 1) {
    const { startVideoMs, speak, anchorMs } = voicePartsNext(state);
    if (plan.video && state.videoStartedMs === null && startVideoMs !== null) {
      state.videoStartedMs = startVideoMs;
      state.videoEndedMs = startVideoMs + plan.video.ms;
    } else if (speak) {
      const span = { startMs: speak.atMs, endMs: speak.atMs + parts[speak.index]!.ms };
      spans.push(span);
      Object.assign(state.parts[speak.index]!, { state: "done", endedMs: span.endMs, heard: true });
    } else if (anchorMs !== null) {
      const { videoStartedMs: startMs, videoEndedMs: endMs } = state;
      const video = startMs === null || endMs === null ? null : { startMs, endMs };
      const { playLate } = voicePartsEnd({ anchorMs, limitMs, hasLate: layers.some((layer) => layer.start === "after_voice"),
        spokenEndMs: spans.at(-1)?.endMs ?? null, videoEndMs: endMs ?? 0, lateMs: plan.late_ms,
        minVisibleMs: plan.min_visible_ms, visualMs: 0, leaveExitMs: 0, allLeave: false });
      return { parts: spans, video, anchorMs, playLate, clips: clipEnds(plan, video, layers) };
    }
  }
  throw new Error("voice parts never settle");
}

/** Ein Video, dessen Länge der Plan nicht nennt, läuft bis zum Ende seiner Datei, höchstens bis zum gemeinsamen Ende. */
function clipEnds(plan: SceneVoicePlan, video: VoiceSpan | null, layers: readonly ScheduleLayer[]): Map<string, VoiceClipEnd> {
  const clips = new Map<string, VoiceClipEnd>();
  if (!plan.video || !video) return clips;
  for (const layer of layers) {
    if (layer.type !== "video" || !plan.video.layers.includes(layer.id)) continue;
    if (layer.loop) { clips.set(layer.id, { holdMs: null, silentMs: video.endMs }); continue; }
    const ownMs = plan.video.ends.find((end) => end.id === layer.id)?.ms ?? plan.video.ms;
    const holdMs = Math.min(video.endMs, video.startMs + ownMs);
    clips.set(layer.id, { holdMs, silentMs: holdMs });
  }
  return clips;
}

type TimedScene = Pick<ResolvedScene, "visible_ms" | "start_wait_ms" | "voice_order" | "layers">;

/** Zeiten einer aufgelösten Szene, an ihrem Ende abgeschnitten. */
export interface SceneVoiceTimes extends Omit<VoicePartsSchedule, "parts" | "anchorMs"> {
  /** `null` für einen Teil, der erst hinter dem Ende begänne und deshalb entfällt. */
  parts: Array<VoiceSpan | null>;
  /** `null`, wenn der Einsatz an der Grenze liegt oder dahinter. */
  anchorMs: number | null;
}

/** Zeiten des Ablaufs einer Szene mit Sprachteilen, sonst `null`. Gerechnet wird mit der vorsichtigen Grenze (56 oder 58 s). */
export function sceneVoiceTimes(scene: TimedScene): SceneVoiceTimes | null {
  if (!scene.voice_order) return null;
  const { plan, parts } = scene.voice_order;
  const limitMs = scene.start_wait_ms === undefined ? VOICE_ORDER_VISIBLE_MAX_MS : EXACT_VISIBLE_MAX_MS;
  const schedule = voicePartsSchedule({ plan, parts, layers: scene.layers, limitMs });
  return {
    ...schedule,
    parts: schedule.parts.map((span) => cutSpan(span, scene.visible_ms)),
    anchorMs: schedule.anchorMs < limitMs ? schedule.anchorMs : null
  };
}

function cutSpan({ startMs, endMs }: VoiceSpan, untilMs: number): VoiceSpan | null {
  return startMs < untilMs ? { startMs, endMs: Math.min(endMs, untilMs) } : null;
}

/**
 * Abschnitte einzelner Stücke in Abspielreihenfolge: Stücke an derselben Stelle liegen nacheinander im selben Teil.
 * `null` für ein Stück, das entfällt.
 */
export function samplePieceSpans(scene: TimedScene, pieces: ReadonlyArray<Pick<SceneVoicePart, "at" | "ms">>): Array<VoiceSpan | null> {
  const times = sceneVoiceTimes(scene);
  const usedMs = new Map<VoicePosition, number>();
  return pieces.map(({ at, ms }) => {
    const offsetMs = usedMs.get(at) ?? 0;
    usedMs.set(at, offsetMs + ms);
    const part = times?.parts[scene.voice_order!.parts.findIndex((item) => item.at === at)];
    return part ? cutSpan({ startMs: part.startMs + offsetMs, endMs: part.startMs + offsetMs + ms }, part.endMs) : null;
  });
}

/**
 * Geplantes Fenster jeder Ebene, wie `playVoiceParts` im Overlay sie öffnet; `null` für eine Ebene, die entfällt. Szenen
 * ohne Sprachteile rechnet `sceneSpans`.
 */
export function sceneWindows(scene: TimedScene & Pick<ResolvedScene, "after_voice">,
  timing: typeof overlayTiming): Map<string, LayerWindow | null> {
  const times = sceneVoiceTimes(scene);
  if (!times) return sceneSpans(scene, timing);
  const { visible_ms: visibleMs, layers } = scene;
  const videoIds = new Set(scene.voice_order!.plan.video?.layers);
  const anchorMs = Math.min(times.anchorMs ?? visibleMs, visibleMs);
  const isLate = (layer: ResolvedScene["layers"][number]) => layer.start === "after_voice";
  const leaves = (layer: ResolvedScene["layers"][number]) => layer.end === "with_voice";
  const staying = layers.filter((layer) => isLate(layer) ? times.playLate : !leaves(layer));
  const spokenEndMs = Math.max(0, ...times.parts.map((part) => part?.endMs ?? visibleMs));
  const notBeforeMs = layers.some((layer) => isLate(layer) || leaves(layer)) ? Math.max(spokenEndMs, anchorMs) : spokenEndMs;
  const exits: LayerAnimation[] = staying.map((layer) => layer.exit);
  const { exitStartMs } = timing(visibleMs, exits, notBeforeMs);
  return new Map(layers.map((layer): [string, LayerWindow | null] => {
    if (leaves(layer)) {
      const exitEndMs = anchorMs + layer.exit.delay_ms + layer.exit.duration_ms;
      return [layer.id, { startMs: 0, exitStartMs: anchorMs, endMs: Math.min(visibleMs, exitEndMs) }];
    }
    if (isLate(layer) && !times.playLate) return [layer.id, null];
    const startMs = isLate(layer) ? anchorMs : videoIds.has(layer.id) ? times.video?.startMs ?? 0 : 0;
    return [layer.id, startMs < visibleMs ? { startMs, exitStartMs, endMs: visibleMs } : null];
  }));
}
