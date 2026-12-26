import { useQuery } from "@tanstack/react-query";
import type { Rule, RuleAction } from "../../shared/types";
import { request } from "../data/api";
import { keys } from "../data/keys";

/* Welche Regeln eine Liste abfragen oder einen Zähler ändern. Nur Lesen, aus derselben Regelliste wie die Regelseite. */

export function useRules(channelId: string, enabled: boolean): Rule[] | undefined {
  return useQuery({
    queryKey: keys.rules(channelId),
    queryFn: ({ signal }) => request<{ rules: Rule[] }>(`/api/c/${encodeURIComponent(channelId)}/rules`, { signal }),
    enabled
  }).data?.rules;
}

export function rulesUsingList(rules: Rule[], listId: number): Rule[] {
  return rules.filter((rule) => rule.conditions?.all?.some((condition) =>
    (condition.op === "in_list" || condition.op === "not_in_list") &&
    (condition.value as { list_id?: number } | null)?.list_id === listId));
}

/** Wie `counterRules` im Server: Aktion „Zähler“ oder „ignorieren, aber mitzählen“. */
export function rulesCounting(rules: Rule[], name: string): Array<{ rule: Rule; step: string }> {
  return rules.flatMap((rule) => {
    const actions: RuleAction[] = [...rule.always_actions ?? [], ...(rule.choices ?? []).flatMap((choice) => choice.actions)];
    const steps = actions.flatMap((action) => action.type === "counter" && action.counter === name ? [stepText(action.delta)]
      : action.type === "ignore" && action.count_as === name ? ["zählt mit"] : []);
    return steps.length ? [{ rule, step: [...new Set(steps)].join(", ") }] : [];
  });
}

function stepText(delta: number | "{amount}"): string {
  if (delta === "{amount}") return "zählt die Menge dazu";
  return delta < 0 ? `zieht ${String(-delta)} ab` : `zählt ${String(delta)} dazu`;
}
