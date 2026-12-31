import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { CHANGE_RETENTION_MS, CHANGE_STATE_LIMIT_BYTES, type ChangeActor } from "../../src/shared/changes";
import { actorHeaders } from "./actor";
import { alertInFirstScene } from "./first-scene";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Rpc = Record<string, (...args: unknown[]) => Promise<unknown>>;

interface DirectoryRpc {
  touchUser(userId: string, login: string): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<{ ok: boolean }>;
  addMember(channelId: string, userId: string, login: string, role: "manager", addedBy: string): Promise<boolean>;
  setStatus(channelId: string, status: "suspended"): Promise<{ ok: boolean }>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
}

interface Channel { id: string; cookie: string; actor: ChangeActor }
interface Write { method: string; path: string; body: Json }

const DAY = 24 * 60 * 60 * 1000;
const testEnv = env as unknown as WorkerEnvironment;
const stubs = new Set<ChannelAlarmStub>();
const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
let sequence = 0;

/** An active channel, seen by one of its managers. */
async function addChannel(): Promise<Channel> {
  const id = uniqueTwitchId();
  const managerId = uniqueTwitchId();
  sequence += 1;
  const login = `verlauf_${String(sequence)}`;
  const manager = `verlauf_mod_${String(sequence)}`;
  await directory().touchUser(id, login);
  await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  const activated = await activateChannel(testEnv, id);
  if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  const stub = env.CHANNEL.getByName(id) as unknown as ChannelAlarmStub & Rpc;
  stubs.add(stub);
  await stub.suppressAlarmsForTest!(true);
  const { epoch } = await directory().touchUser(managerId, manager);
  await directory().storeIdentityToken(managerId, "fixture-identity-token", Date.now());
  await directory().addMember(id, managerId, manager, "manager", id);
  const now = Math.floor(Date.now() / 1_000);
  const cookie = (await createSessionCookie(testEnv.SESSION_KEY!, { uid: managerId, login: manager, epoch, exp: now + 86_400 },
    now)).split(";")[0]!;
  return { id, cookie, actor: { kind: "user", id: managerId, login: manager, role: "manager" } };
}

