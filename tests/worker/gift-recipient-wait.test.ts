import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { announce, alertWith, eventOf, GIFT, giftChannel, hints, HOLD_MS, KIM, later, saveAlert, sendGift, settle, shown, stampOf, SUB, tell,
  TEXT, TOM } from "./gift-fixtures";
import { testActor } from "./actor";
import { PENDING_EVAL_LIMIT, PENDING_EVAL_TTL_MS } from "../../src/channel/constants";
import { addChannel, call, chat, IGNORE, manageChannels, newRule, play, save, sql, type Channel, type Json } from "./restore-fixtures";

// A gift that comes before its notice waits for it, but never longer than the hold.

manageChannels();

const ANNE = { id: "22", login: "anne_tv", name: "Anne" };
const statuses = async (channel: Channel, ...ids: string[]): Promise<string[]> => Promise.all(ids.map((id) => shown(channel, id)));

describe("waiting for the notice", () => {
  it("goes on at once when the notice comes", async () => {
    const { channel } = await giftChannel();
    const at = Date.now();
    await sendGift(channel, "g1", { at });
    const waiting = await eventOf(channel, "g1");
    expect(waiting).toMatchObject({ status: "pending_eval", rule_id: null, plan: { hold_until: at + HOLD_MS } });
    expect((JSON.parse(waiting.trace as string) as Json).rules).toMatchObject([{ outcome: "pending" }]);
    await settle(channel);
    expect(await shown(channel, "g1")).toBe("pending_eval:jemanden");
    later(400);
    await tell(channel, "n1", TOM, { at: at + 100 });
    await settle(channel);
    expect(await shown(channel, "g1")).toBe("queued:Tom");
    expect(await stampOf(channel, "g1")).toEqual({ v: 1, state: "matched", recipient: TOM });
    expect(await hints(channel)).toBeNull();
  });

  it("wakes at the end of the hold, or at once with the notice", async () => {
    const { channel } = await giftChannel();
    const now = Date.now();
    await sql(channel, "UPDATE kv SET value = 'null' WHERE key = 'eventsub_reconcile_retry'");
    await channel.rpc.suppressAlarmsForTest!(false);
    await sendGift(channel, "g1");
    expect(await channel.rpc.getAlarmForTest!()).toBe(now + HOLD_MS);
    later(200);
    await tell(channel, "n1", TOM);
    expect(await channel.rpc.getAlarmForTest!()).toBeLessThanOrEqual(now + 201);
    await channel.rpc.suppressAlarmsForTest!(true);
  });

  it("ends without a name after three seconds", async () => {
    const { channel } = await giftChannel();
    await sendGift(channel, "g1");
    later(HOLD_MS - 1);
    await settle(channel);
    expect(await shown(channel, "g1")).toBe("pending_eval:jemanden");
    later(1);
    await settle(channel);
    expect(await shown(channel, "g1")).toBe("queued:jemanden");
    expect(await stampOf(channel, "g1")).toEqual({ v: 1, state: "timeout" });
  });

  it("plans the end of the hold again after a restart", async () => {
    const { channel } = await giftChannel();
    const now = Date.now();
    await sql(channel, "UPDATE kv SET value = 'null' WHERE key = 'eventsub_reconcile_retry'");
    await sendGift(channel, "g1");
    await channel.rpc.suppressAlarmsForTest!(false);
    await channel.rpc.deleteAlarmForTest!();
    later(1_000);
    await runInDurableObject(env.CHANNEL.getByName(channel.id), async (instance: object, state: DurableObjectState) => {
      const again = new (instance.constructor as new (...args: unknown[]) => { nextWakeForTest(at: number): Promise<void> })(state, env);
      await again.nextWakeForTest(Date.now());
      expect(await state.storage.getAlarm()).toBe(now + HOLD_MS);
    });
    await channel.rpc.suppressAlarmsForTest!(true);
    later(HOLD_MS - 1_000);
    await settle(channel);
    expect(await shown(channel, "g1")).toBe("queued:jemanden");
  });

  it("survives a restart", async () => {
    const { channel } = await giftChannel();
    await sendGift(channel, "g1");
    // A new instance has nothing but the storage.
    await runInDurableObject(env.CHANNEL.getByName(channel.id), async (instance: object, state: DurableObjectState) => {
      const again = new (instance.constructor as new (...args: unknown[]) => { processPendingEvaluationsForTest(now: number): Promise<void>;
        ingest(...args: unknown[]): Promise<unknown> })(state, env);
      await again.ingest("channel.chat.notification", "1", "n1", Date.now(), { broadcaster_user_id: channel.id,
        chatter_user_id: "21", chatter_user_login: "mara_tv", chatter_user_name: "Mara", notice_type: "sub_gift",
        sub_gift: { sub_tier: "1000", recipient_user_id: TOM.id, recipient_user_login: TOM.login, recipient_user_name: TOM.name,
          community_gift_id: null } },
      { eventSub: { subscriptionId: "notice-sub", condition: { broadcaster_user_id: channel.id, user_id: channel.id } } });
      await again.processPendingEvaluationsForTest(Date.now());
    });
    expect(await shown(channel, "g1")).toBe("queued:Tom");
  });

  it("rests while the channel is suspended and goes on after the release", async () => {
    const { channel } = await giftChannel();
    await sendGift(channel, "g1");
    // Without subscriptions of its own there is nothing to delete at Twitch.
    await channel.rpc.setEventSubState!({ ids: [] });
    await channel.rpc.setSuspended!(true, channel.id, testActor);
    later(HOLD_MS + 1_000);
    await channel.rpc.suppressAlarmsForTest!(false);
    await channel.rpc.runAlarmForTest!();
    expect(await shown(channel, "g1")).toBe("pending_eval:jemanden");
    await channel.rpc.setSuspended!(false, channel.id, testActor);
    expect(await channel.rpc.getAlarmForTest!()).toBeLessThanOrEqual(Date.now() + 1);
    await channel.rpc.suppressAlarmsForTest!(true);
    await settle(channel);
    expect(await shown(channel, "g1")).toBe("queued:jemanden");
  });

  it("brings more gifts than one tick takes to their end, each once", async () => {
    const { channel, rule, alert } = await giftChannel();
    const { name } = await call(channel, "POST", "/counters", { label: "Geschenke" });
    await save(channel, rule, [play(alert)], { name: "Geschenk", always_actions: [{ type: "counter", counter: name, delta: "{amount}" }] });
    const ids = Array.from({ length: 2 * PENDING_EVAL_LIMIT + 3 }, (_, index) => `g${index}`);
    const { revision } = await call(channel, "GET", "/config");
    await call(channel, "PUT", "/config", { queue_max: 50, expected_revision: revision });
    for (const [index, id] of ids.entries()) {
      await sendGift(channel, id, { from: { id: String(100 + index), login: `giver_${index}`, name: `Giver ${index}` } });
    }
    expect(new Set(await statuses(channel, ...ids))).toEqual(new Set(["pending_eval:jemanden"]));
    later(HOLD_MS);
    for (let tick = 0; tick < 3; tick += 1) await settle(channel);
    for (let run = 0; run <= ids.length; run += 1) await channel.rpc.runFxForTest!(Date.now());
    const [counter] = await sql(channel, "SELECT value FROM counter WHERE name = ?", name as string);
    expect(counter).toEqual({ value: ids.length });
    expect(new Set(await statuses(channel, ...ids))).toEqual(new Set(["queued:jemanden"]));
  });
});

