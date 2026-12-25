import type { Rule, RuleAction, RuleCondition } from "../../shared/types";
import type { FieldDescriptor } from "../../shared/catalog";
import { actionLabels, catalog, enumValueLabels, operatorLabels } from "../labels";
import { conditionObject, conditionUnit, displayConditionValue, isRecordValue } from "./rule-conditions";
import type { AlertChoice, RuleListItem } from "./rule-types";

/** The one-line description of a rule in the list. */
export function ruleSentence(rule: Rule, alerts: AlertChoice[]): string {
  const actions = [
    ...(rule.always_actions ?? []).map((action) => actionSummary(action, alerts)),
    ...(rule.choices ?? []).map((choice) => String(choice.weight_pct) + " % " +
      (choice.actions ?? []).map((action) => actionSummary(action, alerts)).join(" + "))
  ];
  const conditions = (rule.conditions?.all ?? []).map((condition) => {
    const descriptor = catalog[rule.event_type].find((field) => field.field === condition.field);
    const value = descriptor?.type === "id" ? "Nutzer ausgewählt" : Array.isArray(condition.value)
      ? String(condition.value.length) + " Werte"
      : condition.value !== null && typeof condition.value === "object" ? "Auswahl" : String(condition.value);
    return (descriptor?.label ?? "Bedingung") + " " + (operatorLabels[condition.op] ?? "ist") + " " + value;
  });
  if (rule.is_fallback) return "In allen anderen Fällen: " + (actions.join(" · ") || "Keine Aktionen") + ".";
  if (rule.is_legacy_fallback === true) return "Aus der Umstellung: alle Verlängerungen. " + (actions.join(" · ") || "Keine Aktionen") + ".";
  return "Wenn " + (conditions.length ? conditions.join(" und ") : "ohne zusätzliche Bedingungen") + ": " +
    (actions.join(" · ") || "Keine Aktionen") + ".";
}

export function actionSummary(action: RuleAction, alerts: AlertChoice[]): string {
  if (action.type === "alert") {
    return "Alert „" + (alerts.find((item) => item.id === action.alert_id)?.name ?? "Alert") + "“";
  }
  return actionLabels[action.type] ?? "Aktion";
}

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
  const current = Array.isArray(condition.value) ? condition.value.join(" bis ") : displayConditionValue(condition.value);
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

export function playbackColor(action: RuleAction, index: number): string {
  if (action.type === "topfi") return "var(--color-ev-points)";
  if (action.type === "ignore") return "var(--color-line)";
  return ["var(--color-signal)", "var(--color-share-2)", "var(--color-share-3)", "var(--color-share-4)"][index % 4]!;
}
