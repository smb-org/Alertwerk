import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { planRestore, type PlannedRestore } from "../../src/channel/changes/plan";
import { CHANGE_RETENTION_MS, MEDIA_TRASH_RETENTION_MS, type ChatSlotState } from "../../src/shared/changes";
import schema17 from "../fixtures/changes/schema-17.json";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Rpc = Record<string, (...args: unknown[]) => Promise<unknown>>;

interface DirectoryRpc {
  touchUser(userId: string, login: string): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<{ ok: boolean }>;
  setStatus(channelId: string, status: "active" | "suspended"): Promise<{ ok: boolean }>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
  addMember(channelId: string, userId: string, login: string, role: "manager", addedBy: string): Promise<unknown>;
  reserveChatSlot(channelId: string, reservationId: string): Promise<boolean>;
  cancelChatSlotReservation(channelId: string, reservationId: string): Promise<boolean>;
  chatSlotState(channelId: string): Promise<ChatSlotState>;
}

interface Person { id: string; login: string; cookie: string }
interface Channel extends Person { rpc: Rpc }

const testEnv = env as unknown as WorkerEnvironment;
const stubs = new Set<ChannelAlarmStub>();
const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
let sequence = 0;

async function person(id: string, login: string): Promise<Person> {
  const { epoch } = await directory().touchUser(id, login);
  await directory().storeIdentityToken(id, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  const cookie = (await createSessionCookie(testEnv.SESSION_KEY!, { uid: id, login, epoch, exp: now + 86_400 }, now))
    .split(";")[0]!;
  return { id, login, cookie };
}

/** An active channel with an empty history and only its standard rules and alerts. */
async function addChannel(): Promise<Channel> {
  const id = uniqueTwitchId();
  sequence += 1;
  const login = `plan_${String(sequence)}`;
  const owner = await person(id, login);
  await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  const activated = await activateChannel(testEnv, id);
  if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  const rpc = env.CHANNEL.getByName(id) as unknown as ChannelAlarmStub & Rpc;
  stubs.add(rpc);
  await rpc.suppressAlarmsForTest!(true);
  const channel = { ...owner, rpc };
  await sql(channel, "DELETE FROM change_entry");
  await sql(channel, "DELETE FROM change_element");
  return channel;
}

async function addManager(channel: Channel): Promise<Person> {
  sequence += 1;
  const manager = await person(uniqueTwitchId(), `mod_${String(sequence)}`);
  await directory().addMember(channel.id, manager.id, manager.login, "manager", channel.id);
  return manager;
}

function send(channel: Channel, method: string, path: string, body?: unknown, by: Person = channel): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${path}`, { method,
    headers: { cookie: by.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }) }), testEnv);
}

async function call(channel: Channel, method: string, path: string, body?: unknown, by: Person = channel): Promise<Json> {
  const response = await send(channel, method, path, body, by);
  const text = await response.text();
  expect(response.ok, `${method} ${path}: ${text}`).toBe(true);
  return text ? JSON.parse(text) as Json : {};
}

const sql = (channel: Channel, query: string, ...bindings: SqlStorageValue[]): Promise<Json[]> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) =>
    state.storage.sql.exec(query, ...bindings).toArray());

const identity = (row: Json): Json => ({ expected_revision: row.revision, expected_record_id: row.record_id });
const lastSeq = async (channel: Channel): Promise<number> =>
  (await sql(channel, "SELECT MAX(seq) AS seq FROM change_entry"))[0]!.seq as number;
const check = (channel: Channel, seqs: number[], more: Json = {}): Promise<Json> =>
  call(channel, "POST", "/changes/restore/plan", { seqs, ...more });
const element = (plan: Json, key: string): Json => (plan.elements as Json[]).find((item) => item.key === key)!;
const codes = (item: Json): string[] => (item.issues as Json[]).map((issue) => issue.code as string);

/** The same plan with its internal steps, straight from the function. Counts what it writes. */
async function planned(channel: Channel, request: unknown, chat: ChatSlotState = "available", now = Date.now()):
Promise<Extract<PlannedRestore, { ok: true }> & { written: number }> {
  return runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) => {
    const cursors: Array<{ rowsWritten: number }> = [];
    const counted = { exec: (query: string, ...bindings: SqlStorageValue[]) => {
      const cursor = state.storage.sql.exec(query, ...bindings);
      cursors.push(cursor);
      return cursor;
    } } as unknown as SqlStorage;
    const readKv = (key: string): string | null =>
      state.storage.sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).toArray()[0]?.value ?? null;
    const result = planRestore({ sql: counted, readKv, validateSettings: () => true,
      webhookTargets: () => JSON.parse(readKv("webhook_targets") ?? "[]") as Array<{ id: string; name: string }> }, request, chat, now);
    if (!result.ok) throw new Error(result.error);
    return { ...result, written: cursors.reduce((sum, cursor) => sum + cursor.rowsWritten, 0) };
  });
}

const step = (plan: { steps: unknown[] }, key: string): Json => (plan.steps as Json[]).find((item) => item.key === key)!;

async function snapshot(channel: Channel): Promise<Json> {
  const tables = ["alert", "rule", "user_list", "list_member", "counter", "media", "kv", "change_entry", "change_element"];
  const rows: Json = {};
  for (const table of tables) rows[table] = await sql(channel, `SELECT * FROM ${table}`);
  return rows;
}

const video = (channel: Channel, name: string): Promise<number> =>
  channel.rpc.insertMediaForTest!("video", name) as Promise<number>;

function documentWith(media: number | number[] | null): Json {
  const layer = (type: string, id: number, name: string): Json => ({ id: name, type, name, x: 0, y: 0, w: 100, h: 60, z: 1, opacity: 1,
    enter: { type: "fade", delay_ms: 0, duration_ms: 400 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 },
    states: ["normal", "neutral"], media_id: id, fit: "contain", ...(type === "video" ? { audio: true, loop: false } : {}) });
  return { v: 2, duration: { mode: "media", min_ms: 3_000, max_ms: 20_000 }, volume: 0.8, sound_media_id: null,
    ai: { enabled: false, prompt: "" }, tts: { enabled: false, provider: "google", voice: "de-DE-Chirp3-HD-Kore", read_user_text: false },
    layers: media === null ? [] : Array.isArray(media)
      ? [{ ...layer("video", media[0]!, "liste"), media_list: { ids: media } }] : [layer("video", media, "video")] };
}

const newAlert = (channel: Channel, name: string, media: number | number[] | null = null): Promise<Json> =>
  call(channel, "POST", "/alerts", { name, doc: documentWith(media), expected_revision: 0 });

const play = (alert: Json, weight = 100, ...more: Json[]): Json =>
  ({ weight_pct: weight, actions: [{ type: "alert", alert_id: alert.id }, ...more] });
const chat = (text: string): Json => ({ type: "chat_reply", mode: "fixed", text });
const IGNORE = { weight_pct: 100, actions: [{ type: "ignore" }] };

const ruleBody = (choices: Json[], values: Json = {}): Json => ({ event_type: "channel.cheer", name: "Regel", enabled: true,
  priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null,
  always_actions: [], choices, ...values });
const newRule = (channel: Channel, choices: Json[], values: Json = {}): Promise<Json> =>
  call(channel, "POST", "/rules", { ...ruleBody(choices, values), expected_revision: 0 });

/** Saves a rule with other values and returns it with the entry of the change. */
async function save(channel: Channel, rule: Json, choices: Json[], values: Json = {}, by: Person = channel): Promise<Json> {
  const saved = await call(channel, "PUT", `/rules/${String(rule.id)}`, { ...ruleBody(choices, { event_type: rule.event_type,
    ...values }), ...identity(rule) }, by);
  return { ...saved, seq: await lastSeq(channel) };
}

async function remove(channel: Channel, path: string, row: Json, by: Person = channel): Promise<number> {
  await call(channel, "DELETE", `${path}/${String(row.id)}`, identity(row), by);
  return lastSeq(channel);
}

async function insertEntry(channel: Channel, values: Json = {}): Promise<number> {
  const entry = { at: Date.now(), action: "delete", kind: "user", login: "beispiel", ...values };
  const [row] = await sql(channel, `INSERT INTO change_entry (at, expires_at, actor_kind, actor_id, actor_login, actor_role, action)
    VALUES (?, ?, 'user', '77', ?, 'owner', ?) RETURNING seq`, entry.at, Date.now() + CHANGE_RETENTION_MS, entry.login, entry.action);
  return row!.seq as number;
}

async function insertElement(channel: Channel, seq: number, values: Json): Promise<void> {
  await sql(channel, `INSERT INTO change_element (seq, element_kind, element_key, element_name, summary, refs, removed, state_version,
    before, after_print, source_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, seq, values.kind, values.key, values.name ?? values.key,
  JSON.stringify(values.summary ?? {}), values.refs ? JSON.stringify(values.refs) : null,
  values.removed ? JSON.stringify(values.removed) : null, values.state_version === undefined ? 17 : values.state_version,
  values.before === undefined ? null : typeof values.before === "string" ? values.before : JSON.stringify(values.before),
  values.after_print ?? null, values.source_seq ?? null);
}

