import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it, vi } from "vitest";
import { handleRequest } from "../../src/index";
import { cutElements, cutRelated } from "../../src/channel/changes/plan";
import { CHANGE_STATE_LIMIT_BYTES, RESTORE_PLAN_ELEMENTS, RESTORE_PLAN_KEPT, RESTORE_PLAN_RELATED_BYTES,
  type RelatedRule, type RestoreElement } from "../../src/shared/changes";
import { GOOGLE_TTS_VOICES } from "../../src/shared/voice";
import { addChannel, call, chat, check, codes, directory, element, identity, IGNORE, insertElement, insertEntry, lastSeq, manageChannels,
  newAlert, newRule, planned, play, remove, ruleBody, save, send, snapshot, sql, step, testEnv, type Channel, type Json } from "./restore-fixtures";

// Taking back a whole import: what it created goes, what it replaced comes back.

manageChannels();

const TOKEN = { authorization: `Bearer ${testEnv.ADMIN_TOKEN!}` };

async function exportOf(channel: Channel): Promise<Json> {
  const response = await handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}/export`, { headers: TOKEN }), testEnv);
  expect(response.status).toBe(200);
  return await response.json() as Json;
}

/** Returns the `seq` of the import. */
async function importInto(channel: Channel, body: Json): Promise<number> {
  const response = await handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}/import`, { method: "POST", body: JSON.stringify(body),
    headers: { ...TOKEN, origin: "https://alertwerk.test", "content-type": "application/json" } }), testEnv);
  expect(response.status, await response.text()).toBe(200);
  return lastSeq(channel);
}

const without = (...seqs: number[]): Json => ({ remove_imported: seqs.map((seq) => ({ seq })) });

/** Checks and applies, as the dashboard does it. */
async function restore(channel: Channel, seqs: number[], more: Json = without(...seqs)): Promise<Json> {
  const { plan_id } = await check(channel, seqs, more);
  return call(channel, "POST", "/changes/restore", { seqs, ...more, plan_id });
}

async function refused(channel: Channel, seqs: number[], more: Json = without(...seqs)): Promise<[number, Json]> {
  const { plan_id } = await check(channel, seqs, more);
  const response = await send(channel, "POST", "/changes/restore", { seqs, ...more, plan_id });
  return [response.status, await response.json()];
}

/** The whole configuration, ids included, without revisions and times of writing. */
async function configuration(channel: Channel): Promise<Json> {
  const rows = async (query: string): Promise<Json[]> => (await sql(channel, query)).map((item) => Object.fromEntries(
    Object.entries(item).filter(([key]) => !["revision", "updated_at", "media_last_id", "media_next_id"].includes(key))));
  const settings = await sql(channel, "SELECT key, value FROM kv WHERE key IN ('config', 'block_terms', 'voice_default', 'counter_name_tombstones')");
  return { rules: await rows("SELECT * FROM rule ORDER BY event_type, position"), alerts: await rows("SELECT * FROM alert ORDER BY id"),
    lists: await rows("SELECT * FROM user_list ORDER BY id"), members: await rows("SELECT * FROM list_member ORDER BY list_id, user_id"),
    counters: await rows("SELECT * FROM counter ORDER BY name"),
    settings: Object.fromEntries(settings.map((item) => [item.key, JSON.parse(item.value as string) as unknown])) };
}

const byName = async (channel: Channel, table: "alert" | "rule" | "user_list", name: string): Promise<Json> => {
  const rows = await sql(channel, `SELECT * FROM ${table} WHERE name = ?`, name);
  expect(rows, name).toHaveLength(1);
  return rows[0]!;
};
const names = async (channel: Channel, table: "alert" | "rule" | "user_list"): Promise<string[]> =>
  (await sql(channel, `SELECT name FROM ${table} ORDER BY name`)).map((item) => item.name as string);
const counterValue = async (channel: Channel, name: string): Promise<number | undefined> =>
  (await sql(channel, "SELECT value FROM counter WHERE name = ?", name))[0]?.value as number | undefined;
const reserved = async (channel: Channel): Promise<string[]> =>
  JSON.parse(((await sql(channel, "SELECT value FROM kv WHERE key = 'counter_name_tombstones'"))[0]?.value ?? "[]") as string) as string[];
const elements = (channel: Channel, seq: number): Promise<Json[]> => sql(channel, "SELECT * FROM change_element WHERE seq = ? ORDER BY id", seq);
const importedOf = (plan: Json, seq: number): Json => (plan.imported as Json[]).find((item) => item.seq === seq)!;
const importedAlert = (id: number, name: string, doc: unknown): Json => ({ id, name, doc, places: [{ overlay: "main", on: true }] });
const importedRule = (id: number, choices: Json[], values: Json = {}): Json =>
  ({ id, position: id, is_fallback: false, is_legacy_fallback: false, include_gifts: false, ...ruleBody(choices, values) });

/** Something of every kind, and an export that replaces all of it with something else. */
async function furnish(channel: Channel): Promise<{ body: Json; alert: Json; list: Json; rule: Json }> {
  const alert = await newAlert(channel, "Eigener");
  const list = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
  await call(channel, "POST", `/lists/${String(list.id)}/members`, { user_id: "70", login: "gast", display_name: "Gast", ...identity(list) });
  for (const label of ["Tode", "Bleibt", "Alt"]) await call(channel, "POST", "/counters", { label });
  await sql(channel, "UPDATE counter SET value = 10");
  await call(channel, "PUT", "/counters/gesperrt", { label: "Gesperrt", goal: null });
  await call(channel, "DELETE", "/counters/gesperrt");
  const rule = await newRule(channel, [play(alert, 60, chat("Danke")), { weight_pct: 40, actions: [chat("Hallo")] }], { name: "Eigene",
    always_actions: [{ type: "counter", counter: "tode", delta: 1 }],
    conditions: { v: 1, all: [{ field: "twitch.user_id", op: "in_list", value: { list_id: list.id } }] } });
  await newRule(channel, [play(alert)], { name: "Zweite" });
  const { revision } = await call(channel, "GET", "/config");
  await call(channel, "PUT", "/config", { timezone: "Europe/Paris", block_terms: ["alt"], expected_revision: revision });
  await sql(channel, `INSERT INTO list_member (user_id, list_id, login, display_name, added_at)
    SELECT '71', id, 'geht', 'Geht', 5 FROM user_list WHERE system = 1`);

  const body = await exportOf(channel);
  const { doc } = (body.alerts as Json[])[0]!;
  const { voice } = body.settings as Json;
  body.alerts = [importedAlert(1, "Eigener", doc), importedAlert(2, "Neu", doc)];
  body.lists = [{ ...(body.lists as Json[]).find((item) => item.system)!, members: [{ user_id: "72", login: "kommt", display_name: "Kommt" }] },
    { id: 50, name: "Neue Liste", system: false, members: [{ user_id: "73", login: "neu", display_name: "Neu" }] }];
  body.counters = [{ name: "tode", label: "Siege", value: 3, goal: 5 }, { name: "bleibt", label: "Bleibt", value: 10, goal: null },
    { name: "gesperrt", label: "Wieder da", value: 1, goal: null }, { name: "neu", label: "Neu", value: 2, goal: null }];
  body.settings = { ...body.settings, timezone: "Europe/Vienna", block_terms: ["neu"], voice: GOOGLE_TTS_VOICES.find((item) => item !== voice) };
  body.rules = [importedRule(900, [play({ id: 2 })], { name: "Importiert", position: 0, always_actions: [{ type: "counter", counter: "neu", delta: 1 }],
    conditions: { v: 1, all: [{ field: "twitch.user_id", op: "in_list", value: { list_id: 50 } }] } }),
  ...(body.rules as Json[]).filter((item) => item.is_fallback).map((item) => ({ ...item, name: "Neues Sonst", choices: [IGNORE] }))];
  return { body, alert, list, rule };
}

