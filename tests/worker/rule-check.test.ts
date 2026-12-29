import { env } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runInDurableObject } from "cloudflare:test-internal";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeActor } from "../../src/shared/changes";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { createSessionCookie } from "../../src/crypto";
import { fixtureFor, mergeFixtureFields, testFixture } from "../../src/fixtures";
import { eventPlaceholders } from "../../src/events";
import { concreteSubType } from "../../src/shared/subscription";
import { fieldsForRuleEvent } from "../../src/shared/catalog";
import { ruleTestFields, testPlaceholders } from "../../src/dashboard/rules/rule-test-fields";
import { ruleTestValues } from "../../src/dashboard/rules/rule-test-values";
import type { RuleCondition } from "../../src/shared/types";
import { actorHeaders, testActor } from "./actor";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";
import { uniqueTwitchId } from "./test-ids";

const workerEnv = env as unknown as WorkerEnvironment;
const stubs = new Set<ChannelAlarmStub>();
afterEach(async () => cleanupWorkerTestEnvironment(stubs, new Set(), new Set()));

interface Stub {
  activate(channelId: string): Promise<boolean>;
  suppressAlarmsForTest(value: boolean): Promise<void>;
  fetch(request: Request): Promise<Response>;
  ingest(type: string, version: string, messageId: string, at: number, event: unknown, opts?: unknown): Promise<string>;
  setTopfiSecret(secret: unknown, actor: ChangeActor): Promise<unknown>;
  insertMediaForTest(kind: "video", name: string): Promise<number>;
}

const channelIds = new WeakMap<Stub, string>();
const own = (stub: Stub) => ({ broadcasterId: channelIds.get(stub)! });
async function channel(): Promise<{ id: string; stub: Stub }> {
  const id = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(id) as unknown as Stub;
  stubs.add(stub as unknown as ChannelAlarmStub);
  await stub.activate(id);
  await stub.suppressAlarmsForTest(true);
  channelIds.set(stub, id);
  return { id, stub };
}

async function call(stub: Stub, method: string, path: string, body?: unknown): Promise<Response> {
  return stub.fetch(new Request(`https://channel.internal${path}`, { method,
    ...(body === undefined ? {} : { headers: { ...actorHeaders(), "content-type": "application/json" },
      body: JSON.stringify(body) }) }));
}

function draft(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return { event_type: "channel.raid", name: "Entwurf", enabled: true, priority: 0, conditions: { v: 1, all: [] },
    text_override: null, cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null,
    always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0, ...patch };
}

const viewers = (value: number) => ({ v: 1, all: [{ field: "twitch.viewers", op: "gte", value }] });
let sequence = 0;
async function raid(stub: Stub, count: number, opts?: unknown): Promise<void> {
  sequence += 1;
  const result = await stub.ingest("channel.raid", "1", `rule-check-${String(sequence)}`, Date.now(), {
    ...fixtureFor("channel.raid", own(stub)), viewers: count, from_broadcaster_user_id: String(sequence)
  }, opts);
  expect(result).toBe("accepted");
}

/** Alles, was eine Prüfung verändern könnte: jede Tabelle, der Alarm und der Zustand im Speicher. */
async function snapshot(stub: Stub): Promise<unknown> {
  return runInDurableObject(stub, async (instance: Record<string, unknown>, state: DurableObjectState) => {
    const tables = state.storage.sql.exec<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"
    ).toArray().map((row) => row.name);
    return {
      tables: Object.fromEntries(tables.map((name) => [name, state.storage.sql.exec(`SELECT * FROM "${name}"`).toArray()])),
      alarm: await state.storage.getAlarm(),
      memory: structuredClone([instance.chatRecent, instance.chatSilentCount, instance.lastChatReplyAt,
        instance.chatRulesCache])
    };
  });
}

