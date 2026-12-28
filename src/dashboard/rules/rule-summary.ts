import type { RuleAction, RuleCondition, RuleEventType } from "../../shared/types";
import { fieldForCondition, type FieldDescriptor } from "../../shared/catalog";
import { isPersonalMediaCondition } from "../../shared/personal-media";
import { catalog, enumValueLabels, operatorLabels } from "../labels";
import { conditionObject, conditionUnit, displayConditionValue, isRecordValue, personalMediaText } from "./rule-conditions";
import type { RuleListItem } from "./rule-types";

export function conditionSummary(condition: RuleCondition, fields: FieldDescriptor[], lists: RuleListItem[]): string {
  const descriptor = fields.find((field) => field.field === condition.field);
  if (isPersonalMediaCondition(condition)) return personalMediaText(condition);
  const op = operatorLabels[condition.op] ?? "ist";
  if (condition.field === "ctx.local_time") {
    const value = conditionObject(condition.value);
    return "Uhrzeit " + String(value.from ?? "20:00") + " bis " + String(value.to ?? "23:00");
  }
  if (condition.field === "ctx.combo") {
    const value = conditionObject(condition.value);
    return "Ereigniskombination " + String(value.n ?? 2) + "× in " + String(value.minutes ?? 5) + " Min";
  }
  if (condition.op === "in_list" || condition.op === "not_in_list") {
    const listId = isRecordValue(condition.value) ? condition.value.list_id : null;
    return (descriptor?.label ?? "Nutzer") + " " + op + " „" + (lists.find((list) => list.id === listId)?.name ?? "Liste") + "“";
  }
  const label = descriptor?.label ?? "Bedingung";
  // „Nachricht enthält“ bringt das Verb schon mit.
  const head = label.endsWith(` ${op}`) ? label : `${label} ${op}`;
  if (condition.op === "between" && Array.isArray(condition.value)) {
    return `${head} ${condition.value.map((item) => conditionValueText(item, descriptor)).join(" bis ")}`;
  }
  return `${head} ${conditionValueText(condition.value, descriptor)}`;
}

/** Ein Soll oder Ist in Worten: Auswahlwerte beschriftet, Zahlen mit Einheit, Ja und Nein, Zeiten lesbar. */
export function conditionValueText(value: unknown, descriptor: FieldDescriptor | undefined): string {
  if (value === undefined || value === null || value === "") return "–";
  if (Array.isArray(value)) {
    if (value.length === 0) return "keine";
    // Die Einheit steht einmal hinter der Liste; „…“ ist die Marke für Gekürztes.
    const items = value.map((item) => item === "…" ? item : conditionValueText(item,
      descriptor?.type === "int" ? undefined : descriptor)).join(", ");
    return descriptor?.type === "int" ? withUnit(items, descriptor) : items;
  }
  if (descriptor?.type === "bool" || typeof value === "boolean") return value === true || value === "true" ? "Ja" : "Nein";
  if (isRecordValue(value)) {
    // Ist-Wert der Uhrzeitbedingung.
    if (typeof value.time === "string") return `${value.time}, ${weekdays[Number(value.day) - 1] ?? ""}`.replace(/, $/u, "");
    return displayConditionValue(value);
  }
  if (descriptor?.type === "enum") return enumValueLabels[String(value)] ?? String(value);
  if (descriptor?.type === "int") return withUnit(String(value), descriptor);
  if (descriptor?.type === "time") {
    const date = new Date(typeof value === "number" ? value : String(value));
    return Number.isFinite(date.getTime())
      ? new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "short" }).format(date) : String(value);
  }
  return String(value);
}

function withUnit(text: string, descriptor: FieldDescriptor): string {
  const unit = conditionUnit(descriptor);
  return unit ? `${text} ${unit}` : text;
}

const weekdays = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];

// Einheit in Einzahl, nach „ab“ und sonst in der Mehrzahl.
const viewers = ["Zuschauer", "Zuschauern", "Zuschauer"] as const;
const bits = ["Bit", "Bits", "Bits"] as const;
const together = ["Monat am Stück", "Monaten am Stück", "Monate am Stück"] as const;
const shortUnits: Record<string, readonly [string, string, string]> = {
  "twitch.viewers": viewers, "twitch.viewer_count": viewers, "twitch.bits": bits, "twitch.cheer.bits": bits,
  "twitch.reward.cost": ["Kanalpunkt", "Kanalpunkten", "Kanalpunkte"],
  "twitch.cumulative_months": ["Monat dabei", "Monaten dabei", "Monate dabei"],
  "ctx.sub_months": ["Monat dabei", "Monaten dabei", "Monate dabei"],
  "twitch.streak_months": together, "ctx.sub_streak_months": together,
  "ctx.raid_count": ["früheren Raid", "früheren Raids", "frühere Raids"]
};