describe("Import zurückholen", () => {
  it("ganzer Import zurück: alles inhaltsgleich mit vorher, ein Eintrag, Entferntes mit geschütztem Stand", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const before = await configuration(channel);
    const seq = await importInto(channel, body);
    const imported = await configuration(channel);
    expect(imported.rules).not.toEqual(before.rules);
    const created = (await elements(channel, seq)).filter((item) => item.state_version === null);

    const plan = await check(channel, [seq], without(seq));
    expect(plan).toMatchObject({ applicable: true, needs_choice: false, counts: { limited: 0, impossible: 0 },
      imported: [{ seq, removable: created.length, kept: [] }] });
    expect(await configuration(channel)).toEqual(imported);

    const revisions = (await sql(channel, "SELECT value FROM kv WHERE key = 'revision_high_water'"))[0]!.value as string;
    const { seq: back } = await restore(channel, [seq]);
    expect(await configuration(channel)).toEqual(before);
    expect(back).toBe(seq + 1);
    for (const table of ["alert", "rule", "user_list WHERE system = 0"]) {
      const [row] = await sql(channel, `SELECT MIN(revision) AS revision FROM ${table}`);
      expect(row!.revision, table).toBeGreaterThan(Number(revisions));
    }
    const removed = (await elements(channel, back as number)).filter((item) => item.before !== null && item.after_print === null);
    expect(removed.map((item) => [item.element_kind, item.element_key]).sort()).toEqual(created.map((item) => [item.element_kind, item.element_key]).sort());
    for (const item of removed) expect(item).toMatchObject({ guarded: 1, source_seq: seq });
    // The rule was read while its alert and its list were still there.
    expect(JSON.parse(removed.find((item) => item.element_name === "Importiert")!.refs as string)).toMatchObject({
      alerts: [{ name: "Neu" }], lists: [{ name: "Neue Liste" }] });
    // Nothing is left to do.
    expect((await check(channel, [seq], without(seq))).applicable).toBe(false);
  });

  it("neue record_id und wiederverwendete IDs: jede Regel zeigt auf den alten Alert", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    const rules = [await newRule(channel, [play(a)], { name: "RA" }), await newRule(channel, [play(b)], { name: "RB" })];
    const seq = await importInto(channel, await exportOf(channel));
    // The same ids, but other records.
    for (const alert of [a, b]) {
      const [row] = await sql(channel, "SELECT record_id FROM alert WHERE id = ?", alert.id as number);
      expect(row!.record_id).not.toBe(alert.record_id);
    }
    await restore(channel, [seq]);
    for (const [index, alert] of [a, b].entries()) {
      const rule = (await sql(channel, "SELECT choices FROM rule WHERE record_id = ?", rules[index]!.record_id as string))[0]!;
      const id = (JSON.parse(rule.choices as string) as Json[])[0]!.actions[0].alert_id as number;
      expect(await sql(channel, "SELECT record_id FROM alert WHERE id = ?", id)).toEqual([{ record_id: alert.record_id }]);
    }
  });

  it("nach dem Import geänderter Alert und neu angelegte Regel bleiben, ihre Verweise bleiben gültig", async () => {
    const channel = await addChannel();
    const { body, alert } = await furnish(channel);
    const seq = await importInto(channel, body);
    const [changed, used] = [await byName(channel, "alert", "Eigener"), await byName(channel, "alert", "Neu")];
    await call(channel, "PUT", `/alerts/${String(changed.id)}`, { name: "Eigener", doc: { ...JSON.parse(changed.doc as string), volume: 0.3 },
      ...identity(changed) });
    const list = await byName(channel, "user_list", "Neue Liste");
    const topfi = { weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: used.id }] };
    const added = await newRule(channel, [topfi], { name: "Danach", always_actions: [{ type: "counter", counter: "neu", delta: 1 }],
      conditions: { v: 1, all: [{ field: "twitch.user_id", op: "not_in_list", value: { list_id: list.id } }] } });

    const plan = await check(channel, [seq], without(seq));
    const { kept } = importedOf(plan, seq);
    expect(kept).toHaveLength(4);
    expect(kept).toEqual(expect.arrayContaining([{ kind: "alert", name: "Eigener", reason: "changed" }, { kind: "alert", name: "Neu", reason: "in_use" },
      { kind: "list", name: "Neue Liste", reason: "in_use" }, { kind: "counter", name: "Neu", reason: "in_use" }]));
    await restore(channel, [seq]);

    const [rule] = await sql(channel, "SELECT * FROM rule WHERE record_id = ?", added.record_id as string);
    expect(JSON.parse(rule!.choices as string)).toEqual([topfi]);
    for (const [table, record] of [["alert", used], ["user_list", list], ["alert", changed]] as const) {
      expect(await sql(channel, `SELECT id, name FROM ${table} WHERE record_id = ?`, record.record_id as string)).toEqual([{ id: record.id, name: record.name }]);
    }
    expect(await counterValue(channel, "neu")).toBe(2);
    expect(await names(channel, "rule")).not.toContain("Importiert");
    // The old one had the name that is kept, and its id.
    expect(await sql(channel, "SELECT name FROM alert WHERE record_id = ?", alert.record_id as string)).toEqual([{ name: "Eigener wiederhergestellt" }]);
    for (const type of ["channel.cheer", "channel.follow"]) {
      const rows = await sql(channel, "SELECT position, is_fallback FROM rule WHERE event_type = ? ORDER BY position", type);
      expect(rows.map((item) => item.position as number)).toEqual(rows.map((_item, index) => index));
      expect(rows.at(-1)!.is_fallback).toBe(1);
    }
  });

  it("ein einzelner Alert aus dem Import-Eintrag kommt ohne Entfernen zurück, bei belegtem Namen mit Zusatz", async () => {
    const channel = await addChannel();
    const { body, alert } = await furnish(channel);
    const seq = await importInto(channel, body);
    const exclude = (await elements(channel, seq)).filter((item) => item.element_key !== alert.record_id)
      .map((item) => ({ seq, kind: item.element_kind, key: item.element_key }));
    const plan = await check(channel, [seq], { exclude });
    expect(plan).toMatchObject({ imported: [], elements: [{ kind: "alert", new_name: "Eigener wiederhergestellt" }] });
    await restore(channel, [seq], { exclude });
    expect(await names(channel, "alert")).toEqual(["Eigener", "Eigener wiederhergestellt", "Neu"]);
  });

  it("ohne `remove_imported`: „Sonst“ meldet fallback_exists, zu viele Alerts limit_reached", async () => {
    const channel = await addChannel();
    const doc = (await newAlert(channel, "A")).doc as unknown;
    for (let index = 0; index < 60; index += 1) await sql(channel, "INSERT INTO alert (name, doc, updated_at, record_id) VALUES (?, ?, 1, ?)",
      `Alert ${String(index)}`, JSON.stringify(doc), `alert-${String(index)}`);
    const seq = await importInto(channel, await exportOf(channel));
    const plan = await check(channel, [seq]);
    expect(plan).toMatchObject({ applicable: false, imported: [] });
    const all = (plan.elements as Json[]).flatMap((item) => codes(item).map((code) => `${item.kind as string}:${code}`));
    expect(new Set(all)).toEqual(new Set(["rule:fallback_exists", "alert:limit_reached", "alert:name_taken"]));
    expect(await check(channel, [seq], without(seq))).toMatchObject({ applicable: true, counts: { limited: 0, impossible: 0 } });
  });

  it("spielender oder wartender importierter Alert: 409 in_use, nichts geändert", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    const alert = await byName(channel, "alert", "Neu");
    const plan = JSON.stringify({ actions: [{ type: "topfi", fallback_alert_id: alert.id }] });
    for (const status of ["queued", "pending_eval", "delegating", "playing"]) {
      await sql(channel, `INSERT INTO event (message_id, event_type, event_version, received_at, occurred_at, status, payload, plan)
        VALUES ('wartet', 'channel.cheer', '1', 1, 1, ?, '{}', ?)`, status, plan);
      const before = await snapshot(channel);
      expect(await refused(channel, [seq]), status).toEqual([409, { error: "in_use", used_by: [{ kind: "event", id: expect.any(Number), name: status }] }]);
      expect(await snapshot(channel), status).toEqual(before);
      await sql(channel, "DELETE FROM event");
    }
    // The same for a counter that an event is still going to change.
    await sql(channel, `INSERT INTO event (message_id, event_type, event_version, received_at, occurred_at, status, fx_pending, payload, plan)
      VALUES ('zaehlt', 'channel.cheer', '1', 1, 1, 'done', 1, '{}', '{"actions":[{"type":"counter","counter":"neu","delta":1}]}')`);
    expect((await refused(channel, [seq]))[1].error).toBe("in_use");
    // An event that is over is in nobody's way.
    await sql(channel, "UPDATE event SET fx_pending = 0");
    await restore(channel, [seq]);
  });

  it("das Zurückholen lässt sich seinerseits zurückholen; Zähler: alter Stand plus seit dem Import Gezähltes", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    const imported = await configuration(channel);
    await sql(channel, "UPDATE counter SET value = value + 4 WHERE name = 'tode'");
    const { seq: back } = await restore(channel, [seq]);
    expect(await counterValue(channel, "tode")).toBe(14);
    await sql(channel, "UPDATE counter SET value = value + 1 WHERE name = 'tode'");

    const plan = await check(channel, [back as number]);
    expect(plan.applicable).toBe(true);
    await restore(channel, [back as number], {});
    expect(await counterValue(channel, "tode")).toBe(8);
    const now = await configuration(channel);
    expect(now.settings).toEqual(imported.settings);
    for (const kind of ["rules", "alerts", "lists", "counters"] as const) {
      const key = kind === "counters" ? "name" : "record_id";
      const present = new Set((now[kind] as Json[]).map((item) => item[key] as string));
      expect((imported[kind] as Json[]).filter((item) => !present.has(item[key] as string)), kind).toEqual([]);
    }
    expect((now.members as Json[]).filter((item) => ["71", "72"].includes(item.user_id as string)).map((item) => item.user_id)).toEqual(["72"]);
  });

  it("ein Import-Eintrag mit über 1.000 Elementen zählt als einer; die Antwort ist begrenzt und sagt es", async () => {
    const channel = await addChannel();
    await sql(channel, `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 1199)
      INSERT INTO counter (name, label, value, goal, updated_at) SELECT 'z_' || i, 'Z ' || i, i, NULL, 1 FROM n`);
    const before = await configuration(channel);
    const body = await exportOf(channel);
    body.counters = (body.counters as Json[]).map((item) => ({ ...item, name: `neu_${item.name as string}` }));
    const seq = await importInto(channel, body);
    const plan = await check(channel, [seq], without(seq));
    expect(plan.applicable).toBe(true);
    expect(plan.elements).toHaveLength(RESTORE_PLAN_ELEMENTS);
    expect(plan.counts.full).toBeGreaterThan(1_200);
    expect(plan.elements_omitted).toBe(plan.counts.full - RESTORE_PLAN_ELEMENTS);
    expect(importedOf(plan, seq).removable).toBeGreaterThan(1_200);

    // All of the new ones changed: only some are named.
    await sql(channel, "UPDATE counter SET label = label || '!'");
    const changed = importedOf(await check(channel, [seq], without(seq)), seq);
    expect(changed.kept).toHaveLength(RESTORE_PLAN_KEPT);
    expect(changed.kept_omitted).toBe(1_200 - RESTORE_PLAN_KEPT);
    await sql(channel, "UPDATE counter SET label = RTRIM(label, '!')");
    await restore(channel, [seq]);
    expect(await configuration(channel)).toEqual(before);
  });

  it("nennt beim Kürzen zuerst, was nicht vollständig zurückkommt", async () => {
    const channel = await addChannel();
    const seq = await insertEntry(channel);
    for (let index = 0; index < RESTORE_PLAN_ELEMENTS; index += 1) {
      const name = `z_${String(index)}`;
      await insertElement(channel, seq, { kind: "counter", key: name, before: { name, label: name, value: 1, goal: null } });
    }
    await insertElement(channel, seq, { kind: "counter", key: "verloren" });
    const plan = await check(channel, [seq]);
    expect(plan.elements_omitted).toBe(1);
    expect(element(plan, "verloren").status).toBe("impossible");
  });
});

