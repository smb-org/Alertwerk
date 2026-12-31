import { resolveScene, type ResolveSceneOptions } from "../shared/compose";
import { exactVisual, exactVisualMs, sceneDeadlineMs, type MediaChoice } from "../shared/media-list";
import { clipLength, effectiveDurationMs, mediaTrim, type ClipLength, type MediaTrim } from "../shared/media-trim";
import { sceneTrimFromScene, type SceneTrim } from "../shared/scene-trim";
import type { AlertDocument, CanvasSize, EventRenderContext, RenderState, ResolvedScene } from "../shared/types";
import { isRecord } from "./helpers";

interface SceneMediaRow {
  r2_key: string;
  kind: "image" | "video" | "audio";
  duration_ms: number | null;
  trim_start_ms: number | null;
  trim_end_ms: number | null;
  volume?: number | null;
}

/** Media of one alert as the scene needs them: URLs, stored lengths and trims, read in one go. */
export interface SceneMedia {
  urls: Map<number, { url: string; kind: "image" | "video"; volume?: number }>;
  available: Set<number>;
  soundUrl: string | null;
  /** Stored file lengths (`duration_ms`), as before trimming existed. */
  fileDurations: Map<number, number>;
  rows: Map<number, SceneMediaRow>;
}

/** The address of a file for the overlay. It carries the token of a scene's link, so it is only for what its pages get. */
export function overlayMediaUrl(key: string, linkToken: string): string {
  return `/media/${encodeURIComponent(key)}?t=${encodeURIComponent(linkToken)}`;
}

/** The address of an image for the overlay, or null if there is none, it is in the trash, or the channel has no link yet. */
export function readImageUrl(sql: SqlStorage, id: number, linkToken: string | null): string | null {
  if (!linkToken) return null;
  const row = sql.exec<{ r2_key: string }>("SELECT r2_key FROM media WHERE id = ? AND kind = 'image' AND pending_deletion = 0", id)
    .toArray()[0];
  return row ? overlayMediaUrl(row.r2_key, linkToken) : null;
}

/**
 * Reads URL, length, trim and volume of every medium the document shows. Synchronous: the caller reads them in the same
 * section in which it builds, stores and sends the scene, so a trim saved before that section counts.
 */
export function readSceneMedia(sql: SqlStorage, doc: AlertDocument, linkToken: string | null): SceneMedia {
  const media: SceneMedia = { urls: new Map(), available: new Set(), soundUrl: null, fileDurations: new Map(), rows: new Map() };
  if (!linkToken) return media;
  const ids = new Set<number>();
  for (const layer of doc.layers) {
    if ((layer.type === "image" || layer.type === "video") && Number.isSafeInteger(layer.media_id)) ids.add(layer.media_id);
  }
  if (doc.sound_media_id !== null) ids.add(doc.sound_media_id);
  for (const id of ids) {
    const row = sql.exec<SceneMediaRow & Record<string, SqlStorageValue>>(
      "SELECT r2_key, kind, duration_ms, trim_start_ms, trim_end_ms, volume FROM media WHERE id = ?", id).toArray()[0];
    if (!row) continue;
    media.rows.set(id, row);
    const url = overlayMediaUrl(row.r2_key, linkToken);
    if (row.kind === "audio" && id === doc.sound_media_id) media.soundUrl = url;
    if (row.kind === "image" || row.kind === "video") {
      media.available.add(id);
      // Without its own volume the scene stays as it was before videos had one.
      media.urls.set(id, { url, kind: row.kind,
        ...(row.kind === "video" && typeof row.volume === "number" ? { volume: row.volume } : {}) });
    }
    if (row.duration_ms !== null) media.fileDurations.set(id, row.duration_ms);
  }
  return media;
}

/** Everything but the media that the scene of an alert is made of; prepared before the media are read. */
export interface AlertSceneInput {
  /** Document as stored, with its media list; `doc` has the choice applied. */
  storedDoc: AlertDocument;
  doc: AlertDocument;
  choice: MediaChoice | null;
  /** State the exact duration is counted for. */
  lengthState: RenderState;
  event: EventRenderContext;
  canvas: CanvasSize;
  ttsUrl: string | null;
  ttsMs: number;
  /** Sprachteile nach `tts.order`, statt `ttsUrl` und `ttsMs`. */
  voice?: ResolveSceneOptions["voice"];
  textOverride: string | null;
  aiText: string | null;
}

export interface AlertScene {
  /** Untrimmed scene with its deadline: for overlay pages without `trim`, and stored as `render.scene`. */
  scene: ResolvedScene;
  deadlineMs: number;
  /** `render.trim`, or `null` when no layer of the scene shows a trimmed video. */
  trim: SceneTrim | null;
}

