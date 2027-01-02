import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChannelObject } from "../../src/channel";
import { handleRequest } from "../../src/index";
import { SCENE_RULE_LIMIT, SCENE_RULE_TYPES, type SceneContent, type SceneRule } from "../../src/shared/overlays";
import { RULE_EVENT_TYPES } from "../../src/shared/types";
import { cleanupDeliveryTests, setup as deliverySetup } from "./delivery-fixtures";
import { addOverlay, openPage, placeAlert, type TestOverlay } from "./overlays-fixtures";
import {
  addChannel, addManager, call, chat, directory, documentWith, identity, lastSeq, manageChannels, newAlert, newRule, person, play, remove,
  save as saveRule, send, snapshot, sockets, sql, testEnv, type Channel, type Json, type Person
} from "./restore-fixtures";
import { newWidget, withoutReconciliation } from "./widget-fixtures";

// `rules` in `PUT /overlays/:key/content`: the rule of an alert comes with the place of that alert, or not at all.

manageChannels();
withoutReconciliation();
afterEach(cleanupDeliveryTests);

const MAIN_SIZE = { w: 1_920, h: 1_080 };
const RAID = "channel.raid";

const meant = ({ id, record_id }: Json, more: Json = {}): Json => ({ id, record_id, ...more });
const ruleFor = (alert: Json, more: Json = {}): Json =>
  ({ record_id: crypto.randomUUID(), event_type: RAID, name: "Bei Raid", alert: meant(alert), ...more });

async function put(channel: Channel, key: string, body: unknown, by: Person = channel): Promise<{ status: number; body: Json | null }> {
  const response = await send(channel, "PUT", `/overlays/${key}/content`, body, by);
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) as Json : null };
}
const DONE = { status: 204, body: null };
const refused = (status: number, error: string, rule: Json, more: Json = {}): unknown =>
  ({ status, body: { error, kind: "rule", record_id: rule.record_id, ...more } });
const invalid = (field: string, code: string, more: Json = {}): unknown =>
  ({ status: 400, body: { error: "validation_failed", fields: [{ field, code }], ...more } });

/** An alert that is in no scene, as the window „Hinzufügen“ creates it. */
const looseAlert = (channel: Channel, name = "Neu"): Promise<Json> =>
  call(channel, "POST", "/alerts", { name, doc: documentWith(null), expected_revision: 0 });
const rulesOf = async (channel: Channel, type = RAID): Promise<Json[]> =>
  (await call(channel, "GET", `/rules?event_type=${type}`)).rules as Json[];
const ruleRow = (channel: Channel, { record_id }: Json): Promise<Json[]> =>
  sql(channel, "SELECT * FROM rule WHERE record_id = ?", record_id as string);
/** Everything a save can change. */
const everything = async (channel: Channel): Promise<unknown> => {
  const tables = ["overlay", "overlay_alert", "widget", "widget_place", "widget_live", "widget_live_overlay"];
  return [await snapshot(channel), ...await Promise.all(tables.map((table) => sql(channel, `SELECT * FROM ${table}`)))];
};
const entriesAfter = (channel: Channel, seq: number | null): Promise<Json[]> => sql(channel,
  `SELECT entry.seq, entry.action, entry.actor_id, element.element_kind AS kind, element.element_key AS key, element.element_name AS name,
     element.summary, element.before FROM change_entry AS entry
   JOIN change_element AS element ON element.seq = entry.seq WHERE entry.seq > ? ORDER BY element.id`, seq ?? 0);
/** As many rules of this type as there can be, but for `left`. */
async function fillRules(channel: Channel, type: string, left: number): Promise<void> {
  const missing = 100 - left - (await rulesOf(channel, type)).length;
  await sql(channel, `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
    INSERT INTO rule (event_type, position, enabled, name, conditions, cooldown_s, cooldown_scope, always_actions, choices, updated_at, record_id)
    SELECT ?, 1000 + i, 0, 'Voll ' || i, '{"v":1,"all":[]}', 0, 'rule', '[]', '[]', 1, 'voll-' || i FROM n`, missing, type);
}

interface Stage { channel: Channel; irl: TestOverlay; alert: Json }
/** „Neu“ is in no scene yet. */
async function stage(): Promise<Stage> {
  const channel = await addChannel();
  return { channel, irl: await addOverlay(channel.id), alert: await looseAlert(channel) };
}