it("kürzt nicht weg, was entfernt wird", () => {
  const item = (index: number): RestoreElement => ({ kind: "rule", key: String(index), name: "Regel", status: "full", issues: [], source_seqs: [1] });
  const all = [...Array.from({ length: RESTORE_PLAN_ELEMENTS }, (_item, index) => item(index)), { ...item(RESTORE_PLAN_ELEMENTS), removed: true as const }];
  const cut = cutElements(all);
  expect(cut.elements_omitted).toBe(1);
  expect(cut.elements.at(-1)).toMatchObject({ removed: true });
});

describe("Betroffene Regeln in der Antwort", () => {
  const rule = (id: number, mode: RelatedRule["mode"], bytes: number): RelatedRule => ({ record_id: String(id), name: "x".repeat(bytes),
    state: "changed", selected: true, modes: ["replace", "skip"], mode, variants: [], choices: null });

  it("bleiben ungekürzt in ihrer Reihenfolge, solange sie passen", () => {
    const rules = [rule(1, "skip", 10), rule(2, null, 10)];
    expect(cutRelated(rules)).toEqual({ related: rules });
  });

  it("werden nach Größe gekürzt, offene Entscheidungen zuerst, mindestens eine bleibt", () => {
    const part = Math.floor(RESTORE_PLAN_RELATED_BYTES * 0.4);
    const cut = cutRelated([rule(1, "skip", part), rule(2, "skip", part), rule(3, null, part)]);
    expect([cut.related.map((item) => item.record_id), cut.related_omitted]).toEqual([["1", "3"], 1]);
    const large = cutRelated([rule(1, null, RESTORE_PLAN_RELATED_BYTES + 1), rule(2, null, 1)]);
    expect([large.related.map((item) => item.record_id), large.related_omitted]).toEqual([["1"], 1]);
  });
});

