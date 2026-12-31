import { vi } from "vitest";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { parsePersistedEvent } from "../../src/events";
import type { EventType } from "../../src/shared/types";
import { alertInFirstScene } from "./first-scene";
import { addChannel, call, identity, IGNORE, newRule, play, save, sql, type Channel, type Json } from "./restore-fixtures";

// Gifted subs and the chat notices that tell who got them. The time is fixed, `later` moves it on.

export const GIFT = "channel.subscription.gift";
export const SUB = "alertwerk.sub";
export const NOTICE = "channel.chat.notification";
export const TEXT = "{name} verschenkt einen Sub an {recipient}";
export const HOLD_MS = 3_000;

export const TOM = { id: "31", login: "tom_tv", name: "Tom" };
export const KIM = { id: "32", login: "kim_tv", name: "Kim" };
const MARA = { id: "21", login: "mara_tv", name: "Mara" };

const docWith = (text: string): Json => {
  const doc = createStandardAlertDocument();
  const message = doc.layers.find((layer) => layer.id === "message");
  if (message?.type !== "text") throw new Error("message_layer_missing");
  message.text = text;
  return doc as unknown as Json;
};
export const alertWith = async (channel: Channel, name: string, text: string): Promise<Json> =>
  alertInFirstScene(channel.id, await call(channel, "POST", "/alerts", { name, doc: docWith(text), expected_revision: 0 }));
export const saveAlert = (channel: Channel, alert: Json, text: string): Promise<Json> =>
  call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: alert.name, doc: docWith(text), ...identity(alert) });

export const later = (ms: number): void => { vi.setSystemTime(Date.now() + ms); };

/** An active channel with the notices, and by default with a gift rule whose alert names the recipient. */
export async function giftChannel(text: string | null = TEXT, values: Json = {}): Promise<{ channel: Channel; alert: Json; rule: Json }> {
  const channel = await addChannel();
  const { rules } = await call(channel, "GET", `/rules?event_type=${SUB}`);
  await save(channel, (rules as Json[]).find((rule) => rule.is_fallback)!, [IGNORE], { name: "Sonst" });
  const alert = await alertWith(channel, "Geschenk", text ?? "{event}");
  const rule = text === null ? {} : await newRule(channel, [play(alert)], { event_type: GIFT, name: "Geschenk", ...values });
  await channel.rpc.setEventSubState!({ ids: ["notice-sub"] });
  await channel.rpc.drainBackgroundWorkForTest!();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now());
  return { channel, alert, rule };
}

const giver = (who: typeof MARA | null): Json => who
  ? { is_anonymous: false, user_id: who.id, user_login: who.login, user_name: who.name }
  : { is_anonymous: true, user_id: null, user_login: null, user_name: null };

export interface Sent { at?: number; from?: typeof MARA | null; tier?: string; total?: number | null }

/** One gifted sub by Mara, unless told otherwise. `total` is the number of all their gifts. */
export const sendGift = (channel: Channel, id: string, { at = Date.now(), from = MARA, tier = "1000", total = null }: Sent = {},
  values: Json = {}, options?: Json): Promise<unknown> => channel.rpc.ingest!(GIFT, "1", id, at, { broadcaster_user_id: channel.id,
  broadcaster_user_login: channel.login, broadcaster_user_name: channel.login, ...giver(from), tier, total: 1,
  cumulative_total: total, ...values }, options);

const sendNotice = (channel: Channel, id: string, at: number, from: typeof MARA | null, details: Json): Promise<unknown> =>
  channel.rpc.ingest!(NOTICE, "1", id, at, { broadcaster_user_id: channel.id, chatter_is_anonymous: from === null,
    chatter_user_id: from?.id ?? "99", chatter_user_login: from?.login ?? "ananonymousgifter",
    chatter_user_name: from?.name ?? "AnAnonymousGifter", ...details }, { eventSub: { subscriptionId: "notice-sub",
    condition: { broadcaster_user_id: channel.id, user_id: channel.id } } });

export const tell = (channel: Channel, id: string, to: typeof TOM,
  { at = Date.now(), from = MARA, tier = "1000", total = null }: Sent = {}, community: string | null = null): Promise<unknown> =>
  sendNotice(channel, id, at, from, { notice_type: "sub_gift", sub_gift: { duration_months: 1, cumulative_total: total,
    recipient_user_id: to.id, recipient_user_login: to.login, recipient_user_name: to.name, sub_tier: tier,
    community_gift_id: community } });
export const announce = (channel: Channel, id: string, community: string, count: number,
  { at = Date.now(), from = MARA, tier = "1000", total = null }: Sent = {}): Promise<unknown> =>
  sendNotice(channel, id, at, from, { notice_type: "community_sub_gift",
    community_sub_gift: { id: community, total: count, sub_tier: tier, cumulative_total: total } });
export const otherNotice = (channel: Channel, id: string, details: Json): Promise<unknown> =>
  sendNotice(channel, id, Date.now(), MARA, details);

export const eventOf = async (channel: Channel, id: string): Promise<Json> => {
  const row = await channel.rpc.eventByMessageIdForTest!(id) as Json;
  return { ...row, payload: JSON.parse(row.payload as string) as Json, plan: JSON.parse((row.plan ?? "null") as string) as Json };
};
export const stampOf = async (channel: Channel, id: string): Promise<Json | undefined> => (await eventOf(channel, id)).payload.alertwerk_gift;
/** The status and what `{recipient}` shows. */
export async function shown(channel: Channel, id: string): Promise<string> {
  const row = await eventOf(channel, id);
  const parsed = parsePersistedEvent(row.event_type as EventType, "1", row.payload);
  return `${String(row.status)}:${parsed.ok ? String(parsed.event.placeholders.recipient) : "invalid"}`;
}
export const settle = (channel: Channel): Promise<unknown> => channel.rpc.processPendingEvaluationsForTest!(Date.now());
export const hints = async (channel: Channel): Promise<Json | null> => {
  const [row] = await sql(channel, "SELECT value FROM kv WHERE key = 'gift_recipient_hints'");
  return row ? JSON.parse(row.value as string) as Json : null;
};
export const written = (channel: Channel): Promise<number> => channel.rpc.totalSqlRowsWrittenForTest!() as Promise<number>;