describe("Regel zum Alert der Szene", () => {
  it("entsteht leer, eingeschaltet, mit der genannten Kennung und vor „Sonst“", async () => {
    const { channel, irl, alert } = await stage();
    const rule = ruleFor(alert, { name: "  Bei Raid " });
    await newRule(channel, [play(alert)], { event_type: RAID, name: "Darüber" });
    expect(await put(channel, irl.key, { alerts: [meant(alert, { placed: true })], rules: [rule] })).toEqual(DONE);
    const rules = await rulesOf(channel);
    expect(rules.map(({ name, position }) => [name, position])).toEqual([["Darüber", 0], ["Bei Raid", 1], ["Sonst", 2]]);
    expect(rules[1]).toMatchObject({ record_id: rule.record_id, event_type: RAID, enabled: true, is_fallback: false, include_gifts: false,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", priority: 0, always_actions: [],
      choices: [play(alert)], tts_user_text: null, revision: 1 });
    expect(await sql(channel, 'SELECT "on" FROM overlay_alert WHERE overlay = ? AND alert_record_id = ?', irl.key, alert.record_id as string))
      .toEqual([{ on: 1 }]);
  });

  it("ist dieselbe wie über `POST /rules`, mit denselben Folgen", async () => {
    const type = "channel.hype_train.end";
    const results: unknown[] = [];
    for (const way of ["scene", "rules"] as const) {
      const channel = await addChannel();
      const alert = await newAlert(channel, "Neu");
      // Nothing of these types plays yet, so the channel needs them anew.
      await sql(channel, "UPDATE rule SET always_actions = '[]', choices = '[]' WHERE event_type IN (?, 'alertwerk.sub')", type);
      const needs = (): Promise<string[]> => runInDurableObject(env.CHANNEL.getByName(channel.id), (object: unknown) =>
        (object as { eventSubTypes(): string[] }).eventSubTypes());
      const before = await needs();
      expect(before).not.toContain(type);
      expect(before).not.toContain("channel.subscribe");
      const prototype = ChannelObject.prototype as unknown as Record<"queueEventSubReconcile" | "invalidateRuleCache", () => Promise<void>>;
      const reconcile = vi.mocked(prototype.queueEventSubReconcile);
      const baseline = vi.spyOn(ChannelObject.prototype as unknown as { invalidateSubSnapshotBaselineInTransaction(now: number): void },
        "invalidateSubSnapshotBaselineInTransaction");
      const cache = vi.spyOn(prototype, "invalidateRuleCache");
      reconcile.mockClear();
      for (const event_type of [type, "alertwerk.sub"]) {
        if (way === "rules") await newRule(channel, [play(alert)], { event_type, name: "Neue Regel" });
        else expect(await put(channel, "main", { rules: [ruleFor(alert, { event_type, name: "Neue Regel" })] })).toEqual(DONE);
      }
      const rows = await sql(channel, `SELECT event_type, position, enabled, name, conditions, text_override, cooldown_s, cooldown_scope,
        priority, is_fallback, always_actions, choices, needs_remote, tts_user_text, include_gifts, revision, is_legacy_fallback
        FROM rule WHERE event_type IN (?, 'alertwerk.sub') ORDER BY event_type, position`, type);
      results.push({ needs: await needs(), rows, calls: [reconcile.mock.calls.length, baseline.mock.calls.length, cache.mock.calls.length],
        chat: await channel.rpc.chatRuleState!() });
      baseline.mockRestore();
      cache.mockRestore();
    }
    expect(results[0]).toEqual(results[1]);
    expect(results[0]).toMatchObject({ needs: expect.arrayContaining([type, "channel.subscribe"]), calls: [2, 1, 2] });
  });

  it("nimmt jede Art außer Chatnachricht und Test", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Neu");
    expect(RULE_EVENT_TYPES.filter((type) => !(SCENE_RULE_TYPES as readonly string[]).includes(type)))
      .toEqual(["channel.chat.message", "alertwerk.test"]);
    for (const event_type of SCENE_RULE_TYPES) {
      const rule = ruleFor(alert, { event_type });
      expect(await put(channel, "main", { rules: [rule] }), event_type).toEqual(DONE);
      expect(await ruleRow(channel, rule)).toMatchObject([{ event_type }]);
    }
  });

  it("braucht keine weitere Änderung, wenn der Alert schon hier an ist; zwei für denselben Alert gehen", async () => {
    const { channel, irl, alert } = await stage();
    await placeAlert(channel.id, irl.key, alert.id as number);
    const [first, second] = [ruleFor(alert, { name: "Eins" }), ruleFor(alert, { name: "Zwei" })];
    const seq = await lastSeq(channel);
    expect(await put(channel, irl.key, { rules: [first, second] })).toEqual(DONE);
    expect((await rulesOf(channel)).map(({ name, position }) => [name, position])).toEqual([["Eins", 0], ["Zwei", 1], ["Sonst", 2]]);
    expect((await entriesAfter(channel, seq)).map(({ action, kind, key }) => [action, kind, key]))
      .toEqual([["create", "rule", first.record_id], ["create", "rule", second.record_id]]);
  });

  it("dürfen Besitzer, Manager und Admin anlegen, Fremde nicht", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Neu");
    for (const by of [channel, await addManager(channel), await person("9001", "super_admin")]) {
      expect(await put(channel, "main", { rules: [ruleFor(alert)] }, by)).toEqual(DONE);
    }
    expect((await put(channel, "main", { rules: [ruleFor(alert)] }, await person("9002", "fremd"))).status).toBe(404);
    expect(await rulesOf(channel)).toHaveLength(4);
  });

  it("antwortet neben `shown: \"auto\"` wie sonst", async () => {
    const { channel, irl, alert } = await stage();
    const words = await newWidget(channel);
    await channel.rpc.setEventSubSyncStatus!({ status: "failed" });
    const rule = ruleFor(alert);
    expect(await put(channel, irl.key, { alerts: [meant(alert, { placed: true })], rules: [rule],
      widgets: [meant(words, { placed: true, shown: "auto" })] }))
      .toEqual({ status: 200, body: { not_shown: [{ id: words.id, record_id: words.record_id, reason: "chat_unavailable" }] } });
    expect(await ruleRow(channel, rule)).toHaveLength(1);
  });
});