function send(channel: Channel, write: Write, environment = testEnv): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${write.path}`, { method: write.method,
    headers: { cookie: channel.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(write.method === "GET" ? {} : { body: JSON.stringify(write.body) }) }), environment);
}

async function call(channel: Channel, method: string, path: string, body: Json = {}): Promise<Json> {
  const response = await send(channel, { method, path, body });
  const text = await response.text();
  expect(response.ok, `${method} ${path}: ${text}`).toBe(true);
  return text ? JSON.parse(text) as Json : {};
}

function sql(channel: Channel, query: string, ...bindings: SqlStorageValue[]): Promise<Json[]> {
  return runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) =>
    state.storage.sql.exec(query, ...bindings).toArray());
}

/** The history, oldest first, with the JSON columns parsed. */
async function history(channel: Channel): Promise<Json[]> {
  const parsed = (value: string | null): unknown => value === null ? null : JSON.parse(value);
  return (await sql(channel, `SELECT entry.*, element.* FROM change_entry AS entry
    LEFT JOIN change_element AS element ON element.seq = entry.seq ORDER BY entry.seq, element.id`))
    .map((row) => ({ ...row, summary: parsed(row.summary), refs: parsed(row.refs), removed: parsed(row.removed),
      before: parsed(row.before) }));
}

const clearHistory = async (channel: Channel): Promise<void> => {
  for (const query of ["DELETE FROM change_entry", "DELETE FROM change_element", "DELETE FROM kv WHERE key LIKE 'change_%'"]) {
    await sql(channel, query);
  }
};

/** Everything a write could have changed. */
async function snapshot(channel: Channel): Promise<Json[][]> {
  return Promise.all(["alert", "rule", "kv", "cooldown", "change_entry", "change_element"].map((table) =>
    sql(channel, `SELECT * FROM ${table} ORDER BY 1`)));
}

/** Leaves no room for another protected state. */
async function fillHistory(channel: Channel): Promise<void> {
  await sql(channel, `INSERT INTO change_element (seq, element_kind, element_key, element_name, summary, state_version,
    state_bytes, before, guarded) VALUES (0, 'settings', 'voll', 'voll', '{}', 17, ?, '{}', 1)`, CHANGE_STATE_LIMIT_BYTES);
  for (const key of ["change_state_bytes", "change_guarded_bytes"]) {
    await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, String(CHANGE_STATE_LIMIT_BYTES));
  }
}

const identity = (row: Json): Json => ({ expected_revision: row.revision, expected_record_id: row.record_id });
const play = (id: number, ...more: Json[]): Json[] => [{ type: "alert", alert_id: id }, ...more];
const choice = (weight: number, actions: Json[]): Json => ({ weight_pct: weight, actions });
const ruleBody = (choices: Json[], name = "Regel"): Json => ({ event_type: "channel.cheer", name, enabled: true, priority: 0,
  conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null,
  always_actions: [], choices });

async function alertDoc(channel: Channel): Promise<Json> {
  return (await call(channel, "GET", "/alerts")).alerts[0].doc as Json;
}

async function newAlert(channel: Channel, name: string): Promise<Json> {
  return alertInFirstScene(channel.id, await call(channel, "POST", "/alerts", { name, doc: await alertDoc(channel), expected_revision: 0 }));
}

const newRule = (channel: Channel, choices: Json[], name = "Regel"): Promise<Json> =>
  call(channel, "POST", "/rules", { ...ruleBody(choices, name), expected_revision: 0 });

const updateRule = (channel: Channel, rule: Json, choices: Json[], name = "Regel"): Promise<Json> =>
  call(channel, "PUT", `/rules/${String(rule.id)}`, { ...ruleBody(choices, name), ...identity(rule) });

const orderOf = async (channel: Channel, type: string): Promise<string[]> =>
  (await sql(channel, "SELECT record_id FROM rule WHERE event_type = ? ORDER BY position, id", type)).map((row) => row.record_id as string);

/** The seven writes on alerts and rules, each on its own record. */
async function sevenWrites(channel: Channel): Promise<Record<string, Write>> {
  const doc = await alertDoc(channel);
  const [used, changed, deleted] = [await newAlert(channel, "Verwendet"), await newAlert(channel, "Geändert"),
    await newAlert(channel, "Gelöscht")];
  const choices = [choice(100, play(used.id))];
  const [rule, oldRule] = [await newRule(channel, choices, "Geändert"), await newRule(channel, choices, "Gelöscht")];
  for (const name of ["Raid eins", "Raid zwei"]) {
    await call(channel, "POST", "/rules", { ...ruleBody(choices, name), event_type: "channel.raid", expected_revision: 0 });
  }
  const raid = (await call(channel, "GET", "/rules?event_type=channel.raid")).rules as Json[];
  const by = (key: string): Json => Object.fromEntries(raid.map((item) => [item.id, item[key]]));
  return {
    createRule: { method: "POST", path: "/rules", body: { ...ruleBody(choices, "Neu"), expected_revision: 0 } },
    updateRule: { method: "PUT", path: `/rules/${String(rule.id)}`, body: { ...ruleBody(choices, "Umbenannt"), ...identity(rule) } },
    deleteRule: { method: "DELETE", path: `/rules/${String(oldRule.id)}`, body: identity(oldRule) },
    reorderRules: { method: "POST", path: "/rules/reorder", body: { event_type: "channel.raid",
      ids: raid.filter((item) => !item.is_fallback && !item.is_legacy_fallback).map((item) => item.id as number).reverse(),
      expected_revisions: by("revision"), expected_record_ids: by("record_id") } },
    createAlert: { method: "POST", path: "/alerts", body: { name: "Neu", doc, expected_revision: 0 } },
    updateAlert: { method: "PUT", path: `/alerts/${String(changed.id)}`, body: { name: "Umbenannt", doc, ...identity(changed) } },
    deleteAlert: { method: "DELETE", path: `/alerts/${String(deleted.id)}`, body: identity(deleted) }
  };
}

/** Sends a write and returns how many rows it wrote for the history: entry, element, sums and highest revision. */
function historyRows(channel: Channel, write: Write): Promise<number> {
  return runInDurableObject(env.CHANNEL.getByName(channel.id), async (instance: unknown, state: DurableObjectState) => {
    const storage = state.storage.sql;
    const exec = storage.exec.bind(storage);
    const cursors: Array<SqlStorageCursor<Record<string, SqlStorageValue>>> = [];
    storage.exec = ((query: string, ...values: SqlStorageValue[]) => {
      const cursor = exec(query, ...values);
      if (/(?:INTO|UPDATE) change_/u.test(query) ||
          /INTO kv/u.test(query) && /^(?:change_|revision_high_water$)/u.test(String(values[0]))) cursors.push(cursor);
      return cursor;
    }) as typeof storage.exec;
    try {
      const response = await (instance as { fetch(request: Request): Promise<Response> }).fetch(
        new Request(`https://channel.internal${write.path}`, { method: write.method, body: JSON.stringify(write.body),
          headers: { ...actorHeaders(), "content-type": "application/json" } }));
      expect(response.ok, write.path).toBe(true);
      return cursors.reduce((sum, cursor) => sum + cursor.rowsWritten, 0);
    } finally { storage.exec = exec; }
  });
}

