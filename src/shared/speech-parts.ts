/**
 * Sprechtext eines Alerts mit `tts.order`: Ansage und Nachricht getrennt, zusammen im heutigen Budget. Ohne das Feld
 * gilt `alertSpeech`.
 */
import { hasUrlOrDomain, matchesBlockTerms, normalizePolicyText } from "../text-policy";
import {
  SPEECH_MAX_BYTES, SPEECH_MAX_CHARACTERS, cutSpoken, renderTemplate, speaksCommand, speechTemplate,
  type AlertSpeechInput
} from "./speech";
import type { VoiceOrder, VoicePosition } from "./types";

const POSITIONS: VoicePosition[] = ["before", "with", "after"];

const encoder = new TextEncoder();

/** Ansage oder Nachricht, geprüft und gekürzt, auch an derselben Stelle einzeln. */
export interface SpeechText { kind: "announcement" | "message"; at: VoicePosition; text: string }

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
  const result = alertSpeechTexts(input, order);
  if (!result?.ok) return result;
  const { texts, text, last_at } = result;
  const parts: SpeechPart[] = order.announcement !== order.message ? texts.map(({ at, text: spoken }) => ({ at, text: spoken }))
    : text ? [{ at: order.announcement, text }] : [];
  return { ok: true, parts, text, last_at };
}

/** Wie `alertSpeechParts`, aber mit jedem Text für sich; einer, den der Alert nicht spricht, fehlt. */
export function alertSpeechTexts(input: AlertSpeechInput, order: VoiceOrder):
  | { ok: true; texts: SpeechText[]; text: string; last_at: VoicePosition } | { ok: false; reason: "policy" } | null {
  const template = speechTemplate(input);
  if (template === null) return null;
  const { placeholders, blockTerms } = input;
  const readMessage = input.readUserText ?? input.doc.tts.read_user_text;
  const messageFirst = POSITIONS.indexOf(order.message) < POSITIONS.indexOf(order.announcement);

  const rendered = input.aiText !== null ? template
    : renderTemplate(template, { ...placeholders, message: "", args: "" });
  const announcement = cutSpoken(rendered, SPEECH_MAX_CHARACTERS, SPEECH_MAX_BYTES);
  // Leer heißt „nichts zu sagen“, außer erst die Kürzung hat nichts übrig gelassen.
  const cutAway = !announcement && normalizePolicyText(rendered) !== "";
  if (cutAway || !isSpeakable(announcement, blockTerms)) return { ok: false, reason: "policy" };

  // Das Budget bekommt zuerst die Ansage, auch wenn die Nachricht vor ihr spricht. Das Leerzeichen dazwischen zählt mit.
  const used = announcement ? announcement + " " : "";
  // Die Nachricht beginnt mit dem Befehl; spricht ihn schon die Ansage, folgt nur der Rest.
  const commandSpoken = input.aiText === null && speaksCommand(template, placeholders) &&
    keepsCommand(announcement, template, placeholders);
  let message = readMessage ? cutSpoken(String((commandSpoken ? placeholders.args : placeholders.message) ?? ""),
    SPEECH_MAX_CHARACTERS - Array.from(used).length, SPEECH_MAX_BYTES - encoder.encode(used).byteLength) : "";
  const joined = () => (messageFirst ? [message, announcement] : [announcement, message]).filter(Boolean).join(" ");
  // Die Verkettung zählt mit, damit kein Sperrbegriff über die Naht rutscht.
  const rejected = message !== "" && (!isSpeakable(message, blockTerms) || !isSpeakable(joined(), blockTerms));
  if (rejected) message = "";

  const text = joined();
  // War die durchgefallene Nachricht alles, meldet der Alert den Verstoß wie ohne `tts.order`.
  if (rejected && !text) return { ok: false, reason: "policy" };
  const texts: SpeechText[] = [{ kind: "announcement", at: order.announcement, text: announcement },
    { kind: "message", at: order.message, text: message }];
  if (messageFirst) texts.reverse();
  return { ok: true, texts: texts.filter((part) => part.text), text,
    last_at: readMessage && !messageFirst ? order.message : order.announcement };
}

/** Whether the cut announcement still holds the whole command the template put into it. */
function keepsCommand(announcement: string, template: string, values: AlertSpeechInput["placeholders"]): boolean {
  const upToCommand = /^[\s\S]*?\{command\}/iu.exec(template)?.[0] ?? "";
  const needed = normalizePolicyText(renderTemplate(upToCommand, { ...values, message: "", args: "" }));
  return announcement.length >= needed.length;
}

function isSpeakable(text: string, blockTerms: string[]): boolean {
  return !matchesBlockTerms(text, blockTerms) && !hasUrlOrDomain(text);
}