describe("Verlauf", () => {
  it("hat einen Eintrag für die Szene und je Regel einen eigenen", async () => {
    const { channel, irl, alert } = await stage();
    const other = await looseAlert(channel, "Zweiter");
    const rules = [ruleFor(alert), ruleFor(other, { event_type: "channel.follow", name: "Bei Follow" })];
    const seq = await lastSeq(channel);
    await put(channel, irl.key, { size: { from: { w: irl.w, h: irl.h }, to: { w: 720, h: 1_280 } },
      alerts: [meant(alert, { placed: true }), meant(other, { placed: true })], rules });
    const entries = await entriesAfter(channel, seq);
    expect(entries.map(({ action, kind, key }) => [action, kind, key])).toEqual([["update", "overlay", irl.key],
      ["update", "alert", alert.record_id], ["update", "alert", other.record_id],
      ["create", "rule", rules[0]!.record_id], ["create", "rule", rules[1]!.record_id]]);
    expect(entries.map((entry) => (entry.seq as number) - seq)).toEqual([1, 1, 1, 2, 3]);
    expect(entries.slice(3)).toMatchObject([{ actor_id: channel.id, name: "Bei Raid", before: null, summary: JSON.stringify({ event_type: RAID }) },
      { name: "Bei Follow", before: null }]);
    expect((await call(channel, "GET", `/changes/${String(seq + 2)}`)).elements).toMatchObject([{ before: null, available: true }]);
    // What was created cannot be taken back.
    expect(await call(channel, "POST", "/changes/restore/plan", { seqs: [seq + 2] })).toMatchObject({ applicable: false });
  });

  it.each(["rule", "alert"])("lässt sich der Eintrag „%s“ nicht schreiben, ist nichts geändert", async (kind) => {
    const { channel, irl, alert } = await stage();
    await sql(channel, `CREATE TRIGGER no_history BEFORE INSERT ON change_element WHEN NEW.element_kind = '${kind}'
      BEGIN SELECT RAISE(ABORT, 'no'); END`);
    const before = await everything(channel);
    expect(await put(channel, irl.key, { alerts: [meant(alert, { placed: true })], rules: [ruleFor(alert)] }))
      .toEqual({ status: 500, body: { error: "change_log_failed" } });
    expect(await everything(channel)).toEqual(before);
  });
});

