import type { ResolvedScene } from "../shared/types";
import type { AlertTarget, OverlayView } from "./delivery";
import { readAttachment } from "./helpers";
import { refreshSceneMediaCredentials } from "./scene-media";

/** Capabilities of the overlay page this worker knows about; everything else in `hello.caps` is ignored. */
export const KNOWN_OVERLAY_CAPS =
  ["trim", "after_voice", "voice_parts", "widgets", "text_image", "volume", "web_page", "web_page_denied", "obs"] as const;

const CAP_NAME = /^[a-z_]{1,16}$/;
/**
 * A page sends at most 8 of the above, of `web_page` and `web_page_denied` only one. The room above that lets a page of a
 * later version name more after a revert.
 */
const MAX_CAPS = 12;

/** Whether `hello.caps` has the allowed shape: at most 12 entries of lowercase letters and `_`, 16 characters each. */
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

/**
 * Whether the page shows web pages and may do so, and with that whether it may get their addresses. A page names one of
 * `web_page` and `web_page_denied`, the latter if OBS gives it too much control; should it name both, that one counts.
 */
export function supportsWebPages(socket: WebSocket | null): boolean {
  return supportsWidgets(socket) && supports(socket, "web_page") && !supports(socket, "web_page_denied");
}

/** Whether the page can switch the scene in OBS: its address says how to reach it. */
export function supportsObs(socket: WebSocket | null): boolean {
  return supports(socket, "obs");
}

/** A copy of the scene at the place of a view, or without one if the view has none. Nothing else changes. */
export function sceneAtPlace(scene: ResolvedScene, { place }: Pick<OverlayView, "place">): ResolvedScene {
  const placed = { ...scene };
  if (place) placed.place = place;
  else delete placed.place;
  return placed;
}

/**
 * The scene as the page of a target gets it. Without `voice_parts` (whether all targets have it) never with
 * `voice_order`, the page then plays `scene.tts` only. The view of the target's scene replaces place and media token;
 * a view without a token keeps the addresses. If nothing changes, this is the same object.
 */
export function sceneForTarget(scene: ResolvedScene, target: AlertTarget, voiceParts: boolean): ResolvedScene {
  const { view } = target.overlay;
  const dropOrder = Boolean(scene.voice_order) && !voiceParts;
  if (!dropOrder && view === null) return scene;
  const adapted = view === null ? { ...scene } : sceneAtPlace(scene, view);
  if (dropOrder) delete adapted.voice_order;
  if (view === null) return adapted;
  return view.mediaToken === null ? adapted
    : refreshSceneMediaCredentials(adapted, view.mediaToken) as ResolvedScene;
}

/** A connected owner without `trim` while at least one video of the channel is trimmed. */
export function overlayTrimOutdated(sql: SqlStorage, owner: WebSocket | null): boolean {
  if (owner === null || supportsTrim(owner)) return false;
  return sql.exec(
    "SELECT 1 FROM media WHERE pending_deletion = 0 AND kind = 'video' AND (trim_start_ms IS NOT NULL OR trim_end_ms IS NOT NULL) LIMIT 1"
  ).toArray().length > 0;
}

/** A connected owner without `volume` while at least one video of the channel has a volume of its own. */
export function overlayVolumeOutdated(sql: SqlStorage, owner: WebSocket | null): boolean {
  if (owner === null || supports(owner, "volume")) return false;
  return sql.exec(
    "SELECT 1 FROM media WHERE pending_deletion = 0 AND kind = 'video' AND volume IS NOT NULL LIMIT 1"
  ).toArray().length > 0;
}

/**
 * A connected owner that cannot show a widget of this kind: without `widgets` none, and `text_image` and web pages came
 * later. One that knows web pages but may not show them is not outdated, see `overlayWidgetDenied`.
 */
export function overlayWidgetOutdated(owner: WebSocket | null, kind: string): boolean {
  if (owner === null) return false;
  return !supportsWidgets(owner) || kind === "text_image" && !supports(owner, "text_image") ||
    kind === "web_page" && !supports(owner, "web_page") && !supports(owner, "web_page_denied");
}

/** A connected owner that knows web pages and may not show them. */
export function overlayWidgetDenied(owner: WebSocket | null, kind: string): boolean {
  return kind === "web_page" && supportsWidgets(owner) && supports(owner, "web_page_denied");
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
