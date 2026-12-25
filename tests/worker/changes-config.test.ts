import { env, runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIG_GROUPS } from "../../src/channel/changes/settings";
import { createSessionCookie } from "../../src/crypto";
import { DirectoryObject } from "../../src/directory";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { CHANGE_STATE_LIMIT_BYTES, type ChangeActor } from "../../src/shared/changes";
import { OAUTH_REQUIRED_SCOPES } from "../../src/twitch";
import { testActor } from "./actor";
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
}

interface Channel { id: string; cookie: string; actor: ChangeActor; rpc: Rpc }
interface Write { method: string; path: string; body?: Json }

const SUPER_ADMIN_ID = "9001";
const testEnv = env as unknown as WorkerEnvironment;
const stubs = new Set<ChannelAlarmStub>();
const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
let sequence = 0;

async function sessionCookie(id: string, login: string): Promise<string> {
  const { epoch } = await directory().touchUser(id, login);
  await directory().storeIdentityToken(id, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  return (await createSessionCookie(testEnv.SESSION_KEY!, { uid: id, login, epoch, exp: now + 86_400 }, now)).split(";")[0]!;
}

/** An active channel with an empty history, seen by its owner. */
async function addChannel(): Promise<Channel> {
  const id = uniqueTwitchId();
  sequence += 1;
  const login = `konfig_${String(sequence)}`;
  await directory().touchUser(id, login);
  await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  const activated = await activateChannel(testEnv, id);
  if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  const stub = env.CHANNEL.getByName(id) as unknown as ChannelAlarmStub & Rpc;
  stubs.add(stub);
  await stub.suppressAlarmsForTest!(true);
  return { id, cookie: await sessionCookie(id, login), actor: { kind: "user", id, login, role: "owner" }, rpc: stub };
}

function send(channel: Channel, write: Write): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${write.path}`, { method: write.method,
    headers: { cookie: channel.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(write.method === "GET" ? {} : { body: JSON.stringify(write.body ?? {}) }) }), testEnv);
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

const kv = async (channel: Channel, key: string): Promise<string | null> =>
  (await sql(channel, "SELECT value FROM kv WHERE key = ?", key))[0]?.value as string ?? null;

/** The history since the last call, oldest first, with the JSON columns parsed. One row per element. */
async function takeHistory(channel: Channel): Promise<Json[]> {
  const parsed = (value: string | null): unknown => value === null ? null : JSON.parse(value);
  const rows = await sql(channel, `SELECT element.*, entry.* FROM change_entry AS entry
    LEFT JOIN change_element AS element ON element.seq = entry.seq ORDER BY entry.seq, element.id`);
  for (const query of ["DELETE FROM change_entry", "DELETE FROM change_element", "DELETE FROM kv WHERE key LIKE 'change_%'"]) {
    await sql(channel, query);
  }
  return rows.map((row) => ({ ...row, summary: parsed(row.summary), before: parsed(row.before) }));
}

const by = (actor: ChangeActor): Json => ({ actor_kind: actor.kind, actor_id: actor.id, actor_login: actor.login,
  actor_role: actor.role });
const SYSTEM = { actor_kind: "system", actor_id: null, actor_login: null, actor_role: null };
/** An element that is only named: nothing of it is kept, nothing can be restored. */
const NAMED = { before: null, state_version: null, after_print: null, refs: null, guarded: 0 };

/** Every row of every table. */
function snapshot(channel: Channel): Promise<unknown> {
  return runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) =>
    state.storage.sql.exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'
      AND name NOT LIKE 'sqlite%' AND name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY name`).toArray()
      .map(({ name }) => [name, state.storage.sql.exec(`SELECT * FROM "${name}"`).toArray()]));
}

const breakHistory = (channel: Channel): Promise<unknown> => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  return sql(channel, "CREATE TRIGGER broken_history BEFORE INSERT ON change_element BEGIN SELECT RAISE(ABORT, 'kaputt'); END");
};
const repairHistory = (channel: Channel): Promise<unknown> => sql(channel, "DROP TRIGGER broken_history");

const identity = (row: Json): Json => ({ expected_revision: row.revision, expected_record_id: row.record_id });
const newList = (channel: Channel, name: string): Promise<Json> =>
  call(channel, "POST", "/lists", { name, expected_revision: 0 });
const person = (id: string, login: string): Json => ({ user_id: id, login, display_name: login.toUpperCase() });

/** Twitch knows these people. */
const provideUsers = (channel: Channel, logins: Record<string, string>): Promise<unknown> =>
  channel.rpc.setFetchFixturesForTest!([
    { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3600 } },
    { path: "/helix/users", body: { data: Object.entries(logins).map(([login, id]) => ({ id, login,
      display_name: login.toUpperCase() })) } }]);

const WEBHOOK = { name: "Discord", url: "https://discord.com/api/webhooks/1/geheimes-token" };
const TOPFI = { overlay_url: "https://topfi.example/widget#key=geheimes-widget", api_url: "https://topfi.example/geheime-api",
  api_key: "geheimer-schluessel" };

