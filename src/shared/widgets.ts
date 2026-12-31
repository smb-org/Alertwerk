/** Vokabular der Widget-Arten für Server, Dashboard und Overlay. */
import { defaultHotWordsSettings, HOT_WORDS_SAMPLE, validateHotWordsSettings } from "./hot-words";
import { defaultTextImageSettings, TEXT_IMAGE_SAMPLE, textImageSize, validateTextImageSettings } from "./text-image";
import { defaultWebPageSettings, validateWebPageSettings } from "./web-page";

export type WidgetKind = "hot_words" | "text_image" | "web_page";

export const WIDGET_LIMIT = 20;
export const WIDGET_NAME_MAX = 40;
/** Plätze je Widget, also Overlays. Hält auch den Stand im Verlauf klein genug für eine Zeile. */
export const WIDGET_PLACE_LIMIT = 20;
/** Länge des Schlüssels eines Overlays. */
export const WIDGET_OVERLAY_MAX = 40;

/** Platz eines Widgets in Prozent der Szene, wie `frame` eines Alerts. */
export interface WidgetPlace { x: number; y: number; sw: number }

export const DEFAULT_WIDGET_PLACE: WidgetPlace = { x: 3, y: 5, sw: 29 };

export interface WidgetKindInfo {
  kind: WidgetKind;
  label: string;
  /** So viele je Kanal. */
  max: number;
  /** Version der Einstellungen und der Anzeige. */
  v: number;
  needsChat: boolean;
  /** Ob sich die Art anlegen lässt. */
  available: boolean;
  /** Eigene Maße in Pixeln. */
  size(settings: Record<string, unknown>): { w: number; h: number };
  /** Späteste Zeit bis zum automatischen Ausblenden. */
  safetyMs: number;
  /** Beispieldaten für die Szene im Dashboard. */
  sample: unknown;
  defaults(): Record<string, unknown>;
  validate(raw: unknown):
    | { ok: true; settings: Record<string, unknown> }
    | { ok: false; fields: Array<{ field: string; code: string }> };
  /** Nur, was die Anzeige von den Einstellungen braucht. */
  display(settings: Record<string, unknown>): Record<string, unknown>;
  hideAfterMs(settings: Record<string, unknown>): number;
}

/** Ein eingeblendetes Widget, wie das Overlay es bekommt. */
export interface WidgetItem {
  id: number;
  kind: string;
  v: number;
  name: string;
  place: WidgetPlace;
  shown_at: number;
  hide_at: number;
  settings: Record<string, unknown>;
  data: unknown;
}

export type WidgetChatState = "not_needed" | "unauthorized" | "local" | "ok" | "pending" | "no_slot" | "error";

/** Ein Widget, wie die API es liefert. */
export interface WidgetView {
  id: number;
  record_id: string;
  revision: number;
  kind: string;
  name: string;
  settings: Record<string, unknown>;
  /** Fingerabdruck von Name und Einstellungen; Platz, Auge und Adresse zählen nicht. */
  content_print: string;
  /** Platz in der ersten Szene; ohne einen dort der Standardplatz. */
  place: WidgetPlace;
  /** Die Szenen, in denen es liegt, die erste vorn. */
  places: Array<{ overlay: string; place: WidgetPlace }>;
  /** Schlüssel der Szenen, in denen es zu sehen ist. */
  shown_in: string[];
  /** Der Lauf, gleich in welcher Szene. */
  live: { shown_at: number; hide_at: number; notice: string | null } | null;
  chat: WidgetChatState;
  /** Eine Seite, in der es zu sehen sein soll, kennt diese Art nicht. */
  overlay_outdated: boolean;
  /** Eine solche Seite zeigt keine fremden Seiten, weil sie in OBS zu viel darf. */
  overlay_denied: boolean;
  /**
   * Von der Adresse einer fremden Seite nur der Host; `null` ohne Adresse, solange die gespeicherte gesperrt ist und bei
   * jeder anderen Art.
   */
  address_host: string | null;
  /**
   * Revision, mit der die gespeicherte Adresse zuletzt geändert wurde, auch wenn sie gesperrt ist: steigt auch, wenn der Host
   * derselbe bleibt. `null` nur ohne gespeicherte Adresse.
   */
  address_revision: number | null;
}

