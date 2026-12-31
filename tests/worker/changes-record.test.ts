import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChangeContext } from "../../src/channel/changes/context";
import { changeElement } from "../../src/channel/changes/element";
import { canonicalJson, contentPrint } from "../../src/channel/changes/print";
import {
  ChangeLogError, changeErrorResponse, recordChange, recording, type ChangeInput, type ElementChange
} from "../../src/channel/changes/record";
import { readElementState, ruleRemoved, type ElementState } from "../../src/channel/changes/state";
import { CHANGE_RETENTION_MS, type ChangeActor, type ChangeElementKind } from "../../src/shared/changes";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

type Row = Record<string, SqlStorageValue>;
const DAY = 24 * 60 * 60 * 1000;
const NOW = 20_000 * DAY;
const ACTOR: ChangeActor = { kind: "user", id: "person-1", login: "beispiel_mod", role: "manager" };
const stubs = new Set<ChannelAlarmStub>();

afterEach(async () => {
  vi.restoreAllMocks();
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

/** Runs `run` inside a channel without its own alerts and rules. */
async function inChannel(run: (ctx: ChangeContext) => void | Promise<void>, stateLimitBytes?: number): Promise<void> {
  const id = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(id);
  stubs.add(stub as unknown as ChannelAlarmStub);
  const rpc = stub as unknown as { activate(id: string): Promise<unknown>; suppressAlarmsForTest(on: boolean): Promise<void> };
  await rpc.activate(id);
  await rpc.suppressAlarmsForTest(true);
  await runInDurableObject(stub, async (_instance: unknown, state: DurableObjectState) => {
    const sql = state.storage.sql;
    sql.exec("DELETE FROM rule");
    sql.exec("DELETE FROM alert");
    await run({
      sql, transaction: (action) => state.storage.transactionSync(action),
      readKv: (key) => sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).toArray()[0]?.value ?? null,
      writeKv: (key, value) => {
        sql.exec("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
      },
      ...(stateLimitBytes === undefined ? {} : { stateLimitBytes })
    });
  });
}

const rows = (ctx: ChangeContext, query: string, ...values: SqlStorageValue[]): Row[] =>
  ctx.sql.exec(query, ...values).toArray();
const elements = (ctx: ChangeContext): Row[] => rows(ctx, "SELECT * FROM change_element ORDER BY id");
const expiry = (ctx: ChangeContext, seq: number): number =>
  Number(rows(ctx, "SELECT expires_at FROM change_entry WHERE seq = ?", seq)[0]!.expires_at);

function addAlert(ctx: ChangeContext, id: number, recordId: string, doc: unknown = { layers: [] }): void {
  ctx.sql.exec("INSERT INTO alert (id, name, doc, updated_at, record_id) VALUES (?, ?, ?, ?, ?)", id, `Alert ${recordId}`,
    typeof doc === "string" ? doc : JSON.stringify(doc), NOW, recordId);
}

const play = (id: number, ...more: unknown[]): unknown[] => [{ type: "alert", alert_id: id }, ...more];
const say = (text: string): unknown => ({ type: "chat_reply", mode: "fixed", text });
const choice = (weight: number, actions: unknown[]): unknown => ({ weight_pct: weight, actions });

function addRule(ctx: ChangeContext, recordId: string, choices: unknown, conditions: unknown[] = [], always: unknown[] = []): void {
  ctx.sql.exec(`INSERT INTO rule (event_type, position, name, conditions, always_actions, choices, updated_at, record_id)
    VALUES ('channel.cheer', 3, ?, ?, ?, ?, ?, ?)`, `Regel ${recordId}`, JSON.stringify({ v: 1, all: conditions }),
  JSON.stringify(always), typeof choices === "string" ? choices : JSON.stringify(choices), NOW, recordId);
}

function setChoices(ctx: ChangeContext, recordId: string, choices: unknown): void {
  ctx.sql.exec("UPDATE rule SET choices = ?, revision = revision + 1 WHERE record_id = ?", JSON.stringify(choices), recordId);
}

const read = (ctx: ChangeContext, kind: ChangeElementKind, key: string): ElementState => readElementState(ctx, kind, key)!;

function change(kind: ChangeElementKind, key: string, before: ElementState | null, after: ElementState | null,
  extra: Partial<ElementChange> = {}): ElementChange {
  return { kind, key, name: (before ?? after)?.name ?? key, before, after, summary: {}, guarded: false, ...extra };
}

function record(ctx: ChangeContext, changes: Iterable<ElementChange>, input: Partial<ChangeInput> = {}): number {
  let seq = 0;
  ctx.transaction(() => { seq = recordChange(ctx, { actor: ACTOR, action: "update", now: NOW, elements: changes, ...input }); });
  return seq;
}

const TABLES: Record<string, string> = { alert: "alert", rule: "rule", list: "user_list", counter: "counter" };

/** Deletes a record together with its entry, like the later callers do. */
function remove(ctx: ChangeContext, kind: ChangeElementKind, key: string, now = NOW): number {
  const before = read(ctx, kind, key);
  ctx.sql.exec(`DELETE FROM ${TABLES[kind]!} WHERE ${kind === "counter" ? "name" : "record_id"} = ?`, key);
  return record(ctx, [change(kind, key, before, null)], { action: "delete", now });
}

/** A change of an alert whose state before it is about `bytes` long. */
function fill(ctx: ChangeContext, key: string, bytes: number, deleted = false): number {
  const state: ElementState = { key, name: key, row: { text: "x".repeat(bytes) }, print: "p", refs: null };
  return record(ctx, [change("settings", key, state, deleted ? null : state)], { action: deleted ? "delete" : "update" });
}

function expectSums(ctx: ChangeContext): void {
  const sums = rows(ctx, `SELECT COALESCE(SUM(LENGTH(CAST(before AS BLOB))), 0) AS stored, COALESCE(SUM(state_bytes), 0) AS total,
    COALESCE(SUM(CASE WHEN guarded = 1 THEN state_bytes END), 0) AS guarded FROM change_element`)[0]!;
  expect(sums.stored).toBe(sums.total);
  expect(Number(ctx.readKv("change_state_bytes") ?? 0)).toBe(sums.total);
  expect(Number(ctx.readKv("change_guarded_bytes") ?? 0)).toBe(sums.guarded);
}

function errorOf(run: () => void): unknown {
  try { run(); } catch (error) { return error; }
  return null;
}

describe("content print", () => {
  it("is the checksum of the canonical JSON", async () => {
    for (const value of ["", "ä€😀", "x".repeat(55), "x".repeat(56), "x".repeat(63), "x".repeat(64), "x".repeat(5_000),
      { b: [1, null, { d: true, c: "x" }], a: 1.5 }]) {
      const digest = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(canonicalJson(value)));
      expect(contentPrint(value)).toBe([...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join(""));
    }
  });

  it("ignores the order of keys, not of list entries", () => {
    expect(canonicalJson({ b: 1, a: { d: [2, 1], c: undefined } })).toBe('{"a":{"d":[2,1]},"b":1}');
    expect(contentPrint({ b: 1, a: 2 })).toBe(contentPrint({ a: 2, b: 1 }));
    expect(contentPrint([1, 2])).not.toBe(contentPrint([2, 1]));
  });
});

describe("element state", () => {
  it("der Fingerabdruck ändert sich nicht durch Umsortieren, Revision oder Schlüsselreihenfolge", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    addRule(ctx, "r", [{ weight_pct: 100, actions: play(1) }]);
    const rule = read(ctx, "rule", "r").print;
    ctx.sql.exec(`UPDATE rule SET position = 9, revision = 9, updated_at = 9, activation_state = 'pending',
      activation_revision = 9, activation_operation = 'op', choices = ?`,
    '[{"actions":[{"alert_id":1,"type":"alert"}],"weight_pct":100}]');
    expect(read(ctx, "rule", "r").print).toBe(rule);

    const alert = read(ctx, "alert", "a").print;
    ctx.sql.exec("UPDATE alert SET id = 7, revision = 9, updated_at = 9, media_last_id = 1, media_next_id = 2");
    expect(read(ctx, "alert", "a").print).toBe(alert);

    ctx.sql.exec("INSERT INTO counter (name, label, value, updated_at) VALUES ('tode', 'Tode', 7, 1)");
    const counter = read(ctx, "counter", "tode").print;
    ctx.sql.exec("UPDATE counter SET value = 8, updated_at = 2");
    expect(read(ctx, "counter", "tode").print).toBe(counter);
  }));

  it("der Fingerabdruck ändert sich durch jedes inhaltliche Feld", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    addRule(ctx, "r", [choice(100, play(1))]);
    ctx.sql.exec("INSERT INTO counter (name, label, value, updated_at) VALUES ('tode', 'Tode', 7, 1)");
    ctx.sql.exec("INSERT INTO user_list (name, record_id) VALUES ('Gäste', 'l')");
    ctx.sql.exec(`INSERT INTO list_member (user_id, list_id, login, display_name, added_at)
      SELECT 'gast', id, 'gast', 'Gast', 1 FROM user_list WHERE record_id = 'l'`);
    ctx.sql.exec("INSERT INTO media (id, r2_key, kind, mime, bytes, name, created_at) VALUES (5, 'c/x/geheim', 'video', 'video/mp4', 4, 'Clip', 1)");
    const cases: Array<[ChangeElementKind, string, string[]]> = [
      ["alert", "a", ["UPDATE alert SET name = 'Neu'", `UPDATE alert SET doc = '{"layers":[],"duration_ms":5}'`]],
      ["counter", "tode", ["UPDATE counter SET label = 'Neu'", "UPDATE counter SET goal = 5"]],
      ["list", "l", ["UPDATE user_list SET name = 'Neu' WHERE record_id = 'l'", "UPDATE list_member SET display_name = 'Neu'",
        "DELETE FROM list_member"]],
      ["media", "5", ["UPDATE media SET name = 'Neu'", "UPDATE media SET trim_start_ms = 5", "UPDATE media SET trim_end_ms = 5"]],
      ["rule", "r", ["event_type = 'channel.raid'", "enabled = 0", "enabled = 1", "name = 'Neu'", `conditions = '{"v":1,"all":[1]}'`,
        "text_override = 'x'", "cooldown_s = 5", "cooldown_scope = 'user'", "priority = 1", "is_fallback = 1",
        "is_legacy_fallback = 1", "always_actions = '[1]'", "choices = '[]'", "needs_remote = 1", "tts_user_text = 1",
        "include_gifts = 1"].map((field) => `UPDATE rule SET ${field}`)]
    ];
    for (const [kind, key, updates] of cases) {
      for (const update of updates) {
        const print = read(ctx, kind, key).print;
        ctx.sql.exec(update);
        expect(read(ctx, kind, key).print, update).not.toBe(print);
      }
    }
  }));

  it("enthält alle Spalten, aber weder Medienwahl noch R2-Schlüssel, und bei Listen die Mitglieder", () => inChannel((ctx) => {
    const columns = (table: string): string[] => rows(ctx, `PRAGMA table_info(${table})`).map((row) => String(row.name));
    addAlert(ctx, 1, "a");
    addRule(ctx, "r", []);
    ctx.sql.exec("INSERT INTO user_list (id, name, record_id) VALUES (50, 'Gäste', 'l')");
    for (const user of ["zwei", "eins"]) ctx.sql.exec(`INSERT INTO list_member (user_id, list_id, login, display_name, added_at)
      VALUES (?, 50, ?, 'Gast', 3)`, user, user);
    ctx.sql.exec("INSERT INTO media (id, r2_key, kind, mime, bytes, name, created_at) VALUES (5, 'c/x/geheim', 'video', 'video/mp4', 4, 'Clip', 1)");
    expect(Object.keys(read(ctx, "alert", "a").row)).toEqual(
      [...columns("alert").filter((name) => name !== "media_last_id" && name !== "media_next_id"), "places"]);
    expect(Object.keys(read(ctx, "rule", "r").row)).toEqual(columns("rule"));
    expect(Object.keys(read(ctx, "media", "5").row)).toEqual(columns("media").filter((name) => name !== "r2_key" && name !== "loudness"));
    expect(read(ctx, "list", "l")).toMatchObject({ key: "l", name: "Gäste", row: { id: 50, record_id: "l", revision: 1,
      members: [["eins", "eins", "Gast", 3], ["zwei", "zwei", "Gast", 3]] } });
    expect(readElementState(ctx, "alert", "fehlt")).toBeNull();
    expect(readElementState(ctx, "settings", "timezone")).toMatchObject({ row: { timezone: "Europe/Berlin" }, refs: null });
    // Nothing is ever read of these, and a group nobody knows is a mistake.
    for (const [kind, key] of [["link", "overlay"], ["topfi_secret", "topfi"], ["settings", "fehlt"]] as const) {
      expect(() => readElementState(ctx, kind, key), kind).toThrow(TypeError);
    }
  }));
});

