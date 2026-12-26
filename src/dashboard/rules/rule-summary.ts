import type { RuleAction, RuleCondition } from "../../shared/types";
import type { FieldDescriptor } from "../../shared/catalog";
import { enumValueLabels, operatorLabels } from "../labels";
import { conditionObject, conditionUnit, displayConditionValue, isRecordValue } from "./rule-conditions";
import type { RuleListItem } from "./rule-types";

export function conditionSummary(condition: RuleCondition, fields: FieldDescriptor[], lists: RuleListItem[]): string {
  const descriptor = fields.find((field) => field.field === condition.field);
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

// Acht Farben im Kreis, Nachbarn bleiben bei zehn Ausgängen verschieden. Kein Gelb: Das heißt „wichtig“.
const shareColors = ["var(--color-ev-raid)", "var(--color-share-2)", "var(--color-share-3)", "var(--color-share-4)",
  "var(--color-ink)", "var(--color-ev-follow)", "var(--color-ev-points)", "var(--color-ev-bits)"];

export function playbackColor(action: RuleAction, index: number): string {
  if (action.type === "topfi") return "var(--color-ev-points)";
  if (action.type === "ignore") return "var(--color-line)";
  return shareColors[index % shareColors.length]!;
}