async function suspendActiveChannels(): Promise<void> {
  for (const channel of await directory().allChannels()) {
    if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
  }
}

beforeEach(suspendActiveChannels);

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await suspendActiveChannels();
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

describe("Alerts, Regeln und Reihenfolge im Verlauf", () => {
  it("jede der sieben Aktionen erzeugt genau einen Eintrag mit Person und Rolle", async () => {
    const channel = await addChannel();
    const writes = await sevenWrites(channel);
    const order = await orderOf(channel, "channel.raid");
    const recordId = async (table: string, name: string): Promise<string> =>
      (await sql(channel, `SELECT record_id FROM ${table} WHERE name = ?`, name))[0]!.record_id as string;
    const oldRow = async (table: string, id: string): Promise<Json> => {
      const [row] = await sql(channel, `SELECT * FROM ${table} WHERE id = ?`, Number(id.split("/").at(-1)));
      delete row!.media_last_id;
      delete row!.media_next_id;
      return row!;
    };
    const expected: Record<string, () => Promise<Json>> = {
      createRule: async () => ({ action: "create", element_kind: "rule", element_key: await recordId("rule", "Neu"),
        element_name: "Neu", summary: { event_type: "channel.cheer" }, before: null, state_version: null, guarded: 0 }),
      updateRule: async () => ({ action: "update", element_kind: "rule", element_key: await recordId("rule", "Umbenannt"),
        element_name: "Geändert", summary: { event_type: "channel.cheer", fields: ["name"], name: "Umbenannt" }, guarded: 0 }),
      deleteRule: async () => ({ action: "delete", element_kind: "rule", element_key: writes.deleteRule!.body.expected_record_id,
        element_name: "Gelöscht", summary: { event_type: "channel.cheer" }, after_print: null, guarded: 1,
        removed: [{ index: 0, weight_pct: 100, actions: [{ type: "alert", alert_id: expect.any(Number) }],
          alert_record_ids: [await recordId("alert", "Verwendet")] }] }),
      reorderRules: async () => ({ action: "reorder", element_kind: "rule_order", element_key: "channel.raid",
        element_name: "channel.raid", summary: { fields: ["record_ids"] }, before: { record_ids: order }, refs: null, guarded: 0 }),
      createAlert: async () => ({ action: "create", element_kind: "alert", element_key: await recordId("alert", "Neu"),
        element_name: "Neu", summary: {}, before: null, state_version: null, guarded: 0 }),
      updateAlert: async () => ({ action: "update", element_kind: "alert", element_key: await recordId("alert", "Umbenannt"),
        element_name: "Geändert", summary: { fields: ["name"], name: "Umbenannt" }, guarded: 0 }),
      deleteAlert: async () => ({ action: "delete", element_kind: "alert", element_key: writes.deleteAlert!.body.expected_record_id,
        element_name: "Gelöscht", summary: {}, after_print: null, guarded: 1 })
    };
    for (const [name, write] of Object.entries(writes)) {
      await clearHistory(channel);
      const row = /^(?:PUT|DELETE)$/u.test(write.method)
        ? await oldRow(write.path.startsWith("/rules") ? "rule" : "alert", write.path) : null;
      const from = Date.now();
      await call(channel, write.method, write.path, write.body);
      const entries = await history(channel);
      expect(entries, name).toHaveLength(1);
      expect(entries[0], name).toMatchObject({ actor_kind: "user", actor_id: channel.actor.id, actor_login: channel.actor.login,
        actor_role: "manager", origin: null, reason: null, ...await expected[name]!() });
      expect(entries[0]!.at).toBeGreaterThanOrEqual(from);
      expect(entries[0]!.expires_at).toBe(entries[0]!.at + CHANGE_RETENTION_MS);
      if (row) expect(entries[0]!.before, name).toEqual(write.path.startsWith("/rules") ? row : { ...row, places: [["main", null, null, null, 1]] });
    }
    expect(await orderOf(channel, "channel.raid")).not.toEqual(order);
  });

  it("Speichern ohne Unterschied ist auch ein Eintrag", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Gleich");
    const rule = await newRule(channel, [choice(100, play(alert.id))]);
    const rules = (await call(channel, "GET", "/rules?event_type=channel.cheer")).rules as Json[];
    const by = (key: string): Json => Object.fromEntries(rules.map((item) => [item.id, item[key]]));
    await clearHistory(channel);
    await call(channel, "POST", "/rules/reorder", { event_type: "channel.cheer",
      ids: rules.filter((item) => !item.is_fallback && !item.is_legacy_fallback).map((item) => item.id as number),
      expected_revisions: by("revision"), expected_record_ids: by("record_id") });
    await updateRule(channel, rule, [choice(100, play(alert.id))]);
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Gleich", doc: alert.doc, ...identity(alert) });
    expect((await history(channel)).map((entry) => [entry.action, entry.element_kind, entry.summary.fields, entry.guarded]))
      .toEqual([["reorder", "rule_order", [], 0], ["update", "rule", [], 0], ["update", "alert", [], 0]]);
  });

  it("nennt die geänderten Felder eines Alerts und einer Regel", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Felder");
    const rule = await newRule(channel, [choice(100, play(alert.id))]);
    await clearHistory(channel);
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Felder",
      doc: { ...alert.doc, duration_ms: Number(alert.doc.duration_ms) + 500 }, ...identity(alert) });
    await call(channel, "PUT", `/rules/${String(rule.id)}`, { ...ruleBody([choice(100, play(alert.id))]), enabled: false,
      conditions: { v: 1, all: [{ field: "twitch.bits", op: "gte", value: 5 }] }, ...identity(rule) });
    expect((await history(channel)).map((entry) => entry.summary)).toEqual([
      { fields: ["doc.duration_ms"] }, { event_type: "channel.cheer", fields: ["conditions", "enabled"] }]);
  });

  it("scheitert der Eintrag, ist nichts geändert, und die Meldung lautet nicht `alert_name_exists`", async () => {
    const channel = await addChannel();
    const writes = await sevenWrites(channel);
    await sql(channel, `CREATE TRIGGER broken_history BEFORE INSERT ON change_element BEGIN SELECT RAISE(ABORT, 'kaputt'); END`);
    const before = await snapshot(channel);
    for (const [name, write] of Object.entries(writes)) {
      const response = await send(channel, write);
      expect(await response.json(), name).toEqual({ error: "change_log_failed" });
      expect(response.status, name).toBe(500);
      expect(await snapshot(channel), name).toEqual(before);
    }

    // A name that is really taken is still reported as such, and leaves no entry.
    for (const name of ["createAlert", "updateAlert"]) {
      const response = await send(channel, { ...writes[name]!, body: { ...writes[name]!.body, name: " Verwendet " } });
      expect(await response.json(), name).toEqual({ error: "alert_name_exists" });
      expect(response.status, name).toBe(409);
    }
    await sql(channel, "DROP TRIGGER broken_history");
    expect((await send(channel, { ...writes.createAlert!, body: { ...writes.createAlert!.body, name: "Verwendet" } })).status).toBe(409);
    expect(await snapshot(channel)).toEqual(before);
    for (const write of Object.values(writes)) await call(channel, write.method, write.path, write.body);
  });

  it("lehnt bei vollem Verlauf nur ab, was etwas entfernt", async () => {
    const channel = await addChannel();
    const writes = await sevenWrites(channel);
    const kept = await newAlert(channel, "Bleibt");
    const rule = await newRule(channel, [choice(50, play(kept.id)), choice(50, play(1))], "Zwei Varianten");
    await fillHistory(channel);
    const before = await snapshot(channel);
    const variant = { method: "PUT", path: `/rules/${String(rule.id)}`,
      body: { ...ruleBody([choice(100, play(1))]), ...identity(rule) } };
    for (const write of [writes.deleteRule!, writes.deleteAlert!, variant]) {
      const response = await send(channel, write);
      expect(await response.json(), write.path).toEqual({ error: "change_history_full" });
      expect(response.status, write.path).toBe(409);
      expect(await snapshot(channel), write.path).toEqual(before);
    }
    for (const name of ["createRule", "updateRule", "reorderRules", "createAlert", "updateAlert"]) {
      await call(channel, writes[name]!.method, writes[name]!.path, writes[name]!.body);
    }
  });

  it("Entfernen einer Variante ist geschützt und nennt sie in `removed`", async () => {
    const channel = await addChannel();
    const [gone, stays] = [await newAlert(channel, "Weg"), await newAlert(channel, "Bleibt")];
    const actions = play(gone.id, { type: "chat_reply", mode: "fixed", text: "Danke" });
    const rule = await newRule(channel, [choice(30, actions), choice(70, play(stays.id))]);
    await clearHistory(channel);
    await updateRule(channel, rule, [choice(100, play(stays.id))]);
    const [entry] = await history(channel);
    expect(entry).toMatchObject({ action: "update", guarded: 1,
      removed: [{ index: 0, weight_pct: 30, actions, alert_record_ids: [gone.record_id] }],
      refs: { alerts: [{ id: gone.id, record_id: gone.record_id }, { id: stays.id, record_id: stays.record_id }] } });
    expect(JSON.parse(entry!.before.choices)).toEqual([choice(30, actions), choice(70, play(stays.id))]);
  });

  it("Varianten an Tag 0 entfernt, Alert an Tag 80 gelöscht: Der Regelstand läuft mit dem Alert-Stand ab", async () => {
    const channel = await addChannel();
    const [gone, stays] = [await newAlert(channel, "Weg"), await newAlert(channel, "Bleibt")];
    const rule = await newRule(channel, [choice(30, play(gone.id)), choice(70, play(stays.id))]);
    await clearHistory(channel);
    const changed = await updateRule(channel, rule, [choice(100, play(stays.id))]);
    await updateRule(channel, changed, [choice(100, play(stays.id))], "Umbenannt");
    await sql(channel, "UPDATE change_entry SET at = at - ?, expires_at = expires_at - ?", 80 * DAY, 80 * DAY);
    await call(channel, "DELETE", `/alerts/${String(gone.id)}`, identity(gone));
    const [variant, renamed, deleted] = await history(channel);
    expect(deleted).toMatchObject({ action: "delete", element_key: gone.record_id });
    expect(variant!.expires_at).toBe(deleted!.expires_at);
    expect(variant!.expires_at).toBeGreaterThan(variant!.at + 169 * DAY);
    expect(renamed!.expires_at).toBe(renamed!.at + CHANGE_RETENTION_MS);
  });

  it("Regel an Tag 0 gelöscht, ihr Alert an Tag 80: Beide Stände laufen zusammen ab", async () => {
    const channel = await addChannel();
    const gone = await newAlert(channel, "Weg");
    const rule = await newRule(channel, [choice(100, play(gone.id))]);
    await clearHistory(channel);
    await call(channel, "DELETE", `/rules/${String(rule.id)}`, identity(rule));
    await sql(channel, "UPDATE change_entry SET at = at - ?, expires_at = expires_at - ?", 80 * DAY, 80 * DAY);
    await call(channel, "DELETE", `/alerts/${String(gone.id)}`, identity(gone));
    const [ruleEntry, alertEntry] = await history(channel);
    expect(ruleEntry).toMatchObject({ action: "delete", element_kind: "rule", element_key: rule.record_id });
    expect(alertEntry).toMatchObject({ action: "delete", element_kind: "alert", element_key: gone.record_id });
    expect(ruleEntry!.expires_at).toBe(alertEntry!.expires_at);
  });

  it("scheitert der Eintrag bei einer Regel, die die Sub-Abdeckung ändert, ist nichts geändert", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Sub");
    // Only this rule asks for subscriptions, so switching it on changes what has to be covered.
    await sql(channel, "DELETE FROM rule WHERE event_type = 'alertwerk.sub'");
    const body = { ...ruleBody([choice(100, play(alert.id))], "Sub"), event_type: "alertwerk.sub", enabled: false };
    const rule = await call(channel, "POST", "/rules", { ...body, expected_revision: 0 });
    const write = { method: "PUT", path: `/rules/${String(rule.id)}`, body: { ...body, enabled: true, ...identity(rule) } };
    await sql(channel, `INSERT INTO sub_state (user_id, tier, source, updated_at, source_event_at) VALUES ('77', '1000', 'paid', 1, 1)`);
    const state = async (): Promise<unknown> => [await snapshot(channel), await sql(channel, "SELECT * FROM sub_state")];
    const before = await state();
    await sql(channel, `CREATE TRIGGER broken_history BEFORE INSERT ON change_element BEGIN SELECT RAISE(ABORT, 'kaputt'); END`);
    const response = await send(channel, write);
    expect(await response.json()).toEqual({ error: "change_log_failed" });
    expect(await state()).toEqual(before);
    // Without the fault the same write does touch the coverage.
    await sql(channel, "DROP TRIGGER broken_history");
    await call(channel, write.method, write.path, write.body);
    expect((await sql(channel, "SELECT ended_at FROM sub_state"))[0]!.ended_at).not.toBeNull();
  });

  it("defektes JSON in Regel und Alert: Ändern und Löschen gehen weiter, der Rohstand bleibt", async () => {
    const channel = await addChannel();
    const [changed, deleted, used] = [await newAlert(channel, "Eins"), await newAlert(channel, "Zwei"), await newAlert(channel, "Drei")];
    const choices = [choice(100, play(used.id))];
    const [rule, oldRule] = [await newRule(channel, choices, "Eins"), await newRule(channel, choices, "Zwei")];
    await sql(channel, "UPDATE alert SET doc = '{kaputt' WHERE id IN (?, ?)", changed.id, deleted.id);
    await sql(channel, "UPDATE rule SET choices = '[{kaputt' WHERE id IN (?, ?)", rule.id, oldRule.id);
    await clearHistory(channel);
    await call(channel, "PUT", `/alerts/${String(changed.id)}`, { name: "Eins", doc: used.doc, ...identity(changed) });
    await call(channel, "DELETE", `/alerts/${String(deleted.id)}`, identity(deleted));
    await updateRule(channel, rule, choices, "Eins");
    await call(channel, "DELETE", `/rules/${String(oldRule.id)}`, identity(oldRule));
    const entries = await history(channel);
    expect(entries.map((entry) => entry.before.doc ?? entry.before.choices)).toEqual(["{kaputt", "{kaputt", "[{kaputt", "[{kaputt"]);
    expect(entries.map((entry) => entry.refs)).toEqual(Array(4).fill({ unreadable: true }));
    expect(entries[0]!.summary).toEqual({ fields: ["doc"] });
    expect(entries[2]!.summary).toEqual({ event_type: "channel.cheer", fields: ["choices"] });
  });

  it("schreibt je Änderung höchstens 10 zusätzliche Zeilen, beim Löschen mit dem Höchststand der Revision 11", async () => {
    const channel = await addChannel();
    const writes = await sevenWrites(channel);
    const first = await newAlert(channel, "Vorher");
    await clearHistory(channel);
    await sql(channel, "DELETE FROM kv WHERE key = 'revision_high_water'");
    // The first deletion creates the three rows in `kv`, each with an entry in the index of the primary key.
    expect(await historyRows(channel, { method: "DELETE", path: `/alerts/${String(first.id)}`, body: identity(first) })).toBe(14);
    const written: Record<string, number> = {};
    for (const [name, write] of Object.entries(writes)) {
      await sql(channel, "UPDATE kv SET value = '0' WHERE key = 'revision_high_water'");
      written[name] = await historyRows(channel, write);
    }
    expect(written).toEqual({ createRule: 8, updateRule: 10, deleteRule: 11, reorderRules: 10, createAlert: 8, updateAlert: 10,
      deleteAlert: 11 });
    const rule = await newRule(channel, [choice(50, play(1)), choice(50, [{ type: "chat_reply", mode: "fixed", text: "Danke" }])]);
    expect(await historyRows(channel, { method: "PUT", path: `/rules/${String(rule.id)}`, body: { ...identity(rule),
      ...ruleBody([choice(100, [{ type: "chat_reply", mode: "fixed", text: "Danke" }])]) } })).toBe(10);
  });
});

