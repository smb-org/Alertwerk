import { fieldForCondition } from "../shared/catalog";
import { fixtureFor } from "../fixtures";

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

const GIFT_PAYLOAD_KEYS = new Set(Object.keys(fixtureFor(GIFT_EVENT)));

/**
 * Brings the finished payload of a gift preview into the shape of a real gift: only keys a gift has
 * (a sub's months do not fill {months}), and no person when the gift is anonymous.
 */
export function normalizeGiftPayload(raw: Record<string, unknown>): Record<string, unknown> {
  const kept = Object.fromEntries(Object.entries(raw).filter(([key]) => GIFT_PAYLOAD_KEYS.has(key)));
  return kept.is_anonymous === true ? { ...kept, user_id: null, user_login: null, user_name: null } : kept;
}
