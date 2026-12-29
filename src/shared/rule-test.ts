import type { Rule, RuleAction, RuleChoice } from "./types";

type TestedRule = Pick<Rule, "always_actions" | "choices">;

/** The variants a test of this rule can play: the chosen one, by chance every one with a share. `null` leaves it to chance. */
export function testedChoices(rule: TestedRule, forcedChoice: number | null): RuleChoice[] {
  return forcedChoice === null ? rule.choices.filter((choice) => choice.weight_pct > 0)
    : rule.choices.slice(forcedChoice, forcedChoice + 1);
}

/**
 * Whether a test of this rule plays a Topfi variant: `certain` without any draw, `maybe` if only chance decides.
 * `certain` goes to Topfi even without `run_fx`, if the test names the state of the rule; for `maybe` the local fallback plays.
 */
export function topfiInRuleTest(rule: TestedRule, forcedChoice: number | null): "never" | "maybe" | "certain" {
  const hasTopfi = (actions: readonly RuleAction[]) => actions.some((action) => action.type === "topfi");
  if (hasTopfi(rule.always_actions)) return "certain";
  const playable = testedChoices(rule, forcedChoice);
  const withTopfi = playable.filter((choice) => hasTopfi(choice.actions)).length;
  return withTopfi === 0 ? "never" : withTopfi === playable.length ? "certain" : "maybe";
}
