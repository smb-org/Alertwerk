/**
 * Einstellung „Ansage“ und „Nachricht des Zuschauers“: lesen und schreiben, den Start „des Videos“ passend halten, Sätze
 * und Hinweise. Funktionen, die schreiben, ändern den Entwurf und laufen in `store.actions.mutate`.
 */
import { findMediaListLayer } from "../../shared/media-list";
import type { AlertDocument, CanvasSize, CompositionLayer, ResolvedScene, VoiceOrder, VoicePosition } from "../../shared/types";
import { deriveVideoAnchors, isVideoLayer, playableVoiceOrder, voiceOrderIssue } from "../../shared/voice-parts";
import { sceneVoiceTimes } from "../../shared/voice-parts-plan";
import { resolveEditorScene, type EditorMedia } from "./preview";

export type VoicePart = keyof VoiceOrder;

export interface VoiceSetting {
  /** `null`: Die Videos starten zu verschiedenen Zeiten („Gemischt“). */
  order: VoiceOrder | null;
  hasVideo: boolean;
}

export function readVoiceSetting(doc: AlertDocument): VoiceSetting {
  const videos = doc.layers.filter(isVideoLayer);
  const hasVideo = videos.length > 0;
  const stored = playableVoiceOrder(doc);
  if (stored) return { order: { ...stored }, hasVideo };
  const late = videos.filter((layer) => layer.start === "after_voice").length;
  if (late > 0 && late < videos.length) return { order: null, hasVideo };
  const at: VoicePosition = late > 0 ? "before" : "with";
  return { order: { announcement: at, message: at }, hasVideo };
}

/** Schreibt immer das Paar. Aus „Gemischt“ steht der andere Teil danach auf „Zum Video“. */
export function setVoicePosition(doc: AlertDocument, part: VoicePart, at: VoicePosition): void {
  const { order: current, hasVideo } = readVoiceSetting(doc);
  if (!hasVideo || current?.[part] === at) return;
  const order: VoiceOrder = { ...(current ?? { announcement: "with", message: "with" }), [part]: at };
  // Erst der wirksame Stand: Ein alter Anker neben `tts.order` soll nicht wieder aufleben.
  derive(doc);
  if (voiceOrderIssue(order) === null) {
    doc.tts.order = order;
    derive(doc);
    return;
  }
  delete doc.tts.order;
  for (const layer of doc.layers) if (isVideoLayer(layer)) setStart(layer, at === "before");
}

/** Der abgeleitete Stand zum Speichern; ohne gültiges `tts.order` dasselbe Objekt. */
export function withDerivedAnchors(doc: AlertDocument): AlertDocument {
  return deriveVideoAnchors(doc) as AlertDocument;
}

function derive(doc: AlertDocument): void {
  doc.layers = withDerivedAnchors(doc).layers;
}

function setStart(layer: CompositionLayer, late: boolean): void {
  if (!late) { delete layer.start; return; }
  layer.start = "after_voice";
  delete layer.end;
}

/**
 * Umschließt jeden Schritt, der Medienebenen hinzufügt oder ihr Medium wechselt. Videos bekommen danach den Start aus
 * `tts.order`. Ohne das Feld übernimmt ein neues Video den gemeinsamen Start der vorhandenen, bei „Gemischt“ startet es
 * sofort. Wird aus einem Video ein Bild, behält es den Start, der vorher wirkte.
 */
export function changeMediaLayers(doc: AlertDocument, change: () => void): void {
  const known = new Set(doc.layers.filter(isVideoLayer).map((layer) => layer.id));
  const { order } = readVoiceSetting(doc);
  derive(doc);
  change();
  if (!playableVoiceOrder(doc) && known.size > 0) {
    for (const layer of doc.layers) {
      if (isVideoLayer(layer) && !known.has(layer.id)) setStart(layer, order?.announcement === "before");
    }
  }
  derive(doc);
}

export interface VideoEdges {
  /** Worauf das Video wartet; `null`, wenn es sofort startet. */
  start: string | null;
  /** Das Ende, das wirkt. */
  end: CompositionLayer["end"];
  /** Nur bei „zum, zum“ ist das Ende am Video wählbar. */
  endFree: boolean;
}

/** Was am Start und Ende einer Ebene „des Videos“ gilt; `null` für andere Ebenen. */
export function videoEdges(doc: AlertDocument, layer: CompositionLayer): VideoEdges | null {
  if (!isVideoLayer(layer)) return null;
  const stored = playableVoiceOrder(doc);
  if (stored) {
    const start = stored.announcement === "before" ? "Nach der Ansage" : stored.message === "before" ? "Nach der Nachricht" : null;
    return { start, end: undefined, endFree: false };
  }
  return { start: layer.start ? "Am Sprachende" : null, end: layer.end,
    endFree: readVoiceSetting(doc).order?.announcement === "with" };
}

/** Der Teil, auf den der Start „des Videos“ wartet; ohne einen die Ansage. */
export function videoStartPart(doc: AlertDocument): VoicePart {
  const order = playableVoiceOrder(doc);
  return order?.message === "before" && order.announcement !== "before" ? "message" : "announcement";
}