describe("no wait", () => {
  const status = async (channel: Channel, id: string): Promise<unknown> => (await eventOf(channel, id)).status;

  it("without a rule that shows the recipient", async () => {
    const { channel } = await giftChannel(null);
    const alert = await alertWith(channel, "Schlicht", "{event}");
    await newRule(channel, [play(alert), { weight_pct: 0, actions: [chat("{recipient}")] }], { event_type: GIFT, name: "Ohne" });
    await sendGift(channel, "g1");
    expect(await status(channel, "g1")).toBe("queued");
  });

  it("when another rule matches than the one that shows it", async () => {
    const { channel, alert } = await giftChannel(TEXT, { conditions: { v: 1, all: [{ field: "twitch.tier", op: "eq", value: "3000" }] } });
    const plain = await alertWith(channel, "Schlicht", "{event}");
    await newRule(channel, [play(plain)], { event_type: GIFT, name: "Ohne" });
    await sendGift(channel, "g1");
    await sendGift(channel, "g2", { tier: "3000" });
    expect([await status(channel, "g1"), await status(channel, "g2")]).toEqual(["queued", "pending_eval"]);
    expect(alert.id).not.toBe(plain.id);
  });

  it("for several subs, a test, a blocked giver, a suppressed gift, a cooldown or no rule", async () => {
    const { channel, rule, alert } = await giftChannel();
    await sendGift(channel, "five", {}, { total: 5 });
    await sendGift(channel, "test", {}, {}, { isTest: true });
    await channel.rpc.setBlocklistedUserForTest!(ANNE.id, true);
    await sendGift(channel, "blocked", { from: ANNE });
    await channel.rpc.setConfigForTest!({ suppress_anonymous_gifts: true });
    await sendGift(channel, "anonymous", { from: null });
    await channel.rpc.setCooldownForTest!(rule.id, "rule", Date.now() + 60_000);
    await save(channel, rule, [play(alert)], { name: "Geschenk", cooldown_s: 60 });
    await channel.rpc.setCooldownForTest!(rule.id, "rule", Date.now() + 60_000);
    await sendGift(channel, "cooldown");
    await sql(channel, "DELETE FROM rule");
    await sendGift(channel, "no-rule");
    expect(await Promise.all(["five", "test", "blocked", "anonymous", "cooldown", "no-rule"].map((id) => status(channel, id))))
      .toEqual(["queued", "queued", "queued", "ignored", "cooldown", "ignored"]);
  });
});

