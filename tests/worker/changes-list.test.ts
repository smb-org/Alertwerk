import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { CHANGE_RETENTION_MS, MEDIA_TRASH_RETENTION_MS } from "../../src/shared/changes";
import { leaveSchema19, raiseToSchema19 } from "./schema-19";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Rpc = Record<string, (...args: unknown[]) => Promise<unknown>>;

interface DirectoryRpc {
  touchUser(userId: string, login: string): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<{ ok: boolean }>;
  setStatus(channelId: string, status: "suspended"): Promise<{ ok: boolean }>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
  addMember(channelId: string, userId: string, login: string, role: "manager", addedBy: string): Promise<unknown>;
  removeMember(channelId: string, userId: string): Promise<string | null>;
}

interface Person { id: string; login: string; cookie: string }
interface Channel extends Person { rpc: Rpc }

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const SUPER_ADMIN_ID = "9001";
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

async function addChannel(activate = true): Promise<Channel> {
  const id = uniqueTwitchId();
  sequence += 1;
  const login = `verlauf_${String(sequence)}`;
  const owner = await person(id, login);
  await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  if (activate) {
    const activated = await activateChannel(testEnv, id);
    if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  }
  const rpc = env.CHANNEL.getByName(id) as unknown as ChannelAlarmStub & Rpc;
  stubs.add(rpc);
  if (activate) await rpc.suppressAlarmsForTest!(true);
  return { ...owner, rpc };
}

async function addManager(channel: Channel): Promise<Person> {
  sequence += 1;
  const manager = await person(uniqueTwitchId(), `mod_${String(sequence)}`);
  await directory().addMember(channel.id, manager.id, manager.login, "manager", channel.id);
  return manager;
}

function send(channel: Channel, method: string, path: string, body?: Json, by: Person = channel): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${path}`, { method,
    headers: { cookie: by.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }) }), testEnv);
}

async function call(channel: Channel, method: string, path: string, body?: Json, by: Person = channel): Promise<Json> {
  const response = await send(channel, method, path, body, by);
  const text = await response.text();
  expect(response.ok, `${method} ${path}: ${text}`).toBe(true);
  return text ? JSON.parse(text) as Json : {};
}

const list = (channel: Channel, query = ""): Promise<Json> => call(channel, "GET", `/changes${query}`);
const detail = (channel: Channel, seq: number, query = ""): Promise<Json> => call(channel, "GET", `/changes/${String(seq)}${query}`);
const latest = async (channel: Channel): Promise<Json> => (await list(channel, "?limit=1")).entries[0] as Json;
const identity = (row: Json): Json => ({ expected_revision: row.revision, expected_record_id: row.record_id });

const sql = (channel: Channel, query: string, ...bindings: SqlStorageValue[]): Promise<Json[]> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) =>
    state.storage.sql.exec(query, ...bindings).toArray());

const clearHistory = async (channel: Channel): Promise<void> => {
  await sql(channel, "DELETE FROM change_entry");
  await sql(channel, "DELETE FROM change_element");
};

/** An entry written past the functions that record, for shapes that only other versions or rare paths leave. */
async function insertEntry(channel: Channel, values: Json = {}): Promise<number> {
  const entry = { at: Date.now(), expires_at: Date.now() + CHANGE_RETENTION_MS, actor_kind: "system", action: "update",
    origin: null, ...values };
  const [row] = await sql(channel, `INSERT INTO change_entry (at, expires_at, actor_kind, action, origin, reason, operation_id)
    VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING seq`, entry.at, entry.expires_at, entry.actor_kind, entry.action, entry.origin,
  values.reason ?? null, values.operation_id ?? null);
  return row!.seq as number;
}

async function insertElement(channel: Channel, seq: number, values: Json): Promise<void> {
  const element = { element_kind: "alert", element_key: "k", element_name: "Name", summary: "{}", ...values };
  await sql(channel, `INSERT INTO change_element (seq, element_kind, element_key, element_name, summary, refs, state_version,
    before, after_print) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, seq, element.element_kind, element.element_key,
  element.element_name, element.summary, values.refs ?? null, values.state_version ?? null, values.before ?? null,
  values.after_print ?? null);
}

const newAlert = async (channel: Channel, name = "Neu"): Promise<Json> => {
  const doc = (await call(channel, "GET", "/alerts")).alerts[0].doc as Json;
  return call(channel, "POST", "/alerts", { name, doc, expected_revision: 0 });
};
const ruleBody = (values: Json = {}): Json => ({ event_type: "channel.cheer", name: "Regel", enabled: true, priority: 0,
  conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null,
  always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], ...values });

