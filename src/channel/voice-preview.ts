import { SPEECH_MAX_BYTES, SPEECH_MAX_CHARACTERS, cutSpoken } from "../shared/speech";
import { isGoogleTtsVoice } from "../shared/voice";
import { normalizePolicyText } from "../text-policy";
import { speak, speakPolicy, type VoiceOptions } from "../voice";
import { apiError, apiJson, apiValidation, isRecord, parseJson } from "./helpers";

/**
 * Neu erzeugte Hörproben je Kanal und Minute. Ein Abspielen im Alert-Editor braucht höchstens zwei (Ansage und
 * Nachricht); 20 reichen also für zehn geänderte Texte je Minute und begrenzen zugleich, was beim Anbieter anfällt:
 * höchstens 20 × 200 Zeichen. Was schon gespeichert ist, zählt nicht.
 */
export const VOICE_PREVIEWS_PER_MINUTE = 20;
const RATE_KEY = "voice_preview_rate";

export interface VoicePreviewContext {
  storage: Pick<DurableObjectStorage, "transactionSync">;
  readKv: (key: string) => string | null;
  writeKv: (key: string, value: string) => void;
  blockTerms: () => string[];
  env: VoiceOptions["env"];
  bucket: VoiceOptions["bucket"];
  fetcher: typeof fetch;
}

/** `POST /voices/preview`: spricht einen fertigen Text, so lang wie ihn auch ein Alert im Stream sprechen kann. */
export async function previewVoice(context: VoicePreviewContext, value: Record<string, unknown>): Promise<Response> {
  if (Object.keys(value).some((key) => key !== "text" && key !== "voice") || typeof value.text !== "string" ||
      !fitsStream(value.text) || !isGoogleTtsVoice(value.voice)) {
    return apiValidation([{ field: "text", code: "preview" }]);
  }
  const speech = speakPolicy({ template: value.text, placeholders: {}, literal: true, readUserText: false,
    blockTerms: context.blockTerms() });
  if (!speech.ok) return apiError("voice_policy_rejected", 400);
  const channelId = context.readKv("channel_id");
  const mediaToken = context.readKv("overlay_media_token");
  if (!channelId || !mediaToken) return apiError("channel_unavailable", 503);
  let limited = false;
  const result = await speak({ text: speech.text, channelId, voice: value.voice, mediaToken,
    env: context.env, bucket: context.bucket, fetcher: context.fetcher,
    allowNew: () => {
      limited = !claimSlot(context, Date.now());
      return !limited;
    } });
  if (limited) return apiError("rate_limited", 429);
  return result ? apiJson(result) : apiError("voice_preview_failed", 502);
}

/** Der Text ist nicht leer und bleibt ungekürzt; gezählt wird wie im Stream in Zeichen und Bytes. */
function fitsStream(value: string): boolean {
  const text = normalizePolicyText(value);
  return text !== "" && cutSpoken(text, SPEECH_MAX_CHARACTERS, SPEECH_MAX_BYTES) === text;
}

/** Zählt vor dem Aufruf des Anbieters und ohne Unterbrechung, damit gleichzeitige Anfragen die Grenze nicht umgehen. */
function claimSlot(context: VoicePreviewContext, now: number): boolean {
  return context.storage.transactionSync(() => {
    const stored = parseJson(context.readKv(RATE_KEY));
    const window = isRecord(stored) && Number.isSafeInteger(stored.startedAt) &&
      Number.isSafeInteger(stored.count) && (stored.count as number) >= 0
      ? { startedAt: stored.startedAt as number, count: stored.count as number }
      : { startedAt: now, count: 0 };
    const current = now - window.startedAt >= 60_000 ? { startedAt: now, count: 0 } : window;
    if (current.count >= VOICE_PREVIEWS_PER_MINUTE) return false;
    context.writeKv(RATE_KEY, JSON.stringify({ startedAt: current.startedAt, count: current.count + 1 }));
    return true;
  });
}