describe("a name goes to one gift only", () => {
  it("a late notice is dropped and never meets the next gift", async () => {
    const { channel } = await giftChannel();
    const at = Date.now();
    await sendGift(channel, "g1", { at });
    later(HOLD_MS + 1);
    // The scheduler has not run yet, so the first gift is still pending.
    await tell(channel, "n1", TOM, { at });
    expect(await hints(channel)).toBeNull();
    await sendGift(channel, "g2");
    expect(await stampOf(channel, "g2")).toBeUndefined();
    await settle(channel);
    expect(await statuses(channel, "g1", "g2")).toEqual(["queued:jemanden", "pending_eval:jemanden"]);
  });

  it("a notice that comes after the next gift finds the late one by its total", async () => {
    const { channel } = await giftChannel();
    const at = Date.now();
    await sendGift(channel, "g1", { at, total: 4 });
    later(HOLD_MS);
    await settle(channel);
    await sendGift(channel, "g2", { total: 5 });
    await tell(channel, "n1", TOM, { at, total: 4 });
    expect(await stampOf(channel, "g2")).toBeUndefined();
    await tell(channel, "n2", KIM, { total: 5 });
    await settle(channel);
    expect(await statuses(channel, "g1", "g2")).toEqual(["queued:jemanden", "queued:Kim"]);
  });

  it("a gift that did not wait still counts, so its notice is dropped", async () => {
    const { channel, rule } = await giftChannel(TEXT, { cooldown_s: 60 });
    await channel.rpc.setCooldownForTest!(rule.id, "rule", Date.now() + 1_000);
    await sendGift(channel, "g1");
    expect((await eventOf(channel, "g1")).status).toBe("cooldown");
    await tell(channel, "n1", TOM);
    later(1_000);
    await sendGift(channel, "g2");
    expect(await stampOf(channel, "g2")).toBeUndefined();
    expect((await eventOf(channel, "g2")).status).toBe("pending_eval");
  });

  it("two gifts of one person keep to their totals, in any order", async () => {
    for (const order of [["n1", "n2"], ["n2", "n1"]]) {
      const { channel } = await giftChannel();
      await sendGift(channel, "g1", { total: 4 });
      later(500);
      await sendGift(channel, "g2", { total: 5 });
      for (const id of order) await tell(channel, id, id === "n1" ? TOM : KIM, { total: id === "n1" ? 4 : 5 });
      await settle(channel);
      expect(await statuses(channel, "g1", "g2")).toEqual(["queued:Tom", "queued:Kim"]);
      vi.useRealTimers();
    }
  });

  it.each([null, 0])("two gifts of one person get no name when the total is %s", async (total) => {
    const { channel } = await giftChannel();
    await sendGift(channel, "g1", { total });
    await sendGift(channel, "g2", { total });
    await tell(channel, "n1", TOM, { total });
    await tell(channel, "n2", KIM, { total });
    later(HOLD_MS);
    await settle(channel);
    expect(await statuses(channel, "g1", "g2")).toEqual(["queued:jemanden", "queued:jemanden"]);
  });

  it("an unknown total never decides, not even next to a known one", async () => {
    const { channel } = await giftChannel();
    await sendGift(channel, "g1", { total: null });
    await sendGift(channel, "g2", { total: 5 });
    await tell(channel, "n1", TOM, { total: 0 });
    expect([await stampOf(channel, "g1"), await stampOf(channel, "g2")]).toEqual([undefined, undefined]);
  });

  it("a total alone never rules a gift out: a notice that fits none of the open gifts is dropped", async () => {
    const { channel } = await giftChannel();
    await sendGift(channel, "g10", { total: 10 });
    await sendGift(channel, "g11", { total: 11 });
    await tell(channel, "n12", TOM, { total: 12 });
    expect(await hints(channel)).toBeNull();
    await sendGift(channel, "g12", { total: 12 });
    later(HOLD_MS);
    await settle(channel);
    expect(await statuses(channel, "g10", "g11", "g12")).toEqual(["queued:jemanden", "queued:jemanden", "queued:jemanden"]);
  });

  it("a second gift right after a matched one needs the total, too", async () => {
    const { channel } = await giftChannel();
    await sendGift(channel, "g1");
    // This is the notice of the second gift, whose event is late: the first name is wrong, the second must not be.
    await tell(channel, "n2", KIM);
    await sendGift(channel, "g2");
    await tell(channel, "n1", TOM);
    later(HOLD_MS);
    await settle(channel);
    expect(await shown(channel, "g2")).toBe("queued:jemanden");
  });

  it("anonymous gifts match by tier and time, unless two qualify", async () => {
    const { channel } = await giftChannel();
    await sendGift(channel, "g1", { from: null });
    await sendGift(channel, "g2", { from: null, tier: "2000" });
    await tell(channel, "n2", KIM, { from: null, tier: "2000" });
    await tell(channel, "n1", TOM, { from: null });
    await settle(channel);
    expect(await statuses(channel, "g1", "g2")).toEqual(["queued:Tom", "queued:Kim"]);
    later(11_000);
    await sendGift(channel, "g3", { from: null });
    await sendGift(channel, "g4", { from: null });
    await tell(channel, "n3", TOM, { from: null });
    later(HOLD_MS);
    await settle(channel);
    expect(await statuses(channel, "g3", "g4")).toEqual(["queued:jemanden", "queued:jemanden"]);
  });

  it("a community gift of one sub waits, one of five does not", async () => {
    const { channel } = await giftChannel();
    await sendGift(channel, "g1");
    await announce(channel, "c1", "community-1", 1);
    await tell(channel, "n1", TOM, {}, "community-1");
    await settle(channel);
    expect(await shown(channel, "g1")).toBe("queued:Tom");
    later(11_000);
    await sendGift(channel, "g2");
    await announce(channel, "c5", "community-5", 5);
    for (const id of ["a", "b", "c", "d", "e"]) await tell(channel, id, KIM, {}, "community-5");
    expect(await stampOf(channel, "g2")).toBeUndefined();
  });

  it("a repeated notice does not reach the next gift", async () => {
    const { channel } = await giftChannel();
    const at = Date.now();
    await sendGift(channel, "g1", { at });
    expect(await tell(channel, "n1", TOM, { at })).toBe("silent");
    await sendGift(channel, "g2");
    expect(await tell(channel, "n1", TOM, { at })).toBe("duplicate");
    expect(await stampOf(channel, "g2")).toBeUndefined();
  });

  it("replays and tests are no gifts that a notice could belong to", async () => {
    const { channel } = await giftChannel();
    await sendGift(channel, "test", {}, {}, { isTest: true });
    await sendGift(channel, "played", { from: ANNE });
    await sql(channel, "UPDATE event SET message_id = 'replay-1', user_id = '21', plan = '{\"replay_of\":1}', payload = " +
      "json_set(payload, '$.user_id', '21') WHERE message_id = 'played'");
    await sendGift(channel, "g1");
    await tell(channel, "n1", TOM);
    expect(await stampOf(channel, "g1")).toMatchObject({ recipient: TOM });
  });
});