const HOT_WORDS_SAFETY_MS = 6 * 60 * 60 * 1000;

const HOT_WORDS: WidgetKindInfo = {
  kind: "hot_words",
  label: "Hot Words",
  max: 1,
  v: 1,
  needsChat: true,
  available: true,
  size: () => ({ w: 560, h: 560 }),
  safetyMs: HOT_WORDS_SAFETY_MS,
  sample: HOT_WORDS_SAMPLE,
  defaults: () => ({ ...defaultHotWordsSettings() }),
  validate(raw) {
    const checked = validateHotWordsSettings(raw);
    return checked.ok ? { ok: true, settings: { ...checked.settings } } : checked;
  },
  display: ({ entries, min_persons }) => ({ entries, min_persons }),
  hideAfterMs: ({ auto_hide_min }) => typeof auto_hide_min === "number" ? auto_hide_min * 60 * 1000 : HOT_WORDS_SAFETY_MS
};

/** Zehn Jahre: Ein Banner oder eine fremde Seite bleibt, bis jemand sie ausblendet. */
const UNTIL_HIDDEN_MS = 10 * 365 * 24 * 60 * 60 * 1000;

const TEXT_IMAGE: WidgetKindInfo = {
  kind: "text_image",
  label: "Text und Bild",
  max: 10,
  v: 1,
  needsChat: false,
  available: true,
  size: ({ format }) => textImageSize(format),
  safetyMs: UNTIL_HIDDEN_MS,
  sample: TEXT_IMAGE_SAMPLE,
  defaults: () => ({ ...defaultTextImageSettings() }),
  validate(raw) {
    const checked = validateTextImageSettings(raw);
    return checked.ok ? { ok: true, settings: { ...checked.settings } } : checked;
  },
  display: ({ items, rotate_s, schedule, format }) => ({ items, rotate_s, schedule, format }),
  hideAfterMs: () => UNTIL_HIDDEN_MS
};

const WEB_PAGE: WidgetKindInfo = {
  kind: "web_page",
  label: "Fremde Seite",
  max: 10,
  v: 1,
  needsChat: false,
  available: true,
  size: ({ w, h }) => typeof w === "number" && typeof h === "number" ? { w, h } : defaultWebPageSettings(),
  safetyMs: UNTIL_HIDDEN_MS,
  sample: null,
  defaults: () => ({ ...defaultWebPageSettings() }),
  validate(raw) {
    const checked = validateWebPageSettings(raw);
    return checked.ok ? { ok: true, settings: { ...checked.settings } } : checked;
  },
  display: ({ w, h }) => ({ w, h }),
  hideAfterMs: () => UNTIL_HIDDEN_MS
};

export function widgetKindInfo(kind: string): WidgetKindInfo | null {
  return [HOT_WORDS, TEXT_IMAGE, WEB_PAGE].find((info) => info.kind === kind) ?? null;
}

/** Bereiche wie bei `frame` in `compose.ts`; liefert eine Kopie oder `null`. */
export function validateWidgetPlace(raw: unknown): WidgetPlace | null {
  if (!isRecord(raw) || Object.keys(raw).length !== 3) return null;
  const { x, y, sw } = raw;
  return isWidgetPlaceValue("x", x) && isWidgetPlaceValue("y", y) && isWidgetPlaceValue("sw", sw) ? { x, y, sw } : null;
}

/** Ein einzelnes Feld davon. */
export function isWidgetPlaceValue(field: keyof WidgetPlace, value: unknown): value is number {
  return inRange(value, field === "sw" ? 1 : -50, 150);
}

function inRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= min && value <= max;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