describe("alles oder nichts", () => {
  it("verlangt den Alert nach diesem Auftrag hier und an", async () => {
    const { channel, irl, alert } = await stage();
    const rule = ruleFor(alert);
    const before = await everything(channel);
    const off = refused(409, "rule_alert_off", rule);
    expect(await put(channel, irl.key, { rules: [rule] })).toEqual(off);
    expect(await put(channel, irl.key, { alerts: [meant(alert, { placed: true, on: false })], rules: [rule] })).toEqual(off);
    expect(await everything(channel)).toEqual(before);

    // In another scene it does not count.
    await placeAlert(channel.id, "main", alert.id as number);
    expect(await put(channel, irl.key, { rules: [rule] })).toEqual(off);
    await placeAlert(channel.id, irl.key, alert.id as number, { on: false });
    expect(await put(channel, irl.key, { rules: [rule] })).toEqual(off);
    await placeAlert(channel.id, irl.key, alert.id as number);
    const on = await everything(channel);
    expect(await put(channel, irl.key, { alerts: [meant(alert, { placed: false })], rules: [rule] })).toEqual(off);
    expect(await put(channel, irl.key, { alerts: [meant(alert, { on: false })], rules: [rule] })).toEqual(off);
    expect(await everything(channel)).toEqual(on);
  });

  it("verlangt den genannten Alert, auch wenn die Nummer neu vergeben ist oder es ihn nicht mehr gibt", async () => {
    const { channel, irl, alert } = await stage();
    await remove(channel, "/alerts", alert);
    const gone = ruleFor(alert);
    expect(await put(channel, irl.key, { rules: [gone] })).toEqual(refused(409, "record_identity_conflict", gone));
    const next = await looseAlert(channel, "Nachfolger");
    expect(next.id).toBe(alert.id);
    const before = await everything(channel);
    const rule = ruleFor(alert);
    expect(await put(channel, irl.key, { alerts: [meant(next, { placed: true })], rules: [rule] }))
      .toEqual(refused(409, "record_identity_conflict", rule));
    expect(await everything(channel)).toEqual(before);
  });

  it("scheitert an der Grenze bei der zweiten von zwei Regeln, ist auch die erste nicht da", async () => {
    const { channel, irl, alert } = await stage();
    await fillRules(channel, RAID, 1);
    const [first, second] = [ruleFor(alert), ruleFor(alert)];
    const before = await everything(channel);
    expect(await put(channel, irl.key, { size: { from: { w: irl.w, h: irl.h }, to: { w: 720, h: 1_280 } },
      alerts: [meant(alert, { placed: true })], rules: [first, second] })).toEqual(refused(409, "rule_limit", second));
    expect(await everything(channel)).toEqual(before);
    // Each type has its own limit, and the last place can still be taken.
    expect(await put(channel, irl.key, { alerts: [meant(alert, { placed: true })], rules: [first, { ...second, event_type: "channel.follow" }] }))
      .toEqual(DONE);
  });

  it("hält ein Widget ohne Chat auch die Regel auf", async () => {
    const { channel, irl, alert } = await stage();
    const words = await newWidget(channel);
    await channel.rpc.setEventSubSyncStatus!({ status: "failed" });
    const before = await everything(channel);
    expect(await put(channel, irl.key, { alerts: [meant(alert, { placed: true })], rules: [ruleFor(alert)],
      widgets: [meant(words, { placed: true, shown: true })] }))
      .toEqual({ status: 409, body: { error: "chat_unavailable", kind: "widget", id: words.id } });
    expect(await everything(channel)).toEqual(before);
  });
});