/** Die Bedingung so, wie man sie sagt; null, wo nur der ausführliche Text eindeutig ist. */
export function shortCondition(eventType: RuleEventType, { field, op, value }: RuleCondition): string | null {
  if (field === "ctx.local_time" && isRecordValue(value)) {
    return typeof value.from === "string" && typeof value.to === "string" ? `von ${value.from} bis ${value.to}` : null;
  }
  if (field === "ctx.is_live" && typeof value === "boolean" && (op === "eq" || op === "neq")) {
    return value === (op === "eq") ? "nur wenn live" : "nur wenn nicht live";
  }
  if (op === "contains" && typeof value === "string") {
    if (/^twitch\.(from_broadcaster_|chatter_)?user_(name|login)$/.test(field)) return `mit ‚${value}‘ im Namen`;
    return field === "ctx.message" || field === "twitch.message.text" || field === "twitch.message"
      ? `mit ‚${value}‘ in der Nachricht` : null;
  }
  const units = field === "twitch.total" && eventType === "channel.subscription.gift"
    ? ["verschenkten Sub", "verschenkten Subs", "verschenkte Subs"] as const : shortUnits[field];
  if (!units) return null;
  const amount = (count: number, form: 1 | 2) => `${count} ${units[count === 1 ? 0 : form]}`;
  if (op === "between" && Array.isArray(value) && value.length === 2) {
    const [from, to] = value;
    return typeof from === "number" && typeof to === "number" ? `${from} bis ${amount(to, 2)}` : null;
  }
  if (typeof value !== "number") return null;
  if (op === "gte") return "ab " + amount(value, 1);
  if (op === "lte") return "bis " + amount(value, 2);
  return op === "eq" ? "genau " + amount(value, 2) : null;
}

/** Der eine Bedingungssatz für Editor, Liste, Linienplan, Prüfergebnis und Ereignisdetails. */
export function conditionText(eventType: RuleEventType, condition: RuleCondition, lists: RuleListItem[]): string {
  if (isPersonalMediaCondition(condition)) return personalMediaText(condition);
  const fields = catalog[eventType];
  const descriptor = fields.find((field) => field.field === condition.field);
  // Felder, die nur der Server einstellt, tragen trotzdem ihren Namen aus dem Katalog.
  if (!descriptor) {
    const short = shortCondition(eventType, condition);
    if (short !== null) return short;
    const known = fieldForCondition(eventType, condition.field);
    return known ? conditionSummary(condition, [known], lists) : "Bedingung aus der Servereinrichtung";
  }
  // „ab 20“ zählt nur die weiteren Follows der Welle.
  if (eventType === "alertwerk.follow_wave" && condition.field === "twitch.count" && condition.op === "gte") {
    return "ab " + String(condition.value) + " weiteren Follows in der Welle";
  }
  const short = shortCondition(eventType, condition);
  if (short !== null) return short;
  if (condition.op === "in_list" || condition.op === "not_in_list") {
    const listId = isRecordValue(condition.value) ? condition.value.list_id : null;
    return descriptor.label.replace(/ \(.*\)$/u, "") + (condition.op === "in_list" ? " in " : " nicht in ") +
      (lists.find((list) => list.id === listId)?.name ?? "Liste");
  }
  return descriptor.type === "id" ? descriptor.label + " ausgewählt" : conditionSummary(condition, fields, lists);
}

// Acht Farben im Kreis, Nachbarn bleiben bei zehn Ausgängen verschieden. Kein Gelb: Das heißt „wichtig“.
const shareColors = ["var(--color-ev-raid)", "var(--color-share-2)", "var(--color-share-3)", "var(--color-share-4)",
  "var(--color-ink)", "var(--color-ev-follow)", "var(--color-ev-points)", "var(--color-ev-bits)"];

export function playbackColor(action: RuleAction, index: number): string {
  if (action.type === "topfi") return "var(--color-ev-points)";
  if (action.type === "ignore") return "var(--color-line)";
  return shareColors[index % shareColors.length]!;
}
