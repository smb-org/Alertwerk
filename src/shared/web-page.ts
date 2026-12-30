/** Fremde Seite ohne Zustand: ihre Einstellungen und die Prüfung der eingetippten Adresse für Server und Dashboard. */

export interface WebPageSettings {
  /** Größe des Fensters in Pixeln, das die Seite sieht. */
  w: number;
  h: number;
}

export const WEB_PAGE_ADDRESS_MAX = 2048;

/** `topfi_origin` prüft nur der Server: Das Dashboard kennt die Liste nicht. */
export type WebPageAddressCode = "url" | "length" | "credentials" | "own_host" | "topfi_origin";

/** Wie eine neue Browserquelle in OBS. */
export function defaultWebPageSettings(): WebPageSettings {
  return { w: 800, h: 600 };
}

export function validateWebPageSettings(raw: unknown):
  | { ok: true; settings: WebPageSettings }
  | { ok: false; fields: Array<{ field: string; code: string }> } {
  if (!isRecord(raw)) return { ok: false, fields: [{ field: "settings", code: "object_required" }] };
  const fields = Object.keys(raw).filter((key) => key !== "w" && key !== "h").map((field) => ({ field, code: "unknown" }));
  const { w, h } = raw;
  if (!isSide(w)) fields.push({ field: "w", code: "range" });
  if (!isSide(h)) fields.push({ field: "h", code: "range" });
  if (fields.length > 0) return { ok: false, fields };
  return { ok: true, settings: { w, h } as WebPageSettings };
}

/**
 * Prüft eine eingetippte Adresse; der erste Fehler zählt. `ownHost` ist der Host von Alertwerk, mit oder ohne Port; ohne
 * einen lesbaren entfällt nur dieser Vergleich. Kein Fehler nennt die Adresse.
 */
export function checkWebPageAddress(raw: unknown, ownHost: string | null):
  | { ok: true; address: string; host: string }
  | { ok: false; code: WebPageAddressCode } {
  const url = typeof raw === "string" ? parseUrl(raw) : null;
  if (typeof raw !== "string" || url?.protocol !== "https:") return { ok: false, code: "url" };
  if (raw.length > WEB_PAGE_ADDRESS_MAX || url.href.length > WEB_PAGE_ADDRESS_MAX) return { ok: false, code: "length" };
  if (url.username || url.password) return { ok: false, code: "credentials" };
  const own = ownHost ? parseUrl(`https://${ownHost}`) : null;
  if (own && bareHostname(url) === bareHostname(own)) return { ok: false, code: "own_host" };
  return { ok: true, address: url.href, host: url.host };
}

/** Ohne den Fehler weiterzureichen: Er kann die Eingabe enthalten. */
function parseUrl(text: string): URL | null {
  try { return new URL(text); } catch { return null; }
}

/** `URL` schreibt den Namen schon klein; der Punkt am Ende meint denselben Host. */
function bareHostname({ hostname }: URL): string {
  return hostname.replace(/\.+$/u, "");
}

function isSide(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 100 && value <= 1920;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