describe("Rücknahme einer Chat-Regel", () => {
  const chatRule = (name: string): Json => ({ ...ruleBody([], name), event_type: "channel.chat.message", cooldown_s: 5,
    always_actions: [{ type: "chat_reply", mode: "fixed", text: "Danke" }] });

  /** The Worker's environment in which the reserved chat slot is lost after the write. */
  function losingSlot(): WorkerEnvironment {
    const real = directory() as unknown as Rpc;
    return { ...testEnv, DIRECTORY: { getByName: () => new Proxy({}, { get: (_target, name: string) =>
      name === "commitChatSlotReservation" ? async () => false : (...args: unknown[]) => real[name]!(...args) }) }
    } as unknown as WorkerEnvironment;
  }

  it.each([["mit Platz im Verlauf", false], ["bei vollem geschütztem Platz", true]])(
    "Anlegen und Ändern werden vollständig zurückgenommen, %s", async (_name, full) => {
      const channel = await addChannel();
      vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
      const disabled = await call(channel, "POST", "/rules", { ...chatRule("Vorher"), enabled: false, expected_revision: 0 });
      const rules = (): Promise<Json[]> => sql(channel, "SELECT * FROM rule ORDER BY id");
      const content = (rows: Json[]): Json[] => rows.map((row) => ({ ...row, revision: 0, updated_at: 0 }));
      const before = await rules();

      for (const [write, action, takenBack] of [
        [{ method: "POST", path: "/rules", body: { ...chatRule("Neu"), expected_revision: 0 } }, "create", "delete"],
        [{ method: "PUT", path: `/rules/${String(disabled.id)}`, body: { ...chatRule("Nachher"), ...identity(disabled) } },
          "update", "update"]] as const) {
        await clearHistory(channel);
        if (full) await fillHistory(channel);
        const response = await send(channel, write, losingSlot());
        expect(await response.json()).toMatchObject({ error: "validation_failed", fields: [{ code: "chat_capacity" }] });
        expect(response.status).toBe(409);
        expect(content(await rules()), action).toEqual(content(before));
        const entries = await history(channel);
        const person = { actor_kind: "user", actor_id: channel.actor.id, actor_login: channel.actor.login, actor_role: "manager" };
        expect(entries, action).toMatchObject([{ ...person, action, origin: null, element_kind: "rule", guarded: 0 },
          { ...person, action: takenBack, origin: "rollback", element_kind: "rule", element_key: entries[0]!.element_key,
            before: null, state_version: null, removed: null, guarded: 0 }]);
        expect(entries).toHaveLength(2);
        if (action === "update") expect(entries[0]!.before === null).toBe(full);
      }
    });
});

