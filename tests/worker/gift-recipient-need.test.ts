import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { ruleUsesPlaceholder } from "../../src/channel/placeholder-usage";
import { alertInFirstScene } from "./first-scene";
import { addChannel, call, chat, check, directory, IGNORE, identity, lastSeq, manageChannels, newRule, play, remove, save, sql,
  type Channel, type Json } from "./restore-fixtures";
import { exportOf, importInto } from "./widget-fixtures";

// Who got a gifted sub is only in the chat notice, so a rule that names the recipient needs that subscription.

manageChannels();

const GIFT = "channel.subscription.gift";
const SUB = "alertwerk.sub";
const NOTICE = "channel.chat.notification";
const TEXT = "{name} verschenkt einen Sub an {recipient}";

const docWith = (text: string): Json => {
  const doc = createStandardAlertDocument();
  const message = doc.layers.find((layer) => layer.id === "message");
  if (message?.type !== "text") throw new Error("message_layer_missing");
  message.text = text;
  return doc as unknown as Json;
};
const alertWith = async (channel: Channel, name: string, text: string): Promise<Json> =>
  alertInFirstScene(channel.id, await call(channel, "POST", "/alerts", { name, doc: docWith(text), expected_revision: 0 }));
const saveAlert = async (channel: Channel, alert: Json, text: string): Promise<Json> =>
  call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: alert.name, doc: docWith(text), ...identity(alert) });
const giftRule = (channel: Channel, choices: Json[], values: Json = {}): Promise<Json> =>
  newRule(channel, choices, { event_type: GIFT, name: "Geschenk", ...values });
const types = async (channel: Channel): Promise<string[]> => await channel.rpc.eventSubTypes!() as string[];
const kv = async (channel: Channel, key: string): Promise<string | null> =>
  ((await sql(channel, "SELECT value FROM kv WHERE key = ?", key))[0]?.value ?? null) as string | null;

/** An active channel without any sub rule that does something, or the notices would be needed anyway. */
async function giftChannel(): Promise<Channel> {
  const channel = await addChannel();
  const { rules } = await call(channel, "GET", `/rules?event_type=${SUB}`);
  await save(channel, (rules as Json[]).find((rule) => rule.is_fallback)!, [IGNORE], { name: "Sonst" });
  expect(await types(channel)).not.toContain("channel.subscribe");
  expect(await types(channel)).not.toContain(NOTICE);
  return channel;
}

/** Runs one change and tells whether the notices are needed then, and whether a reconciliation is planned. */
async function effectOf(channel: Channel, change: () => Promise<unknown>): Promise<{ needed: boolean; reconciles: boolean }> {
  await channel.rpc.drainBackgroundWorkForTest!();
  await sql(channel, "UPDATE kv SET value = 'null' WHERE key = 'eventsub_reconcile_retry'");
  await change();
  await channel.rpc.drainBackgroundWorkForTest!();
  return { needed: (await types(channel)).includes(NOTICE),
    reconciles: (await kv(channel, "eventsub_reconcile_retry") ?? "null") !== "null" };
}
const GAINED = { needed: true, reconciles: true };
const LOST = { needed: false, reconciles: true };
const KEPT = { needed: true, reconciles: false };
const NONE = { needed: false, reconciles: false };

async function restore(channel: Channel, seq: number, more: Json = {}): Promise<void> {
  const plan = await check(channel, [seq], more);
  expect(plan.applicable, JSON.stringify(plan)).toBe(true);
  await call(channel, "POST", "/changes/restore", { seqs: [seq], ...more, plan_id: plan.plan_id });
}

