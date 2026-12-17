import { fieldForCondition, fieldsForRuleEvent } from "../../shared/catalog";
import { mergeGiftRules } from "../../shared/gift-rules";
import type { Rule } from "../../shared/types";

const GIFT_EVENT = "channel.subscription.gift";
const PERSONAL_FIELDS = ["twitch.user_id", "twitch.user_login", "twitch.user_name"];
const PERSONAL_OPERATORS = ["eq", "in", "in_list"];

/** Labels of the conditions a gift can never meet, because the field exists only for subs. Each label once, in rule order. */
export function subOnlyConditionLabels(rule: Rule): string[] {
  const labels = new Map<string, string>();
  for (const condition of rule.conditions.all) {
    if (fieldForCondition(GIFT_EVENT, condition.field) !== undefined) continue;
    const label = fieldsForRuleEvent("alertwerk.sub").find((field) => field.field === condition.field)?.label;
    if (label) labels.set(condition.field, label);
  }
  return [...labels.values()];
}

/** A personal rule applies to named people only: ID, login or name with "is", "is one of" or "is in list". */
export function isPersonalRule(rule: Rule): boolean {
  return rule.conditions.all.some((condition) =>
    PERSONAL_FIELDS.includes(condition.field) && PERSONAL_OPERATORS.includes(condition.op));
}

/** The first active rule above without conditions (not Sonst), which takes everything before this rule is checked. */
export function unreachableBecause(rule: Rule, orderedRules: readonly Rule[]): Rule | null {
  const index = orderedRules.findIndex((item) => item.id === rule.id);
  for (let position = 0; position < index; position += 1) {
    const above = orderedRules[position]!;
    if (above.enabled && !above.is_fallback && above.conditions.all.length === 0) return above;
  }
  return null;
}

/** Keeps the fixture fields a gift event has. Sub-only fields (months, streak, message) are left out. */
export function giftTestFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([key]) =>
    fieldForCondition(GIFT_EVENT, key.startsWith("ctx.") || key.startsWith("twitch.") ? key : "twitch." + key) !== undefined));
}

/** The warning text for a flagged rule with sub-only conditions, or null. */
export function subOnlyWarning(labels: readonly string[]): string | null {
  if (labels.length === 0) return null;
  const names = labels.map((label) => "„" + label + "“");
  const joined = names.length === 1 ? names[0]! : names.slice(0, -1).join(", ") + " und " + names[names.length - 1]!;
  return "Diese Regel trifft bei verschenkten Subs nie zu, weil " + joined +
    (names.length === 1 ? " nur bei Subs vorkommt." : " nur bei Subs vorkommen.");
}

/** Appended when the hidden rule has no conditions either: the user probably wants both to run in turns. */
export const SHARED_RULE_HINT = "Soll mal das eine, mal das andere laufen, nimm beide in eine gemeinsame Regel.";

/**
 * The hint for an active own rule that a rule above takes everything from, or null.
 * `giftRules` is given on the sub tab only: a sub rule with the gift flag can still be reached by gifts there.
 */
export function hiddenRuleWarning(rule: Rule, ordered: readonly Rule[], giftRules: readonly Rule[] | null): string | null {
  const hiding = unreachableBecause(rule, ordered);
  if (!hiding) return null;
  if (giftRules !== null && rule.include_gifts === true && subOnlyConditionLabels(rule).length === 0 &&
    unreachableBecause(rule, mergeGiftRules(giftRules, ordered)) === null) {
    return "Greift nur noch bei verschenkten Subs, weil „" + hiding.name + "“ darüber für alle Subs gilt.";
  }
  const sameScope = giftRules === null || (rule.include_gifts === true) === (hiding.include_gifts === true);
  return "Wird nie erreicht, weil „" + hiding.name + "“ darüber für alle gilt." +
    (rule.conditions.all.length === 0 && sameScope ? " " + SHARED_RULE_HINT : "");
}