describe("keine Regel zweimal", () => {
  it("derselbe Auftrag noch einmal ergibt eine Regel und einen Eintrag", async () => {
    const { channel, irl, alert } = await stage();
    const body = { alerts: [meant(alert, { placed: true })], rules: [ruleFor(alert)] };
    const seq = await lastSeq(channel);
    expect(await put(channel, irl.key, body)).toEqual(DONE);
    const after = await everything(channel);
    expect(await put(channel, irl.key, body)).toEqual(DONE);
    expect(await everything(channel)).toEqual(after);
    expect((await entriesAfter(channel, seq)).filter(({ action }) => action === "create")).toHaveLength(1);
  });

  it("zwei gleiche Aufträge zugleich ebenso", async () => {
    const { channel, irl, alert } = await stage();
    const body = { alerts: [meant(alert, { placed: true })], rules: [ruleFor(alert)] };
    expect(await Promise.all([put(channel, irl.key, body), put(channel, irl.key, body)])).toEqual([DONE, DONE]);
    expect(await ruleRow(channel, body.rules[0]!)).toHaveLength(1);
  });

  it("ist sie schon da, zählt weder die Grenze noch, ob der Alert hier noch an ist, und was jemand an ihr geändert hat, bleibt", async () => {
    const { channel, irl, alert } = await stage();
    const rule = ruleFor(alert);
    await put(channel, irl.key, { alerts: [meant(alert, { placed: true })], rules: [rule] });
    const made = (await rulesOf(channel)).find(({ record_id }) => record_id === rule.record_id)!;
    await saveRule(channel, made, [play(alert, 50), play(alert, 50)], { name: "Umbenannt", enabled: false });
    await fillRules(channel, RAID, 0);
    await placeAlert(channel.id, irl.key, alert.id as number, { on: false });
    const before = await everything(channel);
    expect(await put(channel, irl.key, { rules: [rule] })).toEqual(DONE);
    expect(await everything(channel)).toEqual(before);
  });

  it("eine gelöschte kommt nicht zurück", async () => {
    const { channel, irl, alert } = await stage();
    const rule = ruleFor(alert);
    const body = { alerts: [meant(alert, { placed: true })], rules: [rule] };
    await put(channel, irl.key, body);
    await remove(channel, "/rules", (await rulesOf(channel)).find(({ record_id }) => record_id === rule.record_id)!);
    const before = await everything(channel);
    expect(await put(channel, irl.key, body)).toEqual(refused(409, "record_identity_conflict", rule));
    expect(await everything(channel)).toEqual(before);
  });

  it("dieselbe Kennung mit anderer Art oder anderem Alert lehnt ab", async () => {
    const { channel, irl, alert } = await stage();
    const other = await looseAlert(channel, "Anderer");
    const rule = ruleFor(alert);
    const alerts = [meant(alert, { placed: true }), meant(other, { placed: true })];
    await put(channel, irl.key, { alerts, rules: [rule] });
    const before = await everything(channel);
    for (const changed of [{ event_type: "channel.follow" }, { alert: meant(other) }]) {
      expect(await put(channel, irl.key, { alerts, rules: [{ ...rule, ...changed }] })).toEqual(refused(409, "record_identity_conflict", rule));
    }
    const made = (await rulesOf(channel)).find(({ record_id }) => record_id === rule.record_id)!;
    await saveRule(channel, made, [play(other)]);
    expect(await put(channel, irl.key, { alerts, rules: [rule] })).toEqual(refused(409, "record_identity_conflict", rule));
    expect(before).not.toEqual(await everything(channel));
    expect(await rulesOf(channel)).toHaveLength(2);
  });
});

