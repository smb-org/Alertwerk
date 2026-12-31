// Die Wörter des Änderungsverlaufs. Codes, die diese Fassung nicht kennt, werden allgemein benannt.
import type {
  ChangeActor, ChangeDetailElement, ChangeElementKind, ChangeListElement, ChangeListEntry, ChangeState, RestoreElement,
  RestoreIssue, RestoreStatus
} from "../../shared/changes";
import { isPlaybackAction } from "../rules/rule-preview";
import { personalMediaChange } from "./personal-media-text";
import { MAIN_SCENE } from "../scenes/scene-places";
import type { RuleAction } from "../../shared/types";
import { eventLabels, roleLabels } from "../labels";
import { mediaKindLabels, mediaSize } from "../sections/MediaPreview";
import type { IconName } from "../shell/icons";
import { actionText, branches, branchText, conditionsText } from "../rules/rule-line";
import {
  formatLabels, hideLimitText, hotWordsLabels, operatorLabels, scheduleText, sizeLabels, textImageLabels
} from "../widgets/widget-texts";
import type { TextImageItem, TextImageSchedule } from "../../shared/text-image";
import type { AlertChoice, RuleListItem } from "../rules/rule-types";

export const DAY_MS = 24 * 60 * 60 * 1000;

export const kindInfo: Record<ChangeElementKind, { one: string; many: string; icon: IconName }> = {
  alert: { one: "Alert", many: "Alerts", icon: "alerts" },
  rule: { one: "Regel", many: "Regeln", icon: "rules" },
  rule_order: { one: "Reihenfolge", many: "Reihenfolgen", icon: "rules" },
  media: { one: "Medium", many: "Medien", icon: "image" },
  counter: { one: "Zähler", many: "Zähler", icon: "counter" },
  list: { one: "Liste", many: "Listen", icon: "list" },
  list_members: { one: "Mitglieder der Liste", many: "Mitgliederlisten", icon: "list" },
  widget: { one: "Widget", many: "Widgets", icon: "widgets" },
  overlay: { one: "Szene", many: "Szenen", icon: "layers" },
  settings: { one: "Einstellung", many: "Einstellungen", icon: "sliders" },
  topfi_secret: { one: "Topfi-Zugang", many: "Topfi-Zugänge", icon: "topfi" },
  webhook_target: { one: "Webhook", many: "Webhooks", icon: "plug" },
  link: { one: "Overlay-Link", many: "Overlay-Links", icon: "obs" },
  channel: { one: "Kanal", many: "Kanäle", icon: "channel" },
  oauth: { one: "Twitch-Autorisierung", many: "Twitch-Autorisierungen", icon: "lock" },
  migration: { one: "Umstellung", many: "Umstellungen", icon: "layers" },
  member: { one: "Manager", many: "Team", icon: "channel" }
};

export const kindOf = (kind: string) => kindInfo[kind as ChangeElementKind] ?? { one: "Element", many: "Elemente", icon: "unknown" as IconName };

const settingsNames: Record<string, string> = {
  scene: "Szenengröße", background: "Szenenhintergrund", timezone: "Zeitzone", follow_wave: "Follow-Welle",
  gift_filter: "Geschenk-Filter", limits: "Warteschlange und Chat-Grenze", block_terms: "Sperrbegriffe",
  voice: "Standardstimme", topfi: "Topfi"
};

const verbs: Record<string, string> = {
  create: "angelegt", update: "geändert", delete: "gelöscht", restore: "zurückgeholt", reorder: "umsortiert",
  reset: "zurückgesetzt", set_value: "Stand gesetzt", rotate: "neu erzeugt", purge: "endgültig gelöscht",
  suspend: "gesperrt", resume: "entsperrt", authorize: "autorisiert", migrate: "umgestellt", import: "importiert"
};

export const elementName = (element: { kind: string; name: string; summary?: Record<string, unknown> }): string =>
  // Umbenannt heißt der Eintrag wie danach.
  typeof element.summary?.name === "string" ? element.summary.name :
  element.kind === "settings" ? settingsNames[element.name] ?? element.name :
  element.kind === "rule_order" ? eventLabels[element.name] ?? element.name : element.name;

