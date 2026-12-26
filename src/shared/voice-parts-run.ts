/**
 * Schrittfolge einer Szene mit Sprachteilen (`scene.voice_order`): ein Satz Regeln für den Plan auf dem Server und die
 * Wiedergabe im Overlay. Zeiten zählen in ms ab Start der Uhr.
 *
 * `voicePartsNext` und `voicePartsEnd` sind mit Absicht in sich geschlossen, damit sie per `toString()` ins
 * Overlay-Skript passen: keine Modulkonstanten, keine Aufrufe anderer Modulfunktionen.
 */
import type { SceneVoicePlan, VoicePosition } from "./types";

export interface VoicePartsState {
  plan: Pick<SceneVoicePlan, "sound_wait_ms" | "last_at" | "video">;
  /** In Abspielreihenfolge. */
  parts: Array<{
    at: VoicePosition;
    /** `done` auch für einen Teil, der ausgefallen ist. */
    state: "waiting" | "speaking" | "done";
    /** Ab wann der Teil erledigt ist, gesetzt mit `done`. */
    endedMs: number | null;
    /** Für `spokenEndMs` in `voicePartsEnd`; die Schritte selbst folgen auch einem stummen Teil. */
    heard: boolean;
  }>;
  videoStartedMs: number | null;
  /** Ein ausgefallenes Video ist zu Ende, auch wenn es nie begonnen hat. */
  videoEndedMs: number | null;
}

/** Was als Nächstes geschieht; `null` heißt „steht noch nicht fest“. Eine Zeit kann schon vorbei sein. */
export function voicePartsNext(state: VoicePartsState): {
  startVideoMs: number | null; speak: { index: number; atMs: number } | null; anchorMs: number | null;
} {
  const { plan, parts } = state;
  const settledMs = Math.max(0, ...parts.map((part) => part.state === "done" ? part.endedMs ?? 0 : 0));
  const before = parts.filter((part) => part.at === "before");
  const startVideoMs = before.every((part) => part.state === "done")
    ? Math.max(0, ...before.map((part) => part.endedMs ?? 0)) : null;
  // Ohne Video folgen die Teile direkt aufeinander. „Zum“ spricht auch bei einem Video, das nie begonnen hat.
  const startedMs = plan.video ? state.videoStartedMs ?? state.videoEndedMs : startVideoMs;
  const endedMs = plan.video ? state.videoEndedMs : startVideoMs;

  const index = parts.findIndex((part) => part.state !== "done");
  const at = index < 0 ? plan.last_at : parts[index]!.at;
  const videoMs = at === "before" ? 0 : at === "with" ? startedMs : endedMs;
  // Der Sound zählt bei jedem Teil: Fällt der erste aus, wartet der nächste auf ihn.
  const speak = index >= 0 && parts[index]!.state === "waiting" && videoMs !== null
    ? { index, atMs: Math.max(settledMs, videoMs, plan.sound_wait_ms) } : null;
  const anchorMs = index < 0 && videoMs !== null ? Math.max(settledMs, videoMs) : null;
  return { startVideoMs, speak, anchorMs };
}

export interface VoicePartsEndInput {
  /** Ende des letzten hörbaren Teils, `null` ohne einen. */
  spokenEndMs: number | null;
  /** Start des Videos plus geplante Länge oder das echte Ende, falls es später ist; 0 ohne Video. */
  videoEndMs: number;
  /** Einsatz der anderen Ebenen (`anchorMs` aus `voicePartsNext`). */
  anchorMs: number;
  lateMs: number;
  hasLate: boolean;
  minVisibleMs: number;
  /** Länge ohne Stimme; zählt nur, wenn nichts zu hören war. */
  visualMs: number;
  /** Längste Ausgangsanimation der Ebenen „Mit der Sprachausgabe“; ohne hörbaren Teil bleiben sie bis zum Schluss. */
  leaveExitMs: number;
  /** Alle Ebenen außer der Sprechanzeige enden mit der Sprachausgabe. */
  allLeave: boolean;
  limitMs: number;
}

/** Ende der Szene, und ob die späten Ebenen noch spielen. */
export function voicePartsEnd(input: VoicePartsEndInput): { endMs: number; playLate: boolean } {
  const { spokenEndMs, anchorMs, limitMs } = input;
  const playLate = input.hasLate && limitMs - anchorMs >= 1_000;
  const leftMs = anchorMs + (spokenEndMs === null ? 0 : input.leaveExitMs);
  if (input.allLeave && spokenEndMs !== null) return { endMs: Math.min(limitMs, leftMs), playLate };
  const endMs = Math.max(input.videoEndMs, input.minVisibleMs, leftMs, anchorMs + (playLate ? input.lateMs : 0),
    spokenEndMs === null ? input.visualMs : spokenEndMs + 2_000);
  return { endMs: Math.min(limitMs, endMs), playLate };
}
