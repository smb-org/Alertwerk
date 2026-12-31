import { eventPhrase, renderTemplate, resolveScene } from "../../shared/compose";
import {
  applyMediaChoice, defaultMediaChoice, exactVisual, findMediaListLayer,
  type MediaChoice, type MediaKind
} from "../../shared/media-list";
import { SAMPLE } from "../../fixtures";
import { ALERT_ONLY_PLACEHOLDERS, PLACEHOLDERS_BY_EVENT } from "../../shared/catalog";
import { clipLength, mediaTrim, type ClipLength, type MediaTrim } from "../../shared/media-trim";
import { alertSpeech, speechTemplate, type AlertSpeechInput } from "../../shared/speech";
import { alertSpeechParts, alertSpeechTexts, type SpeechText } from "../../shared/speech-parts";
import { concreteSubType } from "../../shared/subscription";
import type { AlertPlaceInfo } from "../../shared/overlays";
import type { AlertDocument, CanvasSize, EventType, RenderState, ResolvedScene, RuleConditions, VoicePosition } from "../../shared/types";
import { normalizePolicyText } from "../../text-policy";
import { playableVoiceOrder } from "../../shared/voice-parts";
import { samplePieceSpans, sceneVoiceTimes, type SceneSampleVoice, type VoiceSpan } from "../../shared/voice-parts-plan";
import { testBodyFields } from "../live/test-values";
import { shownPlaceholders, testPlaceholders } from "../rules/rule-test-fields";
import type { EditorSnapshot } from "./store";

export interface EditorMedia {
  id: number;
  kind: "image" | "video" | "audio";
  name: string;
  mime: string;
  bytes: number;
  duration_ms: number | null;
  /** Trim of a video (`GET /media`); missing or `null` means the edge is not set. */
  trim_start_ms?: number | null;
  trim_end_ms?: number | null;
  /** Volume of a video (`GET /media`), 0..1; missing or `null` means unchanged. */
  volume?: number | null;
  /** Measured loudness of a video (`GET /media`); missing or `null` means never measured. */
  loudness?: import("../../shared/loudness").MediaLoudness | null;
  url: string;
  used_by?: Array<{ name: string }>;
  /** `GET /media`: die Datei ist nicht mehr gespeichert. */
  file_missing?: boolean;
}

export interface EditorAlert {
  id: number;
  record_id: string;
  name: string;
  revision: number;
  doc: AlertDocument;
  used_by?: Array<{ name: string }>;
  /** Zustand und Platz je Szene; fehlt in einem alten Cache. */
  places?: AlertPlaceInfo[];
}

/** Wann der Zustand `neutral` gilt; im Dashboard heißt er „Ohne Namen“. */
export const NAMELESS_HINT = "Ohne Namen: bei anonymen Cheers und gesperrten Namen.";

export const eventLabels: Record<string, string> = {
  "channel.raid": "Raid", "channel.follow": "Neuer Follower", "channel.subscribe": "Neuer Sub",
  "channel.subscription.gift": "Verschenkte Subs", "channel.subscription.message": "Resub",
  "channel.cheer": "Cheer", "channel.bits.use": "Bits", "channel.channel_points_custom_reward_redemption.add": "Kanalpunkte",
  "channel.shoutout.create": "Shoutout gestartet", "channel.shoutout.receive": "Shoutout erhalten",
  "channel.hype_train.begin": "Hype Train gestartet", "channel.hype_train.progress": "Hype Train läuft",
  "channel.hype_train.end": "Hype Train beendet", "channel.chat.message": "Chatnachricht",
  "alertwerk.test": "Test", "alertwerk.follow_wave": "Follow-Welle"
};

/** Nur für Platzhalter, die das Ereignis nicht füllt (#39), und für `{ai}`; alles andere kommt aus dem Beispielereignis. */
const examples: Record<string, string> = {
  name: SAMPLE.viewer.name, recipient: SAMPLE.guest.name, channel: SAMPLE.channel.name, viewers: "24", category: SAMPLE.category,
  tier: "Stufe 1", previous_tier: "Stufe 1", upgrade_kind: "Höhere Stufe", duration_months: "1",
  amount: "100", total_gifted: "250", months: "6", streak: "3", message: SAMPLE.message,
  type: "power_up", reward: SAMPLE.reward, cost: "500", level: "3", total: "1200", goal: "1600",
  progress: "75", command: SAMPLE.command, args: SAMPLE.args, count: "12",
  ai: "Ihr kommt direkt aus Elden Ring? Dann sind die Bosse hier ein Klacks."
};

