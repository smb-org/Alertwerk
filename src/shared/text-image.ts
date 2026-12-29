/** Text und Bild ohne Zustand: Einstellungen, ihre Prüfung, die Fläche je Format und der Wechsel mit Zeitplan. */
import { FONT_FAMILIES, isColor } from "./compose";

export interface TextImageItem {
  /** Ein Bild des Kanals oder ein mitgeliefertes. */
  media_id: number | null;
  text: string;
  font: string;
  /** Relativ zur Höhe der Fläche. */
  size: "s" | "m" | "l";
  color: string;
  /** `null` ist durchsichtig. */
  background: string | null;
}

/** Alle `every_min` Minuten für `for_s` Sekunden. */
export interface TextImageSchedule { every_min: number; for_s: number }

export type TextImageFormat = "strip" | "banner" | "wide" | "square";

export interface TextImageSettings {
  /** In der Reihenfolge der Anzeige. */
  items: TextImageItem[];
  /** Sekunden je Eintrag. */
  rotate_s: number;
  /** `null` ist dauernd. */
  schedule: TextImageSchedule | null;
  format: TextImageFormat;
}

/** Was das Overlay außer den Einstellungen braucht: je Bild seine Adresse. Ein fehlendes Bild hat keine. */
export interface TextImageData { media: Record<string, string> }

export const TEXT_IMAGE_SAMPLE: TextImageData = { media: {} };

export const TEXT_IMAGE_ITEMS_MAX = 10;
/** Wie bei den Textebenen eines Alerts zählt `length`, ein Emoji also meist doppelt. */
export const TEXT_IMAGE_TEXT_MAX = 120;

export function defaultTextImageItem(): TextImageItem {
  return { media_id: null, text: "", font: "Schibsted Grotesk", size: "m", color: "#f1f5ee", background: "#182c2b" };
}

export function defaultTextImageSettings(): TextImageSettings {
  return { items: [], rotate_s: 10, schedule: null, format: "banner" };
}

/** Die Fläche ist fest und hängt nur am Format. Ein unbekanntes zählt wie die Vorgabe. In sich geschlossen wie `textImageAt`. */
export function textImageSize(format: unknown): { w: number; h: number } {
  const h = format === "strip" ? 100 : format === "wide" ? 450 : format === "square" ? 800 : 200;
  return { w: 800, h };
}

type Issues = Array<{ field: string; code: string }>;

/** Verlangt alle Felder. Prüft nur die Form: Ob es ein Bild gibt, weiß nur die Datenbank. */
export function validateTextImageSettings(raw: unknown):
  | { ok: true; settings: TextImageSettings }
  | { ok: false; fields: Issues } {
  if (!isRecord(raw)) return { ok: false, fields: [{ field: "settings", code: "object_required" }] };
  const fields = unknownKeys(raw, defaultTextImageSettings(), "");
  const { rotate_s, schedule, format } = raw;
  const items = readItems(raw.items, fields);
  if (!isIntegerIn(rotate_s, 3, 600)) fields.push({ field: "rotate_s", code: "range" });
  const plan = schedule === null ? null : readSchedule(schedule, fields);
  if (format !== "strip" && format !== "banner" && format !== "wide" && format !== "square") {
    fields.push({ field: "format", code: "enum" });
  }
  if (fields.length > 0) return { ok: false, fields };
  return { ok: true, settings: { items, rotate_s, schedule: plan, format } as TextImageSettings };
}

