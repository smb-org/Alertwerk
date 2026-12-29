import { describe, expect, it } from "vitest";
import { announce, eventOf, giftChannel, hints, KIM, later, NOTICE, otherNotice, sendGift, shown, stampOf, tell, TOM, written } from "./gift-fixtures";
import { call, identity, manageChannels, sql, type Channel, type Json } from "./restore-fixtures";

// The notice about a gifted sub arrives before the gift itself, or belongs to none.

manageChannels();

const matched = (recipient: Json): Json => ({ v: 1, state: "matched", recipient });
const subTables = async (channel: Channel): Promise<Json> => Object.fromEntries(await Promise.all(
  ["sub_notice", "sub_state", "sub_seen", "sub_merge", "sub_transition", "sub_end_reconcile", "sub_message_reconcile"]
    .map(async (table) => [table, await sql(channel, `SELECT * FROM ${table}`)])
    .concat([sql(channel, "SELECT * FROM kv WHERE key IN ('sub_resub_hints', 'sub_snapshot')").then((rows) => ["kv", rows])])));

describe("a notice before its gift", () => {
  it("names the recipient at once, for exactly one gift", async () => {
    const { channel } = await giftChannel();
    expect(await tell(channel, "n1", TOM)).toBe("silent");
    later(500);
    expect(await sendGift(channel, "g1")).toBe("accepted");
    expect(await shown(channel, "g1")).toBe("queued:Tom");
    expect(await stampOf(channel, "g1")).toEqual(matched(TOM));
    expect(await hints(channel)).toBeNull();
  });

  it("is taken only by the same person, tier and time", async () => {
    const { channel } = await giftChannel();
    const at = Date.now();
    await tell(channel, "n1", TOM, { at });
    await sendGift(channel, "other-person", { from: { id: "22", login: "ben_tv", name: "Ben" } });
    await sendGift(channel, "other-tier", { tier: "2000" });
    await sendGift(channel, "anonymous", { from: null });
    await sendGift(channel, "too-far", { at: at + 10_001 });
    for (const id of ["other-person", "other-tier", "anonymous", "too-far"]) expect(await stampOf(channel, id), id).toBeUndefined();
    await sendGift(channel, "own", { at: at + 10_000 });
    // The gift 10.001 s later is a rival only for notices near it.
    expect(await stampOf(channel, "own")).toEqual(matched(TOM));
  });

  it("is not taken by several gifted subs", async () => {
    const { channel } = await giftChannel();
    await tell(channel, "n1", TOM);
    await sendGift(channel, "five", {}, { total: 5 });
    expect(await stampOf(channel, "five")).toBeUndefined();
    expect(await shown(channel, "five")).toBe("queued:");
    await sendGift(channel, "one");
    expect(await shown(channel, "one")).toBe("queued:Tom");
  });

  it("is gone after a minute", async () => {
    const { channel } = await giftChannel();
    const at = Date.now();
    await tell(channel, "n1", TOM, { at });
    later(60_000);
    await sendGift(channel, "g1", { at });
    expect(await stampOf(channel, "g1")).toBeUndefined();
  });

  it("is used up by a gift whose rule does not show it", async () => {
    const { channel, rule, alert } = await giftChannel();
    // Another rule, which shows no name, takes the gifts of tier 2.
    await call(channel, "POST", "/rules", { event_type: "channel.subscription.gift", name: "Ohne Namen", enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "twitch.tier", op: "eq", value: "2000" }] }, text_override: "{name}", cooldown_s: 0,
      cooldown_scope: "rule", tts_user_text: null, always_actions: [{ type: "ignore" }], choices: [], expected_revision: 0 });
    await call(channel, "PUT", `/rules/${String(rule.id)}`, { event_type: "channel.subscription.gift", name: "Geschenk", enabled: true,
      priority: 0, conditions: { v: 1, all: [{ field: "twitch.tier", op: "neq", value: "2000" }] }, text_override: null, cooldown_s: 0,
      cooldown_scope: "rule", tts_user_text: null, always_actions: [], choices: [{ weight_pct: 100,
        actions: [{ type: "alert", alert_id: alert.id }] }], ...identity(rule) });
    await tell(channel, "n1", TOM, { tier: "2000" });
    await sendGift(channel, "g1", { tier: "2000" });
    expect((await eventOf(channel, "g1")).status).toBe("ignored");
    expect(await hints(channel)).toBeNull();
  });

  it("keeps to the total when two notices wait", async () => {
    const { channel } = await giftChannel();
    await tell(channel, "n1", TOM, { total: 4 });
    await tell(channel, "n2", KIM, { total: 5 });
    await sendGift(channel, "g2", { total: 5 });
    await sendGift(channel, "g1", { total: 4 });
    expect(await shown(channel, "g2")).toBe("queued:Kim");
    expect(await shown(channel, "g1")).toBe("queued:Tom");
  });

  it.each([null, 0])("gives no name when two notices wait and the total is %s", async (total) => {
    const { channel } = await giftChannel();
    await tell(channel, "n1", TOM, { total });
    await tell(channel, "n2", KIM, { total });
    await sendGift(channel, "g1", { total });
    expect(await stampOf(channel, "g1")).toBeUndefined();
  });

  it("does not compare the totals of a single pair", async () => {
    const { channel } = await giftChannel();
    await tell(channel, "n1", TOM, { total: 4 });
    await sendGift(channel, "g1", { total: 9 });
    expect(await shown(channel, "g1")).toBe("queued:Tom");
  });
});