describe("removed variants", () => {
  it("`removed` nennt jede weggefallene Variante einzeln", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    addAlert(ctx, 2, "b");
    const twenty = choice(20, play(1, say("zwanzig")));
    const thirty = choice(30, play(1, say("dreißig")));
    const other = choice(50, play(2));
    addRule(ctx, "r", [twenty, thirty, other]);
    const before = read(ctx, "rule", "r");
    const twentyRemoved = { index: 0, weight_pct: 20, actions: play(1, say("zwanzig")), alert_record_ids: ["a"] };
    const thirtyRemoved = { index: 1, weight_pct: 30, actions: play(1, say("dreißig")), alert_record_ids: ["a"] };
    const removedBy = (choices: unknown): unknown => { setChoices(ctx, "r", choices); return ruleRemoved(before, read(ctx, "rule", "r")); };

    expect(removedBy([thirty, other])).toEqual([twentyRemoved]);
    expect(removedBy([choice(100, play(2))])).toEqual([twentyRemoved, thirtyRemoved]);
    expect(removedBy([choice(20, play(1, say("anders"))), thirty, other])).toEqual([twentyRemoved]);
    expect(removedBy([other, choice(10, play(1, say("dreißig"))), choice(40, play(1, say("zwanzig")))])).toEqual([]);
    expect(ruleRemoved(before, null)).toEqual([twentyRemoved, thirtyRemoved,
      { index: 2, weight_pct: 50, actions: play(2), alert_record_ids: ["b"] }]);
  }));

  it("unterscheidet gleiche Varianten nach ihrem Gewicht und lässt Varianten ohne Alert weg", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    addRule(ctx, "r", [choice(20, play(1)), choice(30, play(1)), choice(50, [say("nur Chat")])]);
    const before = read(ctx, "rule", "r");
    setChoices(ctx, "r", [choice(30, play(1))]);
    expect(ruleRemoved(before, read(ctx, "rule", "r"))).toEqual([
      { index: 0, weight_pct: 20, actions: play(1), alert_record_ids: ["a"] }]);
  }));

  it("erkennt gleiche Varianten auch, wenn die übrigen Gewichte mitgewachsen sind", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    addAlert(ctx, 2, "b");
    addRule(ctx, "r", [choice(20, play(1)), choice(30, play(1)), choice(50, play(2))]);
    const before = read(ctx, "rule", "r");
    for (const [index, weights] of [[0, [38, 62]], [0, [30, 70]], [1, [29, 71]]] as const) {
      setChoices(ctx, "r", [choice(weights[0], play(1)), choice(weights[1], play(2))]);
      expect(ruleRemoved(before, read(ctx, "rule", "r")), String(weights)).toMatchObject([{ index }]);
    }
  }));

  it("vergleicht Alerts über `record_id`, nicht über ihre ID", () => inChannel((ctx) => {
    const topfi = (id: number): unknown => ({ type: "topfi", fallback_alert_id: id });
    addAlert(ctx, 1, "a");
    addRule(ctx, "r", [choice(50, play(1)), choice(50, [topfi(1)])]);
    const before = read(ctx, "rule", "r");
    ctx.sql.exec("UPDATE alert SET id = 7");
    addAlert(ctx, 1, "fremd");
    const sameIds = read(ctx, "rule", "r");
    setChoices(ctx, "r", [choice(50, play(7)), choice(50, [topfi(7)])]);
    expect(ruleRemoved(before, read(ctx, "rule", "r"))).toEqual([]);
    expect(ruleRemoved(before, sameIds)).toEqual([{ index: 0, weight_pct: 50, actions: play(1), alert_record_ids: ["a"] },
      { fallback_alert_record_id: "a", path: "choices[1].actions[0]" }]);

    addRule(ctx, "unbekannt", [choice(100, play(99))]);
    const unknown = read(ctx, "rule", "unbekannt");
    expect(ruleRemoved(unknown, unknown)).toEqual([]);
  }));

  it("nennt entfernte Ersatz-Alerts für Topfi mit ihrer Stelle", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    addAlert(ctx, 2, "b");
    const topfi = (id: number): unknown => ({ type: "topfi", fallback_alert_id: id });
    addRule(ctx, "r", [choice(40, [say("x"), topfi(1)]), choice(60, [topfi(2)])]);
    const before = read(ctx, "rule", "r");
    setChoices(ctx, "r", [choice(100, [topfi(2)])]);
    expect(ruleRemoved(before, read(ctx, "rule", "r"))).toEqual([
      { fallback_alert_record_id: "a", path: "choices[0].actions[1]" }]);
    expect(ruleRemoved(before, null)).toEqual([{ fallback_alert_record_id: "a", path: "choices[0].actions[1]" },
      { fallback_alert_record_id: "b", path: "choices[1].actions[0]" }]);
  }));
});

