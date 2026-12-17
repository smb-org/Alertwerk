import { fieldForCondition } from "../shared/catalog";

export type PreviewAs = "sub" | "gift";

const GIFT_EVENT = "channel.subscription.gift";

/**
 * Reads the `as` key of a rule preview. A gift preview needs a sub rule with the saved gift flag.
 * Returns the field error otherwise.
 */
export function resolvePreviewAs(
  value: unknown, row: { event_type: string; include_gifts: number }
): PreviewAs | { field: string; code: string } {
  if (value === undefined || value === "sub") return "sub";
  if (value !== "gift") return { field: "as", code: "enum" };
  return row.event_type === "alertwerk.sub" && row.include_gifts === 1 ? "gift" : { field: "as", code: "include_gifts" };
}

/** Keeps only the fields a gift event has; fields of subs (months, streak, message) are left out, not rejected. */
export function giftPreviewFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(fields).filter(([key]) =>
    fieldForCondition(GIFT_EVENT, key.startsWith("ctx.") || key.startsWith("twitch.") ? key : `twitch.${key}`) !== undefined));
}