function readItems(raw: unknown, fields: Issues): TextImageItem[] {
  if (!Array.isArray(raw)) {
    fields.push({ field: "items", code: "array_required" });
    return [];
  }
  if (raw.length > TEXT_IMAGE_ITEMS_MAX) {
    fields.push({ field: "items", code: "limit_reached" });
    return [];
  }
  return (raw as unknown[]).flatMap((item, index): TextImageItem[] => {
    const path = `items[${String(index)}]`;
    if (!isRecord(item)) {
      fields.push({ field: path, code: "object_required" });
      return [];
    }
    fields.push(...unknownKeys(item, defaultTextImageItem(), `${path}.`));
    const { media_id, text, font, size, color, background } = item;
    const add = (name: string, code: string): void => { fields.push({ field: `${path}.${name}`, code }); };
    if (media_id !== null && !isIntegerIn(media_id, 1, Number.MAX_SAFE_INTEGER)) add("media_id", "media_id");
    if (typeof text !== "string" || text.length > TEXT_IMAGE_TEXT_MAX) add("text", "text_length");
    else if (media_id === null && text.trim() === "") add("text", "required");
    if (typeof font !== "string" || !FONT_FAMILIES.has(font)) add("font", "font");
    if (size !== "s" && size !== "m" && size !== "l") add("size", "enum");
    if (!isColor(color)) add("color", "color");
    if (background !== null && !isColor(background)) add("background", "color");
    return [{ media_id, text, font, size, color, background } as TextImageItem];
  });
}

function readSchedule(raw: unknown, fields: Issues): TextImageSchedule | null {
  if (!isRecord(raw)) {
    fields.push({ field: "schedule", code: "object_required" });
    return null;
  }
  fields.push(...unknownKeys(raw, { every_min: 0, for_s: 0 }, "schedule."));
  const { every_min, for_s } = raw;
  const hasInterval = isIntegerIn(every_min, 1, 240);
  if (!hasInterval) fields.push({ field: "schedule.every_min", code: "range" });
  // Kürzer als der Abstand, sonst gäbe es keine Pause.
  if (!isIntegerIn(for_s, 5, 3600) || (hasInterval && for_s >= every_min * 60)) {
    fields.push({ field: "schedule.for_s", code: "range" });
  }
  return { every_min, for_s } as TextImageSchedule;
}

/**
 * Was ein eingeschaltetes Widget bei `now` zeigt: ob, welchen Eintrag und wann sich das als Nächstes ändert (`null`: nie).
 * Die Einträge laufen über die sichtbare Zeit weiter, so kommt auch bei kurzen Auftritten jeder dran. In einer Pause ist
 * `index` der Eintrag, mit dem der nächste Auftritt beginnt. Liegt `now` vor `shownAt`, gilt der Anfang.
 *
 * Mit Absicht in sich geschlossen, damit sie per `toString()` ins Overlay-Skript passt: keine Modulkonstanten, keine
 * Aufrufe anderer Modulfunktionen.
 */
export function textImageAt(settings: Pick<TextImageSettings, "items" | "rotate_s" | "schedule">, shownAt: number,
  now: number): { visible: boolean; index: number; nextAt: number | null } {
  const count = settings.items.length;
  if (count === 0) return { visible: false, index: 0, nextAt: null };
  const elapsed = Math.max(0, now - shownAt);
  const rotate = settings.rotate_s * 1000;
  const schedule = settings.schedule;
  if (!schedule) {
    const step = Math.floor(elapsed / rotate);
    return { visible: true, index: step % count, nextAt: count < 2 ? null : shownAt + (step + 1) * rotate };
  }
  const period = schedule.every_min * 60000;
  const length = schedule.for_s * 1000;
  const cycle = Math.floor(elapsed / period);
  const within = elapsed - cycle * period;
  if (within >= length) {
    return { visible: false, index: Math.floor((cycle + 1) * length / rotate) % count, nextAt: shownAt + (cycle + 1) * period };
  }
  const step = Math.floor((cycle * length + within) / rotate);
  const start = shownAt + cycle * period;
  const rotation = count < 2 ? Infinity : start + (step + 1) * rotate - cycle * length;
  return { visible: true, index: step % count, nextAt: Math.min(start + length, rotation) };
}

/** Jeder Schlüssel, den `known` nicht hat. */
function unknownKeys(raw: Record<string, unknown>, known: object, prefix: string): Issues {
  return Object.keys(raw).filter((key) => !Object.hasOwn(known, key)).map((key) => ({ field: `${prefix}${key}`, code: "unknown" }));
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