describe("need for the notices", () => {
  it("comes and goes with the text of a rule", async () => {
    const channel = await giftChannel();
    const alert = await alertWith(channel, "Geschenk", "{event}");
    let rule: Json = {};
    expect(await effectOf(channel, async () => { rule = await giftRule(channel, [play(alert)], { text_override: TEXT }); })).toEqual(GAINED);
    expect(await effectOf(channel, async () => { rule = await save(channel, rule, [play(alert)], { text_override: "{name}" }); })).toEqual(LOST);
    expect(await effectOf(channel, async () => { rule = await save(channel, rule, [play(alert)], { text_override: "{Recipient}" }); })).toEqual(GAINED);
    expect(await effectOf(channel, () => remove(channel, "/rules", rule))).toEqual(LOST);
  });

  it("comes with an action and with a single variant", async () => {
    const channel = await giftChannel();
    const alert = await alertWith(channel, "Geschenk", "{event}");
    const rule = await giftRule(channel, [play(alert)]);
    let saved: Json = {};
    expect(await effectOf(channel, async () => { saved = await save(channel, rule, [play(alert)], { always_actions: [chat(TEXT)] }); })).toEqual(GAINED);
    expect(await effectOf(channel, async () => { saved = await save(channel, saved, [play(alert)]); })).toEqual(LOST);
    expect(await effectOf(channel, async () => { saved = await save(channel, saved, [play(alert, 90), play(alert, 10, chat(TEXT))]); })).toEqual(GAINED);
    expect(await effectOf(channel, () => save(channel, saved, [play(alert)]))).toEqual(LOST);
  });

  it("does not come with a variant that never plays", async () => {
    const channel = await giftChannel();
    const [alert, named] = [await alertWith(channel, "Geschenk", "{event}"), await alertWith(channel, "Mit Namen", TEXT)];
    const rule = await giftRule(channel, [play(alert)]);
    let saved: Json = {};
    expect(await effectOf(channel, async () => { saved = await save(channel, rule, [play(alert, 100), play(named, 0, chat(TEXT))]); })).toEqual(NONE);
    expect(await effectOf(channel, () => save(channel, saved, [play(alert, 99), play(named, 1)]))).toEqual(GAINED);
  });

  it("follows the document of an alert", async () => {
    const channel = await giftChannel();
    let alert = await alertWith(channel, "Geschenk", "{event}");
    await giftRule(channel, [play(alert)]);
    expect(await effectOf(channel, async () => { alert = await saveAlert(channel, alert, TEXT); })).toEqual(GAINED);
    expect(await effectOf(channel, async () => { alert = await saveAlert(channel, alert, `${TEXT}!`); })).toEqual(KEPT);
    expect(await effectOf(channel, async () => { alert = await saveAlert(channel, alert, "{event}"); })).toEqual(LOST);
  });

  it("follows the alert that stands in for Topfi", async () => {
    const channel = await giftChannel();
    const alert = await alertWith(channel, "Ersatz", "{event}");
    await giftRule(channel, [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: alert.id }] }]);
    let saved: Json = {};
    expect(await effectOf(channel, async () => { saved = await saveAlert(channel, alert, TEXT); })).toEqual(GAINED);
    expect(await effectOf(channel, () => saveAlert(channel, saved, "{event}"))).toEqual(LOST);
  });

  it("counts an alert only for the rules that gifts are checked against", async () => {
    const channel = await giftChannel();
    const shared = await alertWith(channel, "Geteilt", TEXT);
    expect(await effectOf(channel, () => newRule(channel, [play(shared)]))).toEqual(NONE);
    let rule: Json = {};
    expect(await effectOf(channel, async () => { rule = await giftRule(channel, [play(shared)]); })).toEqual(GAINED);
    expect(await effectOf(channel, () => remove(channel, "/rules", rule))).toEqual(LOST);
  });

  it("does not count a rule that is off or does nothing", async () => {
    const channel = await giftChannel();
    const alert = await alertWith(channel, "Geschenk", TEXT);
    let rule: Json = {};
    expect(await effectOf(channel, async () => { rule = await giftRule(channel, [play(alert)], { enabled: false }); })).toEqual(NONE);
    expect(await effectOf(channel, async () => { rule = await save(channel, rule, [play(alert)]); })).toEqual(GAINED);
    expect(await effectOf(channel, () => save(channel, rule, [IGNORE], { text_override: TEXT }))).toEqual(LOST);
  });

  it("stays when deleting an alert moves the rule to one that names the recipient, too", async () => {
    const channel = await giftChannel();
    const [old, next, plain] = [await alertWith(channel, "Alt", TEXT), await alertWith(channel, "Neu", TEXT), await alertWith(channel, "Ohne", "{event}")];
    const rule = await giftRule(channel, [play(old)]);
    const replace = (alert: Json, by: Json, revision: number): Promise<Json> => call(channel, "DELETE", `/alerts/${String(alert.id)}`,
      { ...identity(alert), rules: [{ id: rule.id, expected_revision: revision, expected_record_id: rule.record_id,
        replacement_alert_id: by.id, replacement_expected_record_id: by.record_id }] });
    expect(await effectOf(channel, () => replace(old, next, 1))).toEqual(KEPT);
    expect(await effectOf(channel, () => replace(next, plain, 2))).toEqual(LOST);
  });

  it("follows an import and taking it back", async () => {
    const channel = await giftChannel();
    const without = await exportOf(channel);
    const alert = await alertWith(channel, "Geschenk", TEXT);
    await giftRule(channel, [play(alert)]);
    const file = await exportOf(channel);
    const load = async (body: Json): Promise<void> => { expect((await importInto(channel, body)).status).toBe(200); };
    expect(await effectOf(channel, () => load(without))).toEqual(LOST);
    expect(await effectOf(channel, () => load(file))).toEqual(GAINED);
    expect(await effectOf(channel, () => load(without))).toEqual(LOST);
    const seq = await lastSeq(channel);
    expect(await effectOf(channel, () => restore(channel, seq))).toEqual(GAINED);
  });

  it("follows the restore of an alert and of a deleted rule", async () => {
    const channel = await giftChannel();
    const alert = await alertWith(channel, "Geschenk", TEXT);
    const rule = await giftRule(channel, [play(alert)]);
    await saveAlert(channel, alert, "{event}");
    const changed = await lastSeq(channel);
    expect(await effectOf(channel, () => restore(channel, changed))).toEqual(GAINED);
    const deleted = await remove(channel, "/rules", rule);
    expect(await effectOf(channel, () => restore(channel, deleted))).toEqual(GAINED);
  });
});