describe("Anfrage", () => {
  it("lehnt ab, was nicht passt", async () => {
    const { channel, alert } = await stage();
    await placeAlert(channel.id, "main", alert.id as number);
    const before = await everything(channel);
    const rule = ruleFor(alert);
    const cases: Array<[unknown, string, string]> = [
      [{}, "rules", "array_required"], [Array.from({ length: SCENE_RULE_LIMIT + 1 }, () => ruleFor(alert)), "rules", "scene_rule_limit"],
      [[null], "rules[0]", "object_required"], [[{ ...rule, enabled: false }], "rules[0].enabled", "unknown_key"],
      [[{ ...rule, conditions: { v: 1, all: [] } }], "rules[0].conditions", "unknown_key"],
      [[{ ...rule, record_id: "x" }], "rules[0].record_id", "uuid"],
      [[{ ...rule, record_id: `a${String(rule.record_id).slice(1).toUpperCase()}` }], "rules[0].record_id", "uuid"],
      [[rule, { ...rule, event_type: "channel.follow" }], "rules[1].record_id", "duplicate"],
      [[{ ...rule, event_type: "channel.chat.message" }], "rules[0].event_type", "event_type"],
      [[{ ...rule, event_type: "alertwerk.test" }], "rules[0].event_type", "event_type"],
      [[{ ...rule, event_type: "stream.online" }], "rules[0].event_type", "event_type"],
      [[{ ...rule, alert: alert.id }], "rules[0].alert", "shape"], [[{ ...rule, alert: { id: alert.id } }], "rules[0].alert", "shape"],
      [[{ ...rule, alert: { ...meant(alert), id: 0 } }], "rules[0].alert", "shape"],
      [[{ ...rule, alert: { ...meant(alert), name: "x" } }], "rules[0].alert", "shape"]
    ];
    for (const [rules, field, code] of cases) expect(await put(channel, "main", { rules }), `${field} ${code}`).toEqual(invalid(field, code));
    for (const name of ["", "  ", "x".repeat(81), 7]) {
      expect(await put(channel, "main", { rules: [ruleFor(alert, { event_type: "channel.follow" }), { ...rule, name }] }))
        .toEqual(invalid("rules[1].name", "text", { kind: "rule", record_id: rule.record_id }));
    }
    expect(await put(channel, "main", { rules: [] })).toEqual(DONE);
    expect(await everything(channel)).toEqual(before);
  });

  it("der größte gültige Auftrag passt samt zehn Regeln hinein", async () => {
    const { channel, irl } = await stage();
    const missing = 100 - ((await call(channel, "GET", "/alerts")).alerts as Json[]).length;
    for (let index = 0; index < missing; index += 1) await looseAlert(channel, `Alert ${String(index)}`);
    const all = (await call(channel, "GET", "/alerts")).alerts as Json[];
    const far = -1 / 7;
    const long = { from: -0.000_001_234_567_890_123_456_7, to: far };
    // Each character of such a name takes six in JSON.
    const rules = all.slice(0, SCENE_RULE_LIMIT).map((alert) => ruleFor(alert, { name: "\u0001".repeat(80),
      event_type: "channel.channel_points_custom_reward_redemption.add" }) as SceneRule);
    const body = { alerts: all.map(({ id, record_id }) => ({ id: id as number, record_id: record_id as string, placed: true, on: true,
      x: long, y: long, sw: { from: long.from, to: 100 / 3 } })), rules } satisfies SceneContent;
    // What else can be in it fills the request up to its limit.
    const padding = { widgets: Array.from({ length: 20 }, (_, index) => ({ id: index + 1, record_id: "0".repeat(36), placed: true as const,
      content: { from: "", settings: { text: "x".repeat(16_000) } } })) } satisfies SceneContent;
    expect(await put(channel, irl.key, { ...body, ...padding })).toMatchObject({ status: 404, body: { error: "widget_not_found" } });
    expect(await put(channel, irl.key, body)).toEqual(DONE);
    expect(await rulesOf(channel, "channel.channel_points_custom_reward_redemption.add")).toHaveLength(11);
  });
});