describe("Regel direkt unter einer anderen anlegen", () => {
  const positions = async (channel: Channel): Promise<Json[]> => sql(channel,
    "SELECT name, position, revision, is_fallback FROM rule WHERE event_type = 'channel.cheer' ORDER BY position, id");
  const names = async (channel: Channel): Promise<string[]> => (await positions(channel))
    .map((row) => row.is_fallback ? "Sonst" : row.name as string);
  /** Drei Regeln über „Sonst“, dazu der Rumpf einer Kopie. */
  async function seed(channel: Channel): Promise<{ rules: Json[]; copy: (after: unknown) => Write }> {
    const choices = [choice(100, play((await newAlert(channel, "Alert")).id))];
    const rules: Json[] = [];
    for (const name of ["Eins", "Zwei", "Drei"]) rules.push(await newRule(channel, choices, name));
    return { rules, copy: (after) => ({ method: "POST", path: "/rules",
      body: { ...ruleBody(choices, "Kopie"), expected_revision: 0, after_record_id: after } }) };
  }

  it("legt sie in einem Schritt an, mit einem Eintrag und ohne neue Revision der übrigen", async () => {
    const channel = await addChannel();
    const { rules, copy } = await seed(channel);
    const before = await positions(channel);
    await clearHistory(channel);

    const response = await send(channel, copy(rules[0]!.record_id));

    expect(response.status).toBe(201);
    const created = await response.json() as Json;
    expect(created).toMatchObject({ name: "Kopie", position: rules[0]!.position + 1, revision: 1 });
    expect(created).not.toHaveProperty("after_record_id");
    const after = await positions(channel);
    expect(after.map((row) => row.is_fallback ? "Sonst" : row.name)).toEqual(["Eins", "Kopie", "Zwei", "Drei", "Sonst"]);
    expect(new Set(after.map((row) => row.position)).size).toBe(after.length);
    expect(after.filter((row) => row.name !== "Kopie").map((row) => row.revision)).toEqual(before.map((row) => row.revision));
    expect(await history(channel)).toMatchObject([{ element_kind: "rule", element_key: created.record_id, element_name: "Kopie" }]);
    expect(await history(channel)).toHaveLength(1);
  });

  it("bleibt über „Sonst“, auch unter der letzten Regel und mit „Sonst“ selbst als Ziel", async () => {
    const channel = await addChannel();
    const { rules, copy } = await seed(channel);
    expect((await send(channel, copy(rules[2]!.record_id))).status).toBe(201);
    expect(await names(channel)).toEqual(["Eins", "Zwei", "Drei", "Kopie", "Sonst"]);
    const [fallback] = await sql(channel, "SELECT record_id FROM rule WHERE event_type = 'channel.cheer' AND is_fallback = 1");
    expect((await send(channel, copy(fallback!.record_id))).status).toBe(201);
    expect(await names(channel)).toEqual(["Eins", "Zwei", "Drei", "Kopie", "Kopie", "Sonst"]);
  });

  it("legt nichts an, wenn es die andere Regel nicht gibt oder sie zu einem anderen Ereignis gehört", async () => {
    const channel = await addChannel();
    const { copy } = await seed(channel);
    const [raid] = await sql(channel, "SELECT record_id FROM rule WHERE event_type = 'channel.raid' LIMIT 1");
    const before = await snapshot(channel);
    for (const target of [crypto.randomUUID(), raid!.record_id, "", 5, null]) {
      const response = await send(channel, copy(target));
      expect(response.status, String(target)).toBe(400);
      expect(await response.json()).toMatchObject({ error: "validation_failed",
        fields: [{ field: "after_record_id", code: "not_found" }] });
    }
    expect(await snapshot(channel)).toEqual(before);
  });
});