/** „Extremwerte“: so lang und groß, wie es im Stream werden kann. Nur für die Vorschau, nie gespeichert oder gesendet. */
const extremeExamples: Record<string, string> = {
  name: "Superlanger_Anzeigename_X", recipient: "Noch_ein_sehr_langer_Name",
  channel: "Ein_sehr_langer_Kanalname", viewers: "99999", amount: "99999", count: "99999",
  total_gifted: "99999", cost: "99999", total: "99999", goal: "99999", months: "999", streak: "999", duration_months: "999", level: "999",
  category: "Software and Game Development", reward: "Eine Belohnung mit sehr langem Titel",
  message: "Eine sehr lange Nachricht, die über mehrere Zeilen läuft und zeigt, wo der Text abgeschnitten wird.",
  args: "mit einem sehr langen Zusatz hinter dem Befehl",
  ai: "Ihr kommt direkt aus einer sehr langen Runde Elden Ring? Dann sind die Bosse hier wirklich nur noch ein Klacks."
};

const CHAT = "channel.chat.message";

/** Der lange Zusatz steht im Chat nur hinter einem Befehl. */
function withExtremes(type: string, placeholders: Record<string, string>): Record<string, string> {
  return { ...placeholders, ...extremeExamples, ...(type === CHAT && !placeholders.command ? { args: "" } : {}) };
}

export interface PreviewRuleAction {
  type?: string;
  alert_id?: number;
  fallback_alert_id?: number;
}

export interface EditorPreviewRule {
  event_type?: string;
  conditions?: RuleConditions;
  always_actions?: PreviewRuleAction[];
  choices?: Array<{ actions?: PreviewRuleAction[] }>;
}

/** Offered for every event besides its own ones; the phrase is computed, the Claude text is an example. */
const alwaysPlaceholders = ["channel"] as const;
const allPlaceholderNames = new Set<string>([...Object.values(PLACEHOLDERS_BY_EVENT).flat(), ...alwaysPlaceholders, "ai"]);

export function placeholderNames(type: string): string[] {
  const own = PLACEHOLDERS_BY_EVENT[type as keyof typeof PLACEHOLDERS_BY_EVENT] ?? [];
  return [...own.filter((name) => name === "name"), "event", "channel", ...own.filter((name) => name !== "name"), "ai"];
}

/**
 * Example values for the placeholders. What the event fills live comes from its test event, so preview and test show
 * the same. `onlyLive` is the rule preview: whatever the event leaves empty stays empty. Editor, tiles and scene fill
 * those with an example (#39), but never the name of an anonymous event nor the command of a chat message without one.
 * With the `conditions` of a rule the event values are those of its test; `values` are own test values on
 * top, with the paths of `test-values.ts`. `event` is the phrase of the test event, without an example command.
 */
export function examplePlaceholdersForType(type: string, onlyLive = false,
  conditions?: RuleConditions, values: Record<string, unknown> = {}): Record<string, string> {
  return withExamples(type, knownEvent(type) ? shownPlaceholders(type, conditions, values) : {}, onlyLive);
}

const knownEvent = (type: string): type is EventType => Object.hasOwn(PLACEHOLDERS_BY_EVENT, type);

function withExamples(type: string, filled: ReturnType<typeof testPlaceholders>, onlyLive: boolean): Record<string, string> {
  const live = new Set<string>([...(knownEvent(type) ? PLACEHOLDERS_BY_EVENT[type] : []), ...alwaysPlaceholders]);
  // `recipient` bleibt wie live leer, sobald es mehr als ein Sub ist.
  const staysEmpty = type === CHAT ? ["name", "command", "args"] : ["name", "recipient"];
  const placeholder = (key: string): string => {
    const example = examples[key] ?? "";
    if (key === "ai") return example;
    if (!live.has(key)) return onlyLive ? "" : example;
    if (ALERT_ONLY_PLACEHOLDERS.includes(key)) return example;
    const value = String(filled[key] ?? "");
    return value || onlyLive || staysEmpty.includes(key) ? value : example;
  };
  return { ...Object.fromEntries([...allPlaceholderNames].map((key) => [key, placeholder(key)])),
    event: String(filled.event ?? "") };
}