describe("recording", () => {
  it("speichert nur den Stand davor", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a", { layers: [], sound_media_id: 4 });
    const before = read(ctx, "alert", "a");
    ctx.sql.exec("UPDATE alert SET name = 'Neu', revision = 2");
    const after = read(ctx, "alert", "a");
    const seq = record(ctx, [change("alert", "a", before, after, { summary: { fields: ["name"] }, sourceSeq: 3 })],
      { origin: "restore", reason: "grund", operationId: "op-1" });
    expect(rows(ctx, "SELECT * FROM change_entry")).toEqual([{ seq, at: NOW, expires_at: NOW + CHANGE_RETENTION_MS,
      actor_kind: "user", actor_id: "person-1", actor_login: "beispiel_mod", actor_role: "manager", action: "update",
      origin: "restore", reason: "grund", operation_id: "op-1" }]);
    const [element] = elements(ctx);
    expect(element).toMatchObject({ seq, element_kind: "alert", element_key: "a", element_name: "Alert a",
      summary: '{"fields":["name"]}', refs: '{"media":[4]}', removed: null, state_version: 21, after_print: after.print,
      guarded: 0, source_seq: 3 });
    expect(JSON.parse(String(element!.before))).toEqual(before.row);
    expect(String(element!.before)).not.toContain("Neu");
    expectSums(ctx);
  }));

  it("speichert beim Anlegen keinen Stand", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    const after = read(ctx, "alert", "a");
    record(ctx, [change("alert", "a", null, after, { guarded: true })], { action: "create" });
    expect(elements(ctx)[0]).toMatchObject({ before: null, state_version: null, state_bytes: 0, refs: null, removed: null,
      after_print: after.print, guarded: 0 });
    expectSums(ctx);
  }));

  it("Verweise stehen mit `record_id` in `refs`, auch wenn die ID später neu vergeben wird", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    addAlert(ctx, 2, "b");
    ctx.sql.exec("INSERT INTO user_list (id, name, record_id) VALUES (50, 'Gäste', 'l')");
    addRule(ctx, "r", [choice(50, play(1, { type: "counter", counter: "tode", delta: 1 })),
      choice(50, [{ type: "topfi", fallback_alert_id: 2 }]), choice(0, play(99))],
    [{ field: "user.id", op: "in_list", value: { list_id: 50 } }]);
    remove(ctx, "rule", "r");
    remove(ctx, "alert", "a");
    addAlert(ctx, 1, "fremd");
    expect(JSON.parse(String(elements(ctx)[0]!.refs))).toEqual({
      alerts: [{ id: 1, record_id: "a", name: "Alert a" }, { id: 99, record_id: null, name: null },
        { id: 2, record_id: "b", name: "Alert b" }],
      lists: [{ id: 50, record_id: "l", name: "Gäste" }], counters: ["tode"], webhooks: [] });
  }));

  it("Webhook-Ziele stehen mit ID und Name in `refs`, nie mit Host oder Adresse", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    ctx.writeKv("webhook_targets", JSON.stringify([
      { id: "ziel-1", name: "Discord", host: "geheim.example", kid: "k", iv: "geheim-iv", ct: "geheim-ct" },
      { id: "ziel-2", name: "Ungenutzt", host: "geheim.example", kid: "k", iv: "geheim-iv", ct: "geheim-ct" }]));
    const webhook = (id: string): unknown => ({ type: "webhook", target_id: id, template: "Hallo" });
    addRule(ctx, "r", [choice(100, play(1, webhook("ziel-1")))], [], [webhook("ziel-1"), webhook("weg")]);
    remove(ctx, "rule", "r");
    const refs = String(elements(ctx)[0]!.refs);
    expect(JSON.parse(refs)).toMatchObject({ webhooks: [{ id: "ziel-1", name: "Discord" }, { id: "weg", name: null }] });
    expect(refs).not.toContain("geheim");
    ctx.writeKv("webhook_targets", "{kaputt");
    addRule(ctx, "s", [], [], [webhook("ziel-1")]);
    expect(read(ctx, "rule", "s").refs).toMatchObject({ webhooks: [{ id: "ziel-1", name: null }] });
  }));

  it("verlängert auch Einträge ohne Namen und Webhook-Ziele in `refs`", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    ctx.sql.exec("INSERT INTO user_list (id, name, record_id) VALUES (50, 'Gäste', 'l')");
    addRule(ctx, "r", [choice(100, play(1))], [{ field: "user.id", op: "in_list", value: { list_id: 50 } }]);
    const [rule, list] = [remove(ctx, "rule", "r"), remove(ctx, "list", "l")];
    ctx.sql.exec("UPDATE change_element SET refs = ? WHERE seq = ?", JSON.stringify({
      alerts: [{ id: 1, record_id: "a" }], lists: [{ id: 50, record_id: "l" }], counters: [] }), rule);
    const alert = remove(ctx, "alert", "a", NOW + 80 * DAY);
    expect([expiry(ctx, rule), expiry(ctx, list)]).toEqual([expiry(ctx, alert), expiry(ctx, alert)]);
  }));

  it("löst mehr als 100 Verweise einer Regel auf", () => inChannel((ctx) => {
    const ids = Array.from({ length: 150 }, (_value, index) => index + 1);
    for (const id of ids) addAlert(ctx, id, `a${String(id)}`);
    addRule(ctx, "r", ids.map((id) => choice(0, play(id))));
    const refs = read(ctx, "rule", "r").refs;
    expect(refs).toMatchObject({ alerts: ids.map((id) => ({ id, record_id: `a${String(id)}` })) });
  }));

  it("schützt Löschungen, Regelstände mit `removed` und was der Aufrufer nennt", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    addAlert(ctx, 2, "b");
    addRule(ctx, "r", [choice(50, play(1)), choice(50, play(2))]);
    let before = read(ctx, "rule", "r");
    setChoices(ctx, "r", [choice(100, play(2))]);
    let after = read(ctx, "rule", "r");
    record(ctx, [change("rule", "r", before, after)]);
    before = after;
    ctx.sql.exec("UPDATE rule SET enabled = 0");
    after = read(ctx, "rule", "r");
    record(ctx, [change("rule", "r", before, after)]);
    record(ctx, [change("rule", "r", before, after, { guarded: true })]);
    remove(ctx, "alert", "a");
    expect(elements(ctx).map((row) => row.guarded)).toEqual([1, 0, 1, 1]);
    expect(JSON.parse(String(elements(ctx)[0]!.removed))).toEqual([
      { index: 0, weight_pct: 50, actions: play(1), alert_record_ids: ["a"] }]);
    expectSums(ctx);
  }));

  it("defektes JSON wird roh aufbewahrt", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a", "{kaputt");
    addAlert(ctx, 2, "b");
    addRule(ctx, "r", "[{defekt");
    const before = read(ctx, "rule", "r");
    setChoices(ctx, "r", [choice(100, play(2))]);
    record(ctx, [change("rule", "r", before, read(ctx, "rule", "r"))]);
    remove(ctx, "alert", "a");
    const [rule, alert] = elements(ctx);
    expect(JSON.parse(String(rule!.before))).toMatchObject({ choices: "[{defekt" });
    expect(JSON.parse(String(alert!.before))).toMatchObject({ doc: "{kaputt" });
    // Unreadable is not the same as "points to nothing", and what the rule lost cannot be told: keep it.
    expect(rule).toMatchObject({ refs: '{"unreadable":true}', removed: null, guarded: 1 });
    expect(alert).toMatchObject({ refs: '{"unreadable":true}', guarded: 1 });
  }));

  it("nennt weggefallene Varianten auch, wenn nur die Bedingungen defekt sind", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    addRule(ctx, "r", [choice(100, play(1))]);
    ctx.sql.exec("UPDATE rule SET conditions = '{kaputt'");
    const rule = remove(ctx, "rule", "r");
    expect(JSON.parse(String(elements(ctx)[0]!.refs))).toEqual({ unreadable: true,
      alerts: [{ id: 1, record_id: "a", name: "Alert a" }], lists: [], counters: [], webhooks: [] });
    expect(JSON.parse(String(elements(ctx)[0]!.removed))).toEqual([
      { index: 0, weight_pct: 100, actions: play(1), alert_record_ids: ["a"] }]);
    const alert = remove(ctx, "alert", "a", NOW + 80 * DAY);
    expect(expiry(ctx, rule)).toBe(expiry(ctx, alert));
  }));

  it("schreibt höchstens 10 Zeilen je Einzeländerung", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    addAlert(ctx, 2, "b");
    fill(ctx, "erste", 10);
    fill(ctx, "zweite", 10, true);
    const written = (run: () => void): number => {
      let count = 0;
      const exec = ctx.sql.exec.bind(ctx.sql);
      const cursors: Array<SqlStorageCursor<Row>> = [];
      const sql = new Proxy(ctx.sql, { get: (_target, name) => name === "exec" ? (query: string, ...values: SqlStorageValue[]) => {
        const cursor = exec(query, ...values);
        cursors.push(cursor);
        return cursor;
      } : undefined });
      const original = ctx.sql;
      ctx.sql = sql;
      const writeKv = ctx.writeKv;
      ctx.writeKv = (key, value) => { cursors.push(exec("UPDATE kv SET value = ? WHERE key = ?", value, key)); };
      run();
      ctx.sql = original;
      ctx.writeKv = writeKv;
      for (const cursor of cursors) count += cursor.rowsWritten;
      return count;
    };
    const deletedRows = written(() => ctx.sql.exec("DELETE FROM alert WHERE record_id = 'b'"));
    const state = read(ctx, "alert", "a");
    expect(written(() => record(ctx, [change("alert", "a", state, state)]))).toBe(10);
    expect(written(() => remove(ctx, "alert", "a"))).toBe(10 + deletedRows);
  }));

  it("nimmt Stände einzeln entgegen", () => inChannel((ctx) => {
    for (let id = 1; id <= 3; id += 1) addAlert(ctx, id, `a${String(id)}`);
    const stored: number[] = [];
    function* all(): Generator<ElementChange> {
      for (let id = 1; id <= 3; id += 1) {
        stored.push(elements(ctx).length);
        yield change("alert", `a${String(id)}`, read(ctx, "alert", `a${String(id)}`), null);
      }
    }
    record(ctx, all(), { action: "import" });
    expect(stored).toEqual([0, 1, 2]);
    expectSums(ctx);
  }));
});

