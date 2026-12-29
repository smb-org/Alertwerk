import { fieldForCondition, fieldsForRuleEvent } from "../../shared/catalog";
import { mergeGiftRules } from "../../shared/gift-rules";
import { isPersonalMediaCondition } from "../../shared/personal-media";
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

/** A personal rule applies to named people only: ID, login or name with "is", "is one of" or "is in list", or a table of people. */
export function isPersonalRule(rule: Rule): boolean {
  return rule.conditions.all.some((condition) => isPersonalMediaCondition(condition) ||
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

/**
 * The active rules above an active rule with a table of people that win when they match, by origin: own gift rules and
 * sub rules. Personal rules do not count. Both are empty when a rule without conditions is above, because then
 * `unreachableBecause` says more. `orderedRules` is the checking order, on the gift tab the merged list.
 */
export function rulesBeforePersonal(rule: Rule, orderedRules: readonly Rule[]): { gift: Rule[]; sub: Rule[] } {
  if (!rule.enabled || !rule.conditions.all.some(isPersonalMediaCondition) || unreachableBecause(rule, orderedRules)) {
    return { gift: [], sub: [] };
  }
  const above = orderedRules.slice(0, Math.max(0, orderedRules.findIndex((item) => item.id === rule.id)))
    .filter((item) => item.enabled && !item.is_fallback && item.conditions.all.length > 0 && !isPersonalRule(item));
  return {
    gift: above.filter((item) => item.event_type === GIFT_EVENT),
    sub: above.filter((item) => item.event_type !== GIFT_EVENT)
  };
}

/**
 * One hint per origin of the rules above, gift rules first. Only sub rules can be passed by dragging, on the sub tab.
 * On the gift tab, sub rules with sub-only conditions never match: they are no rules above, and such a rule gets no hint.
 */
export function personalRuleHints(rule: Rule, orderedRules: readonly Rule[], onGiftTab: boolean): string[] {
  const meetsGifts = (item: Rule) => subOnlyConditionLabels(item).length === 0;
  if (onGiftTab && !meetsGifts(rule)) return [];
  const { gift, sub } = rulesBeforePersonal(rule, onGiftTab ? orderedRules.filter(meetsGifts) : orderedRules);
  const hints: string[] = [];
  if (gift.length > 0) {
    hints.push(firstAndMore(gift) + (gift.length === 1
      ? " ist eine Geschenk-Regel und geht bei verschenkten Subs vor, wenn sie passt."
      : " sind Geschenk-Regeln und gehen bei verschenkten Subs vor, wenn sie passen.") +
      " Übernommene Sub-Regeln stehen immer dahinter.");
  }
  if (sub.length > 0) {
    hints.push(firstAndMore(sub) + (sub.length === 1
      ? " steht darüber und geht vor, wenn sie passt." : " stehen darüber und gehen vor, wenn sie passen.") +
      " Zieh diese Regel " + (onGiftTab ? "im Reiter „Subs“ " : "") + "nach oben, wenn das Video der Person immer laufen soll.");
  }
  return hints;
}

function firstAndMore(rules: readonly Rule[]): string {
  const more = rules.length - 1;
  return "„" + rules[0]!.name + "“" + (more === 0 ? "" : " und " + (more === 1 ? "eine" : String(more)) + " weitere");
}
