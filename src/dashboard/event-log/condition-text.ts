import { fieldForCondition, isPersonalField, type FieldDescriptor } from "../../shared/catalog";
import { ruleEventTypeFor, type EventType, type RuleCondition } from "../../shared/types";
import { operatorLabels } from "../labels";
import { conditionSummary } from "../rules/rule-summary";

/** Das Feld, wie es die Regel kannte, auch die nur vom Server einstellbaren. */
export function conditionField(eventType: EventType | undefined, field: string): FieldDescriptor | undefined {
  const line = eventType ? ruleEventTypeFor(eventType) : null;
  // Verschenkte Subs laufen mit dem Haken „Geschenke“ auch durch Sub-Regeln.
  return (line ? fieldForCondition(line, field) : undefined) ??
    (eventType === "channel.subscription.gift" ? fieldForCondition("alertwerk.sub", field) : undefined);
}

/**
 * Das Soll einer gespeicherten Bedingung in Worten. Fehlt es oder ist es gekürzt, steht der Grund dabei.
 * `known`: Die Spur kennt die Regel, stammt also nicht aus der Zeit vor dem Soll.
 * `lists`: heutige Namen, `undefined` solange sie laden.
 */
export function expectedText(condition: Record<string, unknown>, descriptor: FieldDescriptor | undefined,
  { known, truncated, lists }: { known: boolean; truncated: boolean; lists?: Array<{ id: number; name: string }> }): string {
  const field = String(condition.field);
  const op = String(condition.op);
  const label = descriptor?.label ?? "Bedingung";
  const verb = operatorLabels[op] ?? "ist";
  const head = label.endsWith(` ${verb}`) ? label : `${label} ${verb}`;
  const value = condition.value;
  if (value === undefined) {
    if (known && isPersonalField(field)) return `${head} (${field.endsWith("_id") ? "ID" : "Name"} steht in der Regel)`;
    return `${head} (${known && truncated ? "Vergleichswert gekürzt" : "Vergleichswert nicht gespeichert"})`;
  }
  if (op === "in_list" || op === "not_in_list") {
    const listId = (value as { list_id?: unknown } | null)?.list_id;
    const name = lists?.find((list) => list.id === listId)?.name;
    return name === undefined ? `${head} (${lists ? "Liste gelöscht" : "Liste wird geladen"})` : `${head} „${name}“`;
  }
  const text = conditionSummary(condition as unknown as RuleCondition, descriptor ? [descriptor] : [], []);
  return isCut(value) ? `${text} (gekürzt)` : text;
}

/** Marken von `boundDecisionTrace`: „…“ am Ende einer langen Liste oder eines langen Textes. */
function isCut(value: unknown): boolean {
  return Array.isArray(value) ? value.length > 8 && value.at(-1) === "…"
    : typeof value === "string" && value.length === 158 && value.endsWith("…");
}
