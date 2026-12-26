import { ruleEventTypeFor, type EventType, type Rule, type RuleEventType } from "../../shared/types";

/** Die Linie eines Ereignisses, falls diese Rolle dort Regeln sieht. */
export function ruleLineOf(type: unknown, admin: boolean): RuleEventType | null {
  const line = typeof type === "string" ? ruleEventTypeFor(type as EventType) : null;
  return admin || line !== "alertwerk.test" ? line : null;
}

/** Nummern gelöschter Regeln vergibt der Server neu, deshalb muss auch die Linie passen. */
export function ruleOfEvent(rules: readonly Rule[] | undefined, line: RuleEventType | null, ruleId: unknown): Rule | undefined {
  return line === null ? undefined : rules?.find((item) => item.id === ruleId &&
    (item.event_type === line || (line === "channel.subscription.gift" && item.event_type === "alertwerk.sub")));
}
