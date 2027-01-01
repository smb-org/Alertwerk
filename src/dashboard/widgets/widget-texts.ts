/** Texte zu den Zuständen, Fehlercodes und Feldfehlern der Widgets. */
import { TEXT_IMAGE_ITEMS_MAX, TEXT_IMAGE_TEXT_MAX, type TextImageFormat, type TextImageItem, type TextImageSchedule } from "../../shared/text-image";
import {
  WIDGET_LIMIT, WIDGET_NAME_MAX, widgetKindInfo, type WidgetChatState, type WidgetKindInfo, type WidgetView
} from "../../shared/widgets";
import { WEB_PAGE_ADDRESS_MAX } from "../../shared/web-page";
import type { EditorMedia } from "../editor/preview";
import { ApiError, displayError } from "../data/api";
import { sceneMessages } from "../sections/channel-errors";

/** Grenzen der Server-Prüfung (`src/shared/hot-words.ts`). */
export const wordLimits = { extra_fillers: 100, ignored_logins: 50 } as const;

/** Beschriftung der Einstellungen von Hot Words, im Formular und in „Änderungen“. */
export const hotWordsLabels = {
  entries: "Einträge", min_persons: "Wort erscheint ab", auto_hide_min: "Selbst ausblenden nach",
  operators: "Im Chat bedienen", extra_fillers: "Eigene Füllwörter", ignored_logins: "Bots, die nicht zählen"
} as const;
export const operatorLabels = { mods: "Streamer und Mods", broadcaster: "nur Streamer" } as const;
/** So bald geht Hot Words ohne eigene Frist aus. */
export const hideLimitText = `nach ${String(widgetKindInfo("hot_words")!.safetyMs / 3_600_000)} Stunden`;

/** Beschriftung der Einstellungen von „Text und Bild“, im Formular und in „Änderungen“. */
export const textImageLabels = { format: "Format", schedule: "Zeigen", rotate_s: "Wechsel", items: "Einträge" } as const;
/** Wie ein Feld des Inhalts heißt: Name, Adresse oder eine Einstellung. */
export const contentFieldLabel = (field: string): string => (({ name: "Name", address: "Adresse", w: "Breite", h: "Höhe", ...hotWordsLabels,
  ...textImageLabels }) as Partial<Record<string, string>>)[field] ?? field;
export const formatLabels: Record<TextImageFormat, string> = {
  strip: "Streifen 8:1", banner: "Banner 4:1", wide: "Breit 16:9", square: "Quadrat 1:1"
};
export const sizeLabels: Record<TextImageItem["size"], string> = { s: "Klein", m: "Mittel", l: "Groß" };
export const scheduleText = ({ every_min, for_s }: TextImageSchedule): string =>
  `alle ${String(every_min)} Min. für ${String(for_s)} s`;

/** Woran ein Eintrag von „Text und Bild“ zu erkennen ist. */
export function itemLabel({ text, media_id }: Pick<TextImageItem, "text" | "media_id">, media: readonly EditorMedia[]): string {
  const [line] = text.trim().split("\n");
  return line || (media_id === null ? "leer" : media.find(({ id }) => id === media_id)?.name ?? "Bild");
}

/** Zu einer fremden Seite, je Absatz ein Text. */
export const webPageHints = [
  "Blende das Widget vor dem Stream einmal ein und sieh in OBS nach: Ob die Seite erscheint, kann Alertwerk nicht erkennen. Jede offene "
  + "Szene lädt sie einmal.",
  "Verschwindet sie beim Ausblenden nicht, ist die Verbindung weg: Blende die Quelle in OBS aus oder lade sie neu.",
  "Ihr Betreiber sieht die IP-Adresse deines Stream-Rechners."
] as const;
export const addressSavedText = "Gespeichert. Blende das Widget einmal ein und sieh in OBS nach, solange du nicht sendest. "
  + "Öffne den Link der Szene dafür nicht im Browser: Die jüngste Seite bekommt die Alerts.";
export const overlayDeniedText = "Seitenberechtigungen der Browserquelle zu hoch. Wähle in OBS „Lesezugriff auf OBS-Statusinformation“. "
  + "Steht das schon da, lade die Quelle neu; hilft das nicht, aktualisiere OBS.";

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