describe("limit of the stored states", () => {
  const before = (ctx: ChangeContext): boolean[] => elements(ctx).map((row) => row.before !== null);

  it("über der Obergrenze verlieren die ältesten ungeschützten Stände ihren Inhalt", () => inChannel((ctx) => {
    fill(ctx, "geschützt", 200, true);
    for (const key of ["eins", "zwei", "drei"]) fill(ctx, key, 200);
    expect(before(ctx)).toEqual([true, true, true, true]);
    fill(ctx, "vier", 200);
    expect(before(ctx)).toEqual([true, false, true, true, true]);
    expect(elements(ctx)[1]).toMatchObject({ element_name: "eins", state_version: 21, state_bytes: 0 });
    fill(ctx, "löschen", 400, true);
    expect(before(ctx)).toEqual([true, false, false, false, true, true]);
    expectSums(ctx);
  }, 900));

  it("verdrängt mehr als einen Schwung alter Stände", () => inChannel((ctx) => {
    for (let index = 0; index < 120; index += 1) fill(ctx, `k${String(index)}`, 10);
    fill(ctx, "groß", 9_900, true);
    expect(before(ctx).filter(Boolean).length).toBeLessThan(10);
    expect(before(ctx).slice(-1)).toEqual([true]);
    expectSums(ctx);
  }, 10_000));

  it("berichtigt eine zu hohe Summe, statt jede Änderung zu sperren", () => inChannel((ctx) => {
    fill(ctx, "geschützt", 100, true);
    ctx.writeKv("change_state_bytes", "5000");
    fill(ctx, "danach", 100);
    expect(before(ctx)).toEqual([true, true]);
    expectSums(ctx);
  }, 900));

  it("zählt vor dem Ablehnen nach, wenn die geschützte Summe zu hoch ist", () => inChannel((ctx) => {
    fill(ctx, "geschützt", 100, true);
    for (const deleted of [true, false]) {
      ctx.writeKv("change_guarded_bytes", "5000");
      ctx.writeKv("change_state_bytes", "5000");
      fill(ctx, "danach", 100, deleted);
      expectSums(ctx);
    }
    expect(before(ctx)).toEqual([true, true, true]);
  }, 900));

  it("nutzt den Platz bis genau zur Grenze", () => inChannel((ctx) => {
    const overhead = JSON.stringify({ text: "" }).length;
    fill(ctx, "gewöhnlich", 100 - overhead);
    fill(ctx, "geschützt", 200 - overhead, true);
    expect(before(ctx)).toEqual([true, true]);
    expect((errorOf(() => fill(ctx, "ein Byte zu viel", 101 - overhead, true)) as ChangeLogError).code)
      .toBe("change_history_full");
    expect(before(ctx)).toEqual([true, true]);
    fill(ctx, "passt genau", 100 - overhead, true);
    expect(before(ctx)).toEqual([false, true, true]);
    expect(ctx.readKv("change_guarded_bytes")).toBe("300");
    expectSums(ctx);
  }, 300));

  it("scheitert ein späteres Element, bleibt auch das schon Verdrängte erhalten", () => inChannel((ctx) => {
    fill(ctx, "geschützt", 200, true);
    fill(ctx, "gewöhnlich", 400);
    const snapshot = (): unknown => [rows(ctx, "SELECT * FROM change_entry"), elements(ctx), rows(ctx, "SELECT * FROM kv ORDER BY key")];
    const unchanged = snapshot();
    const state = (bytes: number): ElementState => ({ key: "x", name: "x", row: { text: "x".repeat(bytes) }, print: "p", refs: null });
    let evicted = false;
    function* two(): Generator<ElementChange> {
      yield change("settings", "eins", state(400), null);
      evicted = elements(ctx)[1]!.before === null;
      yield change("settings", "zwei", state(400), null);
    }
    expect((errorOf(() => record(ctx, two(), { action: "delete" })) as ChangeLogError).code).toBe("change_history_full");
    expect(evicted).toBe(true);
    expect(snapshot()).toEqual(unchanged);
    expectSums(ctx);
  }, 900));

  it("reicht der Platz für Geschütztes nicht, wird abgelehnt", () => inChannel((ctx) => {
    fill(ctx, "geschützt", 600, true);
    fill(ctx, "gewöhnlich", 100);
    const snapshot = [rows(ctx, "SELECT * FROM change_entry"), elements(ctx), rows(ctx, "SELECT * FROM kv ORDER BY key")];
    const error = errorOf(() => fill(ctx, "zu groß", 400, true));
    expect(error).toBeInstanceOf(ChangeLogError);
    expect((error as ChangeLogError).code).toBe("change_history_full");
    expect([rows(ctx, "SELECT * FROM change_entry"), elements(ctx), rows(ctx, "SELECT * FROM kv ORDER BY key")]).toEqual(snapshot);

    // Without a protected state the change goes on, if need be without its state, and costs nobody else theirs.
    fill(ctx, "notfalls ohne", 400);
    expect(before(ctx)).toEqual([true, true, false]);
    expect(elements(ctx)[2]).toMatchObject({ state_version: 21, state_bytes: 0, guarded: 0, after_print: "p" });
    expectSums(ctx);
  }, 900));

  it("mit `origin = rollback` wird kein Stand gespeichert und keine Obergrenze geprüft", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    addRule(ctx, "r", [choice(100, play(1))]);
    fill(ctx, "geschützt", 280, true);
    const rejected = read(ctx, "rule", "r");
    expect((errorOf(() => record(ctx, [change("rule", "r", rejected, null)], { action: "delete" })) as ChangeLogError).code)
      .toBe("change_history_full");
    record(ctx, [change("rule", "r", rejected, null, { guarded: true })], { action: "delete", origin: "rollback" });
    expect(elements(ctx)[1]).toMatchObject({ before: null, state_version: null, state_bytes: 0, refs: null, removed: null,
      after_print: null, guarded: 0 });
    expectSums(ctx);
  }, 300));
});