const SUMMARIES: Record<VoicePosition, Record<VoicePosition, string>> = {
  before: {
    before: "Erst die Ansage, dann die Nachricht, dann das Video.",
    with: "Erst die Ansage, dann das Video mit der Nachricht.",
    after: "Erst die Ansage, dann das Video, dann die Nachricht."
  },
  with: {
    before: "Erst die Nachricht, dann das Video mit der Ansage.",
    with: "Ansage und Nachricht laufen nacheinander zum Video.",
    after: "Erst das Video mit der Ansage, dann die Nachricht."
  },
  after: {
    before: "Erst die Nachricht, dann das Video, dann die Ansage.",
    with: "Erst das Video mit der Nachricht, dann die Ansage.",
    after: "Erst das Video, dann die Ansage, dann die Nachricht."
  }
};
const ANNOUNCEMENT_SUMMARIES: Record<VoicePosition, string> = {
  before: "Erst die Ansage, dann das Video.", with: "Die Ansage läuft zum Video.", after: "Erst das Video, dann die Ansage."
};

/** Der Satz unter den beiden Feldern. */
export function voiceSummary(doc: AlertDocument): string {
  const { order, hasVideo } = readVoiceSetting(doc);
  if (!hasVideo) return "Dieser Alert hat kein Video. Die Teile werden nacheinander gesprochen.";
  if (!order) return "Die Videos starten zu verschiedenen Zeiten.";
  return doc.tts.read_user_text ? SUMMARIES[order.announcement][order.message] : ANNOUNCEMENT_SUMMARIES[order.announcement];
}

function mainLayer(doc: AlertDocument) {
  return doc.layers.find((layer) => layer.type === "text" && layer.role === "main");
}

/** Der Name des Haupttexts, wenn die KI ihn ersetzt. */
export const FALLBACK_TEXT_LABEL = "Ersatztext (falls die KI nicht antwortet)";

/** Was der Schalter „Haupttext“ gerade bewirkt. Reihenfolge der Sprechtexte wie in `alertSpeech`. */
export function mainTextHint(doc: AlertDocument): string {
  const ai = doc.ai.enabled;
  const others = ai ? "Regeln" : "KI und Regeln";
  if (!doc.tts.enabled) return `Vorlesen ist aus. ${others} können diesen Text ersetzen.`;
  if (doc.tts.text?.trim()) {
    return `${ai ? "Antwortet die KI nicht, liest die Stimme" : "Die Stimme liest stattdessen"} den „Gesprochenen Text“ unter „Alert“. ` +
      `${others} können beide ersetzen.`;
  }
  return `Diesen Text liest die Stimme vor${ai ? ", wenn die KI nicht antwortet" : ""}. ${others} können ihn ersetzen.`;
}

/** Mit `tts.order` spricht die Vorlage ohne die Nachricht, die einzeln folgt. */
export function removesMessageFromText(doc: AlertDocument): boolean {
  if (!playableVoiceOrder(doc) || !doc.tts.read_user_text) return false;
  const main = mainLayer(doc);
  const template = doc.tts.text?.trim() ? doc.tts.text : main?.type === "text" ? main.text : "";
  return /\{(?:message|args)\}/iu.test(template);
}

/** Der Haupttext hängt selbst an der Sprachausgabe. */
export function hidesMainText(doc: AlertDocument): boolean {
  const main = mainLayer(doc);
  return main?.start !== undefined || main?.end !== undefined;
}

/** Schätzung für die längste Sprache eines Alerts (200 Zeichen). */
const LONG_VOICE_MS = 15_000;

/**
 * Lange Sprache auf dem letzten Teil passt bei mindestens einem Eintrag der Medienliste nicht mehr in die Grenze der
 * Szene. Der längste allein genügt nicht: Mit einem Video liegt sie wegen der Startreserve 2 s früher als mit einem Bild.
 */
export function voiceMayBeCut(doc: AlertDocument, media: readonly EditorMedia[], sceneSize: CanvasSize): boolean {
  const order = playableVoiceOrder(doc);
  if (!order) return false;
  const places: VoicePosition[] = ["before", "with", "after"];
  const at = doc.tts.read_user_text && places.indexOf(order.message) > places.indexOf(order.announcement) ? order.message : order.announcement;
  const layer = findMediaListLayer(doc);
  const entries = media.filter((item) => layer?.media_list?.ids.includes(item.id));
  const choices = layer && entries.length > 0 ? entries.map((item) => ({ layerId: layer.id, mediaId: item.id })) : [null];
  return choices.some((choice) => isVoiceCut(resolveEditorScene(doc, media, sceneSize, "channel.raid", "normal", undefined,
    choice, null, false, { parts: [{ at, ms: LONG_VOICE_MS }], last_at: at })));
}

/** Ein Teil der Szene endet vorzeitig oder entfällt ganz. */
export function isVoiceCut(scene: ResolvedScene): boolean {
  return sceneVoiceTimes(scene)?.parts.some((span, index) =>
    span === null || span.endMs - span.startMs < scene.voice_order!.parts[index]!.ms) ?? false;
}