/** Puts the elements of several entries into the first one, as one common deletion writes them. */
async function merge(channel: Channel, into: number, ...others: number[]): Promise<void> {
  for (const seq of others) {
    await sql(channel, "UPDATE change_element SET seq = ? WHERE seq = ?", into, seq);
    await sql(channel, "DELETE FROM change_entry WHERE seq = ?", seq);
  }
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

describe("Anfrage", () => {
  it("lehnt Ungültiges ab und kennt fehlende und abgelaufene Einträge nicht", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const seq = await remove(channel, "/alerts", alert);
    for (const body of [{}, { seqs: [] }, { seqs: [0] }, { seqs: ["1"] }, { seqs: Array.from({ length: 201 }, (_unused, index) => index + 1) },
      { seqs: [seq], mehr: 1 }, { seqs: [seq], exclude: [{ seq }] }, { seqs: [seq], rules: [{ record_id: "x", mode: "alles" }] },
      { seqs: [seq], rules: [{ record_id: "x", mode: "skip" }, { record_id: "x", mode: "insert" }] },
      { seqs: [seq], rules: [{ record_id: "x", mode: "insert", versions: [{ seq: 1, index: -1 }] }] }]) {
      const response = await send(channel, "POST", "/changes/restore/plan", body);
      expect([response.status, await response.json()], JSON.stringify(body)).toEqual([400, { error: "invalid_restore_request" }]);
    }
    const missing = await send(channel, "POST", "/changes/restore/plan", { seqs: [seq, seq + 50] });
    expect([missing.status, await missing.json()]).toEqual([404, { error: "change_not_found" }]);
    await sql(channel, "UPDATE change_entry SET expires_at = ?", Date.now() - 1);
    expect((await send(channel, "POST", "/changes/restore/plan", { seqs: [seq] })).status).toBe(404);
    const large = await send(channel, "POST", "/changes/restore/plan", { seqs: [seq], exclude: "x".repeat(600 * 1_024) });
    expect([large.status, await large.json()]).toEqual([413, { error: "body_too_large" }]);
  });

  it("steht Managern offen, Fremden nicht", async () => {
    const channel = await addChannel();
    const seq = await remove(channel, "/alerts", await newAlert(channel, "Tanz"));
    const manager = await addManager(channel);
    expect((await send(channel, "POST", "/changes/restore/plan", { seqs: [seq] }, manager)).status).toBe(200);
    const stranger = await person(uniqueTwitchId(), "fremd");
    expect((await send(channel, "POST", "/changes/restore/plan", { seqs: [seq] }, stranger)).status).toBeGreaterThanOrEqual(400);
  });

  it("Unbekanntes und nicht Zurückholbares ist nicht möglich und stört nichts", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const created = await lastSeq(channel);
    const seq = await insertEntry(channel, { action: "explode" });
    await insertElement(channel, seq, { kind: "gadget", key: "x", before: { a: 1 } });
    await insertElement(channel, seq, { kind: "settings", key: "neue_gruppe", before: { a: 1 } });
    await insertElement(channel, seq, { kind: "link", key: "overlay", state_version: null });
    await insertElement(channel, seq, { kind: "alert", key: "kaputt", before: "{" });
    await insertElement(channel, seq, { kind: "alert", key: "verdraengt" });
    await insertElement(channel, seq, { kind: "counter", key: "spaeter", before: { name: "spaeter" }, state_version: 99 });
    const plan = await check(channel, [created, seq]);
    expect(plan).toMatchObject({ applicable: false, counts: { full: 0, limited: 0, impossible: 7 } });
    expect(Object.fromEntries((plan.elements as Json[]).map((item) => [item.key, codes(item)]))).toEqual({
      [alert.record_id]: ["not_restorable"], x: ["not_restorable"], neue_gruppe: ["old_format"], overlay: ["not_restorable"],
      kaputt: ["corrupt"], verdraengt: ["state_lost"], spaeter: ["old_format"] });
  });
});

describe("Zurückholen prüfen", () => {
  it("ein gemeinsam gelöschter Verbund aus Regel, Alert und Video ist vollständig, und nichts wird geschrieben", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const alert = await newAlert(channel, "Tanz", clip);
    const rule = await newRule(channel, [play(alert, 60, chat("Danke")), { weight_pct: 40, actions: [chat("Hallo")] }]);
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/alerts", alert)];
    await call(channel, "DELETE", `/media/${String(clip)}`);
    seqs.push(await lastSeq(channel));
    const before = await snapshot(channel);
    const plan = await check(channel, seqs);
    expect(plan).toMatchObject({ counts: { full: 3, limited: 0, impossible: 0 }, related: [], needs_choice: false,
      applicable: true, needs_chat_slot: false });
    expect(plan.elements.map((item: Json) => [item.kind, item.key, item.name])).toEqual([["alert", alert.record_id, "Tanz"],
      ["rule", rule.record_id, "Regel"], ["media", String(clip), "clip.mp4"]]);
    const internal = await planned(channel, { seqs });
    expect(internal.written).toBe(0);
    expect(internal.plan.plan_id).toBe(plan.plan_id);
    expect(internal.steps.map((item) => item.kind)).toEqual(["media", "alert", "rule", "rule_order"]);
    expect(step(internal, rule.record_id as string)).toMatchObject({ op: "insert", id: rule.id, columns: { enabled: 1 } });
    expect(await snapshot(channel)).toEqual(before);
  });

  it("Regel mit Liste und Zähler: Benötigtes kommt von selbst mit und wird genannt", async () => {
    const channel = await addChannel();
    const guests = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    await call(channel, "POST", `/lists/${String(guests.id)}/members`, { user_id: "71", login: "gast", display_name: "Gast",
      ...identity(guests) });
    await call(channel, "POST", "/counters", { label: "Tore" });
    await sql(channel, "UPDATE counter SET value = 42 WHERE name = 'tore'");
    const rule = await newRule(channel, [IGNORE], { always_actions: [{ type: "counter", counter: "tore", delta: 1 }],
      conditions: { v: 1, all: [{ field: "twitch.user_id", op: "in_list", value: { list_id: guests.id } }] } });
    const seq = await remove(channel, "/rules", rule);
    await call(channel, "DELETE", "/counters/tore");
    const list = await call(channel, "GET", `/lists/${String(guests.id)}`);
    await remove(channel, "/lists", { ...guests, revision: list.revision });
    const internal = await planned(channel, { seqs: [seq] });
    expect(internal.plan.counts).toEqual({ full: 3, limited: 0, impossible: 0 });
    expect(internal.plan.elements.filter((item) => item.required).map((item) => item.key)).toEqual([guests.record_id, "tore"]);
    expect(step(internal, "tore")).toMatchObject({ op: "insert", label: "Tore", value: { set: 42 } });
    expect(step(internal, guests.record_id as string)).toMatchObject({ op: "insert", upsert: [["71", "gast", "Gast", expect.any(Number)]] });
  });

  it("vergebene Alert-ID: Die Regel zeigt auf den richtigen Alert, und zwei mit derselben alten ID bekommen verschiedene", async () => {
    const channel = await addChannel();
    const first = await newAlert(channel, "Eins");
    const rule = await newRule(channel, [play(first)]);
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/alerts", first)];
    const second = await newAlert(channel, "Zwei");
    expect(second.id).toBe(first.id);
    seqs.push(await remove(channel, "/alerts", second));
    const both = await planned(channel, { seqs });
    const ids = [first, second].map((alert) => step(both, alert.record_id as string).id as number);
    expect(new Set(ids).size).toBe(2);
    expect(ids).toContain(first.id);
    expect(JSON.parse(step(both, rule.record_id as string).columns.choices as string)[0].actions[0].alert_id).toBe(ids[0]);

    const third = await newAlert(channel, "Drei");
    expect(third.id).toBe(first.id);
    const again = await planned(channel, { seqs: seqs.slice(0, 2) });
    const id = step(again, first.record_id as string).id as number;
    expect(id).not.toBe(third.id);
    expect(JSON.parse(step(again, rule.record_id as string).columns.choices as string)[0].actions[0].alert_id).toBe(id);
  });

  it("ein abgewähltes Element kommt auch nicht mit, wenn etwas es braucht", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const rule = await newRule(channel, [play(alert, 100, chat("Danke"))]);
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/alerts", alert)];
    const plan = await check(channel, seqs, { exclude: [{ seq: seqs[1], kind: "alert", key: alert.record_id }] });
    expect(plan.elements).toHaveLength(1);
    expect(element(plan, rule.record_id as string)).toMatchObject({ status: "limited", issues: [{ code: "alert_missing", name: "Tanz" }] });
  });
});

