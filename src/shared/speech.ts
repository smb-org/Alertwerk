import { capCharacters, hasUrlOrDomain, matchesBlockTerms, normalizePolicyText } from "../text-policy";
import type { AlertDocument } from "./types";

/**
 * What an alert speaks: the choice of the text and the rules it has to pass. Shared by the server and the editor,
 * whose example voice exists only when the stream would have something to say.
 */

/** Limits of everything an alert speaks. */
export const SPEECH_MAX_CHARACTERS = 200;
export const SPEECH_MAX_BYTES = 400;

const encoder = new TextEncoder();

export interface SpeechPolicyInput {
  template: string; placeholders: Record<string, string | number | null>; literal?: boolean;
  readUserText: boolean; blockTerms: string[];
}
export type SpeechPolicyResult = { ok: true; text: string } | { ok: false; reason: "policy" };

export interface AlertSpeechInput {
  doc: Pick<AlertDocument, "tts" | "layers">;
  placeholders: Record<string, string | number | null>;
  /** Phrase of the event, spoken when there is no other text. */
  phrase: string;
  neutral: boolean;
  /** Finished text of the AI, spoken word for word. */
  aiText: string | null;
  /** The rule's own text. */
  textOverride: string | null;
  /** The rule's setting for the viewer text; `null` leaves it to the document. */
  readUserText: boolean | null;
  blockTerms: string[];
}

/** Template an alert speaks, or `null` when it does not speak at all: no voice, neutral, neither main nor spoken text. */
export function speechTemplate(input: AlertSpeechInput): string | null {
  const { doc } = input;
  const main = doc.layers.find((layer) => layer.type === "text" && layer.role === "main");
  const spoken = typeof doc.tts.text === "string" && doc.tts.text.trim() ? doc.tts.text : null;
  if (!doc.tts.enabled || input.neutral || (!main && !spoken)) return null;
  return input.aiText ?? input.textOverride ?? spoken ?? (main?.type === "text" ? main.text : input.phrase);
}

/** Text an alert speaks, or `null` when it does not speak at all: no voice, neutral, neither main nor spoken text. */
export function alertSpeech(input: AlertSpeechInput): SpeechPolicyResult | null {
  const { doc, placeholders, aiText } = input;
  const template = speechTemplate(input);
  if (template === null) return null;
  return speakPolicy({
    template,
    placeholders,
    literal: aiText !== null,
    readUserText: input.readUserText ?? doc.tts.read_user_text,
    blockTerms: input.blockTerms
  });
}

export function speakPolicy(input: SpeechPolicyInput): SpeechPolicyResult {
  const placeholders = { ...input.placeholders };
  const hasViewerPlaceholder = !input.literal && /\{(?:message|args)\}/iu.test(input.template);
  // `{args}` steckt schon in der Nachricht und zählt nur, wenn sie leer ist. Spricht die Vorlage den Befehl selbst,
  // fehlt nur noch der Rest dahinter: Die Nachricht beginnt mit dem Befehl.
  const appended = !input.literal && !hasViewerPlaceholder && speaksCommand(input.template, placeholders)
    ? [placeholders.args] : [placeholders.message, placeholders.args];
  const viewerText = capCharacters(appended
    .map((value) => normalizePolicyText(String(value ?? ""))).find(Boolean) ?? "", SPEECH_MAX_CHARACTERS);
  if (!input.readUserText) {
    placeholders.message = "";
    placeholders.args = "";
  } else {
    placeholders.message = capCharacters(normalizePolicyText(String(placeholders.message ?? "")), SPEECH_MAX_CHARACTERS);
    placeholders.args = capCharacters(normalizePolicyText(String(placeholders.args ?? "")), SPEECH_MAX_CHARACTERS);
  }
  const rendered = input.literal ? input.template : renderTemplate(input.template, placeholders);
  const candidate = input.readUserText && viewerText && !hasViewerPlaceholder
    ? `${rendered} ${viewerText}`.trim() : rendered;
  const accepted = validateSpoken(candidate, input.blockTerms);
  if (accepted !== null) return { ok: true, text: accepted };
  if (input.readUserText && viewerText) {
    const safePlaceholders = { ...input.placeholders, message: "", args: "" };
    const withoutViewer = renderTemplate(input.template, safePlaceholders);
    const retry = validateSpoken(withoutViewer, input.blockTerms);
    if (retry !== null) return { ok: true, text: retry };
  }
  return { ok: false, reason: "policy" };
}

/** Whether the template says the command of the message; an empty `{command}` says nothing. */
export function speaksCommand(template: string, values: Record<string, string | number | null>): boolean {
  return /\{command\}/iu.test(template) && String(values.command ?? "") !== "";
}

function validateSpoken(value: string, terms: string[]): string | null {
  const output = cutSpoken(value, SPEECH_MAX_CHARACTERS, SPEECH_MAX_BYTES);
  if (!output || matchesBlockTerms(output, terms) || hasUrlOrDomain(output)) return null;
  return output;
}

/** Cleans a text and cuts it: characters hard, bytes at the last space. A single word over the byte limit leaves nothing. */
export function cutSpoken(value: string, characters: number, bytes: number): string {
  const capped = capCharacters(normalizePolicyText(value), characters);
  let output = "";
  for (const character of capped) {
    if (encoder.encode(output + character).byteLength > bytes) break;
    output += character;
  }
  if (output.length < capped.length) {
    const boundary = output.lastIndexOf(" ");
    output = boundary > 0 ? output.slice(0, boundary) : "";
  }
  return normalizePolicyText(output);
}

export function renderTemplate(template: string, values: Record<string, string | number | null>): string {
  return template.replace(/\{([a-z_]+)\}/giu, (_match, key: string) => {
    const value = values[key.toLowerCase()];
    return value === null || value === undefined ? "" : String(value);
  });
}
