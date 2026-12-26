import type { ResolveSceneOptions } from "../shared/compose";
import { alertSpeech, type AlertSpeechInput } from "../shared/speech";
import { alertSpeechParts } from "../shared/speech-parts";
import type { AlertDocument, VoiceOrder } from "../shared/types";
import type { VoiceOptions } from "../voice";
import { speakParts } from "../voice-parts";

export interface AlertSpeechRequest extends AlertSpeechInput {
  /** `tts.order` steht nur darin, wenn die Overlay-Seite danach spielen kann, s. `prepareAlertScene`. */
  doc: AlertDocument;
  /** Medien-Token des Overlays; ohne ihn spricht der Alert nicht. */
  linkToken: string | null;
  channelId: string;
  env: VoiceOptions["env"];
  bucket: VoiceOptions["bucket"];
  /** Ende des Ticks. */
  deadlineAt: number;
  fetcher: typeof fetch;
}

/** Sprache einer Zustellung und was das Event-Log darüber festhält. */
export interface AlertSpeech {
  ttsUrl: string | null;
  ttsMs: number;
  /** Sprachteile nach `tts.order`, statt `ttsUrl` und `ttsMs`. */
  voice: ResolveSceneOptions["voice"];
  /** `…_unavailable`: Von zwei Teilen fehlt dieser; `unavailable`: Nichts ist zu hören. */
  issue: "policy" | "unavailable" | "announcement_unavailable" | "message_unavailable" | "unconfigured" | null;
  text: string | null;
  voiceName: string | null;
  cacheHit: boolean | null;
}

const SILENT: AlertSpeech = { ttsUrl: null, ttsMs: 0, voice: null, issue: null, text: null, voiceName: null, cacheHit: null };

/** Mit `tts.order` Ansage und Nachricht an ihren Stellen, sonst ein Audio am Anfang. */
export async function prepareAlertSpeech(input: AlertSpeechRequest): Promise<AlertSpeech> {
  if (!input.linkToken || Date.now() >= input.deadlineAt) return SILENT;
  const order = input.doc.tts.order;
  return order ? await speakOrdered(input, input.linkToken, order) : await speakAtStart(input, input.linkToken);
}

async function speakAtStart(input: AlertSpeechRequest, linkToken: string): Promise<AlertSpeech> {
  const speech = alertSpeech(input);
  if (!speech) return SILENT;
  if (!speech.ok) return { ...SILENT, issue: "policy" };
  const named: AlertSpeech = { ...SILENT, text: speech.text, voiceName: input.doc.tts.voice };
  if (!hasSpeechService(input)) return { ...named, issue: "unconfigured" };
  // Auch das einzelne Audio entsteht unter der gemeinsamen Frist: Ein hängender Speicher hält die Bühne nicht auf.
  const [audio] = await speakParts({ ...speechOptions(input, linkToken), texts: [speech.text] });
  return audio ? { ...named, ttsUrl: audio.url, ttsMs: audio.ms, cacheHit: audio.cache_hit }
    : { ...named, issue: "unavailable" };
}

async function speakOrdered(input: AlertSpeechRequest, linkToken: string, order: VoiceOrder): Promise<AlertSpeech> {
  const speech = alertSpeechParts(input, order);
  if (!speech) return SILENT;
  if (!speech.ok) return { ...SILENT, issue: "policy" };
  // Nichts zu sagen ist kein Fehler.
  if (speech.parts.length === 0) return SILENT;
  const named: AlertSpeech = { ...SILENT, text: speech.text, voiceName: input.doc.tts.voice };
  if (!hasSpeechService(input)) return { ...named, issue: "unconfigured" };
  const spoken = await speakParts({ ...speechOptions(input, linkToken), texts: speech.parts.map(({ text }) => text) });
  const parts = speech.parts.flatMap(({ at }, index) => {
    const audio = spoken[index];
    return audio ? [{ url: audio.url, ms: audio.ms, at }] : [];
  });
  if (parts.length === 0) return { ...named, issue: "unavailable" };
  // Bleibt etwas zu hören und fehlt ein Teil, waren es zwei an verschiedenen Stellen.
  const missing = speech.parts.find((_part, index) => !spoken[index]);
  return { ...named, voice: { parts, last_at: speech.last_at },
    issue: !missing ? null : missing.at === order.announcement ? "announcement_unavailable" : "message_unavailable",
    cacheHit: spoken.every((audio) => audio?.cache_hit === true) };
}

function hasSpeechService({ env }: AlertSpeechRequest): boolean {
  return Boolean(env.GOOGLE_TTS_API_KEY || env.GOOGLE_SA_KEY_B64);
}

function speechOptions(input: AlertSpeechRequest, mediaToken: string) {
  return { channelId: input.channelId, voice: input.doc.tts.voice, mediaToken, env: input.env, bucket: input.bucket,
    timeoutMs: Math.min(4_000, Math.max(1, input.deadlineAt - Date.now())), fetcher: input.fetcher };
}