describe("community gifts", () => {
  it("name the recipient of a single one that was announced", async () => {
    const { channel } = await giftChannel();
    expect(await announce(channel, "c1", "community-1", 1)).toBe("silent");
    expect(await tell(channel, "n1", TOM, {}, "community-1")).toBe("silent");
    await sendGift(channel, "g1");
    expect(await shown(channel, "g1")).toBe("queued:Tom");
  });

  it("write nothing for several subs, an unknown id or a late announcement", async () => {
    const { channel } = await giftChannel();
    const before = await written(channel);
    await announce(channel, "c5", "community-5", 5);
    for (let index = 0; index < 5; index += 1) await tell(channel, `n${String(index)}`, TOM, {}, "community-5");
    await tell(channel, "unknown", TOM, {}, "community-9");
    expect(await written(channel)).toBe(before);
    await announce(channel, "late", "community-9", 1);
    await sendGift(channel, "g1");
    expect(await stampOf(channel, "g1")).toBeUndefined();
  });
});

describe("what a notice leaves alone", () => {
  it("writes nothing without a rule that shows the recipient", async () => {
    const { channel } = await giftChannel(null);
    const before = await written(channel);
    expect(await tell(channel, "n1", TOM)).toBe("silent");
    expect(await announce(channel, "c1", "community-1", 1)).toBe("silent");
    expect(await written(channel)).toBe(before);
  });

  it("writes nothing for damaged notices and those of another channel in a shared chat", async () => {
    const { channel } = await giftChannel();
    const before = await written(channel);
    const gift = { sub_tier: "1000", recipient_user_id: "31", recipient_user_login: "tom_tv", recipient_user_name: "Tom",
      community_gift_id: null };
    for (const [index, details] of [{ notice_type: "sub_gift" }, { notice_type: "sub_gift", sub_gift: { ...gift, sub_tier: "9" } },
      { notice_type: "sub_gift", sub_gift: { ...gift, recipient_user_id: null } },
      { notice_type: "sub_gift", sub_gift: { ...gift, recipient_user_login: null, recipient_user_name: "" } },
      { notice_type: "sub_gift", sub_gift: { ...gift, community_gift_id: 7 } },
      { notice_type: "sub_gift", sub_gift: gift, chatter_user_id: null }, { notice_type: "community_sub_gift" },
      { notice_type: "community_sub_gift", community_sub_gift: { id: "", total: 1 } },
      { notice_type: "shared_chat_sub_gift", shared_chat_sub_gift: gift, sub_gift: null }].entries()) {
      expect(await otherNotice(channel, `bad-${String(index)}`, details), JSON.stringify(details)).toBe("silent");
    }
    expect(await written(channel)).toBe(before);
  });

  it("does not touch what is known about subs", async () => {
    const { channel } = await giftChannel();
    await channel.rpc.setSubStateForTest!([{ user_id: TOM.id, tier: "1000", source: "paid", updated_at: Date.now() - 5_000 }]);
    const before = await subTables(channel);
    await tell(channel, "n1", TOM);
    await tell(channel, "n2", KIM, { from: null });
    await announce(channel, "c1", "community-1", 1);
    await sendGift(channel, "g1");
    expect(await subTables(channel)).toEqual(before);
  });

  it("counts a repeated delivery once", async () => {
    const { channel } = await giftChannel();
    const at = Date.now();
    await tell(channel, "n1", TOM, { at });
    await sendGift(channel, "g1", { at });
    expect(await tell(channel, "n1", TOM, { at })).toBe("duplicate");
    expect(await hints(channel)).toBeNull();
    expect(await sendGift(channel, "g1", { at })).toBe("duplicate");
  });

  it("keeps at most 100 notices and clears old ones when tidying up", async () => {
    const { channel } = await giftChannel();
    for (let index = 0; index < 102; index += 1) {
      await tell(channel, `n${String(index)}`, { ...TOM, id: String(100 + index) }, { from: { id: String(400 + index), login: "x", name: "X" } });
    }
    const kept = (await hints(channel))!.hints as Json[];
    expect(kept).toHaveLength(100);
    expect(kept[0]).toMatchObject({ gifterId: "402" });
    later(59_999);
    await channel.rpc.trim!(Date.now());
    expect((await hints(channel))!.hints).toHaveLength(100);
    later(1);
    await channel.rpc.trim!(Date.now());
    expect(await hints(channel)).toBeNull();
  });

  it("refuses a notice of a subscription that is not ours", async () => {
    const { channel } = await giftChannel();
    expect(await channel.rpc.ingest!(NOTICE, "1", "n1", Date.now(), { broadcaster_user_id: channel.id, notice_type: "sub_gift" },
      { eventSub: { subscriptionId: "foreign", condition: { broadcaster_user_id: channel.id, user_id: channel.id } } })).toBe("unsubscribed");
  });
});