export function chatStateText(state: WidgetChatState): ChatStateText {
  const { text, retry = false, blocksShow = false } = chatStates[state];
  return {
    text,
    action: retry ? "retry" : null,
    blocksShow
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const time = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" });
const dayAndTime = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Ob es nichts zu zeigen gibt. Dann lehnt der Server das Einblenden ab. */
export function isWidgetEmpty({ kind, settings, address_host }: Pick<WidgetView, "kind" | "settings" | "address_host">): boolean {
  if (kind === "web_page") return !address_host;
  return kind === "text_image" && !(Array.isArray(settings.items) && settings.items.length > 0);
}

/** Die Adresse ist gespeichert, darf aber nicht benutzt werden. */
export const addressBlockedText = "Die eingetragene Adresse ist gesperrt.";

/** Eine gespeicherte Adresse ohne Host ist gesperrt. */
export function isAddressBlocked({ address_host, address_revision }: Pick<WidgetView, "address_host" | "address_revision">): boolean {
  return address_host === null && address_revision !== null;
}

/** Was einem leeren Widget fehlt. */
function emptyText(widget: Pick<WidgetView, "kind" | "address_host" | "address_revision">): string {
  if (widget.kind !== "web_page") return "Noch kein Eintrag.";
  return isAddressBlocked(widget) ? addressBlockedText : "Adresse fehlt.";
}

/** Warum sich ein Widget gerade nicht einblenden lässt, sonst `null`. */
export function showBlockedText(
  widget: Pick<WidgetView, "kind" | "settings" | "chat" | "address_host" | "address_revision">): string | null {
  const chat = chatStateText(widget.chat);
  return chat.blocksShow ? chat.text : isWidgetEmpty(widget) ? emptyText(widget) : null;
}

/** Der Zustand in einer Zeile; `chat` ist der Text von `chatStateText`. */
export function widgetStateText(
  widget: Pick<WidgetView, "kind" | "settings" | "live" | "address_host" | "address_revision">, chat: string): string {
  const { kind, settings, live } = widget;
  // Nur was länger als einen Tag stehen bleiben kann, braucht den Tag dazu.
  const isOld = live !== null && (widgetKindInfo(kind)?.safetyMs ?? 0) > DAY_MS && Date.now() - live.shown_at > DAY_MS;
  return [
    live === null ? "Ausgeblendet" : `Eingeblendet seit ${(isOld ? dayAndTime : time).format(live.shown_at)}`,
    chat,
    isWidgetEmpty(widget) ? emptyText(widget)
      : kind === "text_image" && settings.schedule ? scheduleText(settings.schedule as TextImageSchedule) : "",
    live?.notice === "capped" ? "Obergrenze erreicht. Nicht alle Stimmen zählen." : ""
  ].filter(Boolean).join(" · ");
}

/** Eine Seite kann Widgets kennen und nur diese Art noch nicht. */
export function overlayOutdatedText(kind: string): string {
  const missing = kind === "hot_words" ? "Widgets" : `„${widgetKindInfo(kind)?.label ?? kind}“`;
  return `Die Overlay-Seite in OBS kennt ${missing} noch nicht. Lade die Browserquelle in OBS neu.`;
}
/** Statt des Formulars bedienbar ist der Weg in die Szene, deren Entwurf gerade Inhalt dieses Widgets hält. */
export const heldInSceneText = (scene: string | undefined): string =>
  `${scene === undefined ? "Eine Szene" : `Die Szene „${scene}“`} hält ungespeicherte Eingaben zu diesem Widget. Speichere oder verwirf sie dort.`;
export const widgetGoneText = "Das Widget gibt es nicht mehr.";
/** Beim Schalten: Die Nummer meint inzwischen ein anderes Widget. */
export const widgetReplacedText = "Dieses Widget gibt es nicht mehr. Die Liste ist neu geladen.";
/** Als Antwort des Servers und als Grund an der gesperrten Art. */
export function kindFullText({ label, max }: Pick<WidgetKindInfo, "label" | "max">): string {
  return max === 1 ? `${label} gibt es in diesem Kanal schon.` : `Mehr als ${String(max)} Widgets „${label}“ gehen nicht.`;
}

export const widgetLimitText = `Mehr als ${String(WIDGET_LIMIT)} Widgets gehen nicht.`;

const kindRefused = "Diese Art lässt sich hier nicht anlegen.";

const errors: Record<string, string> = {
  chat_capacity: "Hot Words liest den Chat mit. Dafür ist gerade kein Chat-Platz frei: Höchstens zwei Kanäle nutzen den Chat.",
  widget_kind_taken: kindFullText(widgetKindInfo("hot_words")!),
  widget_kind_limit: kindFullText(widgetKindInfo("text_image")!),
  widget_empty: "Das Widget hat noch nichts zu zeigen.",
  widget_limit: widgetLimitText,
  widget_kind_unknown: kindRefused,
  widget_kind_unavailable: kindRefused,
  widget_not_found: widgetGoneText,
  widget_not_placed: sceneMessages.widget_not_placed,
  widget_place_limit: sceneMessages.widget_place_limit,
  overlay_not_found: sceneMessages.overlay_not_found,
  chat_unavailable: "Der Chat ist gerade nicht verbunden."
};

/** `kind` ist die Art, die gerade angelegt werden sollte: Die Antwort nennt sie nicht. */
export function widgetErrorText(error: unknown, kind?: string): string {
  if (error instanceof ApiError) {
    const info = kind === undefined ? null : widgetKindInfo(kind);
    if (info && error.code === "widget_kind_limit") return kindFullText(info);
    if (Object.hasOwn(errors, error.code)) return errors[error.code]!;
    const field = error.code === "validation_failed" ? error.data?.fields?.[0] : undefined;
    if (field) {
      const text = widgetFieldText(field.field ?? "", field.code ?? "");
      const item = /^items\[(\d+)\]/u.exec(field.field ?? "");
      return item ? `Eintrag ${String(Number(item[1]) + 1)}: ${text}` : text;
    }
  }
  return displayError(error);
}

const sideText = "Eine ganze Zahl von 100 bis 1920.";

const fieldTexts: Record<string, string> = {
  "name text": `Gib einen Namen mit 1 bis ${String(WIDGET_NAME_MAX)} Zeichen ein.`,
  "name duplicate": "Ein anderes Widget heißt schon so.",
  "entries range": "Eine ganze Zahl von 3 bis 10.",
  "min_persons range": "Eine ganze Zahl von 1 bis 10.",
  "auto_hide_min range": "Eine ganze Zahl von 1 bis 120, oder leer.",
  "extra_fillers text": "Nur ein einzelnes Wort bis 25 Zeichen, kein Link und kein Smiley. Etwas anderes zählt im Chat nie.",
  "extra_fillers limit_reached": `Höchstens ${String(wordLimits.extra_fillers)} Füllwörter.`,
  "ignored_logins text": "Kein gültiger Login: nur Buchstaben, Ziffern und _, höchstens 25 Zeichen.",
  "ignored_logins limit_reached": `Höchstens ${String(wordLimits.ignored_logins)} Logins.`,
  "rotate_s range": "Eine ganze Zahl von 3 bis 600.",
  "schedule.every_min range": "Der Abstand ist eine ganze Zahl von 1 bis 240 Minuten.",
  "schedule.for_s range": "Die Dauer ist eine ganze Zahl von 5 bis 3600 Sekunden und kürzer als der Abstand.",
  "items limit_reached": `Höchstens ${String(TEXT_IMAGE_ITEMS_MAX)} Einträge.`,
  "items.text required": "Gib einen Text ein oder wähle ein Bild.",
  "items.text text_length": `Höchstens ${String(TEXT_IMAGE_TEXT_MAX)} Zeichen.`,
  "items.media_id media_missing": "Das Bild gibt es nicht mehr. Wähle ein anderes.",
  "place range": "Der Platz liegt außerhalb des erlaubten Bereichs.",
  "address url": "Gib eine Adresse ein, die mit https:// beginnt.",
  "address length": `Höchstens ${String(WEB_PAGE_ADDRESS_MAX)} Zeichen.`,
  "address credentials": "Adressen mit Benutzername oder Passwort gehen nicht.",
  "address own_host": "Seiten von Alertwerk lassen sich nicht einbetten.",
  "address topfi_origin": "Topfis Adresse geht hier nicht. Topfi richtest du unter „Topfi“ ein.",
  "w range": sideText,
  "h range": sideText
};

/** Bei einem Feld eines Eintrags (`items[2].text`) ohne dessen Nummer: Am Feld steht sie schon. */
export function widgetFieldText(field: string, code: string): string {
  const key = `${field.replace(/^items\[\d+\]/u, "items")} ${code}`;
  return Object.hasOwn(fieldTexts, key) ? fieldTexts[key]! : "Dieser Wert wurde abgelehnt. Lade die Seite neu.";
}

export const imagePickerText = {
  title: "Bild wählen",
  list: "Bilder",
  search: "Bilder suchen",
  choose: "Bild wählen",
  change: "Ändern",
  remove: "Entfernen",
  none: "Kein Bild",
  missing: "Bild fehlt",
  /** Gewählt, aber die Bilder sind noch nicht da. */
  unknown: "Gewähltes Bild",
  loading: "Bilder werden geladen …",
  failed: "Die Bilder konnten nicht geladen werden.",
  empty: "Noch keine Bilder.",
  nothing: (query: string): string => `Nichts zu „${query}“ gefunden.`,
  upload: "Neue Bilder lädst du unter",
  material: "Material",
  uploadEnd: "hoch."
};