describe("Regeln wieder verbinden", () => {
  it("zehn einzeln entfernte Varianten ergeben zusammen den Stand vor der ersten", async () => {
    const channel = await addChannel();
    const alerts: Json[] = [];
    for (let index = 0; index < 10; index += 1) alerts.push(await newAlert(channel, `Alert ${String(index)}`));
    const original = alerts.map((alert, index) => play(alert, index === 0 ? 19 : 9, chat(`Text ${String(index)}`)));
    let rule = await newRule(channel, original);
    for (let left = 9; left >= 0; left -= 1) {
      const rest = original.slice(0, left).map((choice, index) => ({ ...choice, weight_pct: index === 0 ? 100 - (left - 1) : 1 }));
      rule = await save(channel, rule, left === 0 ? [IGNORE] : rest);
    }
    const seqs: number[] = [];
    for (const alert of alerts) seqs.push(await remove(channel, "/alerts", alert));
    const all = await planned(channel, { seqs });
    expect(all.plan).toMatchObject({ needs_choice: false, applicable: true, counts: { full: 11 } });
    expect(all.plan.related).toMatchObject([{ record_id: rule.record_id, state: "unchanged", selected: true, mode: "replace" }]);
    expect(all.plan.related[0]!.variants).toHaveLength(10);
    expect(JSON.parse(step(all, rule.record_id as string).columns.choices as string)).toEqual(original);
  });

  it("nur einer der Alerts gewählt: nur seine Varianten", async () => {
    const channel = await addChannel();
    const [a, b, c] = [await newAlert(channel, "A"), await newAlert(channel, "B"), await newAlert(channel, "C")];
    let rule = await newRule(channel, [play(a, 50), play(b, 30), play(c, 20)]);
    // One change takes out two variants, and the rule stays as it is after that.
    rule = await save(channel, rule, [play(a, 100)]);
    const seq = await remove(channel, "/alerts", b);
    await remove(channel, "/alerts", c);
    const plan = await check(channel, [seq]);
    expect(plan.elements.map((item: Json) => item.key)).toEqual([b.record_id, rule.record_id]);
    expect(plan.related).toMatchObject([{ state: "unchanged", mode: "insert", modes: ["insert", "replace", "skip"],
      variants: [{ alert_name: "B", weight_pct: 30, selected: true }],
      choices: [{ weight_pct: 70, previous_weight_pct: 100 }, { weight_pct: 30, previous_weight_pct: null }] }]);
    const whole = await check(channel, [seq], { rules: [{ record_id: rule.record_id, mode: "replace" }] });
    expect(whole.elements.filter((item: Json) => item.required).map((item: Json) => item.key)).toEqual([c.record_id]);
  });

  it("seitdem geänderte Regel: Vorauswahl Einfügen, übrige Arbeit bleibt", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    let rule = await newRule(channel, [play(a, 80), play(b, 20, chat("Danke"))]);
    rule = await save(channel, rule, [play(a, 100)]);
    rule = await save(channel, rule, [play(a, 100)], { name: "Neuer Name", cooldown_s: 7 }, manager);
    const seq = await remove(channel, "/alerts", b);
    const inserted = await planned(channel, { seqs: [seq] });
    expect(inserted.plan).toMatchObject({ needs_choice: false, applicable: true, related: [{ state: "changed", mode: "insert",
      selected: true, name: "Neuer Name", last_change: { actor: { login: manager.login, role: "manager" }, at: expect.any(Number) } }] });
    expect(step(inserted, rule.record_id as string)).toMatchObject({ op: "update", columns: { name: "Neuer Name", cooldown_s: 7 } });
    const choices = JSON.parse(step(inserted, rule.record_id as string).columns.choices as string) as Json[];
    expect(choices).toEqual([play(a, 80), play(b, 20, chat("Danke"))]);

    const replaced = await planned(channel, { seqs: [seq], rules: [{ record_id: rule.record_id, mode: "replace" }] });
    expect(step(replaced, rule.record_id as string)).toMatchObject({ columns: { name: "Regel", cooldown_s: 0 } });
    const skipped = await planned(channel, { seqs: [seq], rules: [{ record_id: rule.record_id, mode: "skip" }] });
    expect(skipped.plan.related).toMatchObject([{ selected: false, choices: null }]);
    expect(step(skipped, rule.record_id as string)).toBeUndefined();
  });

  it("Einfügen geht nicht: keine Vorauswahl, gesperrt bis zur Entscheidung", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "A");
    let rule = await newRule(channel, [play(alert)]);
    rule = await save(channel, rule, [IGNORE]);
    rule = await save(channel, rule, [IGNORE], { cooldown_s: 7 });
    const seq = await remove(channel, "/alerts", alert);
    const plan = await check(channel, [seq]);
    expect(plan).toMatchObject({ needs_choice: true, applicable: false,
      related: [{ state: "changed", mode: null, modes: ["replace", "skip"], choices: null }] });
    const decided = await check(channel, [seq], { rules: [{ record_id: rule.record_id, mode: "skip" }] });
    expect(decided).toMatchObject({ needs_choice: false, applicable: true, counts: { full: 1 } });
    const impossible = await check(channel, [seq], { rules: [{ record_id: rule.record_id, mode: "insert" }] });
    expect(impossible).toMatchObject({ needs_choice: true, applicable: false });
  });

  it("Einfügen geht nicht und die Regel ist selbst gelöscht: Ersetzen holt den Stand mit dem Alert", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "A");
    let rule = await newRule(channel, [play(alert)]);
    rule = await save(channel, rule, [IGNORE]);
    const replacedBy = rule.seq as number;
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/alerts", alert)];
    const mode = (value: string): Json => ({ seqs, rules: [{ record_id: rule.record_id, mode: value }] });
    expect(await check(channel, seqs)).toMatchObject({ needs_choice: true, related: [{ state: "unchanged", mode: null, modes: ["replace", "skip"] }] });
    const choices = async (value: string): Promise<unknown> =>
      JSON.parse(step(await planned(channel, mode(value)), rule.record_id as string).columns.choices as string);
    expect(await choices("replace")).toEqual([play(alert)]);
    expect(await choices("skip")).toEqual([IGNORE]);
    expect((await planned(channel, mode("replace"))).plan.elements.find((item) => item.key === rule.record_id)!.source_seqs)
      .toEqual([replacedBy, seqs[0]]);
  });

  it("Ersetzen statt Einfügen nennt andere Arbeit, die dabei verloren geht", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    const alert = await newAlert(channel, "A");
    let rule = await newRule(channel, [play(alert)]);
    rule = await save(channel, rule, [IGNORE]);
    rule = await save(channel, rule, [IGNORE], { cooldown_s: 7 }, manager);
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/alerts", alert)];
    expect((await check(channel, seqs)).related).toMatchObject([{ state: "changed", last_change: { actor: { login: manager.login } } }]);
  });

  it("eine gewählte Änderung zählt nicht zugleich als weitere Entfernung", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    const texts = (from: number): Json[] => Array.from({ length: 8 + from }, (_unused, index) =>
      ({ weight_pct: 10, actions: [chat(`Text ${String(index)}`)] }));
    const rule = await save(channel, await newRule(channel, [play(a, 10), play(b, 10), ...texts(0)]), texts(2));
    const seqs = [rule.seq as number, await remove(channel, "/alerts", a), await remove(channel, "/alerts", b)];
    const plan = await check(channel, seqs, { exclude: [{ seq: seqs[2], kind: "alert", key: b.record_id }] });
    expect(plan.related).toMatchObject([{ state: "unchanged", modes: ["replace", "skip"] }]);
  });

  it("mehrere Fassungen: Auswahl nötig, nicht anwendbar, bis gewählt ist", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    let rule = await newRule(channel, [play(a, 50), play(b, 50, chat("Alt"))]);
    rule = await save(channel, rule, [play(a, 50), play(b, 50, chat("Neu"))]);
    rule = await save(channel, rule, [play(a, 100)]);
    rule = await save(channel, rule, [play(a, 100)], { cooldown_s: 9 });
    const seq = await remove(channel, "/alerts", b);
    const open = await check(channel, [seq]);
    expect(open).toMatchObject({ needs_choice: true, applicable: false, related: [{ mode: "insert", choices: null }] });
    const variants = open.related[0].variants as Json[];
    expect(variants.map((variant) => [variant.variant, variant.actions[1].text, variant.selected])).toEqual([[0, "Neu", false], [0, "Alt", false]]);
    const decision = { record_id: rule.record_id, mode: "insert", versions: [{ seq: variants[1]!.seq, index: variants[1]!.index }] };
    const chosen = await check(channel, [seq], { rules: [decision] });
    expect(chosen).toMatchObject({ needs_choice: false, applicable: true });
    expect(chosen.related[0].choices[1].actions[1].text).toBe("Alt");
    expect(chosen.plan_id).not.toBe(open.plan_id);
  });

  it("eine schon gleich vorhandene Variante wird nicht doppelt eingefügt", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    let rule = await newRule(channel, [play(a, 50), play(b, 50)]);
    rule = await save(channel, rule, [play(a, 100)]);
    const removal = rule.seq as number;
    await save(channel, rule, [play(a, 30), play(b, 70)]);
    const plan = await check(channel, [removal]);
    expect(plan.related).toMatchObject([{ state: "changed", mode: null, modes: ["replace", "skip"], variants: [] }]);
  });

  it("zeigt auf 0 gerundete Gewichte", async () => {
    const channel = await addChannel();
    const [a, b, c] = [await newAlert(channel, "A"), await newAlert(channel, "B"), await newAlert(channel, "C")];
    let rule = await newRule(channel, [play(a, 1), play(b, 1), play(c, 98)]);
    rule = await save(channel, rule, [play(a, 1), play(b, 99)]);
    await save(channel, rule, [play(a, 1), play(b, 99)], { cooldown_s: 3 });
    const plan = await check(channel, [await remove(channel, "/alerts", c)]);
    expect(plan.related[0].choices.map((choice: Json) => [choice.previous_weight_pct, choice.weight_pct])).toEqual([[1, 0], [99, 2], [null, 98]]);
  });

  it("eine seitdem gelöschte Regel wird ohne Haken vorgeschlagen, mit Person und Zeit", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    const alert = await newAlert(channel, "A");
    const rule = await newRule(channel, [play(alert)]);
    const ruleSeq = await remove(channel, "/rules", rule, manager);
    const seq = await remove(channel, "/alerts", alert);
    const plan = await check(channel, [seq]);
    expect(plan).toMatchObject({ applicable: true, counts: { full: 1 }, related: [{ record_id: rule.record_id, state: "deleted", selected: false,
      mode: "skip", last_change: { actor: { login: manager.login } } }] });
    const wanted = await check(channel, [seq], { rules: [{ record_id: rule.record_id, mode: "replace" }] });
    expect(wanted).toMatchObject({ counts: { full: 2 }, related: [{ selected: true }] });
    expect((await check(channel, [seq, ruleSeq]))).toMatchObject({ counts: { full: 2 }, related: [] });
  });

  it("ein Löscheintrag mit geänderter Regel: unverändert genau der Stand davor, sonst Einfügen", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    const original = [play(a, 65, chat("Eins")), play(b, 35)];
    let rule = await newRule(channel, original, { cooldown_s: 4 });
    rule = await save(channel, rule, [play(b, 100)], { cooldown_s: 4 });
    const seq = rule.seq as number;
    await merge(channel, seq, await remove(channel, "/alerts", a));
    const exact = await planned(channel, { seqs: [seq] });
    expect(exact.plan).toMatchObject({ counts: { full: 2, limited: 0, impossible: 0 }, related: [], needs_choice: false, applicable: true });
    expect(JSON.parse(step(exact, rule.record_id as string).columns.choices as string)).toEqual(original);

    await save(channel, rule, [play(b, 100)], { cooldown_s: 8 });
    const changed = await planned(channel, { seqs: [seq] });
    expect(changed.plan.related).toMatchObject([{ state: "changed", mode: "insert" }]);
    expect(step(changed, rule.record_id as string).columns).toMatchObject({ cooldown_s: 8, choices: JSON.stringify(original) });

    const without = await check(channel, [seq], { exclude: [{ seq, kind: "rule", key: rule.record_id }] });
    expect([without.related, without.elements.length]).toEqual([[], 1]);
  });

  it("ein ersetzter Ersatz-Alert kommt in der Topfi-Aktion an seinen Platz zurück", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    const topfi = (alert: Json): Json => ({ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: alert.id, after_busy: "fallback" }] });
    let rule = await newRule(channel, [topfi(a)]);
    rule = await save(channel, rule, [topfi(b)]);
    await save(channel, rule, [topfi(b)], { cooldown_s: 6 });
    const plan = await planned(channel, { seqs: [await remove(channel, "/alerts", a)] });
    expect(plan.plan.related).toMatchObject([{ mode: "insert", variants: [] }]);
    expect(step(plan, rule.record_id as string).columns).toMatchObject({ cooldown_s: 6, choices: JSON.stringify([topfi(a)]) });
  });
});

