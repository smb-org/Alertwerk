import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { importElements, minimumImportBytes } from "../../src/channel/changes/import";
import { requireProtectedRoom } from "../../src/channel/changes/record";
import type { ChangeContext } from "../../src/channel/changes/context";
import { createSessionCookie } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { CHANGE_RETENTION_MS, CHANGE_STATE_LIMIT_BYTES } from "../../src/shared/changes";
import { testActor } from "./actor";
import { alertInFirstScene } from "./first-scene";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Rpc = Record<string, (...args: unknown[]) => Promise<unknown>>;
type Access = Record<string, string>;

interface DirectoryRpc {
  touchUser(userId: string, login: string): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<{ ok: boolean }>;
  setStatus(channelId: string, status: "suspended"): Promise<{ ok: boolean }>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
}

interface Channel { id: string; cookie: string; rpc: Rpc }

const DAY = 24 * 60 * 60 * 1000;
const SUPER_ADMIN_ID = "9001";
const testEnv = env as unknown as WorkerEnvironment;
const TOKEN: Access = { authorization: `Bearer ${testEnv.ADMIN_TOKEN}` };
const stubs = new Set<ChannelAlarmStub>();
const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
let sequence = 0;

async function sessionCookie(id: string, login: string): Promise<string> {
  const { epoch } = await directory().touchUser(id, login);
  await directory().storeIdentityToken(id, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  return (await createSessionCookie(testEnv.SESSION_KEY!, { uid: id, login, epoch, exp: now + 86_400 }, now)).split(";")[0]!;
}

async function addChannel(): Promise<Channel> {
  const id = uniqueTwitchId();
  sequence += 1;
  const login = `import_${String(sequence)}`;
  await directory().touchUser(id, login);
  await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  const activated = await activateChannel(testEnv, id);
  if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  const stub = env.CHANNEL.getByName(id) as unknown as ChannelAlarmStub & Rpc;
  stubs.add(stub);
  await stub.suppressAlarmsForTest!(true);
  return { id, cookie: await sessionCookie(id, login), rpc: stub };
}

function send(channel: Channel, method: string, path: string, body: Json = {}): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${path}`, { method,
    headers: { cookie: channel.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body) }) }), testEnv);
}

async function call(channel: Channel, method: string, path: string, body: Json = {}): Promise<Json> {
  const response = await send(channel, method, path, body);
  const text = await response.text();
  expect(response.ok, `${method} ${path}: ${text}`).toBe(true);
  return text ? JSON.parse(text) as Json : {};
}

async function exportOf(channel: Channel): Promise<Json> {
  const response = await handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}/export`, { headers: TOKEN }), testEnv);
  expect(response.status).toBe(200);
  return await response.json() as Json;
}

function importInto(channel: Channel, body: Json, access: Access = TOKEN): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}/import`, { method: "POST", body: JSON.stringify(body),
    headers: { ...access, origin: "https://alertwerk.test", "content-type": "application/json" } }), testEnv);
}

async function imported(channel: Channel, body: Json, access: Access = TOKEN): Promise<void> {
  const response = await importInto(channel, body, access);
  expect(response.status, await response.text()).toBe(200);
}

function inChannel<T>(channel: Channel, run: (state: DurableObjectState, instance: Json) => T | Promise<T>): Promise<T> {
  return runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown, state: DurableObjectState) =>
    run(state, instance as Json));
}

const sql = (channel: Channel, query: string, ...bindings: SqlStorageValue[]): Promise<Json[]> =>
  inChannel(channel, (state) => state.storage.sql.exec(query, ...bindings).toArray());

const clearHistory = async (channel: Channel): Promise<void> => {
  for (const query of ["DELETE FROM change_entry", "DELETE FROM change_element", "DELETE FROM kv WHERE key LIKE 'change_%'"]) {
    await sql(channel, query);
  }
};

const entries = (channel: Channel): Promise<Json[]> => sql(channel, "SELECT * FROM change_entry ORDER BY seq");

async function elements(channel: Channel): Promise<Json[]> {
  const parsed = (value: string | null): unknown => value === null ? null : JSON.parse(value);
  return (await sql(channel, "SELECT * FROM change_element ORDER BY id")).map((row) => ({ ...row, summary: parsed(row.summary),
    before: parsed(row.before), refs: parsed(row.refs), removed: parsed(row.removed) }));
}

/** Every row of every table. */
function snapshot(channel: Channel): Promise<unknown> {
  return inChannel(channel, (state) => state.storage.sql.exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'
    AND name NOT LIKE 'sqlite%' AND name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY name`).toArray()
    .map(({ name }) => [name, state.storage.sql.exec(`SELECT * FROM "${name}"`).toArray()]));
}