/** Die eigenen Testwerte einer Ereignisart als `fields` für `/test`, dieselben für die Vorschau; ohne eigene `undefined`. */
export function previewTestFields(type: string, testValues: EditorSnapshot["preview"]["testValues"]): Record<string, unknown> | undefined {
  return testBodyFields(type, testValues?.[type] ?? {});
}

/**
 * Scene geometry always resolves against the persisted size; only SceneSize reads the editable draft.
 * `previewMedia` shows one entry (also an unticked one); without a usable one the default entry is shown.
 * `textOverride` is a rule's own text and replaces the main text.
 * `onlyLivePlaceholders` is the rule preview: placeholders the event does not fill live stay empty.
 * `ruleConditions` are the conditions of that rule; a sub rule shows a first sub or the upgrade it asks for.
 * `testValues` are own test values on top, see `examplePlaceholdersForType`.
 * `sampleVoice` gives a document that speaks an example voice: a length in ms (0 for none) or parts after `tts.order`.
 */
export function resolveEditorScene(doc: AlertDocument, media: readonly EditorMedia[], sceneSize: CanvasSize,
  type: string, state: RenderState, hiddenLayers: ReadonlySet<string> = new Set(),
  previewMedia?: EditorSnapshot["preview"]["media"], textOverride: string | null = null,
  onlyLivePlaceholders = false, sampleVoice: number | SceneSampleVoice = 0, extreme = false, ruleConditions?: RuleConditions,
  testValues?: Record<string, unknown>): ResolvedScene {
  const avatarPlaceholder = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="rgb(52 57 64)"/><circle cx="50" cy="36" r="18" fill="#a6a39b"/><path d="M14 100c2-23 16-36 36-36s34 13 36 36" fill="#a6a39b"/></svg>`;
  const examplesForType = examplePlaceholdersForType(type, onlyLivePlaceholders, ruleConditions, testValues);
  const placeholders = extreme ? withExtremes(type, examplesForType) : examplesForType;
  // The phrase follows the extreme values; that of a chat message has none and keeps the real command.
  if (extreme && type !== CHAT) placeholders.event = eventPhrase(type, placeholders);
  const event = { type, placeholders, avatarUrl: `data:image/svg+xml,${encodeURIComponent(avatarPlaceholder)}` };
  const mediaUrls = new Map(media.filter((item) => item.kind === "image" || item.kind === "video")
    .map((item) => [item.id, { url: item.url, kind: item.kind as "image" | "video",
      ...(item.kind === "video" && typeof item.volume === "number" ? { volume: item.volume } : {}) }]));
  const mediaDurations = new Map(media.filter((item) => item.duration_ms !== null)
    .map((item) => [item.id, item.duration_ms!]));
  const sound = media.find((item) => item.id === doc.sound_media_id && item.kind === "audio");
  const kinds = new Map<number, MediaKind>(media.map((item) => [item.id, item.kind]));
  const listLayer = findMediaListLayer(doc);
  const wanted = previewChoice(doc, kinds, previewMedia);
  // The preview choice replaces the list entry only on the list layer; on any other layer it applies on top of
  // the default entry. The length always follows the list (or, without a list, the shown medium).
  const listChoice = listLayer ? (wanted && wanted.layer_id === listLayer.id ? wanted : defaultMediaChoice(doc, kinds)) : null;
  const otherChoice = wanted && wanted.layer_id !== listLayer?.id ? wanted : null;
  // exactVisual ignores a choice on a layer without a list; there the length must follow the shown medium,
  // so the choice is applied to a copy first.
  const lengthDoc = !listLayer && otherChoice ? applyMediaChoice(doc, otherChoice) : doc;
  // The preview always shows the trimmed version, whatever overlay is connected; the times come from the same
  // calculation as on the server (`composeAlertScene`). Without a trim everything stays as before.
  const trims = new Map<number, MediaTrim>();
  const clips = new Map<number, ClipLength>();
  const clipDurations = new Map(mediaDurations);
  for (const item of media) {
    const clip = clipLength(item);
    clips.set(item.id, clip);
    const trim = mediaTrim(item);
    if (!trim) continue;
    trims.set(item.id, trim);
    if (clip.state === "unknown") clipDurations.delete(item.id);
    else clipDurations.set(item.id, clip.ms);
  }
  // Without a trim `clipLength` gives the stored lengths, so this equals `exactVisualMs` with them.
  const visual = exactVisual(lengthDoc, listChoice, state, clips);
  let chosenDoc = listLayer ? applyMediaChoice(doc, listChoice) : doc;
  if (otherChoice) chosenDoc = applyMediaChoice(chosenDoc, otherChoice);
  const visibleDoc = hiddenLayers.size
    ? { ...chosenDoc, layers: chosenDoc.layers.filter((layer) => !hiddenLayers.has(layer.id)) } : chosenDoc;
  return resolveScene(visibleDoc, state, event, {
    canvas: { ...sceneSize }, aiText: examples.ai, mediaUrls, soundUrl: sound?.url ?? null,
    availableMediaIds: new Set(media.map((item) => item.id)), textOverride,
    mediaDurations: clipDurations, clipLengths: clips, choice: listChoice,
    ...(typeof sampleVoice === "number" ? { sampleVoiceMs: sampleVoice } : { sampleVoice }), ...(trims.size > 0 ? { mediaTrims: trims } : {}),
    ...(visual === undefined ? {} : {
      visualMs: visual.ms, ...(visual.uncertain ? { endUncertain: true } : {}), ...(visual.earlyEnd ? { earlyEnd: visual.earlyEnd } : {})
    })
  });
}

/** Length of the example voice in the editor until the preview has played it once. */
export const EDITOR_SAMPLE_VOICE_MS = 5_000;
/** Mit `tts.order` teilt sich die Beispielstimme in Ansage und Nachricht, zusammen gleich lang. */
export const EDITOR_SAMPLE_PIECE_MS: Record<SpeechText["kind"], number> = { announcement: 2_000, message: 3_000 };

/** Eine geholte Stimme; `ms` ist dieselbe Länge, mit der auch der Stream rechnet. */
export interface VoiceAudio { url: string; ms: number }
/** Geholte Stimmen nach `voiceKey`. */
export type VoiceAudios = ReadonlyMap<string, VoiceAudio>;

export function voiceKey(voice: string, text: string): string { return `${voice}|${text}`; }

export interface EditorVoiceInput {
  type: string;
  state: RenderState;
  blockTerms: readonly string[];
  /** Ohne Eintrag gelten die angenommenen Längen. */
  audios?: VoiceAudios;
  /** Der Schalter „Extremwerte“: Gesprochen wird, was zu sehen ist. */
  extreme?: boolean;
  testValues?: EditorSnapshot["preview"]["testValues"];
  /** Einstellung der Regel zum Vorlesen der Nachricht; ohne sie gilt die des Alerts. */
  readUserText?: boolean | null;
}

/** Ein gesprochenes Stück der Beispielstimme; an derselben Stelle bilden beide zusammen einen Teil der Szene. */
export interface EditorVoicePiece { kind: SpeechText["kind"]; at: VoicePosition; ms: number }

/** What the stream would speak for a preview event: the same input as on the server, with the values the event really delivers. */
function previewSpeechInput(doc: AlertDocument,
  { type, state, blockTerms, readUserText = null, extreme, testValues }: EditorVoiceInput): AlertSpeechInput {
  // Not `shownPlaceholders`: the stream never speaks the example command of the chat.
  const live = knownEvent(type) ? testPlaceholders(type, undefined, previewTestFields(type, testValues)) : {};
  const placeholders = withExamples(type, live, true);
  const names = placeholderNames(type);
  if (extreme) for (const [key, value] of Object.entries(withExtremes(type, placeholders))) if (names.includes(key)) placeholders[key] = value;
  // Wie im Stream: Die Stimme nennt in `{event}` nie den Befehl.
  const phrase = eventPhrase(type, { ...placeholders, command: "" });
  placeholders.event = phrase;
  // No event fills `{ai}`: on the server it stays empty in the spoken text, the text of the AI comes as `aiText`.
  placeholders.ai = "";
  const hasMain = doc.layers.some((layer) => layer.type === "text" && layer.role === "main");
  return { doc, placeholders, phrase, neutral: state === "neutral",
    aiText: doc.ai.enabled && hasMain ? examples.ai! : null, textOverride: null, readUserText, blockTerms: [...blockTerms] };
}

/**
 * Was bei einem Alert mit gültigem `tts.order` zu hören ist, in Abspielreihenfolge; leer, wenn der Stream nichts zu
 * sagen hätte. `null` ohne `tts.order`: Dann gilt `editorSampleVoiceMs`.
 */
export function editorVoicePieces(doc: AlertDocument, input: EditorVoiceInput):
  { pieces: EditorVoicePiece[]; last_at: VoicePosition } | null {
  const order = playableVoiceOrder(doc);
  if (!order) return null;
  const speechInput = previewSpeechInput(doc, input);
  const speech = alertSpeechTexts(speechInput, order);
  const spoken = alertSpeechParts(speechInput, order);
  if (!speech?.ok || !spoken?.ok) return { pieces: [], last_at: order.announcement };
  const pieces = spoken.parts.flatMap(({ at, text }) => {
    const own = speech.texts.filter((item) => item.at === at);
    const audio = input.audios?.get(voiceKey(doc.tts.voice, text));
    return own.map((item, index): EditorVoicePiece => ({ kind: item.kind, at,
      ms: audio ? shareOf(audio.ms, own.map((piece) => piece.text.length), index) : EDITOR_SAMPLE_PIECE_MS[item.kind] }));
  });
  return { pieces, last_at: speech.last_at };
}

/** Anteil eines Stücks an einem gemeinsamen Audio, geschätzt nach der Textlänge; zusammen genau dessen Länge. */
function shareOf(ms: number, lengths: readonly number[], index: number): number {
  const total = lengths.reduce((sum, length) => sum + length, 0);
  const until = (count: number): number => Math.round(ms * lengths.slice(0, count).reduce((sum, length) => sum + length, 0) / total);
  return until(index + 1) - until(index);
}

/** Teile für die Szene: Stücke an derselben Stelle sind wie im Stream ein Audio. */
export function sampleVoiceOf({ pieces, last_at }: { pieces: readonly EditorVoicePiece[]; last_at: VoicePosition }): SceneSampleVoice {
  const parts: SceneSampleVoice["parts"] = [];
  for (const { at, ms } of pieces) {
    const same = parts.find((part) => part.at === at);
    if (same) same.ms += ms;
    else parts.push({ at, ms });
  }
  return { parts, last_at };
}

/** Length of the one example voice of an alert without `tts.order`, 0 when the stream would have nothing to say. */
export function editorSampleVoiceMs(doc: AlertDocument, input: EditorVoiceInput): number {
  const speech = alertSpeech(previewSpeechInput(doc, input));
  return speech?.ok ? input.audios?.get(voiceKey(doc.tts.voice, speech.text))?.ms ?? EDITOR_SAMPLE_VOICE_MS : 0;
}

/** Ein Audio der Vorschau; `span` ist `null`, wenn es erst hinter dem Ende der Szene begänne. */
export interface PreviewSpeechPart { key: string; text: string; voice: string; span: VoiceSpan | null; audio: VoiceAudio | null }

export interface PreviewSpeech {
  /** In Abspielreihenfolge, geteilt wie im Stream. */
  parts: PreviewSpeechPart[];
  /** Die Text-Richtlinie lässt nichts übrig. */
  rejected: boolean;
}

/** Der Text ist von sich aus leer; ohne `tts.order` meldet `alertSpeech` auch das als Verstoß. */
function saysNothing(input: AlertSpeechInput): boolean {
  const { placeholders, doc } = input;
  const viewer = input.readUserText ?? doc.tts.read_user_text
    ? { message: String(placeholders.message ?? ""), args: String(placeholders.args ?? "") } : { message: "", args: "" };
  const template = speechTemplate(input) ?? "";
  const text = input.aiText === null ? renderTemplate(template, { ...placeholders, ...viewer }) : template;
  return normalizePolicyText(`${text} ${viewer.message} ${viewer.args}`) === "";
}

/** Was beim Abspielen zu sprechen ist und wann, zu einer Szene aus `resolveTimedScene` mit denselben Eingaben. */
export function previewSpeech(scene: ResolvedScene, doc: AlertDocument, input: EditorVoiceInput): PreviewSpeech {
  const order = playableVoiceOrder(doc);
  const speechInput = previewSpeechInput(doc, input);
  const ordered = order && alertSpeechParts(speechInput, order);
  const single = order ? null : alertSpeech(speechInput);
  const texts = ordered?.ok ? ordered.parts.map(({ text }) => text) : single?.ok ? [single.text] : [];
  const spans = scene.voice_order ? sceneVoiceTimes(scene)?.parts
    : scene.tts ? [{ startMs: scene.tts.start_ms, endMs: scene.tts.start_ms + scene.tts.ms }] : undefined;
  const { voice } = doc.tts;
  return { rejected: (ordered ?? single)?.ok === false && !saysNothing(speechInput), parts: texts.map((text, index) => {
    const key = voiceKey(voice, text);
    return { key, text, voice, span: spans?.[index] ?? null, audio: input.audios?.get(key) ?? null };
  }) };
}

/** Eine Zeile der Zeitleiste für die Beispielstimme. */
export interface SampleVoiceRow extends VoiceSpan { kind: "sample" | SpeechText["kind"] }

/** Zeilen der Beispielstimme zu einer Szene aus `resolveTimedScene`; nur was gesprochen wird, hat eine. */
export function sampleVoiceRows(scene: ResolvedScene, doc: AlertDocument, input: EditorVoiceInput): SampleVoiceRow[] {
  if (!scene.tts) return [];
  if (!scene.voice_order) return [{ kind: "sample", startMs: scene.tts.start_ms, endMs: scene.tts.start_ms + scene.tts.ms }];
  const pieces = editorVoicePieces(doc, input)?.pieces ?? [];
  return samplePieceSpans(scene, pieces).flatMap((span, index) => span ? [{ kind: pieces[index]!.kind, ...span }] : []);
}

/** The scene with its times, the same for timeline, canvas and playback. Tiles and other previews have no voice. */
export function resolveTimedScene(doc: AlertDocument, media: readonly EditorMedia[], sceneSize: CanvasSize,
  preview: Pick<EditorSnapshot["preview"], "type" | "state" | "media" | "extreme" | "testValues">,
  blockTerms: readonly string[], audios?: VoiceAudios): ResolvedScene {
  const { type, state, media: previewMedia, extreme, testValues } = preview;
  const input: EditorVoiceInput = { type, state, extreme, testValues, blockTerms, audios };
  const ordered = editorVoicePieces(doc, input);
  return resolveEditorScene(doc, media, sceneSize, type, state, undefined, previewMedia, null, false,
    ordered ? sampleVoiceOf(ordered) : editorSampleVoiceMs(doc, input), extreme, undefined, previewTestFields(type, testValues));
}

function previewChoice(doc: AlertDocument, kinds: ReadonlyMap<number, MediaKind>,
  previewMedia: EditorSnapshot["preview"]["media"] | undefined): MediaChoice | null {
  if (!previewMedia) return null;
  const layer = doc.layers.find((item) => item.id === previewMedia.layerId);
  const kind = kinds.get(previewMedia.mediaId);
  if ((layer?.type !== "video" && layer?.type !== "image") || (kind !== "video" && kind !== "image")) return null;
  return { layer_id: layer.id, media_id: previewMedia.mediaId, kind };
}

export function initialPreviewTypeForAlert(alert: Pick<EditorAlert, "id" | "doc">,
  rules: readonly EditorPreviewRule[]): string {
  const rule = rules.find((candidate) => {
    const actions = [...(candidate.always_actions ?? []), ...(candidate.choices ?? []).flatMap((choice) => choice.actions ?? [])];
    return actions.some((action) => action.type === "alert" && action.alert_id === alert.id ||
      action.type === "topfi" && action.fallback_alert_id === alert.id);
  });
  if (rule?.event_type === "alertwerk.sub") {
    return concreteSubType({ conditions: rule.conditions ?? { v: 1, all: [] } });
  }
  if (rule?.event_type) return rule.event_type;
  return alert.doc.layers.some((layer) => layer.type === "text" && layer.text.includes("{count}"))
    ? "alertwerk.follow_wave" : "channel.raid";
}

export function tilePreviewType(alert: { name: string; doc: AlertDocument }): string {
  return alert.name.toLocaleLowerCase("de-DE").includes("follow-welle") ||
    alert.doc.layers.some((layer) => layer.type === "text" && layer.text.includes("{count}"))
    ? "alertwerk.follow_wave" : "channel.raid";
}

export function sampleTextForTemplate(value: string, type: string, testValues?: Record<string, unknown>): string {
  return renderTemplate(value, examplePlaceholdersForType(type, false, undefined, testValues));
}
