/**
 * Zeitpunkte von Ansage und Nachricht (`tts.order`): lesen, prüfen, entfernen. Der Anker am Video wird daraus
 * abgeleitet; ihn brauchen nur die Vorversion und alte Overlay-Seiten.
 */
import type { AlertDocument, VoiceOrder } from "./types";

export type VoiceOrderIssue = "voice_order" | "voice_order_default" | "voice_order_unsupported";

const POSITIONS = new Set<unknown>(["before", "with", "after"]);

export function voiceOrderIssue(value: unknown): VoiceOrderIssue | null {
  if (!isRecord(value) || Object.keys(value).length !== 2 ||
      !POSITIONS.has(value.announcement) || !POSITIONS.has(value.message)) return "voice_order";
  // „vor, vor“ ist „Start: Nach der Sprachausgabe“ am Video, „zum, zum“ das fehlende Feld.
  if (value.announcement === value.message && value.message !== "after") return "voice_order_default";
  // Bisher ist nur „nach, nach“ freigegeben.
  return value.announcement === "after" && value.message === "after" ? null : "voice_order_unsupported";
}

/** Die Einstellung, nach der gespielt wird; `null` heißt wie ohne das Feld. */
export function playableVoiceOrder(doc: Pick<AlertDocument, "tts">): VoiceOrder | null {
  const order = doc.tts.order;
  return order && voiceOrderIssue(order) === null ? order : null;
}

export function withoutVoiceOrder(doc: AlertDocument): AlertDocument {
  if (doc.tts.order === undefined) return doc;
  const tts = { ...doc.tts };
  delete tts.order;
  return { ...doc, tts };
}

/** Eine Ebene „des Videos“: Video oder Medienliste. */
export function isVideoLayer(layer: { type?: unknown; media_list?: unknown }): boolean {
  return layer.type === "video" || layer.media_list !== undefined;
}

/**
 * Setzt `start` und `end` an den Ebenen „des Videos“ passend zu `tts.order`, auch für noch nicht freigegebene
 * Kombinationen. Ändert sich nichts, kommt dasselbe Objekt zurück.
 */
export function deriveVideoAnchors(doc: unknown): unknown {
  if (!isRecord(doc) || !isRecord(doc.tts) || !Array.isArray(doc.layers)) return doc;
  const order = doc.tts.order;
  const issue = voiceOrderIssue(order);
  if (issue === "voice_order" || issue === "voice_order_default") return doc;
  const { announcement, message } = order as VoiceOrder;
  const start = announcement === "before" || message === "before" ? "after_voice" : undefined;
  let changed = false;
  const layers = doc.layers.map((layer: unknown) => {
    if (!isRecord(layer) || !isVideoLayer(layer) || (layer.start === start && layer.end === undefined)) return layer;
    changed = true;
    const derived = { ...layer };
    delete derived.start;
    delete derived.end;
    if (start) derived.start = start;
    return derived;
  });
  return changed ? { ...doc, layers } : doc;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