/** All that leaves the transaction: messages to overlays and goals, alarm, EventSub subscriptions, cache of the rules. */
const SIDE_EFFECTS = ["notifyTopfiOverlayConfigChanged", "broadcastCounter", "broadcastCounterRemoved", "nextWake",
  "queueEventSubReconcile", "invalidateRuleCache"];

/** Notes from now on which of `SIDE_EFFECTS` happen. */
async function watchSideEffects(channel: Channel): Promise<() => Promise<string[]>> {
  await inChannel(channel, (_state, instance) => {
    const seen: string[] = [];
    instance.seenForTest = seen;
    for (const name of SIDE_EFFECTS) {
      const original = (instance[name] as (...args: unknown[]) => unknown).bind(instance);
      instance[name] = (...args: unknown[]): unknown => { seen.push(name); return original(...args); };
    }
  });
  return () => inChannel(channel, (_state, instance) => (instance.seenForTest as string[]).splice(0));
}

/** Leaves room for so many protected bytes; `guarded = false` fills up with ordinary states instead. */
async function fillHistory(channel: Channel, room = 0, guarded = true): Promise<void> {
  const bytes = CHANGE_STATE_LIMIT_BYTES - room;
  await sql(channel, `INSERT INTO change_element (seq, element_kind, element_key, element_name, summary, state_version,
    state_bytes, before, guarded) VALUES (0, 'settings', 'voll', 'voll', '{}', 17, ?, '{}', ?)`, bytes, guarded ? 1 : 0);
  for (const [key, value] of [["change_state_bytes", bytes], ["change_guarded_bytes", guarded ? bytes : 0]] as const) {
    await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, String(value));
  }
}

const identity = (row: Json): Json => ({ expected_revision: row.revision, expected_record_id: row.record_id });
const person = (id: string, login: string): Json => ({ user_id: id, login, display_name: login.toUpperCase() });
const play = (id: number): Json[] => [{ type: "alert", alert_id: id }];
const ruleBody = (type: string, name: string, choices: Json[], more: Json = {}): Json => ({ event_type: type, name, enabled: true,
  priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null,
  always_actions: [], choices, ...more });
const CHAT_RULE = (alertId: number): Json => ({ id: 9_000, position: -1, is_fallback: false, is_legacy_fallback: false, include_gifts: false,
  ...ruleBody("channel.chat.message", "Chat", [{ weight_pct: 100, actions: play(alertId) }], { cooldown_s: 60 }) });

/** Something of every kind an import replaces. */
async function furnish(channel: Channel): Promise<Json> {
  const { alerts } = await call(channel, "GET", "/alerts");
  const alert = await alertInFirstScene(channel.id,
    await call(channel, "POST", "/alerts", { name: "Eigener", doc: alerts[0].doc, expected_revision: 0 }));
  const list = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
  await call(channel, "POST", `/lists/${String(list.id)}/members`, { ...person("70", "gast"), ...identity(list) });
  const counter = await call(channel, "POST", "/counters", { label: "Tode" });
  const rule = await call(channel, "POST", "/rules", { ...ruleBody("channel.cheer", "Eigene",
    [{ weight_pct: 100, actions: play(alert.id as number) }], { always_actions: [{ type: "counter", counter: counter.name, delta: 1 }],
      conditions: { v: 1, all: [{ field: "twitch.user_id", op: "in_list", value: { list_id: list.id } }] } }), expected_revision: 0 });
  return { alert, list, counter, rule };
}

async function suspendActiveChannels(): Promise<void> {
  for (const channel of await directory().allChannels()) {
    if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
  }
}

beforeEach(suspendActiveChannels);

