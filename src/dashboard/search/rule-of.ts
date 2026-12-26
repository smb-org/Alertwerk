import { ruleEventTypeFor, type EventType, type Rule, type RuleEventType } from "../../shared/types";

/** Die Linie eines Ereignisses, falls diese Rolle dort Regeln sieht. */
export function ruleLineOf(type: unknown, admin: boolean): RuleEventType | null {
  const line = typeof type === "string" ? ruleEventTypeFor(type as EventType) : null;
  return admin || line !== "alertwerk.test" ? line : null;
}

/** `unclear`: Das Ereignis kennt nur die Nummer, und die kann nach dem Löschen neu vergeben sein. */
export type RuleOfEvent = { state: "same" | "changed"; rule: Rule } | { state: "gone" | "unclear"; rule?: undefined };

/** `event`: `rule_id`, `rule_record_id` und `rule_revision`, wie sie Liste und Einzelheiten liefern. */
export function ruleOfEvent(rules: readonly Rule[], line: RuleEventType, event: Record<string, unknown>): RuleOfEvent {
  if (typeof event.rule_record_id === "string") {
    const rule = rules.find((item) => item.record_id === event.rule_record_id);
    return rule ? { state: rule.revision === event.rule_revision ? "same" : "changed", rule } : { state: "gone" };
  }
  const reused = rules.some((item) => item.id === event.rule_id &&
    (item.event_type === line || (line === "channel.subscription.gift" && item.event_type === "alertwerk.sub")));
  return { state: reused ? "unclear" : "gone" };
}