describe("Verschachteltes", () => {
  it("zwei Importe hintereinander, beide gewählt: der Stand vor dem ersten", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const before = await configuration(channel);
    const first = await importInto(channel, body);
    const between = await configuration(channel);
    const second = await importInto(channel, { ...body, counters: [{ name: "alt", label: "Alt", value: 5, goal: null }],
      alerts: [{ ...(body.alerts as Json[])[1]!, name: "Zweiter Import" }] });
    await sql(channel, "UPDATE counter SET value = value + 2 WHERE name = 'alt'");

    const plan = await check(channel, [first, second], without(first, second));
    expect(plan).toMatchObject({ applicable: true, counts: { limited: 0, impossible: 0 }, imported: [{ seq: first, removable: 0, kept: [] },
      { seq: second, kept: [] }] });
    // Only the second one: the state between them.
    const { seq } = await restore(channel, [second]);
    expect(await configuration(channel)).toMatchObject({ rules: between.rules, alerts: between.alerts, lists: between.lists, settings: between.settings });
    expect(seq).toBe(second + 1);

    // Once more, now all together. The counter was deleted by the first and created twice; each time it counted two more.
    const again = await importInto(channel, { ...body, counters: [{ name: "alt", label: "Alt", value: 5, goal: null }] });
    await sql(channel, "UPDATE counter SET value = value + 2 WHERE name = 'alt'");
    await restore(channel, [first, second, seq as number, again], without(first, second, again));
    const after = await configuration(channel);
    expect(after.counters).toEqual((before.counters as Json[]).map((item) => item.name === "alt" ? { ...item, value: 14 } : item));
    expect({ ...after, counters: [] }).toEqual({ ...before, counters: [] });
  });

  it("nur der ältere von zwei Importen: sein Importiertes ist schon weg, nichts Fremdes geht", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const first = await importInto(channel, body);
    await importInto(channel, body);
    const later = await configuration(channel);
    const plan = await check(channel, [first], without(first));
    // Counters keep their name, so those of the first import are still there. They were in the second one too, which left no
    // entry for them because nothing about them was different.
    const { removable, kept } = importedOf(plan, first);
    expect(removable).toBe(0);
    expect(kept).toHaveLength(2);
    expect(kept).toEqual(expect.arrayContaining([{ kind: "counter", name: "Neu", reason: "changed" },
      { kind: "counter", name: "Wieder da", reason: "changed" }]));
    await restore(channel, [first]);
    expect([await counterValue(channel, "neu"), await counterValue(channel, "gesperrt")]).toEqual([2, 1]);
    const now = await configuration(channel);
    const keys = new Set((now.alerts as Json[]).map((item) => item.record_id as string));
    expect((later.alerts as Json[]).every((item) => keys.has(item.record_id as string))).toBe(true);
  });

  it("Import und spätere Einzeländerungen, alles gewählt: auch das Geänderte geht", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const before = await configuration(channel);
    const seq = await importInto(channel, body);
    const seqs = [seq];
    const alert = await byName(channel, "alert", "Neu");
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Neuer", doc: JSON.parse(alert.doc as string), ...identity(alert) });
    seqs.push(await lastSeq(channel));
    const list = await byName(channel, "user_list", "Neue Liste");
    await call(channel, "POST", `/lists/${String(list.id)}/members`, { user_id: "74", login: "dazu", display_name: "Dazu", ...identity(list) });
    seqs.push(await lastSeq(channel));
    const rule = await byName(channel, "rule", "Importiert");
    seqs.push(await remove(channel, "/rules", rule));

    expect(importedOf(await check(channel, [seq], without(seq)), seq).kept).toEqual(expect.arrayContaining([
      { kind: "alert", name: "Neuer", reason: "changed" }, { kind: "list", name: "Neue Liste", reason: "changed" }]));
    const plan = await check(channel, seqs, without(seq));
    expect(importedOf(plan, seq).kept).toEqual([]);
    expect(element(plan, rule.record_id as string)).toBeUndefined();
    await restore(channel, seqs, without(seq));
    expect(await configuration(channel)).toEqual(before);
  });

  it("eine nicht gewählte Änderung dazwischen: das Geänderte bleibt", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    for (const name of ["Eins", "Zwei"]) {
      const alert = (await sql(channel, "SELECT * FROM alert WHERE name <> 'Eigener'"))[0]!;
      await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name, doc: JSON.parse(alert.doc as string), ...identity(alert) });
    }
    const last = await lastSeq(channel);
    expect(importedOf(await check(channel, [seq, last], without(seq)), seq).kept).toEqual([{ kind: "alert", name: "Zwei", reason: "changed" }]);
    await restore(channel, [seq, last], without(seq));
    expect(await names(channel, "alert")).toContain("Eins");
  });

  it("eine zurückkommende Regel, die einen importierten Alert braucht, hält ihn", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    const alert = await byName(channel, "alert", "Neu");
    const later = await newRule(channel, [play(alert)], { name: "Später" });
    const deletion = await remove(channel, "/rules", later);
    const plan = await check(channel, [seq, deletion], without(seq));
    expect(importedOf(plan, seq).kept).toEqual([{ kind: "alert", name: "Neu", reason: "in_use" }]);
    await restore(channel, [seq, deletion], without(seq));
    const rule = await byName(channel, "rule", "Später");
    expect((JSON.parse(rule.choices as string) as Json[])[0]!.actions[0].alert_id).toBe((await byName(channel, "alert", "Neu")).id);
  });

  it("ein schon gelöschter importierter Alert kommt nur mit, wenn eine zurückkommende Regel ihn braucht", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    const alert = await byName(channel, "alert", "Neu");
    const later = await newRule(channel, [play(alert)], { name: "Später" });
    const deletion = await remove(channel, "/rules", later);
    await remove(channel, "/rules", await byName(channel, "rule", "Importiert"));
    const gone = await remove(channel, "/alerts", alert);

    // Without the rule nothing brings it back, although its deletion is selected.
    const without_rule = await check(channel, [seq, gone], without(seq));
    expect(importedOf(without_rule, seq).kept).toEqual([]);
    expect(element(without_rule, alert.record_id as string)).toBeUndefined();

    const plan = await check(channel, [seq, deletion], without(seq));
    expect(importedOf(plan, seq).kept).toEqual([{ kind: "alert", name: "Neu", reason: "in_use" }]);
    expect(element(plan, alert.record_id as string)).toMatchObject({ required: true, status: "full" });
    await restore(channel, [seq, deletion], without(seq));
    const rule = await byName(channel, "rule", "Später");
    expect((JSON.parse(rule.choices as string) as Json[])[0]!.actions[0].alert_id).toBe((await byName(channel, "alert", "Neu")).id);
  });

  it("„Sonst“ aus dem Import bleibt, wenn das alte nicht zurückkommt, samt seinem Alert", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const [old] = await sql(channel, "SELECT record_id FROM rule WHERE event_type = 'channel.follow' AND is_fallback = 1");
    for (const item of body.rules as Json[]) if (item.event_type === "channel.follow") Object.assign(item, { name: "Bleibt", choices: [play({ id: 2 })] });
    const seq = await importInto(channel, body);
    const more = { ...without(seq), exclude: [{ seq, kind: "rule", key: old!.record_id }] };
    expect(importedOf(await check(channel, [seq], more), seq).kept).toEqual(expect.arrayContaining([
      { kind: "rule", name: "Bleibt", reason: "in_use" }, { kind: "alert", name: "Neu", reason: "in_use" }]));
    await restore(channel, [seq], more);
    expect(await sql(channel, "SELECT name FROM rule WHERE event_type = 'channel.follow' AND is_fallback = 1")).toEqual([{ name: "Bleibt" }]);
  });

  it("ein abgewähltes importiertes Element bleibt", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    const counter = { seq, kind: "counter", key: "neu" };
    await restore(channel, [seq], { ...without(seq), exclude: [counter] });
    expect(await counterValue(channel, "neu")).toBe(2);
  });
});