afterEach(async () => {
  vi.restoreAllMocks();
  await suspendActiveChannels();
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

describe("Import im Verlauf", () => {
  it("genau ein Eintrag `import` mit allen vorherigen Ständen", async () => {
    const channel = await addChannel();
    const plain = await exportOf(channel);
    const { alert, list, counter, rule } = await furnish(channel);
    await call(channel, "PUT", "/counters/bleibt", { label: "Bleibt" });
    await call(channel, "PUT", "/counters/anders", { label: "Anders", goal: 5 });
    await call(channel, "PUT", "/counters/stand", { label: "Stand" });
    await sql(channel, "UPDATE counter SET value = 7");
    const blocklist = (await call(channel, "GET", "/lists")).lists.find((item: Json) => item.system) as Json;
    for (const [id, login] of [["71", "bleibt"], ["72", "alter_name"], ["73", "geht"]]) {
      await sql(channel, "INSERT INTO list_member (user_id, list_id, login, display_name, added_at) VALUES (?, ?, ?, ?, 5)",
        id!, blocklist.id as number, login!, login!.toUpperCase());
    }
    await call(channel, "PUT", "/config", { timezone: "Europe/Paris", alert_box: { preset: "custom", w: 800, h: 600 },
      block_terms: ["alt"], expected_revision: (await call(channel, "GET", "/config")).revision });
    await call(channel, "POST", "/webhook-targets", { name: "Discord", url: "https://discord.com/api/webhooks/1/geheim" });
    await channel.rpc.insertMediaForTest!("image", "Bild");
    await clearHistory(channel);

    const old = { rules: await sql(channel, "SELECT * FROM rule ORDER BY event_type, position, id"),
      alerts: await sql(channel, "SELECT * FROM alert ORDER BY id") };
    const { voices, voice } = await call(channel, "GET", "/voices");
    const newVoice = (voices as string[]).find((item) => item !== voice)!;
    plain.lists.find((item: Json) => item.system).members = [person("71", "bleibt"), person("72", "neuer_name"), person("74", "kommt")];
    plain.lists.push({ id: 50, name: "Neue Liste", system: false, members: [person("75", "neu")] });
    plain.counters = [{ name: "bleibt", label: "Bleibt", value: 7, goal: null }, { name: "anders", label: "Umbenannt", value: 7, goal: 5 },
      { name: "stand", label: "Stand", value: 1, goal: null }, { name: "neu", label: "Neu", value: 3, goal: null }];
    plain.settings = { ...plain.settings, timezone: "Europe/Vienna", alert_box: { preset: "custom", w: 1280, h: 720 }, block_terms: ["neu"],
      voice: newVoice };
    await imported(channel, plain);

    expect(await entries(channel)).toMatchObject([{ action: "import", origin: null, reason: null }]);
    const all = await elements(channel);
    const of = (kind: string, saved = true): Json[] => all.filter((item) => item.element_kind === kind && (item.before !== null) === saved);

    // Every deleted record, exactly as it was, also the fallback rules.
    expect(of("rule").map((item) => item.before)).toEqual(old.rules);
    expect(old.rules.some((row) => row.is_fallback === 1)).toBe(true);
    const withoutQueue = (row: Json): Json => Object.fromEntries(Object.entries(row)
      .filter(([column]) => !["media_last_id", "media_next_id"].includes(column)));
    expect(of("alert").map((item) => item.before)).toEqual(old.alerts.map((row) => ({ ...withoutQueue(row), places: [["main", null, null, null, 1]] })));
    expect(of("list")).toMatchObject([{ element_key: list.record_id, element_name: "Gäste",
      before: { name: "Gäste", members: [["70", "gast", "GAST", expect.any(Number)]] } }]);
    // The rule was read while its alert and list were still there.
    expect(of("rule").find((item) => item.element_key === rule.record_id)).toMatchObject({ summary: { event_type: "channel.cheer" },
      refs: { alerts: [{ id: alert.id, record_id: alert.record_id, name: alert.name }],
        lists: [{ id: list.id, record_id: list.record_id, name: "Gäste" }],
        counters: [counter.name] },
      removed: [{ index: 0, weight_pct: 100, alert_record_ids: [alert.record_id] }] });
    for (const kind of ["rule", "alert", "list"]) {
      for (const item of of(kind)) expect(item, kind).toMatchObject({ guarded: 1, after_print: null, state_version: 22 });
    }

    // Only what is different on the blocklist, among the counters and in the settings.
    expect(all.filter((item) => item.element_kind === "list_members")).toMatchObject([{ element_key: blocklist.record_id, guarded: 1,
      summary: { added: ["kommt"], updated: ["neuer_name"], removed: ["geht"] }, after_print: expect.any(String),
      before: { user_ids: ["72", "73", "74"], members: [["72", "alter_name", "ALTER_NAME", 5], ["73", "geht", "GEHT", 5]] } }]);
    expect(await sql(channel, "SELECT added_at FROM list_member WHERE user_id = '71'")).toEqual([{ added_at: 5 }]);
    const counters = all.filter((item) => item.element_kind === "counter");
    expect(Object.fromEntries(counters.map((item) => [item.element_key, item]))).toMatchObject({
      anders: { guarded: 1, before: { label: "Anders", value: 7, goal: 5 }, summary: { fields: ["label"], name: "Umbenannt", value: 7 } },
      stand: { guarded: 1, before: { value: 7 }, summary: { fields: [], value: 1 }, after_print: expect.any(String) },
      neu: { guarded: 0, before: null, state_version: null, summary: { value: 3 }, after_print: expect.any(String) },
      [counter.name as string]: { guarded: 1, before: { label: "Tode", value: 7 }, summary: {}, after_print: null } });
    expect(counters).toHaveLength(4);
    const settings = all.filter((item) => item.element_kind === "settings");
    expect(Object.fromEntries(settings.map((item) => [item.element_key, item.before]))).toEqual({
      scene: { alert_box: { preset: "custom", w: 800, h: 600 } }, timezone: { timezone: "Europe/Paris" },
      block_terms: { block_terms: ["alt"] }, voice: { provider: "google", voice } });
    for (const item of settings) expect(item).toMatchObject({ guarded: 1, after_print: expect.any(String) });

    // Every imported record is named, without a state.
    for (const [kind, query] of [["rule", "SELECT record_id FROM rule"], ["alert", "SELECT record_id FROM alert"],
      ["list", "SELECT record_id FROM user_list WHERE system = 0"]] as const) {
      expect(of(kind, false).map((item) => item.element_key).sort(), kind)
        .toEqual((await sql(channel, query)).map((row) => row.record_id as string).sort());
      for (const item of of(kind, false)) {
        expect(item, kind).toMatchObject({ after_print: expect.any(String), state_version: null, guarded: 0 });
      }
    }
    expect(new Set(all.map((item) => item.element_kind)))
      .toEqual(new Set(["rule", "alert", "list", "list_members", "counter", "settings"]));
    const sums = (await sql(channel, `SELECT SUM(state_bytes) AS total, SUM(state_bytes * guarded) AS guarded FROM change_element`))[0]!;
    expect(sums.total).toBe(sums.guarded);
    expect(await sql(channel, "SELECT key, value FROM kv WHERE key LIKE 'change_%bytes' ORDER BY key")).toEqual([
      { key: "change_guarded_bytes", value: String(sums.guarded) }, { key: "change_state_bytes", value: String(sums.total) }]);
  });

  it("gleiche Einstellungen, Zähler und Blockliste werden nicht genannt; defekte Regeln bleiben im Rohstand erhalten", async () => {
    const channel = await addChannel();
    const { rule, alert } = await furnish(channel);
    const own = await exportOf(channel);
    await sql(channel, "UPDATE rule SET conditions = '{kaputt', always_actions = '[' WHERE id = ?", rule.id as number);
    await clearHistory(channel);
    await imported(channel, own);
    expect(await entries(channel)).toHaveLength(1);
    const all = await elements(channel);
    expect(new Set(all.map((item) => item.element_kind))).toEqual(new Set(["rule", "alert", "list"]));
    expect(all.find((item) => item.element_key === rule.record_id)).toMatchObject({ guarded: 1,
      before: { conditions: "{kaputt", always_actions: "[" }, refs: { unreadable: true, alerts: [{ record_id: alert.record_id }] } });
  });

  it("nennt bei einem importierten Zähler, dass sein Name vorher gesperrt war", async () => {
    const channel = await addChannel();
    await call(channel, "PUT", "/counters/gesperrt", { label: "Gesperrt" });
    const body = await exportOf(channel);
    await call(channel, "DELETE", "/counters/gesperrt");
    body.counters.push({ name: "nie_angelegt", label: "Nie angelegt", value: 3, goal: null });
    await clearHistory(channel);
    await imported(channel, body);

    const counters = (await elements(channel)).filter((element) => element.element_kind === "counter");
    expect(counters.map((element) => [element.element_key, element.summary]).sort()).toEqual([
      ["gesperrt", { value: 0, was_reserved: true }], ["nie_angelegt", { value: 3 }]]);
    const [stored] = await sql(channel, "SELECT value FROM kv WHERE key = 'counter_name_tombstones'");
    expect(JSON.parse(stored!.value as string)).toEqual([]);
  });

  it("Person: Bearer-Token ohne Konto, Session eines Super-Admins mit Rolle, auch wenn beides kommt", async () => {
    const channel = await addChannel();
    const body = await exportOf(channel);
    const session = { cookie: await sessionCookie(SUPER_ADMIN_ID, "super_admin") };
    for (const access of [TOKEN, session, { ...session, ...TOKEN }]) await imported(channel, body, access);
    const superAdmin = { action: "import", actor_kind: "user", actor_id: SUPER_ADMIN_ID, actor_login: "super_admin", actor_role: "admin" };
    const list = await entries(channel);
    expect(list).toMatchObject([
      { action: "import", actor_kind: "admin_token", actor_id: null, actor_login: null, actor_role: null }, superAdmin, superAdmin]);
    expect(list).toHaveLength(3);
  });
});

describe("Import, der nicht gesichert werden kann", () => {
  /** An import that would reach every overlay: other scene, other counters, a new subscription. */
  async function busyImport(channel: Channel): Promise<Json> {
    const body = await exportOf(channel);
    body.settings = { ...body.settings, alert_box: { preset: "custom", w: 640, h: 480 } };
    body.counters = [{ name: "neu", label: "Neu", value: 3, goal: null }];
    body.rules = [CHAT_RULE(body.alerts[0].id as number),
      ...(body.rules as Json[]).filter((rule) => rule.name !== "Eigene" && rule.event_type !== "channel.chat.message")];
    return body;
  }

  it("passt die Sicherung nicht, wird abgelehnt und nichts geändert; ungeschützte Stände weichen", async () => {
    const channel = await addChannel();
    await furnish(channel);
    const body = await busyImport(channel);
    await clearHistory(channel);
    const minimum = await inChannel(channel, (state) => minimumImportBytes({ sql: state.storage.sql }));
    expect(minimum).toBeGreaterThan(1_000);
    const seen = await watchSideEffects(channel);
    // No room at all, and room for what is estimated but not for what is really stored.
    for (const room of [0, minimum]) {
      await clearHistory(channel);
      await fillHistory(channel, room);
      await sql(channel, `INSERT INTO change_element (seq, element_kind, element_key, element_name, summary, state_version,
        state_bytes, before) VALUES (0, 'settings', 'alt', 'alt', '{}', 17, 0, '{}')`);
      const before = await snapshot(channel);
      const response = await importInto(channel, body);
      expect(await response.json(), String(room)).toEqual({ error: "change_history_full" });
      expect(response.status).toBe(409);
      expect(await snapshot(channel), String(room)).toEqual(before);
      expect(await seen(), String(room)).toEqual([]);
    }

    await clearHistory(channel);
    await fillHistory(channel, 0, false);
    await imported(channel, body);
    expect((await elements(channel))[0]).toMatchObject({ element_key: "voll", before: null, state_version: 17, state_bytes: 0 });
    // The same import does reach everything once it is made.
    expect(new Set(await seen())).toEqual(new Set(SIDE_EFFECTS));
  });

  it("die Schätzung liegt nie über dem, was wirklich gesichert wird, und lehnt vor dem ersten Löschen ab", async () => {
    const channel = await addChannel();
    await furnish(channel);
    await sql(channel, "UPDATE alert SET name = 'Übergröße \"🎉\"' WHERE name = 'Eigener'");
    const body = await exportOf(channel);
    await clearHistory(channel);
    const minimum = await inChannel(channel, (state) => minimumImportBytes({ sql: state.storage.sql }));
    await inChannel(channel, (state) => {
      const ctx: ChangeContext = { sql: state.storage.sql, transaction: (run) => { state.storage.transactionSync(run); },
        readKv: () => null, writeKv: () => undefined, stateLimitBytes: minimum };
      expect(() => { requireProtectedRoom(ctx, minimum); }).not.toThrow();
      expect(() => { requireProtectedRoom(ctx, minimum + 1); }).toThrow("change_history_full");
    });
    await imported(channel, body);
    const stored = (await sql(channel, "SELECT SUM(state_bytes) AS bytes FROM change_element"))[0]!.bytes as number;
    expect(minimum).toBeLessThan(stored);
    expect(minimum).toBeGreaterThan(stored / 2);
  });

  it("scheitert der Eintrag, ist der ganze Import zurückgenommen, auch was außerhalb der Transaktion läge", async () => {
    const channel = await addChannel();
    await furnish(channel);
    const body = await busyImport(channel);
    await clearHistory(channel);
    const seen = await watchSideEffects(channel);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    // Before anything is deleted, and only when the imported records are named.
    for (const condition of ["1", "NEW.before IS NULL"]) {
      await sql(channel, `CREATE TRIGGER broken_history BEFORE INSERT ON change_element WHEN ${condition}
        BEGIN SELECT RAISE(ABORT, 'kaputt'); END`);
      const before = await snapshot(channel);
      const response = await importInto(channel, body);
      expect(await response.json(), condition).toEqual({ error: "change_log_failed" });
      expect(response.status).toBe(500);
      expect(await snapshot(channel), condition).toEqual(before);
      expect(await seen(), condition).toEqual([]);
      await sql(channel, "DROP TRIGGER broken_history");
    }
  });

  it("jede Ablehnung und jeder Abbruch in der Transaktion hinterlassen keinen Eintrag", async () => {
    const channel = await addChannel();
    await furnish(channel);
    const body = await busyImport(channel);
    await clearHistory(channel);
    const seen = await watchSideEffects(channel);
    const before = await snapshot(channel);
    const mutated = (mutate: (copy: Json) => void): Json => { const copy = structuredClone(body); mutate(copy); return copy; };
    const cases: Array<[string, number, string, Json]> = [
      ["Prüfung vorab", 400, "validation_failed", mutated((copy) => { copy.rules[0].name = ""; })],
      ["Medium fehlt", 409, "missing_references", mutated((copy) => { copy.settings.scene_bg = { kind: "image", media_id: 99 }; })],
      ["Liste der Regel fehlt", 400, "validation_failed", mutated((copy) => {
        copy.rules[0].conditions.all = [{ field: "twitch.user_id", op: "in_list", value: { list_id: 999 } }]; })],
      ["Alert der Regel fehlt", 400, "validation_failed", mutated((copy) => { copy.rules[0].choices[0].actions = play(999); })],
      ["Einstellungen ungültig", 400, "validation_failed", mutated((copy) => { copy.settings.timezone = "Nirgends/Nie"; })],
      ["unbekannte Systemliste", 400, "validation_failed", mutated((copy) => {
        const list = copy.lists.find((item: Json) => item.system) as Json; list.name = (list.name as string).toUpperCase(); })]
    ];
    for (const [name, status, error, input] of cases) {
      const response = await importInto(channel, input);
      expect(await response.json(), name).toMatchObject({ error });
      expect(response.status, name).toBe(status);
      expect(await snapshot(channel), name).toEqual(before);
      expect(await seen(), name).toEqual([]);
    }

    // An error of the import itself is not mistaken for one of the history.
    await sql(channel, "CREATE TRIGGER broken_rule BEFORE INSERT ON rule BEGIN SELECT RAISE(ABORT, 'kaputt'); END");
    const broken = await inChannel(channel, async (_state, instance) => {
      try { return await (instance as Rpc).importConfig!(body, false, testActor); } catch (error) { return String(error); }
    });
    expect(broken).toContain("kaputt");
    await sql(channel, "DROP TRIGGER broken_rule");
    expect(await snapshot(channel)).toEqual(before);
    expect(await seen()).toEqual([]);

    await channel.rpc.ingest!("channel.follow", "2", "import-wartet", Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channel.id, actorId: "viewer-busy" }), { isTest: true });
    const waiting = await snapshot(channel);
    const busy = await importInto(channel, body);
    expect(await busy.json()).toEqual({ error: "channel_busy" });
    expect(busy.status).toBe(409);
    expect(await snapshot(channel)).toEqual(waiting);
  });
});