describe("Verlängern", () => {
  const AT_80 = NOW + 80 * DAY;
  const EXTENDED = AT_80 + CHANGE_RETENTION_MS;

  it("verlängert Einträge, deren `removed` den Alert nennt, samt gelöschten Listen und Zählern", () => inChannel((ctx) => {
    for (const [id, key] of [[1, "a"], [2, "b"], [3, "c"]] as const) addAlert(ctx, id, key);
    for (const [id, key] of [[50, "l"], [51, "andere"]] as const) {
      ctx.sql.exec("INSERT INTO user_list (id, name, record_id) VALUES (?, ?, ?)", id, `Liste ${key}`, key);
    }
    for (const name of ["tode", "andere"]) {
      ctx.sql.exec("INSERT INTO counter (name, label, updated_at) VALUES (?, ?, 1)", name, name);
    }
    const inList = [{ field: "user.id", op: "in_list", value: { list_id: 50 } }];
    addRule(ctx, "variante", [choice(50, play(1)), choice(50, play(3))]);
    addRule(ctx, "gelöscht", [choice(100, play(1, { type: "counter", counter: "tode", delta: 1 }))], inList);
    addRule(ctx, "ersatz", [choice(100, [{ type: "topfi", fallback_alert_id: 2 }])]);
    addRule(ctx, "fremd", [choice(100, play(3))]);

    const state = read(ctx, "rule", "variante");
    setChoices(ctx, "variante", [choice(100, play(3))]);
    const variant = record(ctx, [change("rule", "variante", state, read(ctx, "rule", "variante"))]);
    const list = read(ctx, "list", "l");
    const renamed = record(ctx, [change("list", "l", list, list)]);
    const linked = [variant, remove(ctx, "rule", "gelöscht"), remove(ctx, "rule", "ersatz"), remove(ctx, "list", "l"),
      remove(ctx, "counter", "tode")];
    const others = [renamed, remove(ctx, "rule", "fremd"), remove(ctx, "list", "andere"), remove(ctx, "counter", "andere")];

    const states = [read(ctx, "alert", "a"), read(ctx, "alert", "b")];
    ctx.sql.exec("DELETE FROM alert WHERE id < 3");
    const deleted = record(ctx, states.map((alert) => change("alert", alert.key, alert, null)), { action: "import", now: AT_80 });
    expect([deleted, ...linked].map((seq) => expiry(ctx, seq))).toEqual(Array(6).fill(EXTENDED));
    expect(others.map((seq) => expiry(ctx, seq))).toEqual(Array(4).fill(NOW + CHANGE_RETENTION_MS));
  }));

  it("verlängert nicht beim Ändern, nicht bei einer Rücknahme und nichts Abgelaufenes", () => inChannel((ctx) => {
    addAlert(ctx, 1, "a");
    addRule(ctx, "r", [choice(100, play(1))]);
    const rule = remove(ctx, "rule", "r");
    const alert = read(ctx, "alert", "a");
    record(ctx, [change("alert", "a", alert, alert)], { now: AT_80 });
    record(ctx, [change("alert", "a", alert, null)], { now: AT_80, action: "delete", origin: "rollback" });
    record(ctx, [change("alert", "a", alert, null)], { now: NOW + CHANGE_RETENTION_MS, action: "delete" });
    expect(expiry(ctx, rule)).toBe(NOW + CHANGE_RETENTION_MS);
  }));

  it("liest die Regelelemente für viele Alerts nur einmal", () => inChannel((ctx) => {
    for (let id = 1; id <= 100; id += 1) {
      addAlert(ctx, id, `a${String(id)}`);
      addRule(ctx, `r${String(id)}`, [choice(100, play(id))]);
      remove(ctx, "rule", `r${String(id)}`);
    }
    const states = Array.from({ length: 100 }, (_value, index) => read(ctx, "alert", `a${String(index + 1)}`));
    const queries: string[] = [];
    const sql = ctx.sql;
    ctx.sql = new Proxy(sql, { get: (_target, name) => name === "exec" ? (query: string, ...values: SqlStorageValue[]) => {
      expect(values.length).toBeLessThanOrEqual(100);
      queries.push(query);
      return sql.exec(query, ...values);
    } : undefined });
    record(ctx, states.map((alert) => change("alert", alert.key, alert, null)), { action: "import", now: AT_80 });
    expect(queries.filter((query) => /removed IS NOT NULL/u.test(query))).toHaveLength(1);
    ctx.sql = sql;
    expect(rows(ctx, "SELECT COUNT(*) AS n FROM change_entry WHERE expires_at = ?", EXTENDED)).toEqual([{ n: 101 }]);
  }));
});