/**
 * Untrimmed scene, its deadline and the trim record. The untrimmed scene is counted with the file lengths as before
 * trimming existed; the trimmed one with the clip lengths (`clipLength`). Both use the same calculation, so
 * `applySceneTrim(scene, trim)` equals the trimmed scene.
 *
 * Mit Sprachteilen trägt die ungeschnittene Szene als Start der Stimme den früheren beider Fassungen: Ein älterer
 * Worker kennt beim Replay nur diesen Wert, setzt aber die kürzeren Zeiten des Zuschnitts.
 */
export function composeAlertScene(input: AlertSceneInput, media: SceneMedia): AlertScene {
  const { storedDoc, doc, choice, lengthState } = input;
  const base: ResolveSceneOptions = {
    canvas: input.canvas,
    mediaUrls: media.urls,
    availableMediaIds: media.available,
    soundUrl: media.soundUrl,
    choice,
    ttsUrl: input.ttsUrl,
    ttsMs: input.ttsMs,
    voice: input.voice ?? null,
    textOverride: input.textOverride,
    aiText: input.aiText
  };
  const fileMs = Math.max(0, ...media.fileDurations.values());
  const visualMs = exactVisualMs(storedDoc, choice, lengthState, media.fileDurations);
  const scene = resolveScene(doc, "normal", input.event, {
    ...base, mediaDurations: media.fileDurations, ...(visualMs !== undefined ? { visualMs } : {})
  });
  const deadlineMs = sceneDeadlineMs(scene, visualMs !== undefined, fileMs);

  const trims = new Map<number, MediaTrim>();
  const clips = new Map<number, ClipLength>();
  const clipDurations = new Map(media.fileDurations);
  for (const [id, row] of media.rows) {
    const clip = clipLength(row);
    clips.set(id, clip);
    const trim = mediaTrim(row);
    if (!trim) continue;
    trims.set(id, trim);
    if (clip.state === "unknown") clipDurations.delete(id);
    else clipDurations.set(id, clip.ms);
  }
  if (trims.size === 0) return { scene, deadlineMs, trim: null };

  const visual = exactVisual(storedDoc, choice, lengthState, clips);
  const trimmed = resolveScene(doc, "normal", input.event, {
    ...base, mediaDurations: clipDurations, clipLengths: clips, mediaTrims: trims,
    ...(visual ? { visualMs: visual.ms, endUncertain: visual.uncertain, ...(visual.earlyEnd ? { earlyEnd: visual.earlyEnd } : {}) } : {})
  });
  const trimmedDeadlineMs = sceneDeadlineMs(trimmed, visual !== undefined, fileMs);
  const layerMedia = new Map<string, number>();
  for (const layer of doc.layers) if (layer.type === "video") layerMedia.set(layer.id, layer.media_id);
  const trim = sceneTrimFromScene(trimmed, trimmedDeadlineMs, (layerId) => {
    const row = media.rows.get(layerMedia.get(layerId) ?? -1);
    return row ? effectiveDurationMs(row) : null;
  });
  if (scene.tts && trim?.voice_plan) {
    scene.tts = { ...scene.tts, start_ms: Math.min(scene.tts.start_ms, trim.voice_plan.first_ms) };
  }
  return { scene, deadlineMs, trim };
}

function refreshMediaUrl(value: unknown, token: string | null): unknown {
  if (typeof value !== "string" || !value.startsWith("/media/")) return value;
  if (!token) throw new Error("replay_media_token_unavailable");
  const url = new URL(value, "https://alertwerk.invalid");
  url.searchParams.set("t", token);
  return `${url.pathname}${url.search}${url.hash}`;
}

/** A copy of a built scene whose media addresses carry `token`. Throws if there is an address but no token. */
export function refreshSceneMediaCredentials(value: unknown, token: string | null): unknown {
  if (!isRecord(value)) return value;
  const scene = structuredClone(value);
  if (isRecord(scene.sound)) scene.sound.url = refreshMediaUrl(scene.sound.url, token);
  if (isRecord(scene.tts)) scene.tts.url = refreshMediaUrl(scene.tts.url, token);
  if (isRecord(scene.voice_order) && Array.isArray(scene.voice_order.parts)) {
    scene.voice_order.parts = scene.voice_order.parts.map((part) =>
      isRecord(part) ? { ...part, url: refreshMediaUrl(part.url, token) } : part);
  }
  if (Array.isArray(scene.layers)) {
    scene.layers = scene.layers.map((layer) => {
      if (!isRecord(layer) || !isRecord(layer.media)) return layer;
      return { ...layer, media: { ...layer.media, url: refreshMediaUrl(layer.media.url, token) } };
    });
  }
  return scene;
}