function single(element: ChangeListElement, action: string): string {
  const verb = verbs[action] ?? "geändert";
  const name = elementName(element);
  if (element.kind === "member") return `${kindOf(element.kind).one} „${name}“ ${action === "create" ? "hinzugefügt" : "entfernt"}`;
  if (element.kind === "settings") return `Einstellung „${name}“ ${verb}`;
  if (element.kind === "link" && action === "rotate") return rotatedText(element);
  if (element.kind === "link" || element.kind === "oauth") return `${kindOf(element.kind).one} ${verb}`;
  if (element.kind === "topfi_secret") return action === "update" ? "Topfi-Zugang gespeichert" : `Topfi-Zugang ${verb}`;
  return `${kindOf(element.kind).one} „${name}“ ${verb}`;
}

/** Der Schlüssel sagt, wessen Adresse neu ist; eine weitere Szene darf heißen wie einer der beiden anderen. */
function rotatedText({ key, name }: ChangeListElement): string {
  if (key === "overlay") return "Adresse der ersten Szene neu erzeugt";
  return key === "goal" ? "Goal-Link neu erzeugt" : `Adresse der Szene „${name}“ neu erzeugt`;
}

const count = (n: number, kind: string): string => `${String(n)} ${n === 1 ? kindOf(kind).one : kindOf(kind).many}`;

export function entryTitle(entry: Pick<ChangeListEntry, "action" | "elements" | "element_count" | "reason">): string {
  if (entry.action === "import") return "Konfiguration importiert";
  const [first] = entry.elements;
  if (first && entry.reason?.startsWith("media_file")) {
    return `Datei von „${elementName(first)}“ ersetzt${entry.reason === "media_file_untrimmed" ? ", Zuschnitt aufgehoben" : ""}`;
  }
  if (!first) return `Änderung ${verbs[entry.action] ?? ""}`.trim();
  if (entry.element_count === 1) return single(first, entry.action);
  // Mit mehr als ihrem eigenen Element wird nur eine kopierte Szene angelegt; der Server nennt sie zuerst.
  if (entry.action === "create" && first.kind === "overlay") return `Szene „${elementName(first)}“ als Kopie angelegt`;
  const verb = verbs[entry.action] ?? "geändert";
  // Die Liste nennt höchstens fünf Elemente: Darüber lässt sich nicht mehr nach Art zählen.
  if (entry.element_count > entry.elements.length) return `${String(entry.element_count)} Elemente ${verb}`;
  // Beim gemeinsamen Löschen sind die Regeln nur angepasst: Sie haben geänderte Felder.
  const groups = new Map<string, number>();
  for (const element of entry.elements) {
    const adjusted = entry.action === "delete" && element.summary.fields !== undefined;
    const key = `${element.kind}|${adjusted ? "angepasst" : verb}`;
    groups.set(key, (groups.get(key) ?? 0) + 1);
  }
  return [...groups].map(([key, n]) => { const [kind, how] = key.split("|"); return `${count(n, kind!)} ${how!}`; }).join(", ");
}

export const entryNames = (entry: ChangeListEntry): string => entry.element_count < 2 ? "" :
  entry.elements.map(elementName).join(", ") + (entry.element_count > entry.elements.length ? " …" : "");

export function actorName(actor: ChangeActor): string {
  if (actor.kind === "user") return actor.login ?? "Unbekannt";
  if (actor.kind === "admin_token") return "Admin-Zugang (ohne Konto)";
  return actor.kind === "system" ? "Alertwerk" : "Unbekannt (während eines Rückfalls)";
}

export const actorRole = (actor: ChangeActor): string =>
  actor.kind === "system" ? "System" : actor.role ? roleLabels[actor.role] ?? actor.role : "";

export const actorText = (actor: ChangeActor): string => [actorName(actor), actorRole(actor)].filter(Boolean).join(" · ");

/** Zugriff, Kanal, Team und alles vom System ist nur Protokoll. */
export const isLogOnly = (entry: ChangeListEntry): boolean => entry.actor.kind === "system" ||
  entry.elements.length > 0 && entry.elements.every((item) => ["link", "channel", "oauth", "migration", "member"].includes(item.kind));

