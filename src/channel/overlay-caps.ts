import type { ResolvedScene } from "../shared/types";
import { readAttachment } from "./helpers";

/** Capabilities of the overlay page this worker knows about; everything else in `hello.caps` is ignored. */
export const KNOWN_OVERLAY_CAPS = ["trim", "after_voice", "voice_parts", "widgets", "text_image"] as const;

const CAP_NAME = /^[a-z_]{1,16}$/;
const MAX_CAPS = 8;

/** Whether `hello.caps` has the allowed shape: at most 8 entries of lowercase letters and `_`, 16 characters each. */
export function isValidCaps(value: unknown): boolean {
  return Array.isArray(value) && value.length <= MAX_CAPS &&
    value.every((entry) => typeof entry === "string" && CAP_NAME.test(entry));
}

/** The known entries of a (validated) `caps` value, without duplicates. */
export function knownCaps(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const known: readonly string[] = KNOWN_OVERLAY_CAPS;
  return [...new Set(value.filter((entry): entry is string => typeof entry === "string" && known.includes(entry)))];
}

function supports(socket: WebSocket | null, cap: (typeof KNOWN_OVERLAY_CAPS)[number]): boolean {
  return socket !== null && (readAttachment(socket).caps ?? []).includes(cap);
}

export function supportsTrim(socket: WebSocket | null): boolean {
  return supports(socket, "trim");
}

export function supportsVoiceParts(socket: WebSocket | null): boolean {
  return supports(socket, "voice_parts");
}

export function supportsWidgets(socket: WebSocket | null): boolean {
  return supports(socket, "widgets");
}

/** Die Szene, wie die Seite sie bekommt: ohne `voice_parts` nie mit `voice_order`, dann spielt sie nur `scene.tts`. */
export function sceneForPage(scene: ResolvedScene, socket: WebSocket): ResolvedScene {
  if (!scene.voice_order || supportsVoiceParts(socket)) return scene;
  const plain = { ...scene };
  delete plain.voice_order;
  return plain;
}

/** A connected owner without `trim` while at least one video of the channel is trimmed. */
export function overlayTrimOutdated(sql: SqlStorage, owner: WebSocket | null): boolean {
  if (owner === null || supportsTrim(owner)) return false;
  return sql.exec(
    "SELECT 1 FROM media WHERE pending_deletion = 0 AND kind = 'video' AND (trim_start_ms IS NOT NULL OR trim_end_ms IS NOT NULL) LIMIT 1"
  ).toArray().length > 0;
}

/** A connected owner that cannot show a widget of this kind: without `widgets` none, and `text_image` came later. */
export function overlayWidgetOutdated(owner: WebSocket | null, kind: string): boolean {
  if (owner === null) return false;
  return !supportsWidgets(owner) || kind === "text_image" && !supports(owner, "text_image");
}

/**
 * A connected owner that cannot play the order of an alert: without `after_voice` while a layer starts after the voice
 * or ends with it, or without `voice_parts` while an alert has `tts.order`. Only alerts that speak count: without a voice
 * every page plays them alike. Reads the fields, so the same words inside an
 * alert text do not count; an unreadable document has none.
 */
export function overlayOrderOutdated(sql: SqlStorage, owner: WebSocket | null): boolean {
  if (owner === null) return false;
  if (!supportsVoiceParts(owner) && sql.exec(
    `SELECT 1 FROM alert WHERE CASE WHEN json_valid(doc) THEN json_type(doc, '$.tts.order') = 'object'
       AND json_extract(doc, '$.tts.enabled') = 1 END LIMIT 1`
  ).toArray().length > 0) return true;
  if (supports(owner, "after_voice")) return false;
  return sql.exec(
    `SELECT 1 FROM alert, json_each(CASE WHEN json_valid(alert.doc) THEN alert.doc ELSE '{}' END, '$.layers') AS layer
     WHERE CASE WHEN json_valid(alert.doc) THEN json_extract(alert.doc, '$.tts.enabled') = 1 END
       AND CASE WHEN layer.type = 'object' THEN json_extract(layer.value, '$.start') = 'after_voice'
       OR json_extract(layer.value, '$.end') = 'with_voice' END
     LIMIT 1`
  ).toArray().length > 0;
}