describe("sub rules that also take gifts", () => {
  it("count for gifts, although their own notices are needed anyway", async () => {
    const channel = await giftChannel();
    const alert = await alertWith(channel, "Sub", TEXT);
    const needs = (): Promise<boolean> => runInDurableObject(env.CHANNEL.getByName(channel.id),
      (instance: unknown) => (instance as { giftsNeedRecipient(): boolean }).giftsNeedRecipient());
    let rule = await newRule(channel, [play(alert)], { event_type: SUB, name: "Sub", include_gifts: false });
    expect(await needs()).toBe(false);
    rule = await save(channel, rule, [play(alert)], { include_gifts: true });
    expect(await needs()).toBe(true);
    await save(channel, rule, [play(alert)], { include_gifts: true, enabled: false });
    expect(await needs()).toBe(false);
  });
});

describe("what the need leaves alone", () => {
  const SNAPSHOT = JSON.stringify({ generation: 4, done_at: 1 });
  const enable = (channel: Channel, enabled: string[]): Promise<unknown> => channel.rpc.setEventSubState!({ ids: enabled,
    enabledTypesById: Object.fromEntries(enabled.map((type) => [type, type])) });
  /** The way of a real reconciliation. */
  const reconcile = async (channel: Channel, enabled: string[]): Promise<void> => {
    const lease = await channel.rpc.beginEventSubReconcile!() as { generation: number; leaseId: string };
    expect(await channel.rpc.persistEventSubState!(lease.generation, { ids: enabled,
      enabledTypesById: Object.fromEntries(enabled.map((type) => [type, type])) })).toBe(true);
    await channel.rpc.endEventSubReconcile!(lease.leaseId, true);
  };
  const revoke = (channel: Channel): Promise<unknown> => channel.rpc.onRevocation!(NOTICE, "1",
    { broadcaster_user_id: channel.id, user_id: channel.id }, "notification_failures_exceeded", NOTICE);
  const keep = (channel: Channel): Promise<Json[]> =>
    sql(channel, "INSERT INTO kv (key, value) VALUES ('sub_snapshot', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", SNAPSHOT);

  it("keeps the snapshot of the subs", async () => {
    const channel = await giftChannel();
    const alert = await alertWith(channel, "Geschenk", "{event}");
    await keep(channel);
    const rule = await giftRule(channel, [play(alert)], { text_override: TEXT });
    expect(await kv(channel, "sub_snapshot")).toBe(SNAPSHOT);
    await enable(channel, await types(channel));
    expect(await kv(channel, "sub_snapshot")).toBe(SNAPSHOT);
    expect(await revoke(channel)).toBe("handled");
    expect(await kv(channel, "sub_snapshot")).toBe(SNAPSHOT);
    await enable(channel, await types(channel));
    const lease = await channel.rpc.beginEventSubReconcile!() as { generation: number; leaseId: string };
    expect(await channel.rpc.noteSubscriptionCoverageFailures!(lease.generation, [NOTICE])).toBe(true);
    await channel.rpc.endEventSubReconcile!(lease.leaseId, true);
    expect(await kv(channel, "sub_snapshot")).toBe(SNAPSHOT);
    await remove(channel, "/rules", rule);
    expect(await kv(channel, "sub_snapshot")).toBe(SNAPSHOT);
  });

  it("keeps the snapshot through reconciliations for a gift rule alone", async () => {
    const channel = await giftChannel();
    const alert = await alertWith(channel, "Geschenk", TEXT);
    const before = await types(channel);
    await reconcile(channel, before);
    await keep(channel);
    await giftRule(channel, [play(alert)]);
    await reconcile(channel, await types(channel));
    expect(await kv(channel, "sub_snapshot")).toBe(SNAPSHOT);
    await reconcile(channel, before);
    expect(await kv(channel, "sub_snapshot")).toBe(SNAPSHOT);
  });

  it("gives the snapshot up when a sub rule joins a gift rule that already has the notices", async () => {
    const channel = await giftChannel();
    const alert = await alertWith(channel, "Geschenk", TEXT);
    await giftRule(channel, [play(alert)]);
    await reconcile(channel, await types(channel));
    await keep(channel);
    await newRule(channel, [play(alert)], { event_type: SUB, name: "Sub" });
    const dropped = JSON.parse((await kv(channel, "sub_snapshot"))!) as Json;
    expect(dropped).toMatchObject({ generation: 5, baseline_stale: true });
    expect(dropped).not.toHaveProperty("done_at");
    await reconcile(channel, await types(channel));
    expect(JSON.parse((await kv(channel, "sub_snapshot"))!)).toMatchObject({ generation: 6, baseline_stale: true });
  });

  it("still gives the snapshot up when a sub rule loses the notices", async () => {
    const channel = await giftChannel();
    const alert = await alertWith(channel, "Sub", TEXT);
    await newRule(channel, [play(alert)], { event_type: SUB, name: "Sub", include_gifts: true });
    await enable(channel, await types(channel));
    await keep(channel);
    expect(await revoke(channel)).toBe("handled");
    expect(JSON.parse((await kv(channel, "sub_snapshot"))!)).toMatchObject({ generation: 5, baseline_stale: true });
  });

  it("takes no slot for chat", async () => {
    const channel = await giftChannel();
    const alert = await alertWith(channel, "Geschenk", TEXT);
    const before = await channel.rpc.chatRuleState!();
    await giftRule(channel, [play(alert)]);
    expect(await types(channel)).toContain(NOTICE);
    expect(await types(channel)).not.toContain("channel.chat.message");
    expect(await channel.rpc.chatRuleState!()).toEqual(before);
    expect(before).toMatchObject({ enabled: false });
    expect(await directory().chatSlotCommitted(channel.id)).toBe(false);
  });
});