/** Nur ein Hinweis des Servers, ob es einen Rückweg gibt; das prüft erst der Plan. */
export const canRestore = (entry: ChangeListEntry): boolean => entry.restorable && !isLogOnly(entry) && entry.origin !== "rollback";

export function noRestoreText(entry: ChangeListEntry): string {
  if (entry.state_lost) return "Stand nicht mehr vorhanden";
  return entry.origin === "rollback" ? "vom Server zurückgenommen" : isLogOnly(entry) || entry.action === "create" ||
    entry.action === "restore" ? "Protokoll" : "kein Rückweg";
}

/** Zurückholen, was weg war; alles andere wird zurückgesetzt. */
export const isBringBack = (action: string): boolean => action === "delete" || action === "import";

export function remainingText(ms: number): string {
  if (ms < DAY_MS) return "noch weniger als 1 Tag";
  const days = Math.ceil(ms / DAY_MS);
  return `noch ${String(days)} ${days === 1 ? "Tag" : "Tage"}`;
}

export const timeText = (at: number): string => new Date(at).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
export const fullTime = (at: number): string => new Date(at).toLocaleString("de-DE",
  { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });

export function dayLabel(at: number, now = Date.now()): string {
  const start = (value: number): number => new Date(value).setHours(0, 0, 0, 0);
  const days = Math.round((start(now) - start(at)) / DAY_MS);
  if (days === 0) return "Heute";
  if (days === 1) return "Gestern";
  return new Date(at).toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" });
}

export function lastChangeText(change: { actor: ChangeActor; at: number | null }): string {
  return `${actorName(change.actor)}${change.at === null ? "" : `, ${fullTime(change.at)}`}`;
}

/** Ein klarer Satz je Code. Was diese Fassung nicht kennt, wird allgemein benannt. */
export function issueText(issue: RestoreIssue, element: Pick<RestoreElement, "new_name">): string {
  const named = (noun: string): string => issue.name ? `${noun} „${issue.name}“` : noun;
  switch (issue.code) {
    case "name_taken": return `Der Name ist inzwischen vergeben. Kommt als „${element.new_name ?? "neuer Name"}“ zurück.`;
    case "alert_missing": return `${named("Der Alert")} ist nicht mehr da. Was ihn brauchte, entfällt.`;
    case "list_missing": return `${named("Die Liste")} ist nicht mehr da. Was sie brauchte, entfällt oder bleibt ausgeschaltet.`;
    case "webhook_missing": return `${named("Den Webhook")} gibt es nicht mehr. Die Aktion entfällt.`;
    case "trim_exceeds_file": return "Der Zuschnitt passt nicht mehr in die neue Datei.";
    case "media_missing": return `${named("Das Medium")} kommt nicht mit zurück: ` +
      "Es ist endgültig gelöscht oder vom Zurückholen ausgenommen. Es fehlt danach.";
    case "counter_missing": return `${named("Den Zähler")} gibt es nicht mehr. Die Aktion entfällt.`;
    case "limit_reached": return `Die Höchstzahl ist erreicht: Platz für ${String(issue.free ?? 0)}.`;
    case "fallback_exists": return "Für dieses Ereignis gibt es inzwischen eine andere Regel „Sonst“.";
    case "state_lost": return "Der alte Stand ist nicht mehr gespeichert.";
    case "old_format": return "Der alte Stand stammt aus einer früheren Fassung und lässt sich nicht mehr einsetzen.";
    case "corrupt": return "Der gespeicherte Stand ist beschädigt.";
    case "chat_slot_full": return "Kein Chat-Platz frei: Die Chat-Regel kommt ausgeschaltet zurück.";
    case "topfi_not_configured": return "Topfi ist nicht eingerichtet: Die Platzierung kommt zurück, der Schalter bleibt aus.";
    case "overlay_missing": return `${named("Die Szene")} gibt es nicht mehr. Topfi bleibt in seiner heutigen Szene.`;
    case "address_kept": return "Die Adresse kommt nicht zurück. Es bleibt die heutige.";
    case "address_missing": return "Die Adresse kommt nicht zurück. Trage sie danach neu ein.";
    case "not_restorable": return "Der Verlauf hält nur fest, dass es geschah; dafür gibt es keinen Rückweg.";
    default: return "Kommt nicht so zurück, wie es war.";
  }
}