async function uploaded(channel: Channel): Promise<Json> {
  const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}/media`, { method: "POST",
    body: PNG.slice(), headers: { cookie: channel.cookie, origin: "https://alertwerk.test", "content-type": "image/png",
      "content-length": String(PNG.byteLength), "x-aw-name": "bild.png" } }), testEnv);
  expect(response.status, await response.clone().text()).toBe(201);
  return await response.json() as Json;
}

async function suspendActiveChannels(): Promise<void> {
  for (const channel of await directory().allChannels()) {
    if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
  }
}

const onSchema19 = new Set<Channel>();

async function goToSchema19(channel: Channel): Promise<void> {
  onSchema19.add(channel);
  await raiseToSchema19(env.CHANNEL.getByName(channel.id));
}

beforeEach(suspendActiveChannels);

afterEach(async () => {
  vi.restoreAllMocks();
  for (const channel of onSchema19) await leaveSchema19(env.CHANNEL.getByName(channel.id));
  onSchema19.clear();
  await suspendActiveChannels();
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

describe("GET /changes", () => {
  it("neueste zuerst, Blättern ohne Lücke oder Doppel, auch wenn dazwischen Einträge entstehen", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const now = Date.now();
    const seqs: number[] = [];
    // Two at the same time, and one recorded later with an older time.
    for (const at of [now - 4_000, now - 3_000, now - 3_000, now - 1_000, now - 5_000]) {
      seqs.push(await insertEntry(channel, { at }));
    }
    const expected = [seqs[3], seqs[2], seqs[1], seqs[0], seqs[4]];
    const first = await list(channel, "?limit=2");
    await insertEntry(channel, { at: now });
    const second = await list(channel, `?limit=2&cursor=${String(first.next_cursor)}`);
    const third = await list(channel, `?limit=2&cursor=${String(second.next_cursor)}`);
    expect([...first.entries, ...second.entries, ...third.entries].map((entry: Json) => entry.seq)).toEqual(expected);
    expect(third.next_cursor).toBeNull();
  });

  it("liefert Person, Aktion und Elemente eines Eintrags", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const alert = await newAlert(channel);
    const answer = await list(channel);
    expect(answer).toEqual({ next_cursor: null, deleted_count: 0, total: 1, people: expect.any(Array), entries: [{ seq: expect.any(Number), at: expect.any(Number),
      expires_at: expect.any(Number), actor: { kind: "user", id: channel.id, login: channel.login, role: "owner" },
      action: "create", origin: null, reason: null, element_count: 1, restorable: false, state_lost: false,
      elements: [{ kind: "alert", key: alert.record_id, name: "Neu", summary: {} }] }] });
    expect(answer.entries[0].expires_at - answer.entries[0].at).toBe(CHANGE_RETENTION_MS);

    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Anders", doc: alert.doc, ...identity(alert) });
    expect(await latest(channel)).toMatchObject({ action: "update", restorable: true });
  });

  it("filtert nach Art und lehnt ungültige Angaben ab", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    await newAlert(channel);
    await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    expect((await list(channel, "?kind=list")).entries.map((entry: Json) => entry.elements[0].kind)).toEqual(["list"]);
    for (const query of ["?kind=falsch", "?limit=0", "?limit=101", "?limit=x", "?cursor=kaputt", "?deleted=ja", "?user=x"]) {
      const response = await send(channel, "GET", `/changes${query}`);
      expect([response.status, await response.json()], query).toEqual([400, { error: "invalid_changes_query" }]);
    }
  });

  it("Abgelaufenes ist sofort unsichtbar, auch ohne Aufräumen", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const seq = await insertEntry(channel, { action: "delete", expires_at: Date.now() - 1 });
    await insertElement(channel, seq, { element_key: "weg", state_version: 17, before: "{}" });
    expect(await list(channel)).toEqual({ entries: [], next_cursor: null, deleted_count: 0, total: 0,
      people: expect.any(Array) });
    expect((await list(channel, "?deleted=1")).entries).toEqual([]);
    const response = await send(channel, "GET", `/changes/${String(seq)}`);
    expect([response.status, await response.json()]).toEqual([404, { error: "change_not_found" }]);
    expect((await send(channel, "GET", "/changes/99999")).status).toBe(404);
  });

  it("verträgt Einträge ohne Element, Sperre ohne Freigabe und unbekannte Codes", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const empty = await insertEntry(channel, { at: Date.now() - 3 });
    const suspend = await insertEntry(channel, { at: Date.now() - 2, action: "suspend" });
    await insertElement(channel, suspend, { element_kind: "channel", element_key: "channel" });
    const unknown = await insertEntry(channel, { at: Date.now() - 1, action: "explode", actor_kind: "robot" });
    await insertElement(channel, unknown, { element_kind: "gadget", element_key: "x", state_version: 17,
      before: "{\"a\":1}", after_print: "p" });
    const { entries } = await list(channel);
    expect(entries.map((entry: Json) => [entry.seq, entry.action, entry.element_count, entry.restorable])).toEqual([
      [unknown, "explode", 1, false], [suspend, "suspend", 1, false], [empty, "update", 0, false]]);
    expect(await detail(channel, empty)).toMatchObject({ elements: [], remaining_elements: 0, next_cursor: null });
    expect((await detail(channel, unknown)).elements[0]).toMatchObject({ before: { a: 1 }, after: null, available: false });
    expect((await detail(channel, suspend)).elements[0]).toMatchObject({ before: null, after: null, available: true });
    expect((await list(channel, "?deleted=1")).entries).toEqual([]);
  });

  it("zeigt einen Import mit über 1.000 Elementen nur begrenzt und sagt, was fehlt", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const seq = await insertEntry(channel, { action: "import" });
    const logins = Array.from({ length: 3_000 }, (_unused, index) => `gast_${String(index)}`);
    await insertElement(channel, seq, { element_kind: "list_members", element_key: "liste",
      summary: JSON.stringify({ removed: logins }) });
    await sql(channel, `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1200)
      INSERT INTO change_element (seq, element_kind, element_key, element_name, summary)
      SELECT ?, 'alert', 'a' || i, 'Alert ' || i, '{}' FROM n`, seq);
    const [entry] = (await list(channel)).entries as Json[];
    expect(entry!.element_count).toBe(1_201);
    expect(entry!.elements).toHaveLength(5);
    expect(entry!.elements[0].summary.removed).toEqual(logins.slice(0, 20));
    expect(entry!.elements[0].summary_omitted).toEqual({ removed: 2_980 });

    const first = await detail(channel, seq);
    expect(first).toMatchObject({ element_count: 1_201, remaining_elements: 1_151 });
    expect(first.elements).toHaveLength(50);
    expect(first.elements[0].summary.removed).toHaveLength(3_000);
    const seen = new Set<number>(first.elements.map((element: Json) => element.id as number));
    let cursor = first.next_cursor as string | null;
    while (cursor !== null) {
      const page = await detail(channel, seq, `?limit=100&cursor=${cursor}`);
      for (const element of page.elements as Json[]) seen.add(element.id as number);
      cursor = page.next_cursor as string | null;
    }
    expect(seen.size).toBe(1_201);
  });

  it("beendet eine Seite der Einzelheiten auch nach Größe", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const seq = await insertEntry(channel, { action: "delete" });
    for (const key of ["a", "b", "c"]) {
      await insertElement(channel, seq, { element_key: key, state_version: 17,
        before: JSON.stringify({ text: "x".repeat(1_500 * 1_024) }) });
    }
    const first = await detail(channel, seq);
    expect([first.elements.length, first.remaining_elements]).toEqual([2, 1]);
    const second = await detail(channel, seq, `?cursor=${String(first.next_cursor)}`);
    expect([second.elements.length, second.remaining_elements, second.next_cursor]).toEqual([1, 0, null]);
  });
});

describe("GET /changes: Filter nach Person, Zeitraum und Name", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const seqs = (page: Json): number[] => (page.entries as Json[]).map((entry) => entry.seq as number);

  async function history(): Promise<{ channel: Channel; manager: Person; rows: number[] }> {
    const channel = await addChannel();
    const manager = await addManager(channel);
    await clearHistory(channel);
    const now = Date.now();
    const rows: number[] = [];
    for (const [age, kind, id, login, name] of [[5, "user", channel.id, channel.login, "Überfall"],
      [4, "user", manager.id, manager.login, "Raid"], [3, "system", null, null, "überfall zwei"],
      [2, "user", manager.id, manager.login, "Sub"], [1, "user", manager.id, "neuer_name", "Überfall drei"]] as const) {
      const seq = await insertEntry(channel, { at: now - age * DAY });
      await sql(channel, "UPDATE change_entry SET actor_kind = ?, actor_id = ?, actor_login = ? WHERE seq = ?", kind, id,
        login, seq);
      await insertElement(channel, seq, { element_name: name, element_key: String(seq) });
      rows.push(seq);
    }
    return { channel, manager, rows };
  }

  it("filtert nach Person, Zeitraum und Name, einzeln und zusammen, mit Trefferzahl", async () => {
    const { channel, manager, rows: [first, raid, system, sub, last] } = await history();
    const by = `user:${manager.id}`;
    expect(seqs(await list(channel, `?actor=${by}`))).toEqual([last, sub, raid]);
    expect(seqs(await list(channel, "?actor=system"))).toEqual([system]);
    expect(seqs(await list(channel, `?since=${String(Date.now() - 3 * DAY - 60_000)}`))).toEqual([last, sub, system]);
    expect(seqs(await list(channel, `?q=${encodeURIComponent("ÜBERF")}`))).toEqual([last, system, first]);
    expect(await list(channel, `?actor=${by}&q=${encodeURIComponent("über")}&kind=alert`)).toMatchObject({ total: 1 });
    expect(await list(channel, "?q=gibtsnicht")).toMatchObject({ entries: [], total: 0, next_cursor: null });
    // Die Auswahl bleibt vollständig, was auch gefiltert ist; je Person der jüngste Name.
    expect((await list(channel, "?actor=system&limit=1")).people).toEqual(expect.arrayContaining([
      { kind: "user", id: channel.id, login: channel.login }, { kind: "user", id: manager.id, login: "neuer_name" },
      { kind: "system", id: null, login: null }
    ]));
  });

  it("blättert gefiltert ohne Lücke und Doppel, total zählt alle Seiten", async () => {
    const { channel, manager, rows: [, raid, , sub, last] } = await history();
    const query = `?actor=user:${manager.id}&limit=1`;
    const found: number[] = [];
    let cursor = "";
    do {
      const page = await list(channel, query + cursor);
      expect(page.total).toBe(3);
      found.push(...seqs(page));
      cursor = page.next_cursor ? `&cursor=${String(page.next_cursor)}` : "";
    } while (cursor);
    expect(found).toEqual([last, sub, raid]);
  });

  it("lehnt ungültige Filter ab", async () => {
    const channel = await addChannel();
    for (const query of ["actor=", "actor=somebody", "actor=user%3A1%272", "since=-1", "since=abc", "q=",
      `q=${"a".repeat(101)}`]) {
      expect((await send(channel, "GET", `/changes?${query}`)).status, query).toBe(400);
    }
  });
});

describe("deleted=1", () => {
  it("zeigt einen Löscheintrag, solange ein Element fehlt, je Element nur den jüngsten", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const alert = await newAlert(channel);
    await call(channel, "DELETE", `/alerts/${String(alert.id)}`, identity(alert));
    const deletion = await latest(channel);
    expect(deletion).toMatchObject({ action: "delete", restorable: true });
    let deleted = await list(channel, "?deleted=1");
    expect(deleted.entries.map((entry: Json) => entry.seq)).toEqual([deletion.seq]);
    expect(deleted.deleted_count).toBe(1);
    expect((await list(channel, "?deleted=1&kind=rule")).entries).toEqual([]);
    expect((await list(channel, "?kind=rule")).deleted_count).toBe(1);

    // An older deletion of the same record does not count.
    const older = await insertEntry(channel, { at: deletion.at - 10, action: "delete" });
    await sql(channel, "UPDATE change_element SET seq = seq + 1000 WHERE seq = ?", deletion.seq);
    await sql(channel, "UPDATE change_entry SET seq = seq + 1000 WHERE seq = ?", deletion.seq);
    await insertElement(channel, older, { element_key: alert.record_id, state_version: 17, before: "{}" });
    deleted = await list(channel, "?deleted=1");
    expect(deleted.entries.map((entry: Json) => entry.seq)).toEqual([deletion.seq + 1000]);

    // Once it is there again, the deletion is gone from this view.
    await sql(channel, "INSERT INTO alert (record_id, name, doc, revision, updated_at) VALUES (?, 'Wieder', '{}', 9, 1)", alert.record_id);
    expect(await list(channel, "?deleted=1")).toEqual({ entries: [], next_cursor: null, deleted_count: 0, total: 0,
      people: expect.any(Array) });
  });

  it("kennt Regeln, Listen, Zähler, Mitglieder und Medien und blättert", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const rule = await call(channel, "POST", "/rules", { ...ruleBody(), expected_revision: 0 });
    await call(channel, "DELETE", `/rules/${String(rule.id)}`, identity(rule));
    const guests = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    await call(channel, "DELETE", `/lists/${String(guests.id)}`, identity(guests));
    const { id: counter } = await call(channel, "POST", "/counters", { label: "Tore" });
    await call(channel, "DELETE", `/counters/${String(counter ?? "tore")}`);
    const friends = await call(channel, "POST", "/lists", { name: "Freunde", expected_revision: 0 });
    const members = `/lists/${String(friends.id)}/members`;
    const { revision } = await call(channel, "POST", members, { user_id: "71", login: "gast", display_name: "Gast",
      ...identity(friends) });
    await call(channel, "DELETE", `${members}/71`, { expected_revision: revision, expected_record_id: friends.record_id });
    const media = await uploaded(channel);
    await call(channel, "DELETE", `/media/${String(media.id)}`);

    const deleted = await list(channel, "?deleted=1");
    expect(deleted.entries.map((entry: Json) => entry.elements[0].kind))
      .toEqual(["media", "list_members", "counter", "list", "rule"]);
    expect(deleted.deleted_count).toBe(5);
    const page = await list(channel, "?deleted=1&limit=3");
    const rest = await list(channel, `?deleted=1&limit=3&cursor=${String(page.next_cursor)}`);
    expect([...page.entries, ...rest.entries].map((entry: Json) => entry.seq))
      .toEqual(deleted.entries.map((entry: Json) => entry.seq));

    // The member is on the list again.
    await call(channel, "POST", members, { user_id: "71", login: "gast", display_name: "Gast",
      expected_revision: (await call(channel, "GET", `/lists/${String(friends.id)}`)).revision,
      expected_record_id: friends.record_id });
    await call(channel, "POST", `/media/${String(media.id)}/restore`);
    expect((await list(channel, "?deleted=1")).entries.map((entry: Json) => entry.elements[0].kind))
      .toEqual(["counter", "list", "rule"]);
  });

  it("zeigt bei Medien die Frist des Papierkorbs, auch für nacherfasste an ihrer Löschzeit", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    await newAlert(channel);
    const trashedAt = Date.now() - 60_000;
    const [medium] = await sql(channel, `INSERT INTO media (r2_key, kind, mime, bytes, name, created_at, pending_deletion,
      trashed_at) VALUES ('c/x/y', 'image', 'image/png', 4, 'alt.png', 1, 1, ?) RETURNING id`, trashedAt);
    const fallback = await insertEntry(channel, { at: trashedAt, action: "delete", actor_kind: "unknown",
      reason: "fallback", operation_id: `media-trash:${String(medium!.id)}:${String(trashedAt)}` });
    await insertElement(channel, fallback, { element_kind: "media", element_key: String(medium!.id) });
    const { entries } = await list(channel);
    expect(entries.map((entry: Json) => entry.action)).toEqual(["create", "delete"]);
    expect(entries[1]).toMatchObject({ at: trashedAt, expires_at: trashedAt + MEDIA_TRASH_RETENTION_MS, restorable: true });
    expect((await list(channel, "?deleted=1")).entries.map((entry: Json) => entry.seq)).toEqual([fallback]);
  });

  it("lässt Rücknahmen weg", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const rollback = await insertEntry(channel, { action: "delete", origin: "rollback" });
    await insertElement(channel, rollback, { element_kind: "rule", element_key: "zurueck" });
    expect(await list(channel, "?deleted=1")).toEqual({ entries: [], next_cursor: null, deleted_count: 0, total: 0,
      people: expect.any(Array) });
    expect((await list(channel)).entries[0]).toMatchObject({ origin: "rollback", restorable: false, state_lost: false });
    expect((await detail(channel, rollback)).elements[0]).toMatchObject({ available: false });
  });
});

describe("GET /changes/<seq>", () => {
  it("der Stand danach stammt aus dem nächsten Eintrag, sonst aus dem Datensatz", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const alert = await newAlert(channel, "Eins");
    const created = await latest(channel);
    const path = `/alerts/${String(alert.id)}`;
    const second = await call(channel, "PUT", path, { name: "Zwei", doc: alert.doc, ...identity(alert) });
    const toSecond = await latest(channel);
    await call(channel, "PUT", path, { name: "Drei", doc: alert.doc, ...identity({ ...alert, ...second }) });
    const toThird = await latest(channel);

    const names = async (seq: number): Promise<unknown[]> => {
      const [element] = (await detail(channel, seq)).elements as Json[];
      return [element!.before?.name ?? null, element!.after?.name ?? null, element!.available];
    };
    expect(await names(created.seq)).toEqual([null, "Eins", true]);
    expect(await names(toSecond.seq)).toEqual(["Eins", "Zwei", true]);
    expect(await names(toThird.seq)).toEqual(["Zwei", "Drei", true]);
    expect((await detail(channel, toThird.seq)).elements[0].after.doc).toEqual(alert.doc);

    // The state in between is gone: neither as before nor as the state after the change before it.
    await sql(channel, "UPDATE change_element SET before = NULL, state_bytes = 0 WHERE seq = ?", toThird.seq);
    expect(await names(toSecond.seq)).toEqual(["Eins", null, false]);
    expect(await names(toThird.seq)).toEqual([null, "Drei", false]);
    expect((await list(channel)).entries.find((entry: Json) => entry.seq === toThird.seq))
      .toMatchObject({ state_lost: true, restorable: false });
  });

  it("nimmt für Mitglieder nur die betroffenen Personen", async () => {
    const channel = await addChannel();
    const guests = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    const path = `/lists/${String(guests.id)}/members`;
    const add = async (id: string): Promise<Json> => call(channel, "POST", path, { user_id: id, login: `gast_${id}`,
      display_name: `gast_${id}`, expected_record_id: guests.record_id,
      expected_revision: (await call(channel, "GET", `/lists/${String(guests.id)}`)).revision });
    await add("71");
    const first = await latest(channel);
    await add("72");
    const second = await latest(channel);
    await call(channel, "DELETE", `${path}/71`, { expected_record_id: guests.record_id,
      expected_revision: (await call(channel, "GET", `/lists/${String(guests.id)}`)).revision });
    const logins = async (seq: number): Promise<unknown[]> => {
      const [element] = (await detail(channel, seq)).elements as Json[];
      return [element!.before.members.map((member: unknown[]) => member[1]),
        element!.after.members.map((member: unknown[]) => member[1])];
    };
    expect(await logins(first.seq)).toEqual([[], ["gast_71"]]);
    expect(await logins(second.seq)).toEqual([[], ["gast_72"]]);
    // Deleting the list keeps everybody who was left.
    await call(channel, "DELETE", `/lists/${String(guests.id)}`, { expected_record_id: guests.record_id,
      expected_revision: (await call(channel, "GET", `/lists/${String(guests.id)}`)).revision });
    expect(await logins(second.seq)).toEqual([[], ["gast_72"]]);
  });

  it("öffnet das Detail, wenn ein alter Stand oder der der nächsten Änderung kaputte Plätze nennt", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const broken = JSON.stringify({ record_id: "k", id: 1, name: "Alt", doc: "{}", revision: 1, places: [null] });
    const first = await insertEntry(channel);
    await insertElement(channel, first, { state_version: 21, before: "{}", after_print: "x" });
    const second = await insertEntry(channel);
    await insertElement(channel, second, { state_version: 21, before: broken, after_print: "x" });
    expect((await detail(channel, first)).elements[0]).toMatchObject({ after: null, available: false });
    expect((await detail(channel, second)).elements[0]).toMatchObject({ before: { name: "Alt", places: [null] } });
  });

  it("liefert defekte Stände als Text und verträgt refs in alter Form", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const seq = await insertEntry(channel, { action: "delete" });
    const refs = { alerts: [{ id: 1, record_id: "a" }], lists: [], counters: [] };
    await insertElement(channel, seq, { element_kind: "rule", element_key: "alt", state_version: 17,
      refs: JSON.stringify(refs), before: JSON.stringify({ name: "R", conditions: "{kaputt", choices: "[]" }) });
    await insertElement(channel, seq, { element_key: "ganz", state_version: 17, before: "{kaputt", refs: "{kaputt" });
    const [rule, alert] = (await detail(channel, seq)).elements as Json[];
    expect(rule).toMatchObject({ refs, before: { name: "R", conditions: "{kaputt", choices: [] }, after: null, available: true });
    expect(alert).toMatchObject({ refs: null, before: "{kaputt", after: null, available: true });
  });

  it("zeigt Einstellungen und Reihenfolgen mit dem Stand danach", async () => {
    const channel = await addChannel();
    const { revision } = await call(channel, "GET", "/config");
    await call(channel, "PUT", "/config", { queue_max: 7, expected_revision: revision });
    expect((await detail(channel, (await latest(channel)).seq)).elements[0]).toMatchObject({ kind: "settings",
      after: { queue_max: 7 }, available: true });
  });

  it("lehnt ungültige Angaben ab", async () => {
    const channel = await addChannel();
    const seq = await insertEntry(channel);
    for (const query of ["?cursor=x", "?limit=101", "?deleted=1"]) {
      expect((await send(channel, "GET", `/changes/${String(seq)}${query}`)).status, query).toBe(400);
    }
  });
});

describe("Stand danach nur, wenn er belegt ist", () => {
  const only = async (channel: Channel, seq: number): Promise<Json> => (await detail(channel, seq)).elements[0] as Json;

  it("Reihenfolgen: unbekannt, sobald Regeln ohne Sortieren dazukommen", async () => {
    const channel = await addChannel();
    const add = (name: string): Promise<Json> =>
      call(channel, "POST", "/rules", { ...ruleBody({ name, event_type: "channel.raid" }), expected_revision: 0 });
    for (const name of ["Eins", "Zwei"]) await add(name);
    const rules = (await call(channel, "GET", "/rules?event_type=channel.raid")).rules as Json[];
    const sorted = rules.filter((rule) => !rule.is_fallback).reverse();
    await call(channel, "POST", "/rules/reorder", { event_type: "channel.raid", ids: sorted.map((rule) => rule.id),
      expected_revisions: Object.fromEntries(rules.map((rule) => [rule.id, rule.revision])),
      expected_record_ids: Object.fromEntries(rules.map((rule) => [rule.id, rule.record_id])) });
    const { seq } = await latest(channel);
    const element = await only(channel, seq);
    expect(element.available).toBe(true);
    expect(element.after.record_ids.slice(0, 2)).toEqual(sorted.slice(0, 2).map((rule) => rule.record_id));
    await add("Drei");
    expect(await only(channel, seq)).toMatchObject({ after: null, available: false });
  });

  it("Liste: unbekannt, wenn die Mitglieder später geändert wurden", async () => {
    const channel = await addChannel();
    const guests = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    const { seq } = await latest(channel);
    expect(await only(channel, seq)).toMatchObject({ after: { name: "Gäste", members: [] }, available: true });
    await call(channel, "POST", `/lists/${String(guests.id)}/members`,
      { user_id: "71", login: "gast", display_name: "Gast", ...identity(guests) });
    expect(await only(channel, seq)).toMatchObject({ after: null, available: false });
  });

  it("Zähler: nach dem Zurücksetzen ist der Stand danach 0, sonst wird kein Wert genannt", async () => {
    const channel = await addChannel();
    const { id } = await call(channel, "POST", "/counters", { label: "Tore" });
    const name = String(id ?? "tore");
    const created = await latest(channel);
    await sql(channel, "UPDATE counter SET value = 8 WHERE name = ?", name);
    await call(channel, "POST", `/counters/${name}/reset`);
    const reset = await latest(channel);
    await sql(channel, "UPDATE counter SET value = 5 WHERE name = ?", name);
    expect(await only(channel, reset.seq)).toMatchObject({ before: { value: 8 }, after: { value: 0 }, available: true });
    const element = await only(channel, created.seq);
    expect(element).toMatchObject({ after: { label: "Tore" }, available: true });
    expect(element.after).not.toHaveProperty("value");
  });

  it("unbekannt nach Aufräumen des nächsten Eintrags, Schreiben ohne Verlauf und fehlendem Datensatz", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Eins");
    const created = await latest(channel);
    const path = `/alerts/${String(alert.id)}`;
    const second = await call(channel, "PUT", path, { name: "Zwei", doc: alert.doc, ...identity(alert) });
    const toSecond = await latest(channel);
    await call(channel, "PUT", path, { name: "Drei", doc: alert.doc, ...identity({ ...alert, ...second }) });
    const third = await latest(channel);
    await sql(channel, "DELETE FROM change_element WHERE seq = ?", toSecond.seq);
    expect(await only(channel, created.seq)).toMatchObject({ after: null, available: false });
    expect((await only(channel, third.seq)).available).toBe(true);
    await sql(channel, "UPDATE alert SET name = 'Vier' WHERE record_id = ?", alert.record_id);
    expect(await only(channel, third.seq)).toMatchObject({ after: null, available: false });
    await sql(channel, "DELETE FROM alert WHERE record_id = ?", alert.record_id);
    expect(await only(channel, third.seq)).toMatchObject({ after: null, available: false });
    // An update is no deletion, although its record is gone.
    expect((await list(channel, "?deleted=1")).entries).toEqual([]);
  });

  it("Mitglieder: unbekannt, wenn die Liste ohne Verlauf geändert wurde", async () => {
    const channel = await addChannel();
    const guests = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    await call(channel, "POST", `/lists/${String(guests.id)}/members`,
      { user_id: "71", login: "gast", display_name: "Gast", ...identity(guests) });
    const { seq } = await latest(channel);
    await sql(channel, "DELETE FROM list_member WHERE user_id = '71'");
    expect(await only(channel, seq)).toMatchObject({ after: null, available: false });
  });
});

describe("deleted=1: Mitglieder, defekte Einträge, Medien", () => {
  async function removedMember(): Promise<{ channel: Channel; add: (id: string, login: string) => Promise<unknown> }> {
    const channel = await addChannel();
    await clearHistory(channel);
    const guests = await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    const path = `/lists/${String(guests.id)}/members`;
    const current = async (): Promise<Json> => ({ expected_record_id: guests.record_id,
      expected_revision: (await call(channel, "GET", `/lists/${String(guests.id)}`)).revision });
    const add = async (id: string, login: string): Promise<unknown> =>
      call(channel, "POST", path, { user_id: id, login, display_name: login, ...await current() });
    await add("71", "gast");
    await call(channel, "DELETE", `${path}/71`, await current());
    return { channel, add };
  }

  it("erkennt ein zurückgekehrtes Mitglied auch nach einer Umbenennung", async () => {
    const { channel, add } = await removedMember();
    await add("71", "neu");
    expect(await list(channel, "?deleted=1")).toMatchObject({ entries: [], deleted_count: 0 });
  });

  it("hält eine andere Person mit demselben Login nicht für das Mitglied", async () => {
    const { channel, add } = await removedMember();
    await add("72", "gast");
    expect((await list(channel, "?deleted=1")).deleted_count).toBe(1);
  });

  it("nennt `summary` die IDs, wird `before` nicht gebraucht", async () => {
    const { channel, add } = await removedMember();
    await add("71", "gast");
    await add("72", "gast");
    const [guests] = await sql(channel, "SELECT record_id FROM user_list WHERE system = 0");
    const seqs: number[] = [];
    for (const ids of [["73"], ["72"]]) {
      const seq = await insertEntry(channel, { action: "restore" });
      await insertElement(channel, seq, { element_kind: "list", element_key: guests!.record_id, state_version: 17, before: "{kaputt",
        summary: JSON.stringify({ removed: ["gast"], removed_ids: ids }), after_print: "p" });
      seqs.push(seq);
    }
    expect(((await list(channel, "?deleted=1")).entries as Json[]).map((entry) => entry.seq)).toEqual([seqs[0]]);
  });

  it("verträgt defektes JSON in summary und before", async () => {
    const { channel } = await removedMember();
    const [guests] = await sql(channel, "SELECT record_id FROM user_list WHERE system = 0");
    for (const [summary, before] of [["{kaputt", "{}"], ['{"removed":["a"]}', "{kaputt"]]) {
      const seq = await insertEntry(channel, { action: "delete" });
      await insertElement(channel, seq, { element_kind: "list_members", element_key: guests!.record_id, summary,
        state_version: 17, before, after_print: "p" });
    }
    expect((await list(channel, "?deleted=1")).deleted_count).toBe(1);
    expect((await list(channel)).entries).toHaveLength(5);
  });

  it("bietet für ein erneut gelöschtes Medium nur die jüngste Löschung an", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const media = await uploaded(channel);
    await call(channel, "DELETE", `/media/${String(media.id)}`);
    const first = await latest(channel);
    await call(channel, "POST", `/media/${String(media.id)}/restore`);
    await call(channel, "DELETE", `/media/${String(media.id)}`);
    const entries = (await list(channel)).entries as Json[];
    const deletions = entries.filter((entry) => entry.action === "delete");
    const older = deletions.find((entry) => entry.seq === first.seq)!;
    const newer = deletions.find((entry) => entry.seq !== first.seq)!;
    expect(older.restorable).toBe(false);
    expect(older.expires_at - older.at).toBe(CHANGE_RETENTION_MS);
    expect(newer.restorable).toBe(true);
    expect(newer.expires_at - newer.at).toBeLessThanOrEqual(MEDIA_TRASH_RETENTION_MS + 5);
    expect((await list(channel, "?deleted=1")).entries.map((entry: Json) => entry.seq)).toEqual([newer.seq]);
  });
});

describe("Zugriff und Geheimnisse", () => {
  it("Besitzer, Manager und Super-Admin lesen, andere nicht", async () => {
    const channel = await addChannel();
    const seq = await insertEntry(channel);
    const manager = await addManager(channel);
    const superAdmin = await person(SUPER_ADMIN_ID, "super_admin");
    const stranger = await person(uniqueTwitchId(), "fremd");
    for (const path of ["/changes", `/changes/${String(seq)}`]) {
      for (const by of [channel, manager, superAdmin]) expect((await send(channel, "GET", path, undefined, by)).status).toBe(200);
      // Like every route of a channel: who has no role learns nothing about it.
      expect((await send(channel, "GET", path, undefined, stranger)).status).toBe(404);
      expect((await send(channel, "GET", path, undefined, { ...stranger, cookie: "" })).status).toBe(401);
    }
  });

  it("Login und damalige Rolle bleiben nach Rollenentzug lesbar", async () => {
    const channel = await addChannel();
    const manager = await addManager(channel);
    await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 }, manager);
    await directory().removeMember(channel.id, manager.id);
    expect((await latest(channel)).actor).toEqual({ kind: "user", id: manager.id, login: manager.login, role: "manager" });
  });

  it("geht in einem eingeladenen Kanal ohne Autorisierung", async () => {
    const channel = await addChannel(false);
    await call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
    const entry = await latest(channel);
    expect(entry.elements[0]).toMatchObject({ kind: "list", name: "Gäste" });
    expect((await detail(channel, entry.seq)).elements[0].after).toMatchObject({ name: "Gäste" });
  });

  it("keine Geheimnisse und kein R2-Schlüssel in irgendeiner Antwort", async () => {
    const channel = await addChannel();
    const hook = await call(channel, "POST", "/webhook-targets",
      { name: "Discord", url: "https://discord.com/api/webhooks/1/geheimes-token" });
    await call(channel, "PUT", "/topfi/secrets", { overlay_url: "https://topfi.example/widget#key=geheimer-widget",
      api_url: "https://topfi.example", api_key: "geheimer-schluessel" });
    await call(channel, "PUT", "/topfi", { enabled: true });
    await call(channel, "DELETE", "/topfi/secrets");
    const rule = await call(channel, "POST", "/rules", { ...ruleBody({ always_actions: [
      { type: "webhook", target_id: hook.target_id, template: "hallo" }] }), expected_revision: 0 });
    await call(channel, "DELETE", `/rules/${String(rule.id)}`, identity(rule));
    await call(channel, "DELETE", `/webhook-targets/${String(hook.target_id)}`);
    await call(channel, "POST", "/links/overlay/rotate");
    const media = await uploaded(channel);
    await call(channel, "PATCH", `/media/${String(media.id)}`, { name: "neu.png" });
    await call(channel, "DELETE", `/media/${String(media.id)}`);

    const { entries } = await list(channel, "?limit=100");
    const answers = [JSON.stringify(entries), JSON.stringify(await list(channel, "?deleted=1"))];
    for (const entry of entries as Json[]) answers.push(JSON.stringify(await detail(channel, entry.seq as number)));
    const all = answers.join("\n");
    for (const secret of ["geheim", "topfi.example", "api/webhooks", "r2_key", `c/${channel.id}/`]) {
      expect(all, secret).not.toContain(secret);
    }
  });
});

describe("Einträge aus Schema 19, nach einem Rückfall", () => {
  it("liest auf Schema 19 Einträge einer Szene", async () => {
    const channel = await addChannel();
    await goToSchema19(channel);
    await clearHistory(channel);
    const state = (name: string): string => JSON.stringify({ name, w: 1_080, h: 1_920 });
    const seqs: number[] = [];
    for (const [action, before, print] of [["create", null, "neu"], ["update", state("Hoch"), "anders"],
      ["delete", state("Quer"), null]] as const) {
      const seq = await insertEntry(channel, { action });
      await insertElement(channel, seq, { element_kind: "overlay", element_key: "szene", element_name: "Quer",
        state_version: 19, before, after_print: print });
      seqs.push(seq);
    }

    const all = await list(channel);
    expect(all.entries.map((entry: Json) => [entry.action, entry.elements[0].kind, entry.elements[0].name, entry.restorable]))
      .toEqual([["delete", "overlay", "Quer", true], ["update", "overlay", "Quer", true],
        ["create", "overlay", "Quer", false]]);
    expect(await list(channel, "?deleted=1")).toMatchObject({ entries: [{ seq: seqs[2] }], deleted_count: 1 });
    const [created, updated, deleted] = await Promise.all(seqs.map(async (seq) => (await detail(channel, seq)).elements[0] as Json));
    expect(created).toMatchObject({ kind: "overlay", name: "Quer", before: null, after: null, available: false });
    expect(updated).toMatchObject({ before: { name: "Hoch", w: 1_080, h: 1_920 }, after: null, available: false });
    expect(deleted).toMatchObject({ before: { name: "Quer", w: 1_080, h: 1_920 }, after: null, available: true });
  });

  it("liest einen Alert-Stand der Version 19 mit unbekanntem Feld", async () => {
    const channel = await addChannel();
    const alert = await newAlert(channel, "Eins");
    await call(channel, "PUT", `/alerts/${String(alert.id)}`, { name: "Zwei", doc: alert.doc, ...identity(alert) });
    const { seq } = await latest(channel);
    await goToSchema19(channel);
    await sql(channel, `UPDATE change_element SET state_version = 19, before = json_set(before, '$.spaeter', 'x')
      WHERE seq = ?`, seq);

    const [element] = (await detail(channel, seq as number)).elements as Json[];
    expect(element).toMatchObject({ kind: "alert", before: { name: "Eins", spaeter: "x" }, after: { name: "Zwei" },
      available: true });
  });
});
