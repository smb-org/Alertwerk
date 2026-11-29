export const GOOGLE_TTS_VOICES = [
  "de-DE-Neural2-B", "de-DE-Neural2-A", "de-DE-Neural2-C", "de-DE-Neural2-D"
] as const;

export type GoogleTtsVoice = typeof GOOGLE_TTS_VOICES[number];
export const DEFAULT_GOOGLE_TTS_VOICE: GoogleTtsVoice = "de-DE-Neural2-B";

export function isGoogleTtsVoice(value: unknown): value is GoogleTtsVoice {
  return typeof value === "string" && (GOOGLE_TTS_VOICES as readonly string[]).includes(value);
}