export const statusInfo: Record<RestoreStatus, { label: string; icon: IconName }> = {
  full: { label: "Vollständig", icon: "check" }, limited: { label: "Mit Einschränkung", icon: "warning" },
  impossible: { label: "Nicht möglich", icon: "lock" }
};

const fieldLabels: Record<string, string> = {
  name: "Name", enabled: "Eingeschaltet", event_type: "Ereignis", conditions: "Bedingungen", choices: "Ausgänge",
  always_actions: "Läuft immer mit", text_override: "Eigener Text", cooldown_s: "Cooldown", cooldown_scope: "Cooldown gilt",
  priority: "Vorrang", include_gifts: "Auch Geschenke", tts_user_text: "Nutzertext vorlesen", is_fallback: "Regel „Sonst“",
  is_legacy_fallback: "Aus der Umstellung", doc: "Inhalt", "doc.layers": "Ebenen", "doc.duration_ms": "Dauer",
  "doc.tts": "Vorlesen", "doc.ai": "KI-Text", "doc.sound": "Ton", "doc.animation": "Bewegung", "doc.frame": "Rahmen",
  "doc.box": "Alert-Box", label: "Bezeichnung", value: "Stand", goal: "Ziel", members: "Mitglieder", record_ids: "Reihenfolge",
  alert_box: "Größe", scene_bg: "Hintergrund", timezone: "Zeitzone", follow_wave: "Follow-Welle",
  platform_gift_user_id: "Geschenkkonto der Plattform", suppress_anonymous_gifts: "Anonyme Geschenke unterdrücken",
  queue_max: "Länge der Warteschlange", chat_global_cap_per_min: "Chat-Nachrichten je Minute", block_terms: "Sperrbegriffe",
  trim_start_ms: "Zuschnitt ab", trim_end_ms: "Zuschnitt bis", volume: "Lautstärke", bytes: "Größe", duration_ms: "Dauer", kind: "Art", mime: "Format",
  ...hotWordsLabels, ...textImageLabels, places: "Platz", settings: "Einstellungen",
  in_main: "Erste Szene", overlay: "Szene", w: "Breite", h: "Höhe", address: "Adresse"
};

export const fieldLabel = (field: string): string => fieldLabels[field] ?? (field.startsWith("doc.") ? field.slice(4) : field);

const record = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

interface Refs { alerts?: Array<{ id: number; name: string | null }>; lists?: Array<{ id: number; name: string | null }> }

/** Die Ids eines alten Stands gelten nur mit den Namen von damals. */
export function refNames(refs: unknown): { alerts: AlertChoice[]; lists: RuleListItem[] } {
  const value = (record(refs) ? refs : {}) as Refs;
  const named = (items: Refs["alerts"], unknown: string) => (items ?? []).map(({ id, name }) => ({ id, name: name ?? unknown }));
  return { alerts: named(value.alerts, "gelöschter Alert"), lists: named(value.lists, "gelöschte Liste") };
}

type StoredRule = Parameters<typeof conditionsText>[0];

/** Die Regel eines gespeicherten Stands als Satz; null, wenn er nicht lesbar ist. */
export function ruleSentence(state: ChangeState | null, refs: unknown): string | null {
  if (!record(state)) return null;
  const { conditions, choices, always_actions } = state;
  if (!record(conditions) || !Array.isArray(conditions.all) || !Array.isArray(choices) || !Array.isArray(always_actions)) return null;
  const rule = { ...state, is_fallback: Boolean(state.is_fallback), is_legacy_fallback: Boolean(state.is_legacy_fallback) } as
    unknown as StoredRule;
  const { alerts, lists } = refNames(refs);
  try {
    const outs = branches(rule, alerts).map(branchText).join(", ");
    const extra = [...always_actions as RuleAction[]].filter((action) => !isPlaybackAction(action))
      .map((action) => actionText(action, [])).filter((text): text is string => text !== null);
    const text = [outs, ...extra.filter((item) => !outs.includes(item))].join(", ");
    return `Wenn ${eventLabels[String(state.event_type)] ?? "Ereignis"} (${conditionsText(rule, lists)}), dann ${text}` +
      (state.enabled ? "" : " · ausgeschaltet");
  } catch {
    return null;
  }
}