describe("Gewählte Änderungen an Importiertem, das bleibt", () => {
  const edit = async (channel: Channel, alert: Json, name: string): Promise<number> => {
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name, doc: JSON.parse(alert.doc as string), ...identity(alert) });
    return lastSeq(channel);
  };

  it("ein Alert, den eine neue Regel spielt, bleibt ohne die Änderung", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    const alert = await byName(channel, "alert", "Neu");
    const changed = await edit(channel, alert, "Neuer");
    await newRule(channel, [play(alert)], { name: "Danach" });
    const plan = await check(channel, [seq, changed], without(seq));
    expect(importedOf(plan, seq).kept).toEqual([{ kind: "alert", name: "Neuer", reason: "in_use" }]);
    expect(element(plan, alert.record_id as string)).toMatchObject({ status: "full", source_seqs: [changed] });
    await restore(channel, [seq, changed], without(seq));
    expect(await sql(channel, "SELECT name FROM alert WHERE record_id = ?", alert.record_id as string)).toEqual([{ name: "Neu" }]);
  });

  it("ein zurückgesetzter Zähler, den eine neue Regel braucht, bekommt seinen Stand zurück", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    await call(channel, "POST", "/counters/neu/reset");
    const reset = await lastSeq(channel);
    await sql(channel, "UPDATE counter SET value = value + 1 WHERE name = 'neu'");
    await newRule(channel, [IGNORE], { name: "Danach", always_actions: [{ type: "counter", counter: "neu", delta: 1 }] });
    const plan = await check(channel, [seq, reset], without(seq));
    expect(importedOf(plan, seq).kept).toEqual([{ kind: "counter", name: "Neu", reason: "in_use" }]);
    await restore(channel, [seq, reset], without(seq));
    expect(await counterValue(channel, "neu")).toBe(3);
  });

  it("ein geändertes „Sonst“, dessen altes abgewählt ist, bleibt ohne die Änderung", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const [old] = await sql(channel, "SELECT record_id FROM rule WHERE event_type = 'channel.follow' AND is_fallback = 1");
    const seq = await importInto(channel, body);
    const [fallback] = await sql(channel, "SELECT * FROM rule WHERE event_type = 'channel.follow' AND is_fallback = 1");
    const changed = await save(channel, fallback!, [IGNORE], { name: "Umbenannt", is_fallback: true });
    const more = { ...without(seq), exclude: [{ seq, kind: "rule", key: old!.record_id }] };
    expect(importedOf(await check(channel, [seq, changed.seq as number], more), seq).kept).toEqual([{ kind: "rule", name: "Umbenannt", reason: "in_use" }]);
    await restore(channel, [seq, changed.seq as number], more);
    expect(await sql(channel, "SELECT name, record_id FROM rule WHERE event_type = 'channel.follow' AND is_fallback = 1"))
      .toEqual([{ name: "Neues Sonst", record_id: fallback!.record_id }]);
  });

  it("ein geänderter und gelöschter Alert, den eine Regel mitbringt, kommt ohne die Änderung", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    const alert = await byName(channel, "alert", "Neu");
    const changed = await edit(channel, alert, "Neuer");
    const deletions = [await remove(channel, "/rules", await newRule(channel, [play(alert)], { name: "Später" })),
      await remove(channel, "/rules", await byName(channel, "rule", "Importiert")), await remove(channel, "/alerts", await byName(channel, "alert", "Neuer"))];
    const seqs = [seq, changed, ...deletions];
    const plan = await check(channel, seqs, without(seq));
    expect(importedOf(plan, seq).kept).toEqual([{ kind: "alert", name: "Neuer", reason: "in_use" }]);
    await restore(channel, seqs, without(seq));
    expect(await names(channel, "alert")).not.toContain("Neuer");
    const rule = await byName(channel, "rule", "Später");
    expect((JSON.parse(rule.choices as string) as Json[])[0]!.actions[0].alert_id).toBe((await byName(channel, "alert", "Neu")).id);
  });
});

it("nennt nichts als gebraucht, dessen Regel am Ende doch nicht zurückkommt", async () => {
  const channel = await addChannel();
  const { body } = await furnish(channel);
  const [old] = await sql(channel, "SELECT record_id FROM rule WHERE event_type = 'channel.follow' AND is_fallback = 1");
  const seq = await importInto(channel, body);
  const alert = await byName(channel, "alert", "Neu");
  const later = await newRule(channel, [play(alert)], { name: "Später", event_type: "channel.follow" });
  const deletion = await remove(channel, "/rules", later);
  await remove(channel, "/rules", await byName(channel, "rule", "Importiert"));
  await remove(channel, "/alerts", alert);
  // One place is left, and the imported „Sonst“ needs it.
  await sql(channel, `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 99)
    INSERT INTO rule (event_type, position, name, enabled, priority, conditions, cooldown_s, cooldown_scope, is_fallback, always_actions, choices, updated_at, record_id)
    SELECT 'channel.follow', 100 + i, 'Voll ' || i, 1, 0, '{"v":1,"all":[]}', 0, 'rule', 0, '[]', ?, 1, 'voll-' || i FROM n`, JSON.stringify([IGNORE]));
  const plan = await check(channel, [seq, deletion], { ...without(seq), exclude: [{ seq, kind: "rule", key: old!.record_id }] });
  expect(codes(element(plan, later.record_id as string))).toContain("limit_reached");
  expect(importedOf(plan, seq).kept).toEqual([{ kind: "rule", name: "Neues Sonst", reason: "in_use" }]);
});