describe("Fassungen und ältere Entfernungen", () => {
  const texts = (plan: { steps: unknown[] }, rule: Json): unknown[] =>
    (JSON.parse(step(plan, rule.record_id as string).columns.choices as string) as Json[]).map((choice) => choice.actions[1]?.text ?? null);
  const variantTexts = (plan: Json): unknown[] => (plan.related[0].variants as Json[]).map((variant) => variant.actions[1]?.text ?? null);

  it("erst Text geändert, dann entfernt: auch bei unveränderter Regel wählt der Nutzer die Fassung", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    let rule = await newRule(channel, [play(a, 50), play(b, 50, chat("Alt"))]);
    rule = await save(channel, rule, [play(a, 50), play(b, 50, chat("Neu"))]);
    rule = await save(channel, rule, [play(a, 100)]);
    const seq = await remove(channel, "/alerts", b);
    const open = await check(channel, [seq]);
    expect(open).toMatchObject({ needs_choice: true, applicable: false,
      related: [{ state: "unchanged", mode: "insert", modes: ["insert", "replace", "skip"], choices: null }] });
    expect(variantTexts(open)).toEqual(["Neu", "Alt"]);
    const decide = (values: Json): ReturnType<typeof planned> =>
      planned(channel, { seqs: [seq], rules: [{ record_id: rule.record_id, ...values }] });
    const [, old] = open.related[0].variants as Json[];
    expect(texts(await decide({ mode: "insert", versions: [{ seq: old!.seq, index: old!.index }] }), rule)).toEqual([null, "Alt"]);
    // The state right before the removal, not that before the text was changed.
    expect(texts(await decide({ mode: "replace" }), rule)).toEqual([null, "Neu"]);
  });

  it("erst Text geändert, dann Regel und Alert gelöscht: die Regel kommt mit dem Stand ihrer Löschung", async () => {
    const channel = await addChannel();
    const b = await newAlert(channel, "B");
    const rule = await save(channel, await newRule(channel, [play(b, 100, chat("Alt"))]), [play(b, 100, chat("Neu"))]);
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/alerts", b)];
    const internal = await planned(channel, { seqs });
    expect(internal.plan).toMatchObject({ related: [], needs_choice: false, applicable: true, counts: { full: 2 } });
    expect(texts(internal, rule)).toEqual(["Neu"]);
  });

  it("ebenso mit einer anderen Änderung dazwischen: die alte Fassung kommt nicht zusätzlich", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    let rule = await newRule(channel, [play(a, 50), play(b, 50, chat("Alt"))]);
    rule = await save(channel, rule, [play(a, 50), play(b, 50, chat("Neu"))]);
    rule = await save(channel, rule, [play(a, 50), play(b, 50, chat("Neu"))], { cooldown_s: 7 });
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/alerts", b)];
    const internal = await planned(channel, { seqs });
    expect(internal.plan).toMatchObject({ related: [], needs_choice: false, applicable: true, counts: { full: 2 } });
    expect(texts(internal, rule)).toEqual([null, "Neu"]);
    expect(step(internal, rule.record_id as string).columns).toMatchObject({ cooldown_s: 7 });
  });

  it("gemeinsam gelöscht nach einer Textänderung: genau der Stand direkt vor dem Löschen, später als „replace“ wählbar", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    let rule = await newRule(channel, [play(a, 50), play(b, 50, chat("Alt"))]);
    rule = await save(channel, rule, [play(a, 50), play(b, 50, chat("Neu"))]);
    rule = await save(channel, rule, [play(a, 100)]);
    const seq = rule.seq as number;
    await merge(channel, seq, await remove(channel, "/alerts", b));
    const exact = await planned(channel, { seqs: [seq] });
    expect(exact.plan).toMatchObject({ related: [], needs_choice: false, applicable: true, counts: { full: 2 } });
    expect(texts(exact, rule)).toEqual([null, "Neu"]);

    await save(channel, rule, [play(a, 100)], { cooldown_s: 7 });
    const changed = await check(channel, [seq]);
    expect(changed).toMatchObject({ needs_choice: true, related: [{ state: "changed", mode: "insert", modes: ["insert", "replace", "skip"] }] });
    expect(variantTexts(changed)).toEqual(["Neu", "Alt"]);
    const replaced = await planned(channel, { seqs: [seq], rules: [{ record_id: rule.record_id, mode: "replace" }] });
    expect(texts(replaced, rule)).toEqual([null, "Neu"]);
    expect(step(replaced, rule.record_id as string).columns).toMatchObject({ cooldown_s: 0 });
  });

  it("gemeinsam gelöscht: eine früher entfernte Variante wird getrennt angeboten", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    const original = [play(a, 40), play(b, 30, chat("X")), play(b, 30, chat("Y"))];
    let rule = await newRule(channel, original);
    rule = await save(channel, rule, [play(a, 50), play(b, 50, chat("X"))]);
    rule = await save(channel, rule, [play(a, 100)]);
    const seq = rule.seq as number;
    await merge(channel, seq, await remove(channel, "/alerts", b));
    const exact = await planned(channel, { seqs: [seq] });
    expect(exact.plan).toMatchObject({ needs_choice: false, applicable: true, related: [{ state: "unchanged", mode: "replace",
      modes: ["insert", "replace", "skip"], variants: [{ selected: false, weight_pct: 30 }] }] });
    expect(variantTexts(exact.plan)).toEqual(["Y"]);
    expect(texts(exact, rule)).toEqual([null, "X"]);
    const more = await planned(channel, { seqs: [seq], rules: [{ record_id: rule.record_id, mode: "insert" }] });
    expect(texts(more, rule)).toEqual([null, "X", "Y"]);
  });

  it("Variante entfernt, dann Regel und Alert einzeln gelöscht: Einfügen in den Stand der Löschung", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    let rule = await newRule(channel, [play(a, 50), play(b, 50, chat("X"))]);
    rule = await save(channel, rule, [play(a, 100)]);
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/alerts", b)];
    const internal = await planned(channel, { seqs });
    expect(internal.plan).toMatchObject({ needs_choice: false, applicable: true, related: [{ mode: "insert" }] });
    expect(texts(internal, rule)).toEqual([null, "X"]);
    const replaced = await planned(channel, { seqs, rules: [{ record_id: rule.record_id, mode: "replace" }] });
    expect(texts(replaced, rule)).toEqual([null]);
  });

  it("nur die Textänderung gewählt: die alte Fassung kommt nicht neben die neue", async () => {
    const channel = await addChannel();
    const b = await newAlert(channel, "B");
    let rule = await newRule(channel, [play(b, 100, chat("Alt"))]);
    rule = await save(channel, rule, [play(b, 100, chat("Neu"))]);
    const seq = rule.seq as number;
    expect(texts(await planned(channel, { seqs: [seq] }), rule)).toEqual(["Alt"]);
    await save(channel, rule, [play(b, 100, chat("Neu"))], { cooldown_s: 7 });
    expect(await check(channel, [seq])).toMatchObject({ needs_choice: true,
      related: [{ state: "changed", mode: null, modes: ["replace", "skip"], variants: [] }] });
  });

  it("eine schon gleich vorhandene Regel braucht keine Entscheidung, auch wenn ihr Alert eine neue ID hat", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const other = await newAlert(channel, "Anderer");
    const rule = await newRule(channel, [play(alert)]);
    const [ruleRow] = await sql(channel, "SELECT * FROM rule WHERE record_id = ?", rule.record_id as string);
    const [alertRow] = await sql(channel, "SELECT * FROM alert WHERE record_id = ?", alert.record_id as string);
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/alerts", alert), await remove(channel, "/alerts", other)];
    const insert = (table: string, row: Json): Promise<Json[]> => sql(channel, `INSERT INTO ${table} (${Object.keys(row).join(", ")})
      VALUES (${Object.keys(row).map(() => "?").join(", ")})`, ...Object.values(row) as SqlStorageValue[]);
    await insert("alert", { ...alertRow, id: 900 });
    await insert("rule", { ...ruleRow, id: 901, choices: JSON.stringify([play({ id: 900 })]) });
    const internal = await planned(channel, { seqs });
    expect(internal.plan).toMatchObject({ related: [], needs_choice: false, applicable: true, counts: { full: 3 } });
    expect(internal.steps.map((item) => item.key)).toEqual([other.record_id]);
  });
});