/** Was ein Widget zeigt, in der Reihenfolge der Seite „Widgets“. `settings` steht nur, wenn es unlesbar ist. */
export const widgetFields = ["name", "address", "w", "h", ...Object.keys(hotWordsLabels), ...Object.keys(textImageLabels), "settings", "places"];

/** Der Stand eines Widgets mit seinen Einstellungen als eigenen Feldern, ohne deren internes `v`; sonst unverändert. */
export function flatState(kind: string, state: ChangeState | null): ChangeState | null {
  if (kind !== "widget" || !record(state) || !record(state.settings)) return state;
  const { settings, ...columns } = state;
  const own = Object.fromEntries(Object.entries(settings).filter(([key]) => key !== "v"));
  return { ...columns, ...own };
}

const counted = (value: unknown, one: string, many: string): string => `${String(value)} ${value === 1 ? one : many}`;

const percent = (value: unknown): string => `${Number(value).toLocaleString("de-DE")} %`;

/** Die Namen der heutigen Szenen nach Schlüssel; fehlt, solange sie nicht geladen sind. */
export type SceneNames = ReadonlyMap<string, string> | undefined;

function sceneName(key: unknown, names: SceneNames): string {
  const name = names?.get(String(key));
  if (name !== undefined) return name;
  if (key === MAIN_SCENE) return "erste Szene";
  return names ? "gelöschte Szene" : "weitere Szene";
}

const notInMainText = "nicht in der ersten Szene";

/** Ein Platz je Szene, gespeichert als Szene, X, Y und Breite; nur ein einziger in der ersten bleibt ohne Namen. */
function placesText(places: unknown[], names: SceneNames): string {
  return places.map((place) => {
    if (!Array.isArray(place)) return "eigene Angaben";
    const [overlay, x, y, sw] = place as unknown[];
    return `${places.length === 1 && overlay === MAIN_SCENE ? "" : `${sceneName(overlay, names)}: `}X ${percent(x)}, Y ${percent(y)}, Breite ${percent(sw)}`;
  }).join("; ") || "keine Angabe";
}

/**
 * In welchen Szenen ein Alert läuft: Szene, X, Y, Breite und ob er dort an ist. Ein Stand kennt nur die Schlüssel der
 * Szenen. Dass der Alert nicht in der ersten Szene liegt, sagt der Server eigens (`in_main`).
 */
function alertPlacesText(places: unknown[], names: SceneNames, inMain: boolean): string {
  const rows = places.filter((place): place is unknown[] => Array.isArray(place));
  const further = rows.filter(([overlay]) => overlay !== MAIN_SCENE).map(([overlay, x, y, sw, on]) =>
    `${sceneName(overlay, names)} ${on === 1 ? "an" : "aus"}${typeof x === "number" && typeof y === "number" && typeof sw === "number"
      ? ` (X ${percent(x)}, Y ${percent(y)}, Breite ${percent(sw)})` : ""}`);
  if (!inMain) return [notInMainText, ...further].join("; ");
  return [`${sceneName(MAIN_SCENE, names)} ${rows.some(([overlay, , , , on]) => overlay === MAIN_SCENE && on === 0) ? "aus" : "an"}`, ...further].join("; ");
}

/** Ob ein Stand Einträge mit Bild hat. Er trägt nur deren Ids. */
export function stateHasImages(state: ChangeState | null): boolean {
  const items = record(state) && record(state.settings) ? state.settings.items : null;
  return Array.isArray(items) && items.some((item) => record(item) && Boolean(item.media_id));
}

/**
 * Die Einträge eines Widgets „Text und Bild“ mit ihrem Text. Mit `other`, den Einträgen des anderen Stands, steht in
 * Klammern, worin sich der Eintrag an derselben Stelle sonst unterscheidet.
 */