describe("Zähler nach dem Import", () => {
  const counter = (value: number): Json => ({ name: "neu", label: "Neu", value, goal: null });

  /** An import with only the counter „neu“, whose name was reserved before. */
  async function counterImport(): Promise<{ channel: Channel; body: Json; first: number }> {
    const channel = await addChannel();
    await call(channel, "PUT", "/counters/neu", { label: "Neu", goal: null });
    await call(channel, "DELETE", "/counters/neu");
    const body = { ...await exportOf(channel), counters: [counter(2)] };
    return { channel, body, first: await importInto(channel, body) };
  }
  const kept = [{ kind: "counter", name: "Neu", reason: "changed" }];

  it("gelöscht und von einem anderen Import gleich angelegt: bleibt, der Name wird nicht gesperrt", async () => {
    const { channel, body, first } = await counterImport();
    await call(channel, "DELETE", "/counters/neu");
    const second = await importInto(channel, body);
    expect(importedOf(await check(channel, [first], without(first)), first)).toMatchObject({ removable: 0, kept });
    // With both of them nothing is left of it.
    expect(importedOf(await check(channel, [first, second - 1, second], without(first, second)), second).kept).toEqual([]);
  });

  it("gelöscht und aus einer älteren Löschung zurückgeholt: bleibt, auch wenn das Zurückholen abgelaufen ist", async () => {
    const { channel, first } = await counterImport();
    const [older] = await sql(channel, "SELECT seq FROM change_element WHERE element_kind = 'counter' AND after_print IS NULL");
    await call(channel, "DELETE", "/counters/neu");
    await restore(channel, [older!.seq as number], {});
    expect(importedOf(await check(channel, [first], without(first)), first).kept).toEqual(kept);
    await sql(channel, "UPDATE change_entry SET at = at - ?", 91 * 24 * 60 * 60 * 1_000);
    await sql(channel, "UPDATE change_entry SET expires_at = 1 WHERE seq > ?", first);
    expect(importedOf(await check(channel, [first], without(first)), first).kept).toEqual(kept);
  });

  it("anderer Stand durch einen Import oder von Hand zurückgesetzt: bleibt", async () => {
    const { channel, body, first } = await counterImport();
    const second = await importInto(channel, { ...body, counters: [counter(9)] });
    expect(importedOf(await check(channel, [first], without(first)), first).kept).toEqual(kept);
    // Taking back the later import leaves only what the first one made.
    await restore(channel, [second]);
    expect(await counterValue(channel, "neu")).toBe(2);
    expect(importedOf(await check(channel, [first], without(first)), first).kept).toEqual([]);
    await call(channel, "POST", "/counters/neu/reset");
    const reset = await lastSeq(channel);
    expect(importedOf(await check(channel, [first], without(first)), first).kept).toEqual(kept);
    expect(importedOf(await check(channel, [first, reset], without(first)), first).kept).toEqual([]);
  });

  it("ein späterer Import mit demselben Stand: bleibt, solange dieser gilt", async () => {
    const { channel, body, first } = await counterImport();
    const second = await importInto(channel, body);
    expect(await sql(channel, "SELECT 1 FROM change_element WHERE seq = ? AND element_kind = 'counter'", second)).toEqual([]);
    expect(importedOf(await check(channel, [first], without(first)), first).kept).toEqual(kept);
    expect(importedOf(await check(channel, [first, second], without(first, second)), first).kept).toEqual([]);
    const { seq: back } = await restore(channel, [second]);
    expect(importedOf(await check(channel, [first], without(first)), first).kept).toEqual([]);
    // The later import is in force again.
    await restore(channel, [back as number], {});
    expect(importedOf(await check(channel, [first], without(first)), first).kept).toEqual(kept);
  });

  it("ein späterer Import, der nur teilweise zurückgeholt ist, gilt noch", async () => {
    const { channel, body, first } = await counterImport();
    const second = await importInto(channel, body);
    const [alert] = (await elements(channel, second)).filter((item) => item.element_kind === "alert" && item.state_version === null);
    await restore(channel, [second], { ...without(second), exclude: [{ seq: second, kind: "alert", key: alert!.element_key }] });
    // The alert that stayed has the name and the id of the old one, so more than the counter is different.
    expect(importedOf(await check(channel, [first], without(first)), first).kept).toContainEqual(kept[0]);
  });

  it("zweimal importiert und von Hand gelöscht: kommt mit der Regel zurück, die ihn braucht", async () => {
    const { channel, body, first } = await counterImport();
    await call(channel, "DELETE", "/counters/neu");
    const second = await importInto(channel, body);
    const always_actions = [{ type: "counter", counter: "neu", delta: 1 }];
    const rule = await newRule(channel, [IGNORE], { name: "Zählt", always_actions });
    const deletion = await remove(channel, "/rules", rule);
    await call(channel, "DELETE", "/counters/neu");
    const [seqs, more] = [[first, second, deletion], without(first, second)];
    const plan = await check(channel, seqs, more);
    expect(element(plan, "neu")).toMatchObject({ status: "full", required: true });
    expect(codes(element(plan, rule.record_id as string))).toEqual([]);
    await restore(channel, seqs, more);
    expect(JSON.parse((await byName(channel, "rule", "Zählt")).always_actions as string)).toEqual(always_actions);
    expect(await counterValue(channel, "neu")).toBe(2);
  });

  it("ohne `remove_imported`: ein fehlender Zähler, den ein anderer Import zwischendurch neu anlegte, kommt mit seinem alten Stand", async () => {
    const { channel, body, first } = await counterImport();
    await sql(channel, "UPDATE counter SET value = 10");
    const dropped = await importInto(channel, { ...body, counters: [] });
    const again = await importInto(channel, { ...body, counters: [counter(5)] });
    await restore(channel, [again]);
    expect(await counterValue(channel, "neu")).toBeUndefined();
    expect(first).toBeLessThan(dropped);
    const others = (await elements(channel, dropped)).filter((item) => item.element_kind !== "counter")
      .map((item) => ({ seq: dropped, kind: item.element_kind, key: item.element_key }));
    await restore(channel, [dropped], { exclude: others });
    expect(await counterValue(channel, "neu")).toBe(10);
  });
});