describe("Zähler, auf die auch andere wirken", () => {
  async function afterReset(): Promise<{ channel: Channel; seq: number; element: Json }> {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await sql(channel, "UPDATE counter SET value = 40 WHERE name = 'tore'");
    await call(channel, "POST", "/counters/tore/reset");
    const seq = await lastSeq(channel);
    const [stored] = await sql(channel, "SELECT before, after_print FROM change_element WHERE seq = ?", seq);
    const state = (value: number): Json => ({ ...JSON.parse(stored!.before as string) as Json, value });
    return { channel, seq, element: { kind: "counter", key: "tore", after_print: stored!.after_print, state } };
  }

  it("dieselbe Rücksetzung lässt sich nur einmal zurücknehmen, außer die Rücknahme wird selbst zurückgenommen", async () => {
    const { channel, seq, element: { state, ...common } } = await afterReset();
    const first = await planned(channel, { seqs: [seq] });
    expect(step(first, "tore")).toMatchObject({ value: { add: 40 } });
    await sql(channel, "UPDATE counter SET value = 43 WHERE name = 'tore'");
    const restore = await insertEntry(channel, { action: "restore" });
    await insertElement(channel, restore, { ...common, before: state(3), summary: { value: 43, source_seqs: [seq] }, source_seq: seq });
    const second = await planned(channel, { seqs: [seq] });
    expect(second.plan.plan_id).not.toBe(first.plan.plan_id);
    expect(second.plan).toMatchObject({ applicable: false, elements: [{ status: "impossible", issues: [{ code: "not_restorable" }] }] });
    expect(step(await planned(channel, { seqs: [restore] }), "tore")).toMatchObject({ value: { add: -40 } });
    expect((await planned(channel, { seqs: [seq, restore] })).steps).toEqual([]);

    const undone = await insertEntry(channel, { action: "restore" });
    await insertElement(channel, undone, { ...common, before: state(43), summary: { value: 3 }, source_seq: restore });
    expect(step(await planned(channel, { seqs: [seq] }), "tore")).toMatchObject({ value: { add: 40 } });
  });

  it("eine von mehreren zusammen zurückgenommenen Rücksetzungen zählt auch über source_seqs", async () => {
    const { channel, seq, element: { state, ...common } } = await afterReset();
    const restore = await insertEntry(channel, { action: "restore" });
    await insertElement(channel, restore, { ...common, before: state(0), summary: { value: 40, source_seqs: [seq - 1, seq] }, source_seq: seq - 1 });
    expect((await check(channel, [seq])).elements).toMatchObject([{ status: "impossible", issues: [{ code: "not_restorable" }] }]);
  });

  it("ein später gesetzter Wert steht als überschrieben da und ändert die plan_id", async () => {
    const { channel, seq, element: { state, ...common } } = await afterReset();
    const before = await check(channel, [seq]);
    expect(before.elements[0].overwrites).toBeUndefined();
    const set = await insertEntry(channel, { action: "set_value", login: "zweite" });
    await insertElement(channel, set, { ...common, before: state(0) });
    const after = await check(channel, [seq]);
    expect(after.elements).toMatchObject([{ status: "full", overwrites: { actor: { login: "zweite" }, at: expect.any(Number) } }]);
    expect(after.plan_id).not.toBe(before.plan_id);
    expect((await check(channel, [seq, set])).elements[0].overwrites).toBeUndefined();
  });
});