function itemsText(items: unknown[], other: unknown[] = [], mediaNames: ReadonlyMap<number, string> = new Map()): string {
  return items.map((item, index) => {
    const own = (record(item) ? item : {}) as Partial<TextImageItem>;
    const { text, media_id } = own;
    const words = typeof text === "string" && text.trim() ? `„${text.trim().replace(/\s+/gu, " ")}“` : "";
    const name = `${String(index + 1)}. ${[words, media_id ? "Bild" : ""].filter(Boolean).join(" mit ") || "eigene Angaben"}`;
    const details = record(item) && record(other[index]) ? itemDetails(own, other[index], mediaNames) : [];
    return details.length > 0 ? `${name} (${details.join(", ")})` : name;
  }).join("; ") || "keine";
}

function itemDetails(item: Partial<TextImageItem>, other: Partial<TextImageItem>, mediaNames: ReadonlyMap<number, string>): string[] {
  const { media_id, font, size, color, background } = item;
  return [
    media_id && media_id !== other.media_id ? mediaNames.get(media_id) ?? `Bild Nr. ${String(media_id)}` : "",
    font !== other.font ? `Schrift ${String(font)}` : "",
    size !== other.size ? `Größe ${sizeLabels[size!] ?? String(size)}` : "",
    color !== other.color ? `Farbe ${String(color)}` : "",
    background !== other.background ? `Hintergrund ${background === null ? "durchsichtig" : String(background)}` : ""
  ].filter(Boolean);
}

const yesNo = (value: unknown): string => value ? "Ja" : "Nein";

/** Ein Feld eines Stands in Worten. Was sich nicht in Worte fassen lässt, bleibt „eigene Angaben“. */
export function fieldValue(field: string, state: ChangeState | null, refs: unknown, scenes?: SceneNames): string {
  if (!record(state)) return state === null ? "–" : "nicht lesbar";
  const value = field.startsWith("doc.") ? (record(state.doc) ? state.doc[field.slice(4)] : undefined) : state[field];
  if (field === "auto_hide_min") return typeof value === "number" ? counted(value, "Minute", "Minuten") : hideLimitText;
  // Missing in a state from before videos had their own volume.
  if (field === "volume") return value === 0 ? "stumm" : percent(typeof value === "number" ? Math.round(value * 100) : 100);
  // Steht nur im Stand, wenn der Alert dort nicht liegt.
  if (field === "in_main") return value === false ? notInMainText : "in der ersten Szene";
  if (field === "schedule") return record(value) ? scheduleText(value as unknown as TextImageSchedule) : "dauernd";
  if (value === null || value === undefined || value === "") return "keine Angabe";
  if (field === "min_persons") return counted(value, "Person", "Personen");
  if (field === "operators") return operatorLabels[value as keyof typeof operatorLabels] ?? String(value);
  if (field === "format") return formatLabels[value as keyof typeof formatLabels] ?? String(value);
  if (field === "rotate_s") return `alle ${String(value)} s`;
  if (field === "items" && Array.isArray(value)) return itemsText(value);
  if (field === "places" && Array.isArray(value)) return "doc" in state ? alertPlacesText(value, scenes, state.in_main !== false) : placesText(value, scenes);
  if (field === "overlay") return sceneName(value, scenes);
  if (field === "settings" && typeof value === "string") return "nicht lesbar";
  const { alerts, lists } = refNames(refs);
  if (field === "conditions" && record(value) && Array.isArray(value.all)) {
    try {
      return conditionsText({ ...state, conditions: value, is_fallback: false, is_legacy_fallback: false } as unknown as StoredRule, lists);
    } catch { return "eigene Angaben"; }
  }
  if ((field === "choices" || field === "always_actions") && Array.isArray(value)) {
    try {
      const rule = { choices: field === "choices" ? value : [], always_actions: field === "always_actions" ? value : [] };
      return value.length === 0 ? "nichts" : branches(rule as unknown as StoredRule, alerts).map(branchText).join(", ");
    } catch { return "eigene Angaben"; }
  }
  if (["enabled", "priority", "include_gifts", "is_fallback", "is_legacy_fallback", "suppress_anonymous_gifts", "tts_user_text"]
    .includes(field)) return yesNo(value);
  if (field.endsWith("duration_ms") && typeof value === "number") return `${(value / 1000).toLocaleString("de-DE")} s`;
  if (field === "kind") return mediaKindLabels[String(value)] ?? String(value);
  if (field === "bytes" && typeof value === "number") return mediaSize(value);
  if (field === "event_type") return eventLabels[String(value)] ?? String(value);
  if (field === "cooldown_s") return `${String(value)} s`;
  if (field === "members" && Array.isArray(value)) return memberNames(value) || "niemand";
  if (Array.isArray(value)) return value.every((item) => typeof item === "string") ? value.join(", ") || "keine" :
    `${String(value.length)} ${value.length === 1 ? "Eintrag" : "Einträge"}`;
  if (record(value)) {
    if (typeof value.w === "number" && typeof value.h === "number") return `${String(value.w)} × ${String(value.h)}`;
    if (typeof value.enabled === "boolean") return value.enabled ? "an" : "aus";
    return "eigene Angaben";
  }
  return typeof value === "boolean" ? yesNo(value) : String(value);
}