describe("Importierte Datensätze", () => {
  it("bekommen Höchststand + 1: Ein alter Editor überschreibt keinen fremden Datensatz", async () => {
    const channel = await addChannel();
    const { alert, rule, list } = await furnish(channel);
    const body = await exportOf(channel);
    await sql(channel, "UPDATE alert SET revision = 4 WHERE id = ?", alert.id as number);
    await sql(channel, "UPDATE rule SET revision = 6 WHERE id = ?", rule.id as number);
    const [blocklist] = await sql(channel, "SELECT * FROM user_list WHERE system = 1");
    await imported(channel, body);
    for (const table of ["alert", "rule", "user_list WHERE system = 0"]) {
      expect(await sql(channel, `SELECT DISTINCT revision FROM ${table}`), table).toEqual([{ revision: 7 }]);
    }
    expect(await sql(channel, "SELECT value FROM kv WHERE key = 'revision_high_water'")).toEqual([{ value: "7" }]);
    // The blocklist is still the same list, only changed.
    expect(await sql(channel, "SELECT revision, record_id FROM user_list WHERE system = 1")).toEqual([
      { revision: (blocklist!.revision as number) + 1, record_id: blocklist!.record_id }]);

    const before = await snapshot(channel);
    const { alerts } = await call(channel, "GET", "/alerts");
    const reused = (alerts as Json[]).find((item) => item.id === alert.id)!;
    expect(reused.record_id).not.toBe(alert.record_id);
    for (let revision = 1; revision <= 6; revision += 1) {
      // Not even who guesses the new identity gets past an old revision.
      for (const recordId of [alert.record_id, reused.record_id]) {
        const response = await send(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Überschrieben", doc: reused.doc,
          expected_revision: revision, expected_record_id: recordId });
        expect(await response.json(), String(revision)).toMatchObject({ error: "revision_conflict", revision: 7 });
      }
      const listResponse = await send(channel, "PUT", `/lists/${String(list.id)}`, { name: "Überschrieben",
        expected_revision: revision, expected_record_id: list.record_id });
      expect(listResponse.status).toBe(409);
    }
    expect(await snapshot(channel)).toEqual(before);

    // The next import counts on from there.
    await imported(channel, body);
    expect(await sql(channel, "SELECT DISTINCT revision FROM alert")).toEqual([{ revision: 8 }]);
  });

  it("vorher entfernte Varianten laufen mit den ersetzten Alerts ab, samt ihren gelöschten Listen", async () => {
    const channel = await addChannel();
    const { alert, rule, list, counter } = await furnish(channel);
    const { alerts } = await call(channel, "GET", "/alerts");
    const other = (alerts as Json[]).find((item) => item.id !== alert.id)!;
    await clearHistory(channel);
    // The variant goes, then the list the rule needed. An unrelated change stays as it is.
    await call(channel, "PUT", `/rules/${String(rule.id)}`, { ...ruleBody("channel.cheer", "Eigene",
      [{ weight_pct: 100, actions: play(other.id as number) }]), ...identity(rule) });
    const current = (await call(channel, "GET", "/lists")).lists.find((item: Json) => item.id === list.id) as Json;
    await call(channel, "DELETE", `/lists/${String(list.id)}`, identity(current));
    await call(channel, "PATCH", `/counters/${String(counter.name)}`, { label: "Siege" });
    await sql(channel, "UPDATE change_entry SET at = at - ?, expires_at = expires_at - ?", 80 * DAY, 80 * DAY);
    const body = await exportOf(channel);
    await imported(channel, body);
    const [removal, deletion, unrelated, last] = await entries(channel);
    expect(last).toMatchObject({ action: "import", expires_at: last!.at + CHANGE_RETENTION_MS });
    expect(removal!.expires_at).toBe(last!.expires_at);
    expect(deletion!.expires_at).toBe(last!.expires_at);
    expect(unrelated!.expires_at).toBe(unrelated!.at + CHANGE_RETENTION_MS);
  });

  it("100 Alerts, 100 Listen, eine Liste und eine ganz getauschte Blockliste mit je 5.000 Personen", async () => {
    const channel = await addChannel();
    await inChannel(channel, (state) => {
      const store = state.storage.sql;
      const numbers = (count: number): string => `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${String(count)})`;
      const missing = 100 - store.exec<{ n: number }>("SELECT COUNT(*) AS n FROM alert").one().n;
      store.exec(`${numbers(missing)} INSERT INTO alert (name, doc, updated_at, record_id)
        SELECT 'Alert ' || i, (SELECT doc FROM alert ORDER BY id LIMIT 1), 1, 'alert-' || i FROM n`);
      store.exec(`${numbers(100)} INSERT INTO user_list (name, system, record_id) SELECT 'Liste ' || i, 0, 'liste-' || i FROM n`);
      store.exec(`${numbers(5_000)} INSERT INTO list_member (user_id, list_id, login, display_name, added_at)
        SELECT CAST(10000 + i AS TEXT), (SELECT id FROM user_list WHERE record_id = 'liste-1'), 'gast_' || i, 'Gast_' || i, 1 FROM n`);
      // 25 characters, the longest login Twitch allows.
      store.exec(`${numbers(5_000)} INSERT INTO list_member (user_id, list_id, login, display_name, added_at)
        SELECT CAST(100 * 1000 + i AS TEXT), (SELECT id FROM user_list WHERE system = 1 AND name = 'blocklist'),
          printf('gesperrt_langer_name_%04d', i), printf('Gesperrt_Langer_Name_%04d', i), 1 FROM n`);
    });
    const body = await exportOf(channel);
    const blocklist = (body.lists as Json[]).find((item) => item.system && item.name === "blocklist")!;
    expect(blocklist.members).toHaveLength(5_000);
    blocklist.members = Array.from({ length: 5_000 }, (_, index) => {
      const login = `anderer_langer_name_x${String(index).padStart(4, "0")}`;
      return { user_id: String(200_000 + index), login, display_name: login.toUpperCase() };
    });
    await clearHistory(channel);
    await imported(channel, body);

    expect(await entries(channel)).toHaveLength(1);
    expect(await sql(channel, `SELECT element_kind AS kind, before IS NOT NULL AS saved, COUNT(*) AS n FROM change_element
      WHERE element_kind IN ('alert', 'list') GROUP BY 1, 2 ORDER BY 1, 2`)).toEqual([
      { kind: "alert", saved: 0, n: 100 }, { kind: "alert", saved: 1, n: 100 }, { kind: "list", saved: 0, n: 100 }, { kind: "list", saved: 1, n: 100 }]);
    const [blocked] = await sql(channel, `SELECT json_array_length(before, '$.members') AS before_members,
      json_array_length(before, '$.user_ids') AS people, json_array_length(summary, '$.added') AS added,
      json_array_length(summary, '$.removed') AS removed FROM change_element WHERE element_kind = 'list_members'`);
    expect(blocked).toEqual({ before_members: 5_000, people: 10_000, added: 5_000, removed: 5_000 });
    const [list] = await sql(channel, "SELECT json_array_length(before, '$.members') AS members FROM change_element WHERE element_key = 'liste-1'");
    expect(list).toEqual({ members: 5_000 });
    const [row] = await sql(channel, `SELECT MAX(LENGTH(CAST(before AS BLOB)) + LENGTH(CAST(summary AS BLOB))
      + COALESCE(LENGTH(CAST(refs AS BLOB)), 0) + COALESCE(LENGTH(CAST(removed AS BLOB)), 0)) AS bytes FROM change_element`);
    expect(row!.bytes).toBeLessThan(8 * 1024 * 1024);
    // The storage here refuses more than 100 parameters like the real one, so no query of the import had more.
    await expect(inChannel(channel, (state) => {
      state.storage.sql.exec(`SELECT ${Array.from({ length: 101 }, () => "?").join(",")}`, ...Array.from({ length: 101 }, () => 1));
    })).rejects.toThrow();
  });

  it("hält beim Sichern nie mehr als einen ersetzten Stand", async () => {
    const channel = await addChannel();
    await furnish(channel);
    await inChannel(channel, (state) => {
      const ctx: ChangeContext = { sql: state.storage.sql, transaction: (run) => { state.storage.transactionSync(run); },
        readKv: () => null, writeKv: () => undefined };
      let replaced = false;
      const taken = importElements(ctx, () => { replaced = true; });
      // Every deleted record comes out before anything is written, one at a time.
      const expected = state.storage.sql.exec<{ n: number }>(`SELECT (SELECT COUNT(*) FROM rule) + (SELECT COUNT(*) FROM alert)
        + (SELECT COUNT(*) FROM user_list WHERE system = 0) AS n`).one().n;
      for (let index = 0; index < expected; index += 1) {
        expect(taken.next().value).toMatchObject({ after: null, guarded: true });
        expect(replaced).toBe(false);
      }
      taken.next();
      expect(replaced).toBe(true);
    });
  });
});