describe("evaluating again after the wait", () => {
  it("counts the gift once, when it arrives", async () => {
    const { channel, rule, alert } = await giftChannel();
    const { name } = await call(channel, "POST", "/counters", { label: "Geschenke" });
    await save(channel, rule, [play(alert)], { name: "Geschenk", always_actions: [{ type: "counter", counter: name, delta: "{amount}" }] });
    const counts = async (): Promise<Json> => ({ recent: await sql(channel, "SELECT event_type, user_id FROM recent"),
      stat: await sql(channel, "SELECT event_type, n, amount FROM stat"),
      counter: (await sql(channel, "SELECT value FROM counter WHERE name = ?", name as string))[0]!.value });
    await sendGift(channel, "g1");
    const arrived = { recent: [{ event_type: GIFT, user_id: "21" }], stat: [{ event_type: GIFT, n: 1, amount: 1 }], counter: 0 };
    expect(await counts()).toEqual(arrived);
    await channel.rpc.runFxForTest!(Date.now());
    expect(await counts()).toEqual(arrived);
    await tell(channel, "n1", TOM);
    await settle(channel);
    await settle(channel);
    await channel.rpc.runFxForTest!(Date.now());
    await channel.rpc.runFxForTest!(Date.now());
    expect(await counts()).toEqual({ ...arrived, counter: 1 });
    const history = JSON.parse((await eventOf(channel, "g1")).history as string) as Json[];
    expect(history.map((entry) => entry.status)).toEqual(["pending_eval", "queued"]);
  });

  it("follows a rule or alert that changed in the meantime", async () => {
    const { channel, rule, alert } = await giftChannel();
    await sendGift(channel, "g1");
    await saveAlert(channel, alert, "{event}");
    // Nothing needs the name any more: the notice is ignored, and the gift goes on at the end of its hold.
    await tell(channel, "n1", TOM);
    expect(await stampOf(channel, "g1")).toBeUndefined();
    const other = await alertWith(channel, "Neu", "{event}");
    await save(channel, rule, [play(other)], { name: "Geschenk" });
    await settle(channel);
    expect((await eventOf(channel, "g1")).status).toBe("pending_eval");
    later(HOLD_MS);
    await settle(channel);
    expect(await eventOf(channel, "g1")).toMatchObject({ status: "queued", rule_id: rule.id, plan: { actions: [{ alert_id: other.id }] } });
  });

  it("ends without an alert when the rule is off by then", async () => {
    const { channel, rule, alert } = await giftChannel();
    await sql(channel, "DELETE FROM rule WHERE event_type = ? AND id <> ?", GIFT, rule.id as number);
    await sendGift(channel, "g1");
    await save(channel, rule, [play(alert)], { name: "Geschenk", enabled: false });
    later(HOLD_MS);
    await settle(channel);
    expect((await eventOf(channel, "g1")).status).toBe("ignored");
  });

  it("waits for the notice and then for a remote value", async () => {
    const { channel } = await giftChannel(TEXT, { conditions: { v: 1, all: [{ field: "ctx.account_age_days", op: "gte", value: 1 }] } });
    await channel.rpc.setFetchFixturesForTest!([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [{ id: "21", created_at: "2020-01-01T00:00:00Z" }] } }]);
    await sendGift(channel, "g1");
    expect(await eventOf(channel, "g1")).toMatchObject({ status: "pending_eval", plan: { hold_until: Date.now() + HOLD_MS } });
    await tell(channel, "n1", TOM);
    await settle(channel);
    expect(await shown(channel, "g1")).toBe("queued:Tom");
  });
});

