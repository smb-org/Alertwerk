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
  const current = Array.isArray(condition.value) ? condition.value.join(condition.op === "between" ? " bis " : ", ")
    : typeof condition.value === "boolean" ? condition.value ? "Ja" : "Nein" : displayConditionValue(condition.value);
  const label = descriptor?.type === "enum" ? enumValueLabels[current] ?? current
    : descriptor?.type === "int" ? current + " " + conditionUnit(descriptor) : current;
  return (descriptor?.label ?? "Bedingung") + " " + op + " " + label;
}

export function formatCooldown(seconds: number): string {
  if (seconds === 0) return "ohne Pause";
  if (seconds === 86_400) return "höchstens 1× pro Tag";
  if (seconds % 86_400 === 0) return String(seconds / 86_400) + " Tage Pause";
  if (seconds % 3_600 === 0) return String(seconds / 3_600) + " Std Pause";
  if (seconds % 60 === 0) return String(seconds / 60) + " Min Pause";
  return String(seconds) + " Sek Pause";
}

// Acht Farben im Kreis, Nachbarn bleiben bei zehn Ausgängen verschieden. Kein Gelb: Das heißt „wichtig“.
const shareColors = ["var(--color-ev-raid)", "var(--color-share-2)", "var(--color-share-3)", "var(--color-share-4)",
  "var(--color-ink)", "var(--color-ev-follow)", "var(--color-ev-points)", "var(--color-ev-bits)"];

export function playbackColor(action: RuleAction, index: number): string {
  if (action.type === "topfi") return "var(--color-ev-points)";
  if (action.type === "ignore") return "var(--color-line)";
  return shareColors[index % shareColors.length]!;
}