describe("was spielt", () => {
  /** A channel where a cheer plays „Ziele“ by „Sonst“, which is on in the first scene, and a new alert that is nowhere. */
  async function playing() {
    const test = await deliverySetup();
    await test.instance.setDeliveryOverlaysForTest(null);
    const owner = await person(test.channelId, `regel_${test.channelId}`.slice(0, 25));
    await directory().addChannel({ broadcasterId: owner.id, login: owner.login, displayName: owner.login, createdBy: owner.id });
    const channel: Channel = { ...owner, rpc: test.stub as unknown as Channel["rpc"] };
    const old = await call(channel, "GET", `/alerts/${String(test.alertId)}`);
    const alert = await looseAlert(channel);
    const main = await test.connect();
    /** What a cheer plays now, to its end. */
    const plays = async (id: string): Promise<unknown> => {
      await test.enqueue(id);
      await test.deliver(main);
      expect(await test.row(id)).toMatchObject({ status: "playing" });
      await test.report(main, "done", main.alerts().at(-1)!);
      return (await test.render(id)).alert_record_id;
    };
    return { ...test, channel, old, alert, main, plays };
  }
  const cheer = (alert: Json): Json => ruleFor(alert, { event_type: "channel.cheer", name: "Bei Cheer" });

  it("bis zum Speichern der Alert aus „Sonst“, danach der neue; was schon wartet, bleibt bei seinem", async () => {
    const { channel, old, alert, main, plays, enqueue, deliver, render } = await playing();
    expect(await plays("vorher")).toBe(old.record_id);
    await enqueue("wartet");
    expect(await put(channel, "main", { alerts: [meant(alert, { placed: true })], rules: [cheer(alert)] })).toEqual(DONE);
    await deliver(main);
    expect((await render("wartet")).alert_record_id).toBe(old.record_id);
    await sql(channel, "UPDATE event SET status = 'done', deadline_at = NULL");
    expect(await plays("danach")).toBe(alert.record_id);
  });

  it("scheitert der Auftrag an der Grenze, spielt weiter der alte, und keine Seite erfährt etwas", async () => {
    const { channel, old, alert, main, plays, settle } = await playing();
    await fillRules(channel, "channel.cheer", 0);
    await settle(main);
    const [before, messages] = [await everything(channel), main.messages.filter(({ t }) => t !== "pong").length];
    const rule = cheer(alert);
    expect(await put(channel, "main", { size: { from: MAIN_SIZE, to: { w: 1_080, h: 1_080 } },
      alerts: [meant(alert, { placed: true }), meant(old, { placed: false })], rules: [rule] })).toEqual(refused(409, "rule_limit", rule));
    expect(await everything(channel)).toEqual(before);
    await settle(main);
    expect(main.messages.filter(({ t }) => t !== "pong")).toHaveLength(messages);
    expect(await plays("danach")).toBe(old.record_id);
  });

  it("wird der Eintrag der Szene zurückgeholt, bleibt die Regel, und das Ereignis steht mit `no_scene` da", async () => {
    const { channel, alert, main, enqueue, deliver, row, render } = await playing();
    const seq = await lastSeq(channel);
    const rule = cheer(alert);
    await put(channel, "main", { alerts: [meant(alert, { placed: true })], rules: [rule] });
    const seqs = [seq + 1];
    const { plan_id } = await call(channel, "POST", "/changes/restore/plan", { seqs });
    await call(channel, "POST", "/changes/restore", { seqs, plan_id });
    expect((await call(channel, "GET", `/alerts/${String(alert.id)}`)).places).toEqual([]);
    expect(await ruleRow(channel, rule)).toMatchObject([{ enabled: 1, revision: 1 }]);
    await enqueue("danach");
    await deliver(main);
    expect(await row("danach")).toMatchObject({ status: "expired" });
    expect(await render("danach")).toMatchObject({ reason: "no_scene" });
    const [event] = (await call(channel, "GET", "/events?limit=1")).events as Json[];
    expect(event).toMatchObject({ status: "expired" });
    expect(JSON.stringify(await call(channel, "GET", `/events/${String(event!.seq)}`))).toContain("no_scene");
  });
});

describe("`POST /rules` daneben", () => {
  it("vergibt weiter eine eigene Kennung und nimmt keine an", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Neu");
    const made = await newRule(channel, [play(alert, 100, chat("Danke"))], { event_type: RAID });
    expect(made).toMatchObject({ record_id: expect.any(String), revision: 1 });
    const response = await send(channel, "POST", "/rules", { ...made, ...identity(made), expected_revision: 0 });
    expect(response.status).toBe(400);
  });
});

// The page of a scene that only watches: nothing of a rule reaches it.
it("eine Regel allein schickt keiner Seite etwas", async () => {
  const { channel, irl, alert } = await stage();
  await placeAlert(channel.id, irl.key, alert.id as number);
  const page = await openPage((request) => handleRequest(request, testEnv), irl.token, { caps: ["widgets"] });
  sockets.add(page.socket);
  await page.settle();
  await channel.rpc.drainBackgroundWorkForTest!();
  await page.settle();
  page.messages.length = 0;
  expect(await put(channel, irl.key, { rules: [ruleFor(alert)] })).toEqual(DONE);
  await channel.rpc.drainBackgroundWorkForTest!();
  await page.settle();
  expect(page.messages).toEqual([]);
});
