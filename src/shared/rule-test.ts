import type { Rule, RuleAction } from "./types";

type TestedRule = Pick<Rule, "always_actions" | "choices">;

/**
 * Whether a test of this rule plays a Topfi variant: `certain` without any draw, `maybe` if only chance decides.
 * `certain` goes to Topfi even without `run_fx`; for `maybe` the local fallback plays.
 * `forcedChoice` is the variant chosen for the test, `null` leaves it to chance.
 */
export function topfiInRuleTest(rule: TestedRule, forcedChoice: number | null): "never" | "maybe" | "certain" {
  const hasTopfi = (actions: readonly RuleAction[]) => actions.some((action) => action.type === "topfi");
  if (hasTopfi(rule.always_actions)) return "certain";
  const playable = forcedChoice === null ? rule.choices.filter((choice) => choice.weight_pct > 0)
    : rule.choices.slice(forcedChoice, forcedChoice + 1);
  const withTopfi = playable.filter((choice) => hasTopfi(choice.actions)).length;
  return withTopfi === 0 ? "never" : withTopfi === playable.length ? "certain" : "maybe";
}
