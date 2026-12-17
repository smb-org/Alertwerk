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