describe("Grenzfälle", () => {
  it("was nur etwas Unmögliches braucht, kommt nicht mit", async () => {
    const channel = await addChannel();
    const clip = await video(channel, "clip.mp4");
    const alert = await newAlert(channel, "Tanz", clip);
    await remove(channel, "/alerts", alert);
    await call(channel, "DELETE", `/media/${String(clip)}`);
    await sql(channel, "DELETE FROM rule WHERE event_type = 'channel.chat.message'");
    const state = schema17.states.find((item) => item.key === "regel-sonst")!;
    const seq = await insertEntry(channel);
    await insertElement(channel, seq, { ...state, before: { ...state.before, event_type: "channel.chat.message", cooldown_s: 5,
      choices: JSON.stringify([play(alert, 100, chat("Hallo"))]) },
    refs: { alerts: [{ id: alert.id, record_id: alert.record_id, name: "Tanz" }], lists: [], counters: [], webhooks: [] } });
    const without = await planned(channel, { seqs: [seq] });
    expect(without.plan).toMatchObject({ applicable: false, elements: [{ kind: "rule", status: "impossible", issues: [{ code: "chat_slot_full" }] }] });
    expect(without.plan.elements).toHaveLength(1);
    expect(without.steps).toEqual([]);
    const withSlot = await planned(channel, { seqs: [seq] }, "committed");
    expect(withSlot.plan.elements.map((item) => [item.kind, item.required ?? false])).toEqual([["alert", true], ["rule", false], ["media", true]]);
  });

  it("Medium umbenannt und gelöscht, der Stand des Umbenennens fehlt: eingeschränkt zurück", async () => {
    const channel = await addChannel();
    const id = await video(channel, "clip.mp4");
    const renamed = await insertEntry(channel, { action: "update" });
    await insertElement(channel, renamed, { kind: "media", key: String(id), name: "clip.mp4", after_print: "umbenannt" });
    await call(channel, "DELETE", `/media/${String(id)}`);
    const internal = await planned(channel, { seqs: [renamed, await lastSeq(channel)] });
    expect(internal.plan.elements).toMatchObject([{ status: "limited", issues: [{ code: "state_lost" }] }]);
    expect(step(internal, String(id))).toMatchObject({ untrash: true, values: null });
    expect((await check(channel, [await lastSeq(channel)])).elements).toMatchObject([{ status: "full" }]);
  });

  it("ein abgelaufener Eintrag gibt den Namen eines Mediums nicht mehr her", async () => {
    const channel = await addChannel();
    const id = await video(channel, "clip.mp4");
    const seq = await remove(channel, "/alerts", await newAlert(channel, "Tanz", id));
    const named = await insertEntry(channel);
    await insertElement(channel, named, { kind: "media", key: String(id), name: "geheim.mp4", state_version: null });
    await sql(channel, "DELETE FROM media WHERE id = ?", id);
    expect((await check(channel, [seq])).elements[0].issues).toEqual([{ code: "media_missing", name: "geheim.mp4" }]);
    await sql(channel, "UPDATE change_entry SET expires_at = ? WHERE seq = ?", Date.now() - 1, named);
    expect((await check(channel, [seq])).elements[0].issues).toEqual([{ code: "media_missing" }]);
  });

  it("das Vorschaubild von Topfi kommt mit; fehlt es endgültig, bleibt es leer", async () => {
    const channel = await addChannel();
    const id = await channel.rpc.insertMediaForTest!("image", "vorschau.png") as number;
    await call(channel, "DELETE", `/media/${String(id)}`);
    const seq = await insertEntry(channel, { action: "update" });
    await insertElement(channel, seq, { kind: "settings", key: "topfi", after_print: "anders", before: { enabled: false,
      preview_media_id: id, embed: { x: 100, foot: 800, size: 400, subtitles: true } } });
    const found = await planned(channel, { seqs: [seq] });
    expect(found.plan.elements).toMatchObject([{ kind: "media", key: String(id), required: true }, { kind: "settings", status: "full" }]);
    expect(step(found, "topfi").values).toMatchObject({ preview_media_id: id });
    await sql(channel, "UPDATE media SET trashed_at = NULL WHERE id = ?", id);
    const missing = await planned(channel, { seqs: [seq] });
    expect(missing.plan.elements).toMatchObject([{ status: "limited", issues: [{ code: "media_missing", name: "vorschau.png" }] }]);
    expect(step(missing, "topfi").values).toMatchObject({ preview_media_id: null, embed: { x: 100 } });
  });

  it("eine Regel, deren alter Platz hinter „Sonst“ läge, kommt direkt davor", async () => {
    const channel = await addChannel();
    const rules: Json[] = [];
    for (const name of ["R1", "R2", "R3"]) rules.push(await newRule(channel, [IGNORE], { name }));
    const read = (): Promise<Json[]> =>
      sql(channel, "SELECT id, record_id, revision, is_fallback FROM rule WHERE event_type = 'channel.cheer' ORDER BY position");
    const seqs: number[] = [];
    for (const rule of [...rules].reverse()) {
      seqs.push(await remove(channel, "/rules", (await read()).find((row) => row.record_id === rule.record_id)!));
    }
    const left = await read();
    const [position] = await sql(channel, "SELECT json_extract(before, '$.position') AS position FROM change_element WHERE seq = ? AND element_kind = 'rule'", seqs[0]!);
    expect(left.at(-1)!.is_fallback).toBe(1);
    expect(position!.position as number).toBeGreaterThan(left.length - 1);
    expect(step(await planned(channel, { seqs: [seqs[0]!] }), "channel.cheer").record_ids)
      .toEqual([...left.slice(0, -1).map((row) => row.record_id as string), rules[2]!.record_id, left.at(-1)!.record_id]);
  });

  it("ein Ersatz-Alert, dessen alte ID vergeben ist, bekommt in der Topfi-Aktion seine neue", async () => {
    const channel = await addChannel();
    const [b, a] = [await newAlert(channel, "B"), await newAlert(channel, "A")];
    const topfi = (id: unknown): Json => ({ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: id, after_busy: "fallback" }] });
    let rule = await newRule(channel, [topfi(a.id)]);
    rule = await save(channel, rule, [topfi(b.id)]);
    await save(channel, rule, [topfi(b.id)], { cooldown_s: 6 });
    const seq = await remove(channel, "/alerts", a);
    const stranger = await newAlert(channel, "Fremd");
    expect(stranger.id).toBe(a.id);
    const internal = await planned(channel, { seqs: [seq] });
    const id: unknown = step(internal, a.record_id as string).id;
    expect(id).not.toBe(stranger.id);
    expect(step(internal, rule.record_id as string).columns).toMatchObject({ cooldown_s: 6, choices: JSON.stringify([topfi(id)]) });
  });

  it("vergebene Namen bekommen einen Zusatz", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const guests = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    await call(channel, "POST", "/counters", { label: "Tore" });
    const seqs = [await remove(channel, "/alerts", alert), await remove(channel, "/lists", guests)];
    await call(channel, "DELETE", "/counters/tore");
    seqs.push(await lastSeq(channel));
    await newAlert(channel, "Tanz");
    await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    await call(channel, "POST", "/counters", { label: "tore" });
    const plan = await check(channel, seqs);
    expect(plan.counts).toEqual({ full: 0, limited: 3, impossible: 0 });
    expect(plan.elements.map((item: Json) => [item.new_name, codes(item)])).toEqual([["Tanz wiederhergestellt", ["name_taken"]],
      ["Gäste wiederhergestellt", ["name_taken"]], ["Tore wiederhergestellt", ["name_taken"]]]);
  });

  it("gelöschte Regeln kommen an ihren alten Platz, höchstens vor „Sonst“", async () => {
    const channel = await addChannel();
    const before = await sql(channel, "SELECT record_id FROM rule WHERE event_type = 'channel.cheer' ORDER BY position");
    const rules: Json[] = [];
    for (const name of ["R1", "R2", "R3"]) rules.push(await newRule(channel, [IGNORE], { name }));
    const order = (await sql(channel, "SELECT record_id FROM rule WHERE event_type = 'channel.cheer' ORDER BY position"))
      .map((row) => row.record_id as string);
    expect(order).toHaveLength(before.length + 3);
    const seqs: number[] = [];
    for (const rule of [rules[0]!, rules[2]!, rules[1]!]) {
      const [row] = await sql(channel, "SELECT id, record_id, revision FROM rule WHERE record_id = ?", rule.record_id as string);
      seqs.push(await remove(channel, "/rules", row!));
    }
    expect(step(await planned(channel, { seqs }), "channel.cheer")).toMatchObject({ source_seq: null, record_ids: order });
  });

  it("alte Reihenfolge: Vorhandene wie früher, neue hinter ihrem Vorgänger, „Sonst“ am Ende", async () => {
    const channel = await addChannel();
    const rules: Json[] = [];
    for (const name of ["R1", "R2", "R3"]) rules.push(await newRule(channel, [IGNORE], { name }));
    const read = (): Promise<Json[]> =>
      sql(channel, "SELECT id, record_id, revision, is_fallback FROM rule WHERE event_type = 'channel.cheer' ORDER BY position");
    const rows = await read();
    const movable = rows.filter((row) => row.is_fallback === 0);
    const by = (field: string): Json => Object.fromEntries(rows.map((row) => [String(row.id), row[field] as unknown]));
    await call(channel, "POST", "/rules/reorder", { event_type: "channel.cheer", ids: movable.map((row) => row.id as number).reverse(),
      expected_revisions: by("revision"), expected_record_ids: by("record_id") });
    const seq = await lastSeq(channel);
    const added = await newRule(channel, [IGNORE], { name: "Neu" });
    const internal = await planned(channel, { seqs: [seq] });
    const expected = movable.map((row) => row.record_id as string);
    expected.splice(1, 0, added.record_id as string); // Right behind the first one, which is the last movable one today.
    expect(step(internal, "channel.cheer").record_ids).toEqual([...expected,
      ...rows.filter((row) => row.is_fallback === 1).map((row) => row.record_id as string)]);
    expect(internal.plan.elements).toMatchObject([{ kind: "rule_order", status: "full" }]);
    expect(internal.plan.elements[0]!.overwrites).toBeUndefined();
  });

  it("Höchstzahl über die ganze Auswahl gezählt: nicht anwendbar", async () => {
    const channel = await addChannel();
    const alerts = [await newAlert(channel, "A"), await newAlert(channel, "B"), await newAlert(channel, "C")];
    const seqs: number[] = [];
    for (const alert of alerts) seqs.push(await remove(channel, "/alerts", alert));
    await sql(channel, `WITH RECURSIVE n(i) AS (SELECT (SELECT COUNT(*) FROM alert) + 1 UNION ALL SELECT i + 1 FROM n WHERE i < 98)
      INSERT INTO alert (name, doc, updated_at, record_id) SELECT 'Voll ' || i, '{}', 1, 'voll-' || i FROM n`);
    const plan = await check(channel, seqs);
    expect(plan).toMatchObject({ applicable: false, counts: { full: 2, limited: 0, impossible: 1 } });
    expect(element(plan, alerts[0]!.record_id as string).issues).toEqual([{ code: "limit_reached", free: 2 }]);
    expect(await check(channel, seqs.slice(1))).toMatchObject({ applicable: true, counts: { full: 2 } });
  });

  it("zu viele Regeln, Listen und Mitglieder sperren ebenso", async () => {
    const channel = await addChannel();
    const rule = await newRule(channel, [IGNORE]);
    const guests = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/lists", guests)];
    await sql(channel, `WITH RECURSIVE n(i) AS (SELECT (SELECT COUNT(*) FROM rule WHERE event_type = 'channel.cheer') + 1
      UNION ALL SELECT i + 1 FROM n WHERE i < 100) INSERT INTO rule (event_type, position, enabled, name, conditions, cooldown_s,
      cooldown_scope, priority, is_fallback, always_actions, choices, needs_remote, updated_at, record_id)
      SELECT 'channel.cheer', i, 1, 'Voll', '{"v":1,"all":[]}', 0, 'rule', 0, 0, '[]', '[]', 0, 1, 'voll-' || i FROM n`);
    await sql(channel, `WITH RECURSIVE n(i) AS (SELECT (SELECT COUNT(*) FROM user_list WHERE system = 0) + 1
      UNION ALL SELECT i + 1 FROM n WHERE i < 100) INSERT INTO user_list (name, system, record_id) SELECT 'Voll ' || i, 0, 'voll-' || i FROM n`);
    const plan = await check(channel, seqs);
    expect(plan).toMatchObject({ applicable: false, counts: { impossible: 2 } });
    expect(plan.elements.map((item: Json) => item.issues)).toEqual([[{ code: "limit_reached", free: 0 }], [{ code: "limit_reached", free: 0 }]]);

    const full = await insertEntry(channel, { action: "delete" });
    await insertElement(channel, full, { kind: "list_members", key: "voll-100", before: { user_ids: ["71"], members: [["71", "gast", "Gast", 1]] } });
    await sql(channel, `WITH RECURSIVE n(i) AS (SELECT 1001 UNION ALL SELECT i + 1 FROM n WHERE i < 6000)
      INSERT INTO list_member (user_id, list_id, login, display_name, added_at)
      SELECT CAST(i AS TEXT), (SELECT id FROM user_list WHERE record_id = 'voll-100'), 'g' || i, 'G' || i, 1 FROM n`);
    expect((await check(channel, [full])).elements[0].issues).toEqual([{ code: "limit_reached", free: 0 }]);
  });

  it("der geänderte Stand nennt Person und Zeit der letzten Änderung", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    let alert = await newAlert(channel, "Eins");
    const rename = async (name: string, by: Person): Promise<number> => {
      alert = await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name, doc: alert.doc, ...identity(alert) }, by);
      return lastSeq(channel);
    };
    const first = await rename("Zwei", channel);
    expect((await check(channel, [first])).elements[0]).toMatchObject({ name: "Eins", status: "full" });
    expect((await check(channel, [first])).elements[0].overwrites).toBeUndefined();
    const second = await rename("Drei", manager);
    const at = (await sql(channel, "SELECT at FROM change_entry WHERE seq = ?", second))[0]!.at as number;
    const plan = await check(channel, [first]);
    expect(plan.elements[0]).toMatchObject({ status: "full", overwrites: { actor: { login: manager.login, role: "manager" }, at } });
    expect(plan.applicable).toBe(true);
    const both = await check(channel, [first, second]);
    expect([both.elements[0].name, both.elements[0].overwrites, both.elements[0].source_seqs]).toEqual(["Eins", undefined, [first, second]]);
    // Deleted since: the older state is created again.
    await remove(channel, "/alerts", alert);
    expect(step(await planned(channel, { seqs: [first] }), alert.record_id as string)).toMatchObject({ op: "insert", name: "Eins" });
  });

  it("„Sonst“ geht nicht, solange der Ereignistyp eine andere hat", async () => {
    const channel = await addChannel();
    const state = schema17.states.find((item) => item.key === "regel-sonst")!;
    const seq = await insertEntry(channel, { action: "import" });
    await insertElement(channel, seq, { ...state, before: { ...state.before, choices: JSON.stringify([IGNORE]) },
      refs: { alerts: [], lists: [], counters: [], webhooks: [] } });
    const plan = await check(channel, [seq]);
    expect(plan.elements).toMatchObject([{ status: "impossible", issues: [{ code: "fallback_exists" }] }]);
    expect(plan.applicable).toBe(false);
    await sql(channel, "DELETE FROM rule WHERE event_type = 'channel.cheer'");
    expect(await check(channel, [seq])).toMatchObject({ counts: { full: 1 }, applicable: true });
  });

  it("endgültig Fehlendes: Aktion entfällt, Liste schaltet aus, ohne Aktion ist die Regel nicht möglich", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    const other = await newAlert(channel, "Ersatz");
    const guests = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES ('webhook_targets', ?)",
      JSON.stringify([{ id: "ziel", name: "Licht", host: "h", kid: "k", iv: "i", ct: "c" }]));
    const rule = await newRule(channel, [play(alert, 60, chat("Danke"), { type: "webhook", target_id: "ziel", template: "x" }),
      { weight_pct: 40, actions: [{ type: "topfi", fallback_alert_id: other.id, after_busy: "fallback" }] }], {
      conditions: { v: 1, all: [{ field: "twitch.user_id", op: "in_list", value: { list_id: guests.id } }] } });
    const bare = await newRule(channel, [play(alert)], { name: "Nur Alert" });
    const seqs = [await remove(channel, "/rules", rule), await remove(channel, "/rules", bare)];
    for (const [path, row] of [["/alerts", alert], ["/alerts", other], ["/lists", guests]] as const) {
      const seq = await remove(channel, path, row);
      await sql(channel, "DELETE FROM change_entry WHERE seq = ?", seq);
      await sql(channel, "DELETE FROM change_element WHERE seq = ?", seq);
    }
    await sql(channel, "DELETE FROM kv WHERE key = 'webhook_targets'");
    const internal = await planned(channel, { seqs });
    expect(internal.plan.elements.find((item) => item.key === rule.record_id)).toMatchObject({ status: "limited", issues: [
      { code: "list_missing", name: "Gäste" }, { code: "alert_missing", name: "Tanz" }, { code: "webhook_missing", name: "Licht" },
      { code: "alert_missing", name: "Ersatz" }] });
    expect(step(internal, rule.record_id as string).columns).toMatchObject({ enabled: 0, conditions: "{\"v\":1,\"all\":[]}",
      choices: JSON.stringify([{ weight_pct: 60, actions: [chat("Danke")] }, { weight_pct: 40, actions: [] }]) });
    expect(internal.plan.elements.find((item) => item.key === bare.record_id)).toMatchObject({ status: "impossible",
      issues: [{ code: "alert_missing", name: "Tanz" }] });
  });

  it("31 Tage später ist jedes fehlende Video genannt", async () => {
    const channel = await addChannel();
    const [one, two, three] = [await video(channel, "eins.mp4"), await video(channel, "zwei.mp4"), await video(channel, "drei.mp4")];
    const single = await newAlert(channel, "Einzeln", one);
    const listed = await newAlert(channel, "Liste", [two!, three!]);
    const seqs = [await remove(channel, "/alerts", single), await remove(channel, "/alerts", listed)];
    for (const id of [one, two]) await call(channel, "DELETE", `/media/${String(id)}`);
    const later = Date.now() + MEDIA_TRASH_RETENTION_MS + 24 * 60 * 60 * 1_000;
    const internal = await planned(channel, { seqs }, "available", later);
    expect(internal.plan.elements).toMatchObject([
      { key: listed.record_id, status: "limited", issues: [{ code: "media_missing", name: "zwei.mp4" }] },
      { key: single.record_id, status: "limited", issues: [{ code: "media_missing", name: "eins.mp4" }] }]);
    expect(JSON.parse(step(internal, single.record_id as string).doc as string).layers).toEqual([]);
    expect(JSON.parse(step(internal, listed.record_id as string).doc as string).layers[0]).toMatchObject({ media_id: three, media_list: { ids: [three] } });
    // Before that the videos come along.
    expect(await check(channel, seqs)).toMatchObject({ counts: { full: 4 } });
  });

  it("Medien kommen auch ohne Stand zurück und danach nicht mehr", async () => {
    const channel = await addChannel();
    const id = await video(channel, "clip.mp4");
    await sql(channel, "UPDATE media SET pending_deletion = 1, trashed_at = ? WHERE id = ?", Date.now() - 1_000, id);
    const seq = await insertEntry(channel);
    await insertElement(channel, seq, { kind: "media", key: String(id), name: "clip.mp4", state_version: null });
    expect(step(await planned(channel, { seqs: [seq] }), String(id))).toMatchObject({ kind: "media", untrash: true, values: null });
    await sql(channel, "UPDATE media SET trashed_at = NULL WHERE id = ?", id);
    expect((await check(channel, [seq])).elements).toMatchObject([{ status: "impossible", issues: [{ code: "media_missing", name: "clip.mp4" }] }]);
  });

  it("Mitglieder kommen einzeln zurück, auch nach mehreren Änderungen", async () => {
    const channel = await addChannel();
    const guests = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    const path = `/lists/${String(guests.id)}/members`;
    let { revision } = guests as { revision: number };
    const seqs: number[] = [];
    for (const id of ["71", "72", "73"]) ({ revision } = await call(channel, "POST", path, { user_id: id, login: `g${id}`,
      display_name: `G${id}`, expected_revision: revision, expected_record_id: guests.record_id }) as { revision: number });
    for (const id of ["71", "72"]) {
      await call(channel, "DELETE", `${path}/${id}`, { expected_revision: revision, expected_record_id: guests.record_id });
      ({ revision } = await call(channel, "GET", `/lists/${String(guests.id)}`) as { revision: number });
      seqs.push(await lastSeq(channel));
    }
    const internal = await planned(channel, { seqs });
    expect(internal.plan.elements).toMatchObject([{ kind: "list_members", status: "full", source_seqs: seqs }]);
    expect(step(internal, guests.record_id as string)).toMatchObject({ kind: "list_members", user_ids: ["71", "72"], remove: [],
      upsert: [["71", "g71", "G71", expect.any(Number)], ["72", "g72", "G72", expect.any(Number)]] });
    // The list itself is deleted since, so it comes along.
    await remove(channel, "/lists", { ...guests, revision });
    const whole = await planned(channel, { seqs });
    expect(step(whole, guests.record_id as string)).toMatchObject({ kind: "list", op: "insert" });
    expect((step(whole, guests.record_id as string).upsert as Json[]).map((member) => member[0] as string).sort()).toEqual(["71", "72", "73"]);
  });

  it("Zähler: Zurücksetzen addiert, ein gesetzter Wert wird ersetzt, Löschen setzt den Stand ein", async () => {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await sql(channel, "UPDATE counter SET value = 40 WHERE name = 'tore'");
    await call(channel, "POST", "/counters/tore/reset");
    const seq = await lastSeq(channel);
    await sql(channel, "UPDATE counter SET value = 3 WHERE name = 'tore'");
    const reset = await planned(channel, { seqs: [seq] });
    expect(step(reset, "tore")).toMatchObject({ op: "update", value: { add: 40 } });
    await sql(channel, "UPDATE counter SET value = 4 WHERE name = 'tore'");
    expect((await planned(channel, { seqs: [seq] })).plan.plan_id).toBe(reset.plan.plan_id);
    await sql(channel, "UPDATE change_entry SET action = 'set_value' WHERE seq = ?", seq);
    expect(step(await planned(channel, { seqs: [seq] }), "tore")).toMatchObject({ value: { set: 40 } });
    await sql(channel, "UPDATE change_entry SET action = 'import' WHERE seq = ?", seq);
    await sql(channel, "UPDATE change_element SET summary = '{\"value\":2}' WHERE seq = ?", seq);
    expect(step(await planned(channel, { seqs: [seq] }), "tore")).toMatchObject({ value: { add: 38 } });
    await sql(channel, "UPDATE change_entry SET action = 'reset' WHERE seq = ?", seq);
    await call(channel, "DELETE", "/counters/tore");
    const deleted = await lastSeq(channel);
    expect(step(await planned(channel, { seqs: [deleted] }), "tore")).toMatchObject({ op: "insert", value: { set: 4 } });
    expect(step(await planned(channel, { seqs: [seq, deleted] }), "tore")).toMatchObject({ op: "insert", value: { set: 44 } });
  });

  it("Zähler: Eine schon zurückgenommene Rücksetzung zählt neben der Löschung nicht mehr mit", async () => {
    const channel = await addChannel();
    await call(channel, "POST", "/counters", { label: "Tore" });
    await sql(channel, "UPDATE counter SET value = 40 WHERE name = 'tore'");
    await call(channel, "POST", "/counters/tore/reset");
    const reset = await lastSeq(channel);
    const { after_print: print } = (await sql(channel, "SELECT after_print FROM change_element WHERE seq = ?", reset))[0]!;
    await insertElement(channel, await insertEntry(channel, { action: "restore" }), { kind: "counter", key: "tore", source_seq: reset,
      before: { name: "tore", label: "Tore", goal: null, value: 0 }, after_print: print, summary: { source_seqs: [reset], value: 40 } });
    await sql(channel, "UPDATE counter SET value = 41 WHERE name = 'tore'");
    expect((await check(channel, [reset])).elements).toMatchObject([{ status: "impossible", issues: [{ code: "not_restorable" }] }]);
    await call(channel, "DELETE", "/counters/tore");
    const deleted = await lastSeq(channel);
    const both = await planned(channel, { seqs: [reset, deleted] });
    expect(both.plan).toMatchObject({ applicable: true, elements: [{ status: "full", source_seqs: [reset, deleted] }] });
    expect(step(both, "tore")).toMatchObject({ op: "insert", value: { set: 41 } });
    expect((await check(channel, [reset])).elements).toMatchObject([{ status: "impossible" }]);
  });

  it("Einstellungen: Hintergrund holt sein Bild mit, Topfi ohne Zugangsdaten bleibt aus", async () => {
    const channel = await addChannel();
    const id = await channel.rpc.insertMediaForTest!("image", "bild.png") as number;
    const { revision } = await call(channel, "GET", "/config");
    const saved = await call(channel, "PUT", "/config", { scene_bg: { kind: "image", media_id: id }, expected_revision: revision });
    await call(channel, "PUT", "/config", { scene_bg: { kind: "black" }, expected_revision: saved.revision ?? (revision as number) + 1 });
    const seq = await lastSeq(channel);
    await call(channel, "DELETE", `/media/${String(id)}`);
    const plan = await check(channel, [seq]);
    expect(plan.elements).toMatchObject([{ kind: "media", required: true }, { kind: "settings", key: "background", status: "full" }]);
    await sql(channel, "UPDATE media SET trashed_at = NULL WHERE id = ?", id);
    expect((await check(channel, [seq])).elements).toMatchObject([{ status: "impossible", issues: [{ code: "media_missing", name: "bild.png" }] }]);

    const topfi = await insertEntry(channel, { action: "update" });
    await insertElement(channel, topfi, { kind: "settings", key: "topfi", before: { enabled: true, preview_media_id: null,
      embed: { x: 100, foot: 800, size: 400, subtitles: true } }, after_print: "anders" });
    const internal = await planned(channel, { seqs: [topfi] });
    expect(internal.plan.elements).toMatchObject([{ status: "limited", issues: [{ code: "topfi_not_configured" }] }]);
    expect(step(internal, "topfi").values).toMatchObject({ enabled: false, embed: { x: 100 } });
  });

  it("zusammen gelöscht: die Regel kommt wie zuletzt zurück, ohne früher entfernte Varianten", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    const rule = await save(channel, await newRule(channel, [play(a, 50), play(b, 50)]), [play(a, 100)]);
    const seq = await remove(channel, "/rules", rule);
    // As an import does it: one entry for both.
    await sql(channel, "UPDATE change_element SET seq = ? WHERE seq = ?", seq, await remove(channel, "/alerts", b));
    const { plan, steps } = await planned(channel, { seqs: [seq] });
    expect(plan).toMatchObject({ related: [], needs_choice: false, applicable: true });
    expect(JSON.parse(step({ steps }, rule.record_id as string).columns.choices as string)).toEqual([play(a, 100)]);
  });

  it("eine abgelehnte Liste verschweigt die mit ausgewählten Mitglieder nicht", async () => {
    const channel = await addChannel();
    const seq = await insertEntry(channel);
    const list = schema17.states.find((item) => item.kind === "list")!;
    await insertElement(channel, seq, { ...list, before: { ...list.before, members: [["kaputt", "gast_a", "Gast A", 5000]] } });
    await insertElement(channel, await insertEntry(channel), schema17.states.find((item) => item.kind === "list_members")!);
    const plan = await check(channel, [seq, await lastSeq(channel)]);
    expect(plan.applicable).toBe(false);
    expect(plan.elements).toMatchObject([{ kind: "list", status: "impossible", issues: [{ code: "old_format" }] },
      { kind: "list_members", status: "impossible", issues: [{ code: "old_format" }] }]);
  });

  it("Beispielstände der Version 17 lassen sich prüfen, ohne dass etwas abstürzt", async () => {
    const channel = await addChannel();
    const seq = await insertEntry(channel);
    for (const state of schema17.states) await insertElement(channel, seq, state);
    const plan = await check(channel, [seq]);
    expect(plan.elements).toHaveLength(schema17.states.length);
    for (const item of plan.elements as Json[]) expect(codes(item), `${item.kind}:${item.key}`).not.toContain("old_format");
  });
});