/** Mitglieder stehen als Zeilen aus Id, Login, Anzeigename und Zeit im Stand. */
export function memberNames(members: unknown[]): string {
  return members.map((row) => Array.isArray(row) ? String(row[2] || row[1]) : String(row)).join(", ");
}

export interface FieldRow { field: string; label: string; before: string; after: string }

/** Die Felder, die sich geändert haben, vorher und nachher. `mediaNames` nennt die Videos je Person und die Bilder. */
export function changedRows(element: ChangeDetailElement, mediaNames: ReadonlyMap<number, string> = new Map(),
  scenes?: SceneNames): FieldRow[] {
  const named = Array.isArray(element.summary.fields) ? element.summary.fields.map(String) :
    element.kind === "list_members" ? ["members"] : [];
  const before = flatState(element.kind, element.before), after = flatState(element.kind, element.after);
  const listed = element.kind === "widget" ? widgetRows(named, element.before, element.after) : named;
  const side = (field: string, state: ChangeState | null): string =>
    !element.available && state === null ? "nicht mehr vorhanden" : fieldValue(field, state, element.refs, scenes);
  const row = (field: string, label: string, old: string, now: string): FieldRow =>
    // Gleiche Worte für verschiedene Stände sagen nichts.
    ({ field, label, before: old, after: old === now ? `${now}, anderer Inhalt` : now });
  return listed.flatMap((field) => {
    // Die Adresse steht in keinem Stand; der Eintrag selbst nennt nur ihren Host.
    if (field === "address") {
      const host = (value: unknown) => typeof value === "string" ? value : "keine";
      return [row(field, fieldLabel(field), host(element.summary.address_host_before), host(element.summary.address_host))];
    }
    // Lassen sich die Einstellungen nicht vergleichen, zählt der Stand, wie er ist.
    const plain = () => field === "settings"
      ? row(field, fieldLabel(field), side(field, element.before), side(field, element.after))
      : row(field, fieldLabel(field), side(field, before), side(field, after));
    if (field === "items" && record(before) && record(after) && Array.isArray(before.items) && Array.isArray(after.items)) {
      return [row(field, fieldLabel(field), itemsText(before.items, after.items, mediaNames), itemsText(after.items, before.items, mediaNames))];
    }
    const table = field === "conditions" ? personalMediaChange(element.before, element.after, mediaNames) : null;
    if (!table) return [plain()];
    const people = row("conditions.personal_media", "Video je Person", table.before, table.after);
    return table.others ? [plain(), people] : [people];
  });
}

/** Statt `settings` jede geänderte Einstellung, sofern beide Stände lesbar sind. */
function widgetRows(named: string[], before: ChangeState | null, after: ChangeState | null): string[] {
  const old = record(before) ? before.settings : null, now = record(after) ? after.settings : null;
  let fields = named;
  if (named.includes("settings") && record(old) && record(now)) {
    const changed = [...new Set([...Object.keys(old), ...Object.keys(now)])]
      .filter((key) => key !== "v" && JSON.stringify(old[key]) !== JSON.stringify(now[key]));
    fields = [...named.filter((field) => field !== "settings"), ...changed];
  }
  // Was diese Fassung nicht kennt, steht am Ende.
  const rank = (field: string): number => {
    const at = widgetFields.indexOf(field);
    return at < 0 ? widgetFields.length : at;
  };
  return [...fields].sort((a, b) => rank(a) - rank(b));
}