it("ein zurückgeholter Zählerstand zählt nicht noch einmal, wenn der Eintrag davon vor dem Import abläuft", async () => {
  const channel = await addChannel();
  const { body, alert } = await furnish(channel);
  const seq = await importInto(channel, body);
  const back = (await restore(channel, [seq])).seq as number;
  expect(await counterValue(channel, "tode")).toBe(10);
  const pass = async (days: number): Promise<void> => {
    await sql(channel, "UPDATE change_entry SET at = at - ?1, expires_at = expires_at - ?1", days * 24 * 60 * 60 * 1_000);
  };
  await pass(60);
  const exclude = (await elements(channel, seq)).filter((item) => item.element_key !== "tode")
    .map((item) => ({ seq, kind: item.element_kind, key: item.element_key }));
  // Within the time entries live, the history knows that the value is back.
  expect((await check(channel, [seq], { exclude })).elements).toMatchObject([{ key: "tode", status: "impossible", issues: [{ code: "not_restorable" }] }]);
  // The rules the import replaced play this alert, so the import now lives as long as its deletion.
  for (const rule of await sql(channel, "SELECT * FROM rule WHERE name IN ('Eigene', 'Zweite')")) await remove(channel, "/rules", rule);
  await remove(channel, "/alerts", await byName(channel, "alert", "Eigener"));
  expect(alert.name).toBe("Eigener");
  await pass(31);
  expect((await sql(channel, "SELECT seq FROM change_entry WHERE expires_at > ? AND seq IN (?, ?)", Date.now(), seq, back))
    .map((entry) => entry.seq)).toEqual([seq]);
  for (const isTrimmed of [false, true]) {
    if (isTrimmed) await sql(channel, "DELETE FROM change_element WHERE seq = ?", back);
    const plan = await check(channel, [seq], { exclude });
    expect(plan).toMatchObject({ applicable: false, elements: [{ key: "tode", status: "impossible", issues: [{ code: "state_lost" }] }] });
  }
  // What else the import did to the counter still comes back.
  await call(channel, "PUT", "/counters/tode", { label: "Danach", goal: null });
  expect((await check(channel, [seq], { exclude })).elements).toMatchObject([{ key: "tode", status: "limited", issues: [{ code: "state_lost" }] }]);
  await restore(channel, [seq], { exclude });
  expect(await sql(channel, "SELECT label, value FROM counter WHERE name = 'tode'")).toEqual([{ label: "Tode", value: 10 }]);
});

it("ein Import mit verlängerter Frist und sein Zurückholen zusammen: der Zählerstand bleibt, der Name kommt zurück", async () => {
  const channel = await addChannel();
  const { body } = await furnish(channel);
  const seq = await importInto(channel, body);
  const back = (await restore(channel, [seq])).seq as number;
  await call(channel, "POST", "/counters/tode/value", { value: 25, generation: Number((await sql(channel,
    "SELECT value FROM kv WHERE key = 'counter_generation'"))[0]?.value ?? 0) });
  const set = (await sql(channel, "SELECT MAX(seq) AS seq FROM change_entry"))[0]!.seq as number;
  await sql(channel, "UPDATE change_entry SET at = at - ? WHERE seq = ?", 91 * 24 * 60 * 60 * 1_000, seq);
  for (const seqs of [[seq, back], [seq, back, set]]) {
    const chosen = (await Promise.all(seqs.map((entry) => elements(channel, entry)))).flat();
    const exclude = chosen.filter((item) => item.element_key !== "tode")
      .map((item) => ({ seq: item.seq, kind: item.element_kind, key: item.element_key }));
    await call(channel, "PUT", "/counters/tode", { label: "Danach", goal: 7 });
    expect((await check(channel, seqs, { exclude })).elements).toMatchObject([{ key: "tode", status: "limited", issues: [{ code: "state_lost" }] }]);
    await restore(channel, seqs, { exclude });
    expect(await sql(channel, "SELECT label, value, goal FROM counter WHERE name = 'tode'")).toEqual([{ label: "Tode", value: 25, goal: null }]);
    // Nothing else is left to come back.
    expect((await check(channel, seqs, { exclude })).elements).toMatchObject([{ key: "tode", status: "impossible", issues: [{ code: "state_lost" }] }]);
  }
});

describe("„Sonst“ beim Zurückholen des Zurückholens", () => {
  const FALLBACK = "SELECT record_id, name, choices, position FROM rule WHERE event_type = 'channel.follow' AND is_fallback = 1";

  it("tauscht zurück auf das importierte und nennt das heutige", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const [old] = await sql(channel, FALLBACK);
    const seq = await importInto(channel, body);
    const [imported] = await sql(channel, FALLBACK);
    const { seq: back } = await restore(channel, [seq]);
    expect(await sql(channel, FALLBACK)).toEqual([old]);

    const plan = await check(channel, [back as number]);
    expect(plan.imported).toEqual([]);
    expect(element(plan, old!.record_id as string)).toEqual({ kind: "rule", key: old!.record_id, name: old!.name, status: "full", issues: [],
      removed: true, source_seqs: [back] });
    expect(codes(element(plan, imported!.record_id as string))).toEqual([]);
    const { seq: swapped } = await restore(channel, [back as number], {});
    expect(await sql(channel, FALLBACK)).toEqual([imported]);
    const [entry] = await sql(channel, "SELECT * FROM change_element WHERE seq = ? AND element_key = ?", swapped as number, old!.record_id as string);
    expect(entry).toMatchObject({ guarded: 1, after_print: null, source_seq: back });
    expect(entry!.before).not.toBeNull();

    // And once more the other way round.
    await restore(channel, [swapped as number], {});
    expect(await sql(channel, FALLBACK)).toEqual([old]);
  });

  it("seither geändert oder abgewählt: bleibt bei fallback_exists", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    const [imported] = await sql(channel, FALLBACK);
    const { seq: back } = await restore(channel, [seq]);
    const [old] = await sql(channel, "SELECT * FROM rule WHERE event_type = 'channel.follow' AND is_fallback = 1");
    const exclude = [{ seq: back, kind: "rule", key: old!.record_id }];
    expect(codes(element(await check(channel, [back as number], { exclude }), imported!.record_id as string))).toEqual(["fallback_exists"]);
    await save(channel, old!, [IGNORE], { name: "Von Hand", is_fallback: true });
    const plan = await check(channel, [back as number]);
    expect(codes(element(plan, imported!.record_id as string))).toEqual(["fallback_exists"]);
    expect(element(plan, old!.record_id as string).removed).toBeUndefined();
    await restore(channel, [back as number], {});
    expect((await sql(channel, FALLBACK))[0]!.name).toBe("Von Hand");
  });
});

