import { clipLength } from "../../shared/media-trim";
import type { ResolvedLayer, ResolvedScene } from "../../shared/types";
import type { LayerWindow } from "../../shared/voice-order";
import type { VoiceClipEnd } from "../../shared/voice-parts-plan";
import type { EditorMedia } from "./preview";

export interface VideoRests {
  /** Je Video-Ebene, die vor ihrem Ende stehen bleibt: ab wann ihr letztes Bild steht, in Szenenzeit. */
  layers: ReadonlyMap<string, number>;
  /** Ab hier läuft kein Video mehr; `null`, wenn eines weiterläuft oder sein Ende nicht sicher ist. */
  endMs: number | null;
}

/**
 * Wann die Videos einer Szene zur Ruhe kommen. Mit einem Ablauf nach `tts.order` gilt dessen Plan (`clips`), sonst der
 * Start der Ebene und die Länge ihres Ausschnitts. Bei unsicherer Länge steht nichts da statt etwas Falschem.
 */
export function videoRests(scene: Pick<ResolvedScene, "layers" | "visible_ms">, windows: ReadonlyMap<string, LayerWindow | null>,
  clips: ReadonlyMap<string, VoiceClipEnd> | undefined, media: readonly EditorMedia[]): VideoRests {
  const layers = new Map<string, number>();
  let running = false;
  for (const layer of scene.layers) {
    const window = windows.get(layer.id);
    if (layer.type !== "video" || !window) continue;
    const restMs = restOf(layer, window, clips?.get(layer.id), media);
    if (restMs !== null && restMs < (window.endMs ?? scene.visible_ms)) layers.set(layer.id, restMs);
    else running = true;
  }
  return { layers, endMs: running || layers.size === 0 ? null : Math.max(...layers.values()) };
}

function restOf(layer: ResolvedLayer, window: LayerWindow, clip: VoiceClipEnd | undefined, media: readonly EditorMedia[]): number | null {
  const item = media.find((entry) => entry.url === layer.media?.url);
  const length = item && clipLength(item);
  if (layer.loop || !length || length.state === "unknown" || length.state === "at_most" || length.ms <= 0) return null;
  // Eine Datei an der Längengrenze des Uploads läuft länger; ihr Ende kennt nur ein Plan, der sie anhält.
  const ends = [clip?.holdMs ?? null, length.state === "exact" ? window.startMs + length.ms : null].filter((ms) => ms !== null);
  return ends.length > 0 ? Math.min(...ends) : null;
}
