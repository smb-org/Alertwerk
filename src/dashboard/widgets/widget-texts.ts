/** Texte zu den Zuständen, Fehlercodes und Feldfehlern der Widgets. */
import { WIDGET_LIMIT, WIDGET_NAME_MAX, widgetKindInfo, type WidgetChatState, type WidgetView } from "../../shared/widgets";
import { ApiError, displayError } from "../data/api";

/** Grenzen der Server-Prüfung (`src/shared/hot-words.ts`). */
const EXTRA_FILLERS_LIMIT = 100;
const IGNORED_LOGINS_LIMIT = 50;

/** Beschriftung der Einstellungen von Hot Words, im Formular und in „Änderungen“. */
export const hotWordsLabels = {
  entries: "Einträge", min_persons: "Wort erscheint ab", operators: "Im Chat bedienen",
  auto_hide_min: "Selbst ausblenden nach", extra_fillers: "Eigene Füllwörter", ignored_logins: "Bots, die nicht zählen"
} as const;
export const operatorLabels = { mods: "Streamer und Mods", broadcaster: "nur Streamer" } as const;
/** So bald geht ein Widget ohne eigene Frist aus. */
export const hideLimitText = `nach ${String(widgetKindInfo("hot_words")!.safetyMs / 3_600_000)} Stunden`;

export interface ChatStateText {
  text: string;
  action: "retry" | null;
  /** Sperrt nur das Einblenden. Ausblenden geht in jedem Zustand. */
  blocksShow: boolean;
}

const chatStates: Record<WidgetChatState, { text: string; retry?: true; blocksShow?: true }> = {
  not_needed: { text: "" },
  ok: { text: "Chat verbunden" },
  local: { text: "Ohne Twitch-Abo (lokal)" },
  pending: { text: "Chat wird eingerichtet …", blocksShow: true },
  unauthorized: { text: "Kanal ist nicht autorisiert", blocksShow: true },
  no_slot: { text: "Kein Chat-Platz frei. Höchstens zwei Kanäle nutzen den Chat.", retry: true, blocksShow: true },
  error: { text: "Chat-Abo fehlgeschlagen. Einzelheiten unter „Verbindung“.", retry: true, blocksShow: true }
};

/** `canRetry`: Den Abgleich dürfen nur Besitzer und Admin anstoßen. */
export function chatStateText(state: WidgetChatState, canRetry: boolean): ChatStateText {
  const { text, retry = false, blocksShow = false } = chatStates[state];
  return {
    text: retry && !canRetry ? `${text} Erneut versuchen kann nur der Besitzer.` : text,
    action: retry && canRetry ? "retry" : null,
    blocksShow
  };
}

const time = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" });

/** Der Zustand in einer Zeile; `chat` ist der Text von `chatStateText`. */
export function widgetStateText(live: WidgetView["live"], chat: string): string {
  const shown = live === null ? "Ausgeblendet" : `Eingeblendet seit ${time.format(live.shown_at)}`;
  const text = chat === "" ? shown : `${shown} · ${chat}`;
  return live?.notice === "capped" ? `${text} · Obergrenze erreicht. Nicht alle Stimmen zählen.` : text;
}

export const overlayOutdatedText = "Die Overlay-Seite in OBS kennt Widgets noch nicht. Lade die Browserquelle in OBS neu.";
export const widgetGoneText = "Das Widget gibt es nicht mehr.";
/** Als Antwort des Servers und als Grund an der gesperrten Art. */
export const kindTakenText = "Hot Words gibt es in diesem Kanal schon.";

const kindRefused = "Diese Art lässt sich hier nicht anlegen.";
/** Wie in `writes.tsx`, das dazu „Neu laden“ anbietet. */
const conflict = "Konflikt: Das Widget wurde zwischenzeitlich geändert.";

const errors: Record<string, string> = {
  chat_capacity: "Hot Words liest den Chat mit. Dafür ist gerade kein Chat-Platz frei: Höchstens zwei Kanäle nutzen den Chat.",
  widget_kind_taken: kindTakenText,
  widget_limit: `Mehr als ${String(WIDGET_LIMIT)} Widgets gehen nicht.`,
  widget_kind_unknown: kindRefused,
  widget_kind_unavailable: kindRefused,
  widget_not_found: widgetGoneText,
  chat_unavailable: "Der Chat ist gerade nicht verbunden.",
  revision_conflict: conflict,
  record_identity_conflict: conflict
};

export function widgetErrorText(error: unknown): string {
  if (error instanceof ApiError) {
    if (Object.hasOwn(errors, error.code)) return errors[error.code]!;
    const field = error.code === "validation_failed" ? error.data?.fields?.[0] : undefined;
    if (field) return widgetFieldText(field.field ?? "", field.code ?? "");
  }
  return displayError(error);
}

const fieldTexts: Record<string, string> = {
  "name text": `Gib einen Namen mit 1 bis ${String(WIDGET_NAME_MAX)} Zeichen ein.`,
  "name duplicate": "Ein anderes Widget heißt schon so.",
  "entries range": "Eine ganze Zahl von 3 bis 10.",
  "min_persons range": "Eine ganze Zahl von 1 bis 10.",
  "auto_hide_min range": "Eine ganze Zahl von 1 bis 120, oder leer.",
  "extra_fillers text": "Nur ein einzelnes Wort bis 25 Zeichen, kein Link und kein Smiley. Etwas anderes zählt im Chat nie.",
  "extra_fillers limit_reached": `Höchstens ${String(EXTRA_FILLERS_LIMIT)} Füllwörter.`,
  "ignored_logins text": "Kein gültiger Login: nur Buchstaben, Ziffern und _, höchstens 25 Zeichen.",
  "ignored_logins limit_reached": `Höchstens ${String(IGNORED_LOGINS_LIMIT)} Logins.`,
  "place range": "Der Platz liegt außerhalb des erlaubten Bereichs."
};

export function widgetFieldText(field: string, code: string): string {
  const key = `${field} ${code}`;
  return Object.hasOwn(fieldTexts, key) ? fieldTexts[key]! : "Dieser Wert wurde abgelehnt. Lade die Seite neu.";
}