describe("Import, Chat-Platz und plan_id", () => {
  it("ein ganzer Import lässt sich prüfen und nennt Importiertes nicht", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Tanz");
    await newRule(channel, [play(alert)]);
    const token = { authorization: "Bearer test-admin-token-for-worker-tests-32" };
    const url = `https://alertwerk.test/admin/c/${channel.id}`;
    const exported = await (await handleRequest(new Request(`${url}/export`, { headers: token }), testEnv)).text();
    const imported = await handleRequest(new Request(`${url}/import`, { method: "POST", body: exported,
      headers: { ...token, origin: "https://alertwerk.test", "content-type": "application/json" } }), testEnv);
    expect(imported.status, await imported.text()).toBe(200);
    const plan = await check(channel, [await lastSeq(channel)]);
    const stored = await sql(channel, "SELECT COUNT(*) AS n FROM change_element WHERE state_version IS NOT NULL AND seq = ?", await lastSeq(channel));
    expect(plan.elements).toHaveLength(stored[0]!.n as number);
    expect(plan.elements.filter((item: Json) => item.kind === "rule" && item.status === "impossible")
      .every((item: Json) => codes(item).includes("fallback_exists"))).toBe(true);
  });

  it("Chat-Regeln richten sich nach dem Platz des Kanals", async () => {
    const channel = await addChannel();
    const rule = await newRule(channel, [{ weight_pct: 100, actions: [chat("Hallo")] }], { event_type: "channel.chat.message", cooldown_s: 5 });
    const seq = await remove(channel, "/rules", rule);
    const ids = new Set<string>();
    for (const [state, status, needsSlot, enabled] of [["committed", "full", false, 1], ["available", "full", true, 1],
      ["full", "limited", false, 0], ["inactive", "limited", false, 0]] as const) {
      const { plan, steps } = await planned(channel, { seqs: [seq] }, state);
      expect(plan.elements, state).toMatchObject([{ status, issues: status === "full" ? [] : [{ code: "chat_slot_full" }] }]);
      expect(plan.needs_chat_slot, state).toBe(needsSlot);
      expect(step({ steps }, rule.record_id as string), state).toMatchObject({ needs_chat_slot: needsSlot, columns: { enabled } });
      ids.add(plan.plan_id);
    }
    expect(ids.size).toBe(4);
  });

  it("das Verzeichnis nennt die Lage des Chat-Platzes, ohne etwas zu ändern", async () => {
    const [one, two, three] = [await addChannel(), await addChannel(), await addChannel()];
    const states = (): Promise<ChatSlotState[]> => Promise.all([one, two, three].map((channel) => directory().chatSlotState(channel!.id)));
    expect(await states()).toEqual(["available", "available", "available"]);
    await newRule(one!, [{ weight_pct: 100, actions: [chat("Hallo")] }], { event_type: "channel.chat.message", cooldown_s: 5 });
    const reservation = crypto.randomUUID();
    expect(await directory().reserveChatSlot(two!.id, reservation)).toBe(true);
    expect(await states()).toEqual(["committed", "available", "full"]);
    expect(await directory().cancelChatSlotReservation(two!.id, reservation)).toBe(true);
    expect(await states()).toEqual(["committed", "available", "available"]);
    await directory().setStatus(three!.id, "suspended");
    expect((await states())[2]).toBe("inactive");
    expect(await directory().chatSlotState("1")).toBe("inactive");
  });

  it("die plan_id ist bei gleicher Lage gleich und ändert sich mit Auswahl und betroffenem Stand", async () => {
    const channel = await addChannel();
    const [a, b] = [await newAlert(channel, "A"), await newAlert(channel, "B")];
    let rule = await newRule(channel, [play(a, 50), play(b, 50)]);
    rule = await save(channel, rule, [play(a, 100)]);
    const seq = await remove(channel, "/alerts", b);
    const { plan_id: first } = await check(channel, [seq]);
    expect((await check(channel, [seq])).plan_id).toBe(first);
    expect((await planned(channel, { seqs: [seq] }, "full")).plan.plan_id).toBe(first);
    // Nothing of this has to do with the selection.
    const stranger = await newRule(channel, [IGNORE], { event_type: "channel.follow" });
    await call(channel, "POST", "/counters", { label: "Tore" });
    expect((await check(channel, [seq])).plan_id).toBe(first);
    expect((await check(channel, [seq], { rules: [{ record_id: rule.record_id, mode: "skip" }] })).plan_id).not.toBe(first);
    expect((await check(channel, [seq, await remove(channel, "/rules", stranger)])).plan_id).not.toBe(first);
    await save(channel, rule, [play(a, 100)], { cooldown_s: 5 });
    expect((await check(channel, [seq])).plan_id).not.toBe(first);
  });
});