describe("large list", () => {
  it("liest und speichert 5.000 Mitglieder in einem Stand", () => inChannel((ctx) => {
    ctx.sql.exec("INSERT INTO user_list (id, name, record_id) VALUES (50, 'Gäste', 'l')");
    ctx.sql.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
      INSERT INTO list_member (user_id, list_id, login, display_name, added_at)
      SELECT 'gast-' || i, 50, 'gast_' || i, 'Gast ' || i, 1 FROM n`);
    remove(ctx, "list", "l");
    expect((JSON.parse(String(elements(ctx)[0]!.before)) as { members: unknown[] }).members).toHaveLength(5_000);
    expectSums(ctx);
  }));
});

describe("errors", () => {
  it("meldet einen gescheiterten Eintrag als solchen, auch bei einer doppelten Kennung", () => inChannel(async (ctx) => {
    record(ctx, [], { operationId: "einmal" });
    const error = errorOf(() => record(ctx, [], { operationId: "einmal" }));
    expect(error).toBeInstanceOf(ChangeLogError);
    const response = changeErrorResponse(error)!;
    expect([response.status, await response.json()]).toEqual([500, { error: "change_log_failed" }]);
    const full = changeErrorResponse(new ChangeLogError("change_history_full"))!;
    expect([full.status, full.headers.get("Cache-Control"), await full.json()])
      .toEqual([409, "no-store", { error: "change_history_full" }]);
    expect(changeErrorResponse(new Error("anders"))).toBeNull();
  }));

  it("lässt Fehler des Aufrufers unverändert durch", () => inChannel((ctx) => {
    const own = new Error("eigener Abbruch");
    function* failing(): Generator<ElementChange> {
      yield change("settings", "timezone", null, null);
      throw own;
    }
    expect(errorOf(() => record(ctx, failing()))).toBe(own);
    expect(rows(ctx, "SELECT * FROM change_entry")).toEqual([]);
  }));
});

describe("the cause of a refused change", () => {
  const thrownBy = (run: () => unknown): unknown => {
    try { run(); } catch (error) { return error; }
    return null;
  };
  const update = { kind: "alert", key: "a", actor: ACTOR, now: NOW } as const;

  it("is logged with its code, but never with a value", () => inChannel((ctx) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    record(ctx, [], { operationId: "geheim-1" });
    expect(thrownBy(() => record(ctx, [], { operationId: "geheim-1" }))).toMatchObject({ code: "change_log_failed" });
    expect(log.mock.calls).toEqual([[expect.stringMatching(
      /^change_log_failed: Error: UNIQUE constraint failed: change_entry\.operation_id.*SQLITE_CONSTRAINT/u)]]);

    // These messages contain what they stumbled over.
    log.mockClear();
    const fail = (cause: () => unknown): void => {
      expect(thrownBy(() => recording(cause))).toMatchObject({ code: "change_log_failed" });
    };
    fail(() => JSON.parse("geheimer Inhalt"));
    fail(() => ctx.sql.exec("SELECT 1 FROM alert WHERE geheim Inhalt"));
    fail(() => { throw new Error("Person 123_456_789".replaceAll("_", "")); });
    fail(() => { throw "geheim"; });
    expect(log).toHaveBeenCalledTimes(4);
    const logged = log.mock.calls.flat().join("\n");
    expect(logged).toContain("SyntaxError");
    expect(logged).toContain("SQLITE_ERROR");
    expect(logged).not.toMatch(/geheim|Inhalt|[0-9]{6}/u);
  }));

  it("is also reported if a state cannot be read, but errors of the change itself pass", () => inChannel((ctx) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    addAlert(ctx, 1, "a");
    const failing = (at: number): ChangeContext => {
      let reads = 0;
      const sql = new Proxy(ctx.sql, { get: (target, key) => key !== "exec" ? Reflect.get(target, key) as unknown
        : (query: string, ...values: SqlStorageValue[]) => {
          if (query.startsWith("SELECT * FROM alert") && ++reads === at) throw new Error("disk I/O error: SQLITE_IOERR");
          return target.exec(query, ...values);
        } });
      return { ...ctx, sql };
    };
    for (const at of [1, 2]) {
      expect(thrownBy(() => changeElement(failing(at), update, () => undefined)), String(at))
        .toMatchObject({ name: "ChangeLogError", code: "change_log_failed" });
    }
    const own = new Error("eigener Fehler");
    expect(thrownBy(() => changeElement(ctx, update, () => { throw own; }))).toBe(own);
    expect(rows(ctx, "SELECT * FROM change_entry")).toEqual([]);
  }));
});
