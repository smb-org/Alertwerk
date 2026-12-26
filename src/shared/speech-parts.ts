/**
 * Sprechtext eines Alerts mit `tts.order`: Ansage und Nachricht getrennt, zusammen im heutigen Budget. Ohne das Feld
 * gilt `alertSpeech`.
 */
import { capCharacters, hasUrlOrDomain, matchesBlockTerms, normalizePolicyText } from "../text-policy";
import { renderTemplate, speechTemplate, type AlertSpeechInput } from "./speech";
import type { VoiceOrder, VoicePosition } from "./types";

const MAX_CHARACTERS = 200;
const MAX_BYTES = 400;
const POSITIONS: VoicePosition[] = ["before", "with", "after"];

const encoder = new TextEncoder();

export interface SpeechPart { at: VoicePosition; text: string }

/**
 * `null`: Der Alert spricht nicht, wie bei `alertSpeech`. `parts` steht in Abspielreihenfolge und ist leer, wenn es
 * nichts zu sagen gibt. `text` verbindet alle Teile, `last_at` ist die letzte mögliche Stelle, auch bei leerer Nachricht.
 */
export type SpeechPartsResult =
  | { ok: true; parts: SpeechPart[]; text: string; last_at: VoicePosition }
  | { ok: false; reason: "policy" }
  | null;

export function alertSpeechParts(input: AlertSpeechInput, order: VoiceOrder): SpeechPartsResult {
  const template = speechTemplate(input);
  if (template === null) return null;
  const { placeholders, blockTerms } = input;
  const readMessage = input.readUserText ?? input.doc.tts.read_user_text;
  const messageFirst = POSITIONS.indexOf(order.message) < POSITIONS.indexOf(order.announcement);

  const announcement = cut(input.aiText !== null ? template
    : renderTemplate(template, { ...placeholders, message: "", args: "" }), MAX_CHARACTERS, MAX_BYTES);
  if (!isSpeakable(announcement, blockTerms)) return { ok: false, reason: "policy" };

  // Das Budget bekommt zuerst die Ansage, auch wenn die Nachricht vor ihr spricht. Das Leerzeichen dazwischen zählt mit.
  const used = announcement ? announcement + " " : "";
  let message = readMessage ? cut(String(placeholders.message ?? ""),
    MAX_CHARACTERS - Array.from(used).length, MAX_BYTES - encoder.encode(used).byteLength) : "";
  const joined = () => (messageFirst ? [message, announcement] : [announcement, message]).filter(Boolean).join(" ");
  // Die Verkettung zählt mit, damit kein Sperrbegriff über die Naht rutscht.
  if (!isSpeakable(message, blockTerms) || !isSpeakable(joined(), blockTerms)) message = "";

  const text = joined();
  const parts: SpeechPart[] = order.announcement === order.message ? [{ at: order.announcement, text }]
    : [{ at: order.announcement, text: announcement }, { at: order.message, text: message }];
  if (messageFirst) parts.reverse();
  return { ok: true, parts: parts.filter((part) => part.text), text,
    last_at: readMessage && !messageFirst ? order.message : order.announcement };
}

/** Säubert und kürzt wie `speakPolicy`: Zeichen hart, Bytes an der Wortgrenze. */
function cut(value: string, characters: number, bytes: number): string {
  const capped = capCharacters(normalizePolicyText(value), characters);
  let output = "";
  for (const character of capped) {
    if (encoder.encode(output + character).byteLength > bytes) break;
    output += character;
  }
  if (output.length < capped.length) output = output.slice(0, Math.max(0, output.lastIndexOf(" ")));
  return normalizePolicyText(output);
}

function isSpeakable(text: string, blockTerms: string[]): boolean {
  return !matchesBlockTerms(text, blockTerms) && !hasUrlOrDomain(text);
}