function admin(path: string, body: Json, access: { cookie: string } | { authorization: string }): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/admin${path}`, { method: "POST", body: JSON.stringify(body),
    headers: { ...access, origin: "https://alertwerk.test", "content-type": "application/json" } }), testEnv);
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

describe("Listen im Verlauf", () => {
  it("Anlegen, Umbenennen und Löschen: je ein Eintrag, der Stand mit allen Mitgliedern", async () => {
    const channel = await addChannel();
    const list = await newList(channel, "Gäste");
    const added = await call(channel, "POST", `/lists/${String(list.id)}/members`, { ...person("71", "gast"), ...identity(list) });
    await takeHistory(channel);
    const members = [["71", "gast", "GAST", expect.any(Number)]];
    const other = await newList(channel, "Neu");
    const renamed = await call(channel, "PUT", `/lists/${String(list.id)}`, { name: "Freunde", expected_revision: added.revision,
      expected_record_id: list.record_id });
    await call(channel, "DELETE", `/lists/${String(list.id)}`, identity(renamed));
    const entries = await takeHistory(channel);
    const common = { ...by(channel.actor), element_kind: "list", element_key: list.record_id };
    expect(entries).toMatchObject([
      { ...common, action: "create", element_key: other.record_id, element_name: "Neu", before: null, summary: {} },
      { ...common, action: "update", element_name: "Gäste", summary: { fields: ["name"], name: "Freunde" }, guarded: 0,
        before: { id: list.id, name: "Gäste", members } },
      { ...common, action: "delete", element_name: "Freunde", guarded: 1, after_print: null, before: { name: "Freunde", members } }]);
    expect(entries).toHaveLength(3);
  });

  it("Listenmitglieder: ein Eintrag je Aufruf, nur Betroffene, bei vorhandenen der alte Wert", async () => {
    const channel = await addChannel();
    const list = await newList(channel, "Gäste");
    const path = `/lists/${String(list.id)}/members`;
    let revision = list.revision as number;
    const at = (): Json => ({ expected_revision: revision++, expected_record_id: list.record_id });
    await call(channel, "POST", path, { ...person("70", "bleibt"), ...at() });
    await takeHistory(channel);
    const common = { ...by(channel.actor), element_kind: "list_members", element_key: list.record_id, element_name: "Gäste" };

    await call(channel, "POST", path, { ...person("71", "alt"), ...at() });
    await provideUsers(channel, { neu: "71", dazu: "72" });
    await call(channel, "POST", path, { logins: ["neu", "dazu"], ...at() });
    await provideUsers(channel, { dazu: "72" });
    await call(channel, "POST", path, { user_ids: ["72"], ...at() });
    await call(channel, "DELETE", `${path}/71`, at());
    expect(await takeHistory(channel)).toMatchObject([
      { ...common, action: "update", guarded: 0, summary: { added: ["alt"] }, before: { user_ids: ["71"], members: [] } },
      { ...common, action: "update", guarded: 0, summary: { added: ["dazu"], updated: ["neu"] },
        before: { user_ids: ["71", "72"], members: [["71", "alt", "ALT", expect.any(Number)]] } },
      { ...common, action: "update", guarded: 0, summary: { updated: ["dazu"] },
        before: { user_ids: ["72"], members: [["72", "dazu", "DAZU", expect.any(Number)]] } },
      // Protected like every state of a deletion: nobody could bring the member back otherwise.
      { ...common, action: "delete", guarded: 1, summary: { removed: ["neu"] },
        before: { user_ids: ["71"], members: [["71", "neu", "NEU", expect.any(Number)]] } }]);

    expect((await send(channel, { method: "DELETE", path: `${path}/99`, body: at() })).status).toBe(404);
    expect(await takeHistory(channel)).toEqual([]);
  });

  it("nennt auch Mitglieder der Blockliste", async () => {
    const channel = await addChannel();
    const blocklist = (await call(channel, "GET", "/lists")).lists[0] as Json;
    await call(channel, "POST", `/lists/${String(blocklist.id)}/members`, { ...person("71", "stoert"), ...identity(blocklist) });
    expect(await takeHistory(channel)).toMatchObject([{ element_kind: "list_members", element_name: "blocklist",
      element_key: blocklist.record_id, summary: { added: ["stoert"] } }]);
  });

  it("Löschen einer Liste mit 5.000 Mitgliedern speichert alle in einem Stand unter 8 MB", async () => {
    const channel = await addChannel();
    const list = await newList(channel, "Viele");
    await sql(channel, `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 5000)
      INSERT INTO list_member (user_id, list_id, login, display_name, added_at)
      SELECT CAST(10000 * 10000 * 10000 + i AS TEXT), ?, 'person_mit_langem_namen_' || (i % 9), 'Person mit langem Namen ' || i, i FROM n`,
    list.id);
    await takeHistory(channel);
    await call(channel, "DELETE", `/lists/${String(list.id)}`, identity(list));
    const [entry] = await takeHistory(channel);
    expect(entry).toMatchObject({ action: "delete", guarded: 1 });
    expect(entry!.before.members).toHaveLength(5000);
    expect(entry!.state_bytes).toBeLessThan(8 * 1000 * 1000);
    expect(entry!.state_bytes).toBeGreaterThan(5000 * 50);
  });

  it("belegter Name bleibt `list_name_exists`, ein gescheiterter Eintrag wird nicht so gemeldet", async () => {
    const channel = await addChannel();
    const [list] = [await newList(channel, "Gäste"), await newList(channel, "Belegt")];
    const member = await call(channel, "POST", `/lists/${String(list!.id)}/members`, { ...person("71", "gast"), ...identity(list!) });
    const at = { expected_revision: member.revision, expected_record_id: list!.record_id };
    const path = `/lists/${String(list!.id)}`;
    await provideUsers(channel, { neu: "72" });
    await call(channel, "POST", `${path}/members`, { logins: ["neu"], ...at });
    at.expected_revision += 1;
    await takeHistory(channel);
    const before = await snapshot(channel);
    for (const write of [{ method: "POST", path: "/lists", body: { name: "Belegt", expected_revision: 0 } },
      { method: "PUT", path, body: { name: "Belegt", ...at } }]) {
      const response = await send(channel, write);
      expect(await response.json(), write.method).toEqual({ error: "list_name_exists" });
      expect(response.status).toBe(409);
    }
    expect(await snapshot(channel)).toEqual(before);

    await breakHistory(channel);
    const writes = [{ method: "POST", path: "/lists", body: { name: "Neu", expected_revision: 0 } },
      { method: "PUT", path, body: { name: "Neu", ...at } }, { method: "DELETE", path, body: at },
      { method: "POST", path: `${path}/members`, body: { ...person("73", "drei"), ...at } },
      { method: "POST", path: `${path}/members`, body: { logins: ["neu"], ...at } },
      { method: "POST", path: `${path}/members`, body: { user_ids: ["72"], ...at } },
      { method: "DELETE", path: `${path}/members/71`, body: at }];
    for (const write of writes) {
      // Every answer of Twitch is used up by one request.
      await provideUsers(channel, { neu: "72" });
      const response = await send(channel, write);
      expect(await response.json(), `${write.method} ${write.path}`).toEqual({ error: "change_log_failed" });
      expect(response.status).toBe(500);
      expect(await snapshot(channel), `${write.method} ${write.path}`).toEqual(before);
    }
    await repairHistory(channel);
    // The own name is not taken.
    await call(channel, "PUT", path, { name: "Gäste", ...at });
  });

  it("lehnt bei vollem Verlauf das Entfernen eines Mitglieds ab, nicht das Hinzufügen", async () => {
    const channel = await addChannel();
    const list = await newList(channel, "Gäste");
    const path = `/lists/${String(list.id)}/members`;
    const { revision } = await call(channel, "POST", path, { ...person("71", "gast"), ...identity(list) });
    await sql(channel, `INSERT INTO change_element (seq, element_kind, element_key, element_name, summary, state_version,
      state_bytes, before, guarded) VALUES (0, 'settings', 'voll', 'voll', '{}', 17, ?, '{}', 1)`, CHANGE_STATE_LIMIT_BYTES);
    for (const key of ["change_state_bytes", "change_guarded_bytes"]) {
      await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, String(CHANGE_STATE_LIMIT_BYTES));
    }
    const at = { expected_revision: revision, expected_record_id: list.record_id };
    const response = await send(channel, { method: "DELETE", path: `${path}/71`, body: at });
    expect(await response.json()).toEqual({ error: "change_history_full" });
    expect(response.status).toBe(409);
    await call(channel, "POST", path, { ...person("72", "neu"), ...at });
    expect(await sql(channel, "SELECT user_id FROM list_member ORDER BY user_id")).toEqual([{ user_id: "71" }, { user_id: "72" }]);
  });
});

describe("Einstellungen im Verlauf", () => {
  const settings = async (channel: Channel): Promise<Json> => call(channel, "GET", "/config");
  const save = async (channel: Channel, body: Json): Promise<Json> =>
    call(channel, "PUT", "/config", { ...body, expected_revision: (await settings(channel)).revision as number });
  const CHANGES: Record<string, Json> = {
    scene: { alert_box: { preset: "1:1", w: 1000, h: 1000 } },
    background: { scene_bg: { kind: "black" } },
    timezone: { timezone: "Europe/London" },
    follow_wave: { follow_wave: { threshold: 7, window_s: 9 } },
    gift_filter: { platform_gift_user_id: "99", suppress_anonymous_gifts: true },
    limits: { queue_max: 7, chat_global_cap_per_min: 8 },
    block_terms: { block_terms: ["doof"] }
  };

  it("`PUT /config` nennt nur geänderte Gruppen, je ein Element mit dem Stand davor", async () => {
    const channel = await addChannel();
    const { config, block_terms } = await settings(channel);
    const old = (group: string): Json => Object.fromEntries(Object.keys(CHANGES[group]!).flatMap((key) =>
      key === "block_terms" ? [[key, block_terms]] : key in config ? [[key, config[key]]] : []));
    // Everything is sent each time, as the dashboard does; only one group is different.
    let sent: Json = Object.assign({}, ...Object.keys(CHANGES).map(old));
    await save(channel, sent);
    await takeHistory(channel);
    for (const [group, change] of Object.entries(CHANGES)) {
      const before = Object.fromEntries(Object.keys(change).flatMap((key) => key in sent ? [[key, sent[key]]] : []));
      sent = { ...sent, ...change };
      await save(channel, sent);
      expect(await takeHistory(channel), group).toMatchObject([{ ...by(channel.actor), action: "update", element_kind: "settings",
        element_key: group, element_name: group, guarded: 0, before, summary: { fields: Object.keys(change).sort() } }]);
    }
    await save(channel, { ...CHANGES.timezone, timezone: "Europe/Paris", queue_max: 9 });
    const entries = await takeHistory(channel);
    expect(entries.map((entry) => entry.element_key)).toEqual(["timezone", "limits"]);
    expect(new Set(entries.map((entry) => entry.seq as number)).size).toBe(1);
    expect(entries[1]).toMatchObject({ before: { queue_max: 7, chat_global_cap_per_min: 8 }, summary: { fields: ["queue_max"] } });
  });

  it("Speichern ohne Unterschied ist ein Eintrag ohne Element", async () => {
    const channel = await addChannel();
    await save(channel, { timezone: (await settings(channel)).config.timezone });
    const entries = await takeHistory(channel);
    expect(entries).toMatchObject([{ ...by(channel.actor), action: "update", element_kind: null }]);
  });

  it("jeder Schlüssel in `config` gehört zu einer Gruppe", async () => {
    const channel = await addChannel();
    await save(channel, Object.assign({}, ...Object.values(CHANGES)));
    const grouped: string[] = Object.values(CONFIG_GROUPS).flat();
    // `install_at` is written once when the channel is created and is no setting.
    expect(Object.keys((await settings(channel)).config).filter((key) => !grouped.includes(key))).toEqual(["install_at"]);
    // And each of them can be saved, so a group cannot name a key that does not exist.
    expect(grouped.sort()).toEqual(Object.values(CHANGES).flatMap((change) => Object.keys(change))
      .filter((key) => key !== "block_terms").sort());
  });

  it("defekte Einstellungen bleiben als Rohstand erhalten", async () => {
    const channel = await addChannel();
    await sql(channel, "UPDATE kv SET value = '{kaputt' WHERE key = 'config'");
    await save(channel, { timezone: "Europe/London" });
    expect((await takeHistory(channel)).find((entry) => entry.element_key === "timezone"))
      .toMatchObject({ before: { unreadable: "{kaputt" } });
  });

  it("Stimme und Topfi-Einstellungen: genau ein Eintrag mit vollständigem Stand davor", async () => {
    const channel = await addChannel();
    const { voice, voices } = await call(channel, "GET", "/voices");
    const others = (voices as Json[]).filter((item) => item !== voice);
    await call(channel, "PUT", "/voices", { voice: others[0] });
    await call(channel, "PUT", "/voices", { voice: others[1] });
    expect(await takeHistory(channel)).toMatchObject([
      { ...by(channel.actor), action: "update", element_kind: "settings", element_key: "voice" },
      { ...by(channel.actor), action: "update", element_kind: "settings", element_key: "voice", guarded: 0,
        before: { provider: "google", voice: others[0] }, summary: { fields: ["voice"] } }]);

    await call(channel, "PUT", "/topfi/secrets", TOPFI);
    const preview = await channel.rpc.insertMediaForTest!("image", "Vorschau") as number;
    await call(channel, "PUT", "/topfi", { enabled: true, embed: { x: 1, foot: 700, size: 300, subtitles: false }, preview_media_id: preview });
    await takeHistory(channel);
    await call(channel, "PUT", "/topfi", { enabled: false, embed: { x: 2, subtitles: true }, preview_media_id: null });
    expect(await takeHistory(channel)).toMatchObject([{ ...by(channel.actor), action: "update", element_kind: "settings",
      element_key: "topfi", guarded: 0, summary: { fields: ["embed", "enabled", "preview_media_id"] },
      before: { enabled: true, embed: { x: 1, foot: 700, size: 300, subtitles: false }, preview_media_id: preview } }]);
  });

  it("abgelehnte Eingaben erzeugen keinen Eintrag, gescheiterte Einträge keine Änderung", async () => {
    const channel = await addChannel();
    const { revision } = await settings(channel);
    const { voices } = await call(channel, "GET", "/voices");
    const before = await snapshot(channel);
    for (const [path, body] of [["/voices", { voice: "fehlt" }], ["/topfi", { embed: { x: -1 } }], ["/topfi", { enabled: true }],
      ["/config", { timezone: "Nirgends/Nie", expected_revision: revision }], ["/config", { timezone: "Europe/Paris", expected_revision: 99 }],
      ["/config", { unbekannt: 1, expected_revision: revision }]] as const) {
      expect((await send(channel, { method: "PUT", path, body })).ok, path).toBe(false);
      expect(await snapshot(channel), path).toEqual(before);
    }
    await breakHistory(channel);
    for (const [path, body] of [["/voices", { voice: voices[1] }], ["/topfi", { embed: { x: 1 } }],
      ["/config", { queue_max: 3, expected_revision: revision }]] as const) {
      const response = await send(channel, { method: "PUT", path, body });
      expect(await response.json(), path).toEqual({ error: "change_log_failed" });
      expect(response.status, path).toBe(500);
      expect(await snapshot(channel), path).toEqual(before);
    }
  });
});

describe("Zähler im Verlauf", () => {
  const fxRule = (counter: string): Json => ({ event_type: "channel.cheer", name: "Zählt", enabled: true, priority: 0,
    conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null,
    always_actions: [{ type: "counter", counter, delta: 2 }], choices: [], expected_revision: 0 });
  let messages = 0;
  const cheer = async (channel: Channel): Promise<string> => {
    messages += 1;
    const id = `verlauf-cheer-${String(messages)}`;
    await channel.rpc.ingest!("channel.cheer", "1", id, Date.now(), { broadcaster_user_id: channel.id,
      broadcaster_user_login: "kanal", broadcaster_user_name: "Kanal", user_id: "77", user_login: "gast", user_name: "Gast",
      is_anonymous: false, bits: 100, message: "Hallo" });
    await channel.rpc.runFxForTest!();
    return id;
  };

  it("anlegen, ändern, auf 0 setzen, löschen; Hochzählen durch Ereignisse nicht; automatisches Anlegen als System", async () => {
    const channel = await addChannel();
    const { name } = await call(channel, "POST", "/counters", { label: "Tode" });
    const rule = await call(channel, "POST", "/rules", fxRule(name as string));
    await takeHistory(channel);
    await cheer(channel);
    expect((await call(channel, "GET", "/counters")).counters).toMatchObject([{ name, value: 2 }]);
    expect(await takeHistory(channel)).toEqual([]);

    await call(channel, "PATCH", `/counters/${String(name)}`, { label: "Siege", goal: 5 });
    await call(channel, "POST", `/counters/${String(name)}/reset`);
    await call(channel, "PUT", "/counters/neu", { label: "Neu" });
    await call(channel, "DELETE", "/counters/neu");
    const common = { ...by(channel.actor), element_kind: "counter", element_key: name };
    const entries = await takeHistory(channel);
    expect(entries).toMatchObject([
      { ...common, action: "update", element_name: "Tode", guarded: 0, summary: { fields: ["goal", "label"], name: "Siege" },
        before: { name, label: "Tode", value: 2, goal: null } },
      { ...common, action: "reset", element_name: "Siege", guarded: 0, before: { value: 2, goal: 5 } },
      { ...common, action: "create", element_key: "neu", element_name: "Neu", before: null },
      { ...common, action: "delete", element_key: "neu", guarded: 1, after_print: null, before: { label: "Neu", value: 0 } }]);
    expect(entries).toHaveLength(4);

    await sql(channel, "UPDATE rule SET always_actions = ? WHERE id = ?",
      JSON.stringify([{ type: "counter", counter: "von_selbst", delta: 2 }]), rule.id);
    await cheer(channel);
    await cheer(channel);
    expect(await takeHistory(channel)).toMatchObject([{ ...SYSTEM, reason: "counter_action", action: "create",
      element_kind: "counter", element_key: "von_selbst", element_name: "von_selbst", before: null }]);
    expect(await sql(channel, "SELECT value FROM counter WHERE name = 'von_selbst'")).toEqual([{ value: 4 }]);
  });

  it("scheitert der Eintrag, meldet die Route es, und kein Zähler ist geändert", async () => {
    const channel = await addChannel();
    const { name } = await call(channel, "POST", "/counters", { label: "Tode" });
    const rule = await call(channel, "POST", "/rules", fxRule(name as string));
    await sql(channel, "UPDATE rule SET always_actions = ? WHERE id = ?",
      JSON.stringify([{ type: "counter", counter: "von_selbst", delta: 2 }]), rule.id);
    await sql(channel, "UPDATE counter SET value = 3");
    const before = await snapshot(channel);
    await breakHistory(channel);
    const path = `/counters/${String(name)}`;
    for (const write of [{ method: "POST", path: "/counters", body: { label: "Neu" } }, { method: "PATCH", path, body: { goal: 5 } },
      { method: "PUT", path, body: { goal: 5 } }, { method: "POST", path: `${path}/reset` }, { method: "DELETE", path }]) {
      const response = await send(channel, write);
      expect(await response.json(), write.method).toEqual({ error: "change_log_failed" });
      expect(response.status, write.method).toBe(500);
      expect(await snapshot(channel), write.method).toEqual(before);
    }

    // The new counter of an event cannot be recorded either: the event is finished all the same, without the counter.
    const message = await cheer(channel);
    const [event] = await sql(channel, "SELECT status, fx_pending, fx_due_at, render FROM event WHERE message_id = ?", message);
    expect(event).toMatchObject({ status: "done", fx_pending: 0, fx_due_at: null });
    expect((JSON.parse(event!.render as string) as Json).fx).toMatchObject([{ type: "counter", state: "failed", error: "fx_exception" }]);
    expect(await sql(channel, "SELECT name, value FROM counter")).toEqual([{ name, value: 3 }]);
    expect(await sql(channel, "SELECT seq FROM change_entry WHERE reason = 'counter_action'")).toEqual([]);
  });
});

describe("Zugangsdaten, Webhook-Ziele und Links im Verlauf", () => {
  it("Eintrag ohne Geheimnis", async () => {
    const channel = await addChannel();
    const { target_id } = await call(channel, "POST", "/webhook-targets", WEBHOOK);
    await call(channel, "DELETE", `/webhook-targets/${String(target_id)}`);
    await call(channel, "PUT", "/topfi/secrets", TOPFI);
    await call(channel, "PUT", "/topfi", { enabled: true });
    await call(channel, "PUT", "/topfi/secrets", TOPFI);
    await call(channel, "DELETE", "/topfi/secrets");
    // Nothing is left to remove, so nothing is written.
    await call(channel, "DELETE", "/topfi/secrets");
    const rotated = [await call(channel, "POST", "/links/overlay/rotate"), await call(channel, "POST", "/links/goal/rotate")];
    const token = { accessToken: "geheimes-zugriffstoken", refreshToken: "geheimes-auffrischtoken",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES] };
    expect(await channel.rpc.storeUserToken!(channel.id, token, channel.actor)).toEqual({ ok: true });

    const stored = JSON.stringify([await sql(channel, "SELECT * FROM change_entry"), await sql(channel, "SELECT * FROM change_element")]);
    const secrets = ["geheim", "webhooks/1", "topfi.example", "geheimer-schluessel", OAUTH_REQUIRED_SCOPES[0]!,
      ...rotated.flatMap((link) => [link.url as string, (link.url as string).split("/").at(-1)!]),
      await kv(channel, "overlay_media_token") ?? "fehlt", (JSON.parse((await kv(channel, "user_token"))!) as Json).ct as string];
    for (const secret of secrets) expect(stored, secret).not.toContain(secret);

    const webhook = { element_kind: "webhook_target", element_key: target_id, element_name: "Discord", ...NAMED,
      summary: { host: "discord.com" } };
    const topfi = { element_kind: "topfi_secret", element_key: "topfi", ...NAMED, summary: {} };
    const entries = await takeHistory(channel);
    expect(entries).toMatchObject([
      { ...webhook, action: "create" }, { ...webhook, action: "delete" },
      { ...topfi, action: "update" }, { element_kind: "settings", element_key: "topfi", action: "update" },
      { ...topfi, action: "update" }, { ...topfi, action: "delete" },
      // The delegation cannot stay on without credentials: part of the same entry.
      { element_kind: "settings", element_key: "topfi", action: "delete", summary: { fields: ["enabled"] }, before: { enabled: true },
        guarded: 0 },
      { element_kind: "link", element_key: "overlay", element_name: "overlay", action: "rotate", ...NAMED, summary: {} },
      { element_kind: "link", element_key: "goal", element_name: "goal", action: "rotate", ...NAMED, summary: {} },
      { element_kind: "oauth", element_key: "twitch", action: "authorize", ...NAMED, summary: {} }]);
    expect(entries).toHaveLength(10);
    expect(entries[5]!.seq).toBe(entries[6]!.seq);
    for (const entry of entries) expect(entry).toMatchObject(by(channel.actor));
  });

  it("scheitert der Eintrag, ist nichts geändert, und niemand meldet Erfolg", async () => {
    const channel = await addChannel();
    const { target_id } = await call(channel, "POST", "/webhook-targets", WEBHOOK);
    await call(channel, "PUT", "/topfi/secrets", TOPFI);
    const before = await snapshot(channel);
    await breakHistory(channel);
    for (const write of [{ method: "POST", path: "/webhook-targets", body: WEBHOOK },
      { method: "DELETE", path: `/webhook-targets/${String(target_id)}` }, { method: "PUT", path: "/topfi/secrets", body: TOPFI },
      { method: "DELETE", path: "/topfi/secrets" }, { method: "POST", path: "/links/overlay/rotate" }]) {
      const response = await send(channel, write);
      expect(await response.json(), `${write.method} ${write.path}`).toEqual({ error: "change_log_failed" });
      expect(response.status).toBe(500);
      expect(await snapshot(channel), `${write.method} ${write.path}`).toEqual(before);
    }
    expect(await channel.rpc.storeUserToken!(channel.id, { accessToken: "a", refreshToken: "b", expiresAt: Date.now() + 1_000,
      scopes: [] }, testActor)).toEqual({ ok: false, error: "change_log_failed" });
    expect(await snapshot(channel)).toEqual(before);
  });
});

describe("Sperren und Freigeben im Verlauf", () => {
  const token = { authorization: `Bearer ${testEnv.ADMIN_TOKEN}` };
  const superAdmin = async (): Promise<{ access: { cookie: string }; actor: ChangeActor }> => ({
    access: { cookie: await sessionCookie(SUPER_ADMIN_ID, "super_admin") },
    actor: { kind: "user", id: SUPER_ADMIN_ID, login: "super_admin", role: "admin" } });
  const setSuspended = (channel: Channel, suspended: boolean, access: Parameters<typeof admin>[2]): Promise<Response> =>
    admin(`/channels/${channel.id}/suspend`, { suspended }, access);
  const unreachableDirectory = (): void => {
    vi.spyOn(DirectoryObject.prototype, "setStatus").mockImplementation(() => { throw new Error("unreachable"); });
  };
  const entry = (action: string, actor: Json): Json => ({ ...actor, action, element_kind: "channel", element_key: "channel", ...NAMED });
  const runAlarm = async (channel: Channel): Promise<void> => {
    await channel.rpc.suppressAlarmsForTest!(false);
    await channel.rpc.scheduleAlarmForTest!(Date.now() + 60_000);
    expect(await runDurableObjectAlarm(env.CHANNEL.getByName(channel.id))).toBe(true);
    await channel.rpc.suppressAlarmsForTest!(true);
  };

  it("genau ein Eintrag mit der auslösenden Person", async () => {
    const channel = await addChannel();
    const { access, actor } = await superAdmin();
    for (const [suspended, by_] of [[true, access], [true, token], [false, token], [false, access]] as const) {
      expect((await setSuspended(channel, suspended, by_)).status).toBe(200);
    }
    const entries = await takeHistory(channel);
    // Repeating it changes nothing and is no entry.
    expect(entries).toMatchObject([entry("suspend", by(actor)),
      entry("resume", { actor_kind: "admin_token", actor_id: null, actor_login: null, actor_role: null })]);
    expect(entries).toHaveLength(2);
    expect(JSON.parse(await kv(channel, "suspension_actor") ?? "null")).toBeNull();
  });

  it("auch wenn der Alarm die Sperre fertigstellt", async () => {
    const channel = await addChannel();
    const { access, actor } = await superAdmin();
    unreachableDirectory();
    expect((await setSuspended(channel, true, access)).status).toBe(503);
    expect(await takeHistory(channel)).toEqual([]);
    // Somebody else tries again: the suspension still is the one of the first person.
    expect((await setSuspended(channel, true, token)).status).toBe(503);
    vi.restoreAllMocks();
    await runAlarm(channel);
    await runAlarm(channel);
    expect(await kv(channel, "admin")).toContain('"suspended":true');
    const entries = await takeHistory(channel);
    expect(entries).toMatchObject([entry("suspend", by(actor))]);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.operation_id).toEqual(expect.any(String));
  });

  it("ein Eintrag mit derselben Kennung wird nicht wiederholt", async () => {
    const channel = await addChannel();
    const { access } = await superAdmin();
    unreachableDirectory();
    expect((await setSuspended(channel, true, access)).status).toBe(503);
    vi.restoreAllMocks();
    const { operation_id } = JSON.parse((await kv(channel, "suspension_actor"))!) as Json;
    await sql(channel, `INSERT INTO change_entry (at, expires_at, actor_kind, action, operation_id)
      VALUES (1, ?, 'system', 'suspend', ?)`, Date.now() + 60_000, operation_id);
    await runAlarm(channel);
    expect(await kv(channel, "admin")).toContain('"suspended":true');
    expect(await takeHistory(channel)).toHaveLength(1);
  });

  it("eine unfertige Sperre ohne bekannte Person wird dem System zugeschrieben, ohne eine Ursache zu behaupten", async () => {
    const channel = await addChannel();
    unreachableDirectory();
    expect((await setSuspended(channel, true, token)).status).toBe(503);
    vi.restoreAllMocks();
    // As left behind by a version that did not keep the person yet.
    await sql(channel, "DELETE FROM kv WHERE key = 'suspension_actor'");
    await runAlarm(channel);
    const entries = await takeHistory(channel);
    expect(entries).toMatchObject([entry("suspend", { ...SYSTEM, reason: "suspension_recovered" })]);
    expect(entries).toHaveLength(1);
  });

  it("eine Freigabe beendet eine unfertige Sperre, deren Person danach nicht mehr zählt", async () => {
    const channel = await addChannel();
    const { access, actor } = await superAdmin();
    unreachableDirectory();
    expect((await setSuspended(channel, true, access)).status).toBe(503);
    vi.restoreAllMocks();
    expect((await setSuspended(channel, false, token)).status).toBe(200);
    expect((await setSuspended(channel, true, token)).status).toBe(200);
    const entries = await takeHistory(channel);
    expect(entries.map((item) => [item.action, item.actor_kind])).toEqual([["resume", "admin_token"], ["suspend", "admin_token"]]);
    expect(entries.map((item) => item.actor_id)).not.toContain(actor.id);
  });

  it("scheitert der Eintrag, ist der Zustand nicht umgelegt, und der Alarm holt es nach", async () => {
    const channel = await addChannel();
    await breakHistory(channel);
    const refused = await setSuspended(channel, true, token);
    expect(await refused.json()).toEqual({ error: "change_log_failed" });
    expect(refused.status).toBe(500);
    expect(await kv(channel, "admin") ?? "").not.toContain('"suspended":true');
    await repairHistory(channel);
    await runAlarm(channel);
    expect(await takeHistory(channel)).toMatchObject([entry("suspend", { actor_kind: "admin_token" })]);

    await breakHistory(channel);
    const resume = await setSuspended(channel, false, token);
    expect(await resume.json()).toEqual({ error: "change_log_failed" });
    expect(resume.status).toBe(500);
    expect(await kv(channel, "admin")).toContain('"suspended":true');
    await repairHistory(channel);
    await runAlarm(channel);
    expect((await directory().allChannels()).find((item) => item.channelId === channel.id)?.status).toBe("suspended");
    expect(await takeHistory(channel)).toEqual([]);
  });
});

describe("Verlust der Autorisierung im Verlauf", () => {
  const authorize = async (channel: Channel): Promise<void> => {
    expect(await channel.rpc.storeUserToken!(channel.id, { accessToken: "geheimes-token", refreshToken: "geheim",
      expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES] }, channel.actor)).toEqual({ ok: true });
    await takeHistory(channel);
  };
  const lost = (reason: string): Json => ({ ...SYSTEM, action: "delete", reason, element_kind: "oauth", element_key: "twitch", ...NAMED });
  const revoke = async (channel: Channel, id: string, status = "authorization_revoked"): Promise<unknown> =>
    channel.rpc.onRevocation!("channel.follow", "2", { broadcaster_user_id: channel.id, moderator_user_id: channel.id }, status, id);

  it.each([
    ["Twitch lehnt den Token ab", "token_rejected", (): Response => new Response(null, { status: 401 })],
    ["Rechte fehlen", "token_mismatch", (): Response => Response.json({ client_id: "test-twitch-client-id", login: "kanal",
      user_id: "1", expires_in: 3600, scopes: [] })]
  ])("Token-Prüfung: ein System-Eintrag mit Grund, %s", async (_name, reason, answer) => {
    const channel = await addChannel();
    await authorize(channel);
    vi.stubGlobal("fetch", vi.fn(async () => answer()));
    expect(await channel.rpc.validateCurrentUserTokenForTest!()).not.toBeNull();
    await channel.rpc.validateCurrentUserTokenForTest!();
    const entries = await takeHistory(channel);
    expect(entries).toMatchObject([lost(reason)]);
    expect(entries).toHaveLength(1);
  });

  it("Widerruf: ein System-Eintrag mit Grund, auch wenn Twitch jedes Abo einzeln meldet", async () => {
    const channel = await addChannel();
    await authorize(channel);
    await channel.rpc.setEventSubState!({ ids: ["eins", "zwei", "drei"] });
    expect(await revoke(channel, "eins", "notification_failures_exceeded")).toBe("handled");
    expect(await takeHistory(channel)).toEqual([]);
    expect(await revoke(channel, "zwei")).toBe("handled");
    expect(await revoke(channel, "drei")).toBe("handled");
    const entries = await takeHistory(channel);
    expect(entries).toMatchObject([lost("authorization_revoked")]);
    expect(entries).toHaveLength(1);
    expect(await kv(channel, "oauth_status")).toBe("reauthorize");
  });

  it("erst Token-Prüfung, dann Widerruf: genau ein Eintrag", async () => {
    const channel = await addChannel();
    await authorize(channel);
    await channel.rpc.setEventSubState!({ ids: ["nach-der-pruefung"] });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
    expect(await channel.rpc.validateCurrentUserTokenForTest!()).not.toBeNull();
    expect(await revoke(channel, "nach-der-pruefung")).toBe("handled");
    expect(await kv(channel, "eventsub_revocation")).toContain("authorization_revoked");
    const entries = await takeHistory(channel);
    expect(entries).toMatchObject([lost("token_rejected")]);
    expect(entries).toHaveLength(1);
  });

  it("scheitert der Eintrag, bleibt alles stehen, und Twitch meldet den Widerruf erneut", async () => {
    const channel = await addChannel();
    await authorize(channel);
    await channel.rpc.setEventSubState!({ ids: ["eins"] });
    const before = await snapshot(channel);
    await breakHistory(channel);
    expect(await revoke(channel, "eins", "user_removed")).toBe("retry");
    expect(await snapshot(channel)).toEqual(before);
    await repairHistory(channel);
    expect(await revoke(channel, "eins", "user_removed")).toBe("handled");
    expect(await takeHistory(channel)).toMatchObject([lost("user_removed")]);
  });
});