describe("damaged rows", () => {
  it("do not stop the question for the types", async () => {
    const channel = await giftChannel();
    const alert = await alertWith(channel, "Geschenk", TEXT);
    const rule = await giftRule(channel, [play(alert)]);
    const without = (await types(channel)).filter((type) => type !== NOTICE);
    for (const doc of ["{kaputt", "", "null", "[]", "7"]) {
      await sql(channel, "UPDATE alert SET doc = ? WHERE id = ?", doc, alert.id as number);
      expect(await types(channel), doc).toEqual(without);
    }
    await sql(channel, "DELETE FROM alert WHERE id = ?", alert.id as number);
    expect(await types(channel)).toEqual(without);
    for (const [always, choices] of [["{", "{"], ["null", "[null, 3]"], ["[null, {\"type\":\"alert\"}, {\"type\":\"topfi\",\"fallback_alert_id\":{}}]", "[{\"weight_pct\":100}]"]]) {
      await sql(channel, "UPDATE rule SET always_actions = ?, choices = ? WHERE id = ?", always!, choices!, rule.id as number);
      expect(await types(channel), always).toEqual(expect.arrayContaining(["stream.online", "stream.offline"]));
    }
  });
});

describe("migration 12", () => {
  it("asks before the later columns are there, also with a damaged alert", async () => {
    const channel = await giftChannel();
    const alert = await alertWith(channel, "Geschenk", TEXT);
    await giftRule(channel, [play(alert)]);
    for (const doc of [null, "{kaputt"]) {
      if (doc !== null) await sql(channel, "UPDATE alert SET doc = ? WHERE id = ?", doc, alert.id as number);
      await channel.rpc.installVersion11RuleFixtureForTest!([{ event_type: "channel.subscribe", position: 0, name: "Sonst",
        is_fallback: true, conditions: { v: 1, all: [] }, always_actions: [{ type: "ignore", count_as: null }], choices: [] }]);
      expect((await types(channel)).includes(NOTICE)).toBe(doc === null);
      await channel.rpc.runMigrationsForTest!(false);
      expect((await types(channel)).includes(NOTICE)).toBe(doc === null);
    }
  });
});

describe("ruleUsesPlaceholder", () => {
  const ask = (channel: Channel, rule: Json, ...names: string[]): Promise<boolean> =>
    runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) =>
      ruleUsesPlaceholder({ sql: state.storage.sql }, rule as Parameters<typeof ruleUsesPlaceholder>[1], names));

  it("asks for exactly the given names", async () => {
    const channel = await addChannel();
    const rule = { text_override: "an {recipient_name} {RECIPIENT }", always_actions: [], choices: [] };
    expect(await ask(channel, rule, "recipient")).toBe(false);
    expect(await ask(channel, { ...rule, text_override: "{RECIPIENT}" }, "recipient")).toBe(true);
    expect(await ask(channel, { ...rule, text_override: "{upgrade_kind}" }, "previous_tier", "upgrade_kind")).toBe(true);
    expect(await ask(channel, { ...rule, text_override: null, choices: [{ weight_pct: 0, actions: [chat("{recipient}")] }] }, "recipient")).toBe(true);
  });
});