describe("Grenzen", () => {
  it("lehnt `remove_imported` ab, das kein gewählter Import ist oder keine Form hat", async () => {
    const channel = await addChannel();
    const seq = await importInto(channel, await exportOf(channel));
    const deletion = await remove(channel, "/alerts", await newAlert(channel, "Tanz"));
    for (const [seqs, value] of [[[seq, deletion], [{ seq: deletion }]], [[deletion], [{ seq }]], [[seq], [{ seq: 0 }]], [[seq], [seq]], [[seq], {}],
      [[seq], [{ seq, mehr: 1 }]], [[seq], Array.from({ length: 201 }, () => ({ seq }))]] as const) {
      const body = { seqs, remove_imported: value };
      const response = await send(channel, "POST", "/changes/restore/plan", body);
      expect([response.status, await response.json()], JSON.stringify(body).slice(0, 200)).toEqual([400, { error: "invalid_restore_request" }]);
    }
    const [plain, removing] = [await check(channel, [seq]), await check(channel, [seq], without(seq))];
    expect(plain.plan_id).not.toBe(removing.plan_id);
    expect((await check(channel, [seq], without(seq, seq))).plan_id).toBe(removing.plan_id);
  });

  it("ändert sich Importiertes nach dem Prüfen: plan_changed, nichts geändert", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    const request = { seqs: [seq], ...without(seq) };
    const { plan_id } = await check(channel, [seq], without(seq));
    const alert = await byName(channel, "alert", "Neu");
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Anders", doc: JSON.parse(alert.doc as string), ...identity(alert) });
    const before = await snapshot(channel);
    const response = await send(channel, "POST", "/changes/restore", { ...request, plan_id });
    expect([response.status, (await response.json() as Json).error]).toEqual([409, "plan_changed"]);
    expect(await snapshot(channel)).toEqual(before);
  });

  it("der Name eines Zählers ist danach wieder gesperrt, wenn er es vorher war, sonst frei", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    expect(await reserved(channel)).toEqual(["gesperrt"]);
    const first = await importInto(channel, body);
    expect(await reserved(channel)).toEqual([]);
    // The second import drops the counter, so there is nothing left to delete when both go.
    const second = await importInto(channel, { ...body, counters: [], rules: (body.rules as Json[]).filter((item) => item.is_fallback) });
    await restore(channel, [first, second]);
    expect(await reserved(channel)).toEqual(["gesperrt"]);
    expect(await counterValue(channel, "gesperrt")).toBeUndefined();
  });

  it("entfernte und zurückgekommene Zähler werden den Overlays gemeldet", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    const spies = await runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown) => {
      const object = instance as { broadcastCounter(counter: unknown): void; broadcastCounterRemoved(name: string): void };
      return { back: vi.spyOn(object, "broadcastCounter"), removed: vi.spyOn(object, "broadcastCounterRemoved") };
    });
    await restore(channel, [seq]);
    expect(spies.removed.mock.calls.map(([name]) => name).sort()).toEqual(["gesperrt", "neu"]);
    expect(spies.back.mock.calls.map(([counter]) => (counter as Json).name as string).sort()).toEqual(["alt", "tode"]);
  });

  it("passt das Entfernte nicht in den Verlauf: change_history_full, nichts geändert", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    const entry = await insertEntry(channel);
    await insertElement(channel, entry, { kind: "alert", key: "voll", before: { a: 1 } });
    await sql(channel, "UPDATE change_element SET guarded = 1, state_bytes = ? WHERE seq = ?", CHANGE_STATE_LIMIT_BYTES, entry);
    for (const key of ["change_state_bytes", "change_guarded_bytes"]) {
      await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, String(CHANGE_STATE_LIMIT_BYTES));
    }
    const before = await snapshot(channel);
    expect(await refused(channel, [seq])).toEqual([409, { error: "change_history_full" }]);
    expect(await snapshot(channel)).toEqual(before);
  });

  it("ein Fehler beim Entfernen jeder Art lässt den Kanal, wie er war", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    const { plan_id } = await check(channel, [seq], without(seq));
    const before = await snapshot(channel);
    for (const place of ["DELETE ON rule", "DELETE ON alert", "DELETE ON user_list", "DELETE ON counter",
      "UPDATE ON kv WHEN NEW.key = 'counter_name_tombstones'", "INSERT ON change_element WHEN NEW.after_print IS NULL"]) {
      await sql(channel, `CREATE TRIGGER abbruch BEFORE ${place} BEGIN SELECT RAISE(ABORT, 'abbruch'); END`);
      const response = await send(channel, "POST", "/changes/restore", { seqs: [seq], ...without(seq), plan_id }).catch(() => null);
      if (response) {
        expect(response.status, place).toBe(500);
        await response.arrayBuffer();
      }
      await sql(channel, "DROP TRIGGER abbruch");
      expect(await snapshot(channel), place).toEqual(before);
    }
  });

  it("ein Editor mit einem importierten Datensatz bekommt danach einen Konflikt", async () => {
    const channel = await addChannel();
    const { body, alert } = await furnish(channel);
    const seq = await importInto(channel, body);
    const open = (await sql(channel, "SELECT * FROM alert WHERE id = ?", alert.id as number))[0] ?? await byName(channel, "alert", "Neu");
    await restore(channel, [seq]);
    const now = (await sql(channel, "SELECT revision FROM alert WHERE record_id = ?", alert.record_id as string))[0]!;
    for (let revision = 1; revision < (now.revision as number); revision += 1) {
      const response = await send(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Alt", doc: alert.doc, expected_revision: revision,
        expected_record_id: open.record_id });
      expect(response.status, String(revision)).toBe(409);
      await response.arrayBuffer();
    }
  });

  it("große Stände bleiben bis zum Schreiben im Verlauf", async () => {
    const channel = await addChannel();
    const { body, alert, list, rule } = await furnish(channel);
    const seq = await importInto(channel, body);
    const { lazy } = await planned(channel, { seqs: [seq], ...without(seq) }, await directory().chatSlotState(channel.id));
    for (const [record, content] of [[alert, "doc"], [list, "upsert"], [rule, "columns"]] as const) {
      expect(lazy, content).toContain(`${record.record_id as string}:${content}`);
    }
    const plan = await planned(channel, { seqs: [seq], ...without(seq) });
    expect(step(plan, list.record_id as string).upsert).toEqual([["70", "gast", "Gast", expect.any(Number)]]);
  });

  it("eine spätere Regeländerung ohne den importierten Alert gibt ihn frei", async () => {
    const channel = await addChannel();
    const { body } = await furnish(channel);
    const seq = await importInto(channel, body);
    const alert = await byName(channel, "alert", "Neu");
    const added = await newRule(channel, [IGNORE], { name: "Danach" });
    const changed = await save(channel, added, [play(alert)], { name: "Danach" });
    expect(importedOf(await check(channel, [seq], without(seq)), seq).kept).toEqual([{ kind: "alert", name: "Neu", reason: "in_use" }]);
    // The rule goes back to what it was before it played the alert.
    expect(importedOf(await check(channel, [seq, changed.seq as number], without(seq)), seq).kept).toEqual([]);
    await restore(channel, [seq, changed.seq as number], without(seq));
    expect(await names(channel, "alert")).not.toContain("Neu");
  });
});
