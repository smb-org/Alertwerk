export interface GiftMergeRule {
  position: number;
  is_fallback: boolean;
  include_gifts: boolean;
}

/**
 * Checking order for a gifted sub: gift rules without the fallback, then sub rules
 * with the gift flag (including a flagged sub fallback, which therefore hides the gift
 * fallback), then the gift fallback. Returns copies with consecutive positions; the
 * inputs are each sorted by their own type and stay untouched. Disabled rules stay in.
 */
export function mergeGiftRules<T extends GiftMergeRule>(giftRules: readonly T[], subRules: readonly T[]): T[] {
  return [
    ...giftRules.filter((rule) => !rule.is_fallback),
    ...subRules.filter((rule) => rule.include_gifts),
    ...giftRules.filter((rule) => rule.is_fallback)
  ].map((rule, position) => ({ ...rule, position }));
}

/**
 * The rule list an event of this type is checked against. Gifts take the merged list, every other
 * type its own. `read` returns the rules of one rule type in their own order; it decides where they come from.
 */
export function rulesForEvaluation<T extends GiftMergeRule>(
  type: string | null, read: (ruleType: string | null) => readonly T[]
): T[] {
  return type === "channel.subscription.gift" ? mergeGiftRules(read(type), read("alertwerk.sub")) : [...read(type)];
}