describe("Regelentwurf prüfen", () => {
  it("prüft den Entwurf einer neuen und einer gespeicherten Regel statt der gespeicherten Zeile", async () => {
    const { stub } = await channel();
    const fresh = await call(stub, "POST", "/rules/preview", { draft: draft({ conditions: viewers(100) }),
      fields: { viewers: 5 } });
    expect(fresh.status).toBe(200);
    await expect(fresh.json()).resolves.toMatchObject({ matched: false,
      conditions: [{ field: "twitch.viewers", matched: false }] });

    const created = await (await call(stub, "POST", "/rules", draft({ conditions: viewers(100) }))).json() as
      { id: number };
    const before = await (await call(stub, "GET", "/rules?event_type=channel.raid")).json();
    const checked = await call(stub, "POST", `/rules/${String(created.id)}/preview`,
      { draft: draft({ conditions: viewers(2) }), fields: { viewers: 5 } });
    await expect(checked.json()).resolves.toMatchObject({ matched: true });
    const stored = await call(stub, "POST", `/rules/${String(created.id)}/preview`, { fields: { viewers: 5 } });
    await expect(stored.json()).resolves.toMatchObject({ matched: false });
    await expect((await call(stub, "GET", "/rules?event_type=channel.raid")).json()).resolves.toEqual(before);
  });

  it("prüft wie beim Speichern und weist Unbekanntes und zu Großes ab", async () => {
    const { stub } = await channel();
    const fields = async (body: unknown, path = "/rules/preview") => {
      const response = await call(stub, "POST", path, body);
      return { status: response.status, ...await response.json() as { fields?: Array<{ field: string; code: string }>;
        error?: string } };
    };
    expect((await fields({ draft: draft({ name: "" }) })).fields).toContainEqual({ field: "name", code: "text" });
    expect((await fields({ draft: draft({ conditions: { v: 1, all: [{ field: "ctx.gibt_es_nicht", op: "eq",
      value: 1 }] } }) })).fields).toContainEqual({ field: "conditions.all[0].field", code: "unknown_field" });
    expect((await fields({ draft: draft({ conditions: { v: 1, all: [{ field: "ctx.role", op: "in", value: ["vip"] },
      { field: "twitch.from_broadcaster_user_id", op: "in_list", value: { list_id: 999 } }] } }) })).fields)
      .toContainEqual({ field: "conditions.all[1].value.list_id", code: "reference" });
    expect((await fields({ draft: draft({ always_actions: [], choices: [{ weight_pct: 100,
      actions: [{ type: "alert", alert_id: 999 }] }] }) })).fields?.[0]?.code).toBe("alert_reference");
    expect((await fields({})).fields).toContainEqual({ field: "draft", code: "object_required" });
    expect((await fields({ draft: draft(), extra: 1 })).fields).toContainEqual({ field: "extra", code: "unknown_key" });
    const fallback = ((await (await call(stub, "GET", "/rules?event_type=channel.raid")).json()) as
      { rules: Array<{ id: number; is_fallback: boolean }> }).rules.find((rule) => rule.is_fallback)!;
    expect((await fields({ draft: draft({ conditions: viewers(1) }) },
      `/rules/${String(fallback.id)}/preview`)).fields).toContainEqual({ field: "conditions.all", code: "fallback_empty" });
    expect((await fields({ draft: draft({ event_type: "channel.follow" }) },
      `/rules/${String(fallback.id)}/preview`)).fields).toContainEqual({ field: "event_type", code: "immutable" });
    expect((await fields({ draft: draft() }, "/rules/99999/preview")).status).toBe(404);
    expect((await fields({ draft: draft({ name: "x".repeat(70 * 1024) }) })).status).toBe(413);
  });

  it("nimmt Name und Nachricht aus dem Beispielereignis, anonym ohne Namen", async () => {
    const { stub } = await channel();
    const alerts = await (await call(stub, "GET", "/alerts")).json() as { alerts: Array<{ id: number }> };
    const rule = draft({ event_type: "channel.cheer", text_override: "{name}|{amount}|{message}", always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }] });
    const text = async (fields: Record<string, unknown>): Promise<unknown> =>
      (await (await call(stub, "POST", "/rules/preview", { draft: rule, fields })).json() as { text: unknown }).text;
    expect(await text({})).toBe("Mara|100|Hallo zusammen!");
    expect(await text({ user_name: "Tom", bits: 7 })).toBe("Tom|7|Hallo zusammen!");
    const named = draft({ event_type: "channel.cheer", conditions: { v: 1, all: [{ field: "twitch.user_name", op: "eq", value: "Tom" }] } });
    for (const anonymous of [false, true]) {
      const checked = await call(stub, "POST", "/rules/preview", { draft: named, fields: { user_name: "Tom", is_anonymous: anonymous } });
      expect(await checked.json(), String(anonymous)).toMatchObject({ matched: !anonymous });
    }
    expect(testFixture("channel.cheer", { user_name: "Tom", "twitch.is_anonymous": true }))
      .toMatchObject({ user_id: null, user_login: null, user_name: null, bits: 100 });
  });

  it("füllt Monate eines Sub-Entwurfs wie Alert-Test und Vorschau", async () => {
    const { stub } = await channel();
    const alerts = await (await call(stub, "GET", "/alerts")).json() as { alerts: Array<{ id: number }> };
    const cases: Array<[string, RuleCondition[], string]> = [
      ["Erstsub", [], "1|1"],
      ["Upgrade", [{ field: "ctx.upgrade", op: "eq", value: true }], "|1"],
      ["Empfänger eines Geschenks", [{ field: "twitch.is_gift", op: "eq", value: true }], "|1"],
      ["Resub", [{ field: "ctx.sub_kind", op: "eq", value: "renewal" }], "6|1"],
      ["Resub ab 12", [{ field: "ctx.sub_months", op: "gte", value: 12 }], "12|1"],
      ["Resub für 3 Monate", [{ field: "twitch.duration_months", op: "eq", value: 3 }], "6|3"]
    ];
    const text = (values: Record<string, unknown>) => `${String(values.months)}|${String(values.duration_months)}`;
    for (const [name, all, expected] of cases) {
      const conditions = { v: 1 as const, all };
      const rule = draft({ event_type: "alertwerk.sub", conditions, include_gifts: true,
        text_override: "{months}|{duration_months}", always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }] });
      const fields = ruleTestFields({ event_type: "alertwerk.sub", conditions }, fieldsForRuleEvent("alertwerk.sub"));
      const type = concreteSubType({ conditions });
      const checked = await (await call(stub, "POST", "/rules/preview", { draft: rule, fields })).json();
      expect(checked, name).toMatchObject({ matched: true, text: expected });
      expect(text(testPlaceholders(type, conditions)), name).toBe(expected);

      const messageId = `months-${name}`;
      expect(await stub.ingest(type, "1", messageId, Date.now(), mergeFixtureFields(fixtureFor(type, own(stub)), fields),
        { isTest: true, fields })).toBe("accepted");
      const payload = await runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) =>
        state.storage.sql.exec<{ payload: string }>("SELECT payload FROM event WHERE message_id = ?", messageId).one().payload);
      expect(text(eventPlaceholders(type, JSON.parse(payload as string) as Record<string, unknown>)), name).toBe(expected);

      if (name !== "Erstsub") continue;
      const gift = await (await call(stub, "POST", "/rules/preview", { draft: rule, fields, as: "gift" })).json();
      expect(gift).toMatchObject({ matched: true, text: "|" });
    }
  });

  it("nimmt die Wahl Neu oder Resub in Prüfung, Test und Vorschau gleich, auch gegen die Bedingungen", async () => {
    const { stub } = await channel();
    const alerts = await (await call(stub, "GET", "/alerts")).json() as { alerts: Array<{ id: number }> };
    const renewal: RuleCondition[] = [{ field: "ctx.sub_kind", op: "eq", value: "renewal" },
      { field: "ctx.sub_months", op: "gte", value: 5 }, { field: "ctx.sub_streak_months", op: "gte", value: 3 },
      { field: "twitch.message.text", op: "contains", value: "Hallo" }];
    const fresh: RuleCondition[] = [{ field: "ctx.sub_kind", op: "eq", value: "new" }];
    const typed = { user_name: "Kim", cumulative_months: "12", "message.text": "Ein Jahr!" };
    const cases: Array<[RuleCondition[], "new" | "renewal", string, boolean[]]> = [
      [[], "renewal", "Kim|12|Ein Jahr!", []], [[], "new", "Kim|1|", []],
      [fresh, "renewal", "Kim|12|Ein Jahr!", [false]], [renewal, "new", "Kim|1|", [false, false, false, false]],
      [renewal, "renewal", "Kim|12|Ein Jahr!", [true, true, true, false]],
      [[{ field: "twitch.is_gift", op: "eq", value: true }], "renewal", "Kim|12|Ein Jahr!", [false]],
      [[{ field: "ctx.upgrade", op: "eq", value: true }], "renewal", "Kim|12|Ein Jahr!", [false]]
    ];
    for (const [index, [all, kind, text, matched]] of cases.entries()) {
      const name = `${String(index)} ${kind}`;
      const conditions = { v: 1 as const, all };
      const test = ruleTestValues({ event_type: "alertwerk.sub", conditions }, fieldsForRuleEvent("alertwerk.sub"),
        { values: typed, kind }, { gift: false, person: null });
      // Ohne Bedingungen steht der Text in der Antwort; mit unpassenden sagt sie nur, was nicht passt.
      const rule = draft({ event_type: "alertwerk.sub", conditions, text_override: "{name}|{months}|{message}", always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }] });
      const checked = await (await call(stub, "POST", "/rules/preview", { draft: rule, fields: test.fields })).json() as
        { matched: boolean; text?: string; conditions: Array<{ matched: boolean }> };
      expect(checked.conditions.map((item) => item.matched), name).toEqual(matched);
      if (all.length === 0) expect(checked, name).toMatchObject({ matched: true, text });

      const messageId = `kind-${String(index)}`;
      expect(concreteSubType({ payload: test.fields }), name).toBe(test.type);
      expect(await stub.ingest(test.type, "1", messageId, Date.now(), testFixture(test.type, test.fields, own(stub)),
        { isTest: true, fields: test.fields })).toBe("accepted");
      const payload = await runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) =>
        state.storage.sql.exec<{ payload: string }>("SELECT payload FROM event WHERE message_id = ?", messageId).one().payload);
      const filled = eventPlaceholders(test.type, JSON.parse(payload as string) as Record<string, unknown>);
      const shown = testPlaceholders(test.sample.type, test.sample.conditions, test.sample.values);
      for (const values of [filled, shown]) {
        expect(`${String(values.name)}|${String(values.months)}|${String(values.message)}`, name).toBe(text);
      }
    }
  });

  it("zählt nur echte Ereignisse des Typs, höchstens 200", async () => {
    const { stub } = await channel();
    for (const count of [1, 50, 80]) await raid(stub, count);
    await raid(stub, 90, { isTest: true });
    const count = async (value: number) => (await (await call(stub, "POST", "/rules/preview",
      { draft: draft({ conditions: viewers(value) }) })).json() as { history: unknown }).history;
    await expect(count(40)).resolves.toEqual({ limit: 200, checked: 3, matched: 2, unknown: 0 });

    await runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) => {
      const row = state.storage.sql.exec<{ payload: string }>("SELECT payload FROM event WHERE is_test = 0 LIMIT 1").one();
      for (let index = 0; index < 205; index += 1) state.storage.sql.exec(
        `INSERT INTO event (seq, message_id, event_type, event_version, received_at, occurred_at, status, payload)
         VALUES (?, ?, 'channel.raid', '1', 1, 1, 'done', ?)`, 1000 + index, `bulk-${String(index)}`, row.payload);
      state.storage.sql.exec(
        `INSERT INTO event (seq, message_id, event_type, event_version, received_at, occurred_at, status, payload)
         VALUES (5000, 'replay-x', 'channel.raid', '1', 1, 1, 'done', ?)`, row.payload);
    });
    await expect(count(0)).resolves.toEqual({ limit: 200, checked: 200, matched: 200, unknown: 0 });
  });

  it("lässt den Vergleich nur mit `history: false` weg und ändert sonst nichts an der Antwort", async () => {
    const { stub } = await channel();
    await raid(stub, 50);
    const rule = await (await call(stub, "POST", "/rules", draft({ conditions: viewers(40) }))).json() as { id: number };
    const stable = (value: unknown) => JSON.parse(JSON.stringify(value, (key, item: unknown) => key === "checked_at" ? 0 : item)) as object;
    for (const [path, body] of [["/rules/preview", { draft: draft({ conditions: viewers(40) }) }],
      [`/rules/${String(rule.id)}/preview`, {}]] as const) {
      const check = async (more: object) => stable(await (await call(stub, "POST", path, { ...body, ...more })).json());
      const { history, ...rest } = await check({}) as { history: unknown };
      expect(history).toEqual({ limit: 200, checked: 1, matched: 1, unknown: 0 });
      await expect(check({ history: true })).resolves.toEqual({ ...rest, history });
      await expect(check({ history: false })).resolves.toEqual(rest);
      const wrong = await call(stub, "POST", path, { ...body, history: 0 });
      expect(wrong.status).toBe(400);
      await expect(wrong.json()).resolves.toMatchObject({ fields: [{ field: "history", code: "boolean" }] });
    }
  });

  it("rät nicht: fehlende Werte sind nicht prüfbar, gespeicherte werden genutzt", async () => {
    const { stub } = await channel();
    const check = async (all: unknown[]) => (await (await call(stub, "POST", "/rules/preview",
      { draft: draft({ conditions: { v: 1, all } }) })).json() as { history: unknown }).history;
    // Niemand fragt nach dem Live-Stand: Er steht nirgends.
    await raid(stub, 5);
    await raid(stub, 500);
    const live = { field: "ctx.is_live", op: "eq", value: false };
    const big = { field: "twitch.viewers", op: "gte", value: 100 };
    await expect(check([live])).resolves.toMatchObject({ checked: 2, matched: 0, unknown: 2 });
    // Eine sicher falsche Bedingung schließt aus, auch wenn eine andere offen ist.
    await expect(check([big, live])).resolves.toMatchObject({ checked: 2, matched: 0, unknown: 1 });
    await expect(check([{ field: "ctx.combo", op: "gte", value: { n: 1, minutes: 5, scope: "any" } }]))
      .resolves.toMatchObject({ unknown: 2 });

    // Eine gespeicherte Regel fragt danach: Ab jetzt steht der Wert im Plan.
    await call(stub, "POST", "/rules", draft({ conditions: { v: 1, all: [live,
      { field: "ctx.combo", op: "gte", value: { n: 1, minutes: 5, scope: "any" } }] } }));
    await raid(stub, 500);
    await expect(check([live])).resolves.toMatchObject({ checked: 3, matched: 1, unknown: 2 });
    await expect(check([{ field: "ctx.combo", op: "gte", value: { n: 3, minutes: 5, scope: "any" } }]))
      .resolves.toMatchObject({ checked: 3, matched: 1, unknown: 2 });
    await expect(check([{ field: "ctx.combo", op: "gte", value: { n: 1, minutes: 7, scope: "any" } }]))
      .resolves.toMatchObject({ unknown: 3 });
    await expect(check([{ field: "ctx.blocked", op: "eq", value: false }])).resolves.toMatchObject({ matched: 3 });
  });

  it("nimmt Werte aus dem Trace, wenn kein Plan mehr da ist, und zählt Geschenk-Empfänger nicht", async () => {
    const { stub } = await channel();
    await raid(stub, 5);
    await runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) => {
      state.storage.sql.exec("UPDATE event SET plan = NULL, trace = ? WHERE is_test = 0", JSON.stringify({ v: 1,
        checked_at: 1, blocked: false, rules: [{ id: 1, name: "a", position: 0, outcome: "miss",
          conditions: [{ field: "ctx.role", op: "in", result: "false", actual: ["sub"] }] }] }));
    });
    const check = async (value: string[]) => (await (await call(stub, "POST", "/rules/preview", { draft: draft({
      conditions: { v: 1, all: [{ field: "ctx.role", op: "in", value }] } }) })).json() as { history: unknown }).history;
    await expect(check(["sub"])).resolves.toMatchObject({ checked: 1, matched: 1, unknown: 0 });
    await expect(check(["vip"])).resolves.toMatchObject({ checked: 1, matched: 0, unknown: 0 });

    // Gekürzte Ist-Werte und das gespeicherte Soll sind nie Ersatz für den echten Wert.
    for (const actual of [Array.from({ length: 8 }, () => "sub"), [`${"x".repeat(157)}…`], `${"x".repeat(157)}…`]) {
      await runInDurableObject(stub, (_instance: unknown, state: DurableObjectState) => {
        state.storage.sql.exec("UPDATE event SET trace = ? WHERE is_test = 0", JSON.stringify({ v: 1, checked_at: 1,
          blocked: false, truncated: true, rules: [{ id: 1, name: "a", position: 0, outcome: "miss",
            conditions: [{ field: "ctx.role", op: "in", result: "false", actual, value: ["sub"] }] }] }));
      });
      await expect(check(["sub"])).resolves.toMatchObject({ checked: 1, matched: 0, unknown: 1 });
    }

    await stub.ingest("channel.subscribe", "1", "gifted", Date.now(), { ...fixtureFor("channel.subscribe", own(stub)),
      is_gift: true });
    const sub = await call(stub, "POST", "/rules/preview", { draft: draft({ event_type: "alertwerk.sub" }) });
    await expect(sub.json()).resolves.toMatchObject({ history: { checked: 0 } });
  });

  it("verändert nichts: Pause, Zähler, Chat-Schutz, Follow-Welle, Statistik, Caches, Delegation, Netzwerk", async () => {
    const { stub } = await channel();
    await stub.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=widget-secret",
      api_url: "https://topfi.example", api_key: "api-secret" }, testActor);
    await raid(stub, 50);
    await stub.ingest("channel.follow", "2", "wave", Date.now(), fixtureFor("channel.follow", own(stub)));
    await stub.ingest("channel.chat.message", "1", "chat", Date.now(), fixtureFor("channel.chat.message", own(stub)));
    const alerts = await (await call(stub, "GET", "/alerts")).json() as { alerts: Array<{ id: number }> };
    const heavy = draft({ event_type: "alertwerk.sub", cooldown_s: 60,
      conditions: { v: 1, all: [{ field: "ctx.role", op: "nin", value: ["vip"] },
        { field: "ctx.account_age_days", op: "gte", value: 1 },
        { field: "ctx.combo", op: "gte", value: { n: 1, minutes: 5, scope: "any" } }] },
      always_actions: [{ type: "counter", counter: "pruefzaehler", delta: 1 },
        { type: "chat_reply", mode: "fixed", text: "Hallo" }],
      choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: alerts.alerts[0]!.id,
        after_busy: "fallback" }] }] });
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network_forbidden"));
    const before = await snapshot(stub);
    for (const body of [{ draft: heavy }, { draft: heavy, force_choice: 0, fields: { "ctx.sub_months": 3 } },
      { draft: draft({ event_type: "channel.follow", cooldown_s: 60 }) },
      { draft: draft({ event_type: "channel.chat.message", cooldown_s: 60 }) }]) {
      const response = await call(stub, "POST", "/rules/preview", body);
      expect(await response.json()).toMatchObject({ history: { limit: 200 } });
    }
    expect(await snapshot(stub)).toEqual(before);
    expect(network).not.toHaveBeenCalled();
    network.mockRestore();
  });

  it("fragt auch mit der echten ID einer Person nichts bei Twitch: Kontoalter, Kategorie und Rolle", async () => {
    const { stub } = await channel();
    const video = await stub.insertMediaForTest("video", "own");
    const all = [{ field: "twitch.user_id", op: "personal_media", value: { people: [
      { user_id: "1001", login: "person_a", display_name: "Person_A", media_ids: [video] }] } },
      { field: "ctx.account_age_days", op: "gte", value: 1 }, { field: "ctx.category_id", op: "eq", value: "fixture-category" },
      { field: "ctx.category_name", op: "contains", value: "Just" }, { field: "ctx.role", op: "in", value: ["vip", "mod", "follower"] }];
    const rule = draft({ event_type: "alertwerk.sub", include_gifts: true, conditions: { v: 1, all } });
    const created = await call(stub, "POST", "/rules", rule);
    expect(created.status, await created.clone().text()).toBe(201);
    const { id } = await created.json() as { id: number };
    const fields = { user_id: "1001", user_login: "person_a", user_name: "Person_A" };

    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network_forbidden"));
    const before = await snapshot(stub);
    for (const [path, body] of [[`/rules/${String(id)}/preview`, { fields }], ["/rules/preview", { draft: rule, fields }],
      [`/rules/${String(id)}/preview`, { fields, as: "gift" }]] as const) {
      const response = await call(stub, "POST", path, body);
      expect(response.status, await response.clone().text()).toBe(200);
      // Alle Bedingungen sind ausgewertet, die Person ist erkannt.
      expect(await response.json()).toMatchObject({ matched: true, conditions: all.map(({ field }) => ({ field, matched: true })) });
    }
    // Auch nichts vorgemerkt, was der nächste Alarm bei Twitch nachholte.
    expect(await snapshot(stub)).toEqual(before);
    expect(network).not.toHaveBeenCalled();
    network.mockRestore();
  });

  it("erlaubt den Entwurf mit genau den Rechten der Vorschau: alle Rollen", async () => {
    const store = env.DIRECTORY.getByName("directory") as unknown as {
      touchUser(id: string, login: string): Promise<void>;
      addChannel(value: unknown): Promise<unknown>;
      addMember(channelId: string, userId: string, login: string, role: "manager", by: string): Promise<boolean>;
      storeIdentityToken(id: string, token: string, now: number): Promise<void>;
    };
    const [owner, manager, outsider] = [uniqueTwitchId(), uniqueTwitchId(), uniqueTwitchId()];
    for (const [user, login] of [[owner, "check_owner"], [manager, "check_manager"], [outsider, "check_other"],
      ["9001", "check_admin"]] as const) {
      await store.touchUser(user, login);
      await store.storeIdentityToken(user, "fixture-identity-token", Date.now());
    }
    await store.addChannel({ broadcasterId: owner, login: "check_owner", displayName: "check", createdBy: owner });
    expect((await activateChannel(workerEnv, owner)).ok).toBe(true);
    stubs.add(env.CHANNEL.getByName(owner) as unknown as ChannelAlarmStub);
    await store.addMember(owner, manager, "check_manager", "manager", owner);
    const base = workerEnv.PUBLIC_BASE_URL ?? "https://alertwerk.test";
    const status = async (user: string | null) => {
      const now = Math.floor(Date.now() / 1_000);
      const cookie = user && (await createSessionCookie(workerEnv.SESSION_KEY!,
        { uid: user, login: "check_user", epoch: 0, exp: now + 86_400 }, now)).split(";")[0]!;
      return (await handleRequest(new Request(`${base}/api/c/${owner}/rules/preview`, { method: "POST",
        headers: { origin: new URL(base).origin, "content-type": "application/json",
          ...(cookie ? { cookie } : {}) },
        body: JSON.stringify({ draft: draft() }) }), workerEnv)).status;
    };
    await expect(status(owner)).resolves.toBe(200);
    await expect(status(manager)).resolves.toBe(200);
    await expect(status("9001")).resolves.toBe(200);
    await expect(status(outsider)).resolves.toBe(404);
    await expect(status(null)).resolves.toBe(401);
  });
});