describe("order and cooldown", () => {
  it("the first of two waiting gifts plays, although the notice of the second comes first", async () => {
    const { channel } = await giftChannel(TEXT, { cooldown_s: 60 });
    await sendGift(channel, "g1");
    later(1_000);
    await sendGift(channel, "g2", { from: ANNE });
    await tell(channel, "n2", KIM, { from: ANNE });
    await settle(channel);
    expect(await statuses(channel, "g1", "g2")).toEqual(["pending_eval:jemanden", "pending_eval:Kim"]);
    later(HOLD_MS - 1_000);
    await settle(channel);
    await settle(channel);
    expect(await statuses(channel, "g1", "g2")).toEqual(["queued:jemanden", "cooldown:Kim"]);
  });

  describe("with a sub rule that takes gifts", () => {
    /** The shared rule has a cooldown and names the recipient. Rules in `before` are checked first. */
    async function sharedChannel(before: Json[] = [], values: Json = {}): Promise<Channel> {
      const { channel } = await giftChannel(null);
      await sql(channel, "DELETE FROM rule WHERE event_type = ?", GIFT);
      const plain = await alertWith(channel, "Schlicht", "{event}");
      for (const rule of before) await newRule(channel, [play(plain)], { event_type: SUB, name: "Davor", ...rule });
      await newRule(channel, [play(await alertWith(channel, "Geteilt", TEXT))],
        { event_type: SUB, name: "Geteilt", include_gifts: true, cooldown_s: 60, ...values });
      return channel;
    }
    const subscribe = (channel: Channel, id: string, who = ANNE, tier = "1000"): Promise<unknown> =>
      channel.rpc.ingest!("channel.subscribe", "1", id, Date.now(), { broadcaster_user_id: channel.id, broadcaster_user_login: "x",
        broadcaster_user_name: "X", user_id: who.id, user_login: who.login, user_name: who.name, tier, is_gift: false });
    const status = async (channel: Channel, ...ids: string[]): Promise<unknown[]> =>
      Promise.all(ids.map(async (id) => (await eventOf(channel, id)).status));
    const tier3 = { conditions: { v: 1, all: [{ field: "twitch.tier", op: "eq", value: "3000" }] }, cooldown_s: 60 };

    it("a later sub does not take the cooldown from a waiting gift", async () => {
      const channel = await sharedChannel();
      await sendGift(channel, "g1");
      later(1_000);
      await subscribe(channel, "s1");
      await settle(channel);
      expect(await status(channel, "g1", "s1")).toEqual(["pending_eval", "pending_eval"]);
      await tell(channel, "n1", TOM);
      await settle(channel);
      await settle(channel);
      expect(await shown(channel, "g1")).toBe("queued:Tom");
      expect(await status(channel, "s1")).toEqual(["cooldown"]);
    });

    it("the sub sleeps until the gift is due, also behind another sub, and wakes with the notice", async () => {
      const channel = await sharedChannel([tier3]);
      const now = Date.now();
      await sql(channel, "UPDATE kv SET value = 'null' WHERE key = 'eventsub_reconcile_retry'");
      await channel.rpc.suppressAlarmsForTest!(false);
      await sendGift(channel, "g1");
      await subscribe(channel, "s1");
      await subscribe(channel, "s2", KIM, "3000");
      await channel.rpc.nextWakeForTest!(Date.now());
      expect(await channel.rpc.getAlarmForTest!()).toBe(now + HOLD_MS);
      later(500);
      await tell(channel, "n1", TOM);
      expect(await channel.rpc.getAlarmForTest!()).toBeLessThanOrEqual(now + 501);
      await channel.rpc.suppressAlarmsForTest!(true);
      for (let tick = 0; tick < 3; tick += 1) await settle(channel);
      expect(await status(channel, "g1", "s1", "s2")).toEqual(["queued", "cooldown", "queued"]);
    });

    it("both go on when the hold ends without a notice", async () => {
      const channel = await sharedChannel();
      await sendGift(channel, "g1");
      await subscribe(channel, "s1");
      later(HOLD_MS);
      await settle(channel);
      await settle(channel);
      expect(await shown(channel, "g1")).toBe("queued:jemanden");
      expect(await status(channel, "s1")).toEqual(["cooldown"]);
    });

    it("the sub plays when the gift before it has expired", async () => {
      const channel = await sharedChannel();
      await sendGift(channel, "g1");
      later(1_000);
      await subscribe(channel, "s1");
      later(PENDING_EVAL_TTL_MS - 1_000);
      await settle(channel);
      await settle(channel);
      expect(await status(channel, "g1", "s1")).toEqual(["expired", "queued"]);
    });

    it("the sub plays when the rule no longer takes the gift", async () => {
      const channel = await sharedChannel();
      await sendGift(channel, "g1");
      await subscribe(channel, "s1");
      const { rules } = await call(channel, "GET", `/rules?event_type=${SUB}`);
      const rule = (rules as Json[]).find((entry) => entry.name === "Geteilt")!;
      await save(channel, rule, rule.choices as Json[], { name: rule.name, include_gifts: false, cooldown_s: 60 });
      later(HOLD_MS);
      for (let tick = 0; tick < 3; tick += 1) await settle(channel);
      expect(await status(channel, "g1", "s1")).toEqual(["ignored", "queued"]);
    });

    it("a waiting sub that reaches the shared rule only after a change lets the gift go first", async () => {
      const age = { conditions: { v: 1, all: [{ field: "twitch.tier", op: "eq", value: "1000" },
        { field: "ctx.account_age_days", op: "gte", value: 1 }] } };
      const channel = await sharedChannel([age], { conditions: tier3.conditions });
      await sendGift(channel, "g1", { tier: "3000" });
      await subscribe(channel, "s1");
      expect((await eventOf(channel, "s1")).plan).not.toHaveProperty("cooldown_blocked_seq");
      const { rules } = await call(channel, "GET", `/rules?event_type=${SUB}`);
      const named = (name: string): Json => (rules as Json[]).find((entry) => entry.name === name)!;
      await save(channel, named("Davor"), named("Davor").choices as Json[], { ...age, name: "Davor", enabled: false });
      await save(channel, named("Geteilt"), named("Geteilt").choices as Json[], { name: "Geteilt", include_gifts: true, cooldown_s: 60 });
      await settle(channel);
      expect(await status(channel, "g1", "s1")).toEqual(["pending_eval", "pending_eval"]);
      later(HOLD_MS);
      for (let tick = 0; tick < 3; tick += 1) await settle(channel);
      expect(await status(channel, "g1", "s1")).toEqual(["queued", "cooldown"]);
    });

    it("a rule that starts to take the gift while it waits holds its subs, too", async () => {
      const channel = await sharedChannel([{ cooldown_s: 60, include_gifts: true, enabled: false }]);
      await sendGift(channel, "g1");
      const { rules } = await call(channel, "GET", `/rules?event_type=${SUB}`);
      const before = (rules as Json[]).find((entry) => entry.name === "Davor")!;
      await save(channel, before, before.choices as Json[], { name: "Davor", include_gifts: true, cooldown_s: 60 });
      await subscribe(channel, "s1");
      expect(await status(channel, "g1", "s1")).toEqual(["pending_eval", "pending_eval"]);
      later(HOLD_MS);
      for (let tick = 0; tick < 3; tick += 1) await settle(channel);
      expect(await status(channel, "g1", "s1")).toEqual(["queued", "cooldown"]);
      expect((await eventOf(channel, "g1")).rule_id).toBe(before.id);
    });

    it("a sub with a cooldown of another rule plays at once", async () => {
      const channel = await sharedChannel([tier3, { ...tier3, include_gifts: true,
        conditions: { v: 1, all: [{ field: "twitch.tier", op: "eq", value: "2000" }] } }]);
      await sendGift(channel, "g1");
      await subscribe(channel, "s1", ANNE, "3000");
      await subscribe(channel, "s2", KIM, "2000");
      expect(await status(channel, "g1", "s1", "s2")).toEqual(["pending_eval", "queued", "queued"]);
    });

    it("a sub of a shared rule without a cooldown plays at once", async () => {
      const channel = await sharedChannel([], { cooldown_s: 0 });
      await sendGift(channel, "g1");
      await subscribe(channel, "s1");
      expect(await status(channel, "g1", "s1")).toEqual(["pending_eval", "queued"]);
    });

    it("with a cooldown for each person only a sub of the giver waits", async () => {
      const channel = await sharedChannel([], { cooldown_scope: "user" });
      await sendGift(channel, "g1");
      await subscribe(channel, "s1");
      await subscribe(channel, "s2", { id: "21", login: "mara_tv", name: "Mara" });
      expect(await status(channel, "g1", "s1", "s2")).toEqual(["pending_eval", "queued", "pending_eval"]);
      later(HOLD_MS);
      for (let tick = 0; tick < 2; tick += 1) await settle(channel);
      expect(await status(channel, "g1", "s2")).toEqual(["queued", "cooldown"]);
    });

    it("a gift with an open check holds every rule that it can still reach", async () => {
      const channel = await sharedChannel([{ cooldown_s: 60, include_gifts: true,
        conditions: { v: 1, all: [{ field: "twitch.tier", op: "eq", value: "1000" },
          { field: "ctx.account_age_days", op: "gte", value: 1 }] } }]);
      await sendGift(channel, "g1");
      expect((await eventOf(channel, "g1")).plan).toMatchObject({ pending_fields: ["ctx.account_age_days"] });
      await subscribe(channel, "s1", ANNE, "2000");
      expect(await status(channel, "s1")).toEqual(["pending_eval"]);
    });
  });

  it("a waiting gift does not hold back or change a sub of the same person", async () => {
    const { channel } = await giftChannel();
    const alert = await alertWith(channel, "Sub", "{event}");
    await newRule(channel, [play(alert)], { event_type: SUB, name: "Sub" });
    await sendGift(channel, "g1");
    const sub = { broadcaster_user_id: channel.id, broadcaster_user_login: "x", broadcaster_user_name: "X", user_id: "21",
      user_login: "mara_tv", user_name: "Mara", tier: "1000", is_gift: false };
    await channel.rpc.ingest!("channel.subscribe", "1", "s1", Date.now(), sub);
    const row = await eventOf(channel, "s1");
    expect(row.status).toBe("queued");
    expect(row.payload.alertwerk_sub).not.toHaveProperty("prior_sub");
    expect((await eventOf(channel, "g1")).plan).not.toHaveProperty("sub_family_barrier");
  });
});

it("keeps a channel without gift rules free of all this", async () => {
  const channel = await addChannel();
  await newRule(channel, [IGNORE], { event_type: GIFT, name: "Nichts", text_override: TEXT });
  await sendGift(channel, "g1");
  expect((await eventOf(channel, "g1")).status).toBe("ignored");
});
