import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { CHANGE_RETENTION_MS, CHANGE_STATE_LIMIT_BYTES } from "../../src/shared/changes";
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
  bumpEpoch(userId: string): Promise<number>;
  removeMember(channelId: string, userId: string): Promise<string | null>;
  membersFor(channelId: string): Promise<Array<{ userId: string; login: string }>>;
}

interface Channel { id: string; login: string; cookie: string }

const DAY = 24 * 60 * 60 * 1000;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const testEnv = env as unknown as WorkerEnvironment;
const stubs = new Set<ChannelAlarmStub>();
const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
let sequence = 0;

async function addChannel(): Promise<Channel> {
  const id = uniqueTwitchId();
  sequence += 1;
  const login = `medien_${String(sequence)}`;
  const { epoch } = await directory().touchUser(id, login);
  await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  const activated = await activateChannel(testEnv, id);
  if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  const stub = env.CHANNEL.getByName(id) as unknown as ChannelAlarmStub & Rpc;
  stubs.add(stub);
  await stub.suppressAlarmsForTest!(true);
  return { id, login, cookie: await sessionCookie(id, login, epoch) };
}

async function sessionCookie(uid: string, login: string, epoch: number): Promise<string> {
  await directory().storeIdentityToken(uid, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  return (await createSessionCookie(testEnv.SESSION_KEY!, { uid, login, epoch, exp: now + 86_400 }, now)).split(";")[0]!;
}

function send(channel: Channel, method: string, path: string, body: Json = {}): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${path}`, { method,
    headers: { cookie: channel.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body) }) }), testEnv);
}

async function call(channel: Channel, method: string, path: string, body: Json = {}, status?: number): Promise<Json> {
  const response = await send(channel, method, path, body);
  const text = await response.text();
  if (status === undefined) expect(response.ok, `${method} ${path}: ${text}`).toBe(true);
  else expect(response.status, `${method} ${path}: ${text}`).toBe(status);
  return text ? JSON.parse(text) as Json : {};
}

function upload(channel: Channel, name = "bild.png"): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}/media`, { method: "POST", body: PNG.slice(),
    headers: { cookie: channel.cookie, origin: "https://alertwerk.test", "content-type": "image/png",
      "content-length": String(PNG.byteLength), "x-aw-name": name } }), testEnv);
}

async function uploaded(channel: Channel, name?: string): Promise<Json> {
  const response = await upload(channel, name);
  expect(response.status, await response.clone().text()).toBe(201);
  return await response.json() as Json;
}

function inChannel<T>(channel: Channel, run: (state: DurableObjectState, instance: Json) => T | Promise<T>): Promise<T> {
  return runInDurableObject(env.CHANNEL.getByName(channel.id), (instance: unknown, state: DurableObjectState) =>
    run(state, instance as Json));
}

const sql = (channel: Channel, query: string, ...bindings: SqlStorageValue[]): Promise<Json[]> =>
  inChannel(channel, (state) => state.storage.sql.exec(query, ...bindings).toArray());

/** The upload was given up: its reservation names the only file and holds no quota. */
async function expectAbandoned(channel: Channel): Promise<void> {
  const [file, ...others] = await files(channel);
  expect(others).toEqual([]);
  expect(await sql(channel, "SELECT reservation_id, bytes FROM media_upload_reservation"))
    .toEqual([{ reservation_id: file!.split("/").at(-1), bytes: 0 }]);
}

const files = async (channel: Channel): Promise<string[]> =>
  (await env.MEDIA.list({ prefix: `c/${channel.id}/` })).objects.map((object) => object.key);

/** Entries with their element, oldest first. */
const history = (channel: Channel): Promise<Json[]> => sql(channel, `SELECT element.*, entry.* FROM change_entry AS entry
  LEFT JOIN change_element AS element ON element.seq = entry.seq ORDER BY entry.seq, element.id`);

const clearHistory = async (channel: Channel): Promise<void> => {
  for (const query of ["DELETE FROM change_entry", "DELETE FROM change_element", "DELETE FROM kv WHERE key LIKE 'change_%'"]) {
    await sql(channel, query);
  }
};

/** No protected byte is left. */
async function fillHistory(channel: Channel): Promise<void> {
  for (const key of ["change_state_bytes", "change_guarded_bytes"]) {
    await sql(channel, "INSERT OR REPLACE INTO kv (key, value) VALUES (?, ?)", key, String(CHANGE_STATE_LIMIT_BYTES));
  }
  await sql(channel, `INSERT INTO change_element (seq, element_kind, element_key, element_name, summary, state_version,
    state_bytes, before, guarded) VALUES (0, 'settings', 'voll', 'voll', '{}', 17, ?, '{}', 1)`, CHANGE_STATE_LIMIT_BYTES);
}

const breakTable = (channel: Channel, table: "change_element" | "media", event = "INSERT"): Promise<unknown> => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  return sql(channel, `CREATE TRIGGER broken BEFORE ${event} ON ${table} BEGIN SELECT RAISE(ABORT, 'kaputt'); END`);
};
const repair = (channel: Channel): Promise<unknown> => sql(channel, "DROP TRIGGER broken");

/** As a rollback leaves it: in the trash, without an entry. */
async function trashedDuringFallback(channel: Channel, name: string, trashedAt: number): Promise<number> {
  const [row] = await sql(channel, `INSERT INTO media (r2_key, kind, mime, bytes, name, created_at, pending_deletion, trashed_at)
    VALUES (?, 'image', 'image/png', 4, ?, 1, 1, ?) RETURNING id`, `c/${channel.id}/media/${name}`, name, trashedAt);
  return row!.id as number;
}

const restart = (channel: Channel): Promise<void> => evictDurableObject(env.CHANNEL.getByName(channel.id));

const person = (channel: Channel): Json =>
  ({ actor_kind: "user", actor_id: channel.id, actor_login: channel.login, actor_role: "owner" });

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

describe("Medien im Verlauf", () => {
  it("Hochladen und Ändern werden mit Person aufgezeichnet, ohne R2-Schlüssel", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const media = await uploaded(channel);
    await call(channel, "PATCH", `/media/${String(media.id)}`, { name: "neu.png" });
    await call(channel, "PATCH", `/media/${String(media.id)}`, { name: "" }, 400);
    await call(channel, "PATCH", "/media/99999", { name: "fehlt" }, 404);

    const entries = await history(channel);
    const common = { ...person(channel), element_kind: "media", element_key: String(media.id), guarded: 0 };
    expect(entries).toMatchObject([
      { ...common, action: "create", element_name: "bild.png", before: null, state_version: null, summary: "{}" },
      { ...common, action: "update", element_name: "bild.png", summary: JSON.stringify({ fields: ["name"], name: "neu.png" }) }]);
    expect(entries).toHaveLength(2);
    expect(entries[0]!.after_print).toBeTruthy();
    expect(JSON.parse(entries[1]!.before as string)).toMatchObject({ id: media.id, name: "bild.png", pending_deletion: 0 });
    const [key] = await files(channel);
    expect(JSON.stringify(entries)).not.toContain(key!.split("/").at(-1));
  });

  it("Hochladen ohne Eintrag gibt es nicht: Der Fehler heißt wie überall, keine Zeile, die Datei ist zum Löschen vorgemerkt", async () => {
    const channel = await addChannel();
    await breakTable(channel, "change_element");
    const response = await upload(channel);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "change_log_failed" });
    await repair(channel);
    expect(await sql(channel, "SELECT id FROM media WHERE r2_key LIKE 'c/%'")).toEqual([]);
    await expectAbandoned(channel);
  });

  it("scheitert die Medienzeile selbst, bleibt es bei media_metadata_failed", async () => {
    const channel = await addChannel();
    await breakTable(channel, "media");
    const response = await upload(channel);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "media_metadata_failed" });
    await repair(channel);
    await expectAbandoned(channel);
  });

  it("Ändern ohne Eintrag gibt es nicht", async () => {
    const channel = await addChannel();
    const media = await uploaded(channel);
    await breakTable(channel, "change_element");
    expect(await call(channel, "PATCH", `/media/${String(media.id)}`, { name: "neu.png" }, 500))
      .toEqual({ error: "change_log_failed" });
    await repair(channel);
    expect(await sql(channel, "SELECT name FROM media WHERE id = ?", media.id)).toEqual([{ name: "bild.png" }]);
  });

  it("Löschen legt in den Papierkorb: Datei bleibt, zählt weiter, ist überall ausgeblendet", async () => {
    const channel = await addChannel();
    const media = await uploaded(channel);
    await clearHistory(channel);
    // Also while R2 cannot be reached: the deletion does not need it.
    const unreachable = vi.fn(async () => { throw new Error("r2_unavailable"); });
    await inChannel(channel, (_state, instance) => {
      instance.env = { ...(instance.env as Json), MEDIA: { delete: unreachable, get: unreachable, head: unreachable } };
    });
    const response = await send(channel, "DELETE", `/media/${String(media.id)}`);
    expect(response.status).toBe(204);
    expect(unreachable).not.toHaveBeenCalled();
    await restart(channel);

    expect(await files(channel)).toHaveLength(1);
    const listed = await call(channel, "GET", "/media");
    expect(listed.media.some((item: Json) => item.id === media.id)).toBe(false);
    expect(listed.usage).toMatchObject({ count: 1, bytes: PNG.byteLength, deleting: 0,
      trashed: { count: 1, bytes: PNG.byteLength } });
    const { alerts } = await call(channel, "GET", "/alerts");
    const doc = structuredClone(alerts[0].doc) as Json;
    doc.layers.push({ id: "weg", type: "image", name: "weg", media_id: media.id, fit: "contain", x: 0, y: 0, w: 10, h: 10,
      z: 0, opacity: 1, states: ["normal"], enter: { type: "none", delay_ms: 0, duration_ms: 0 },
      exit: { type: "none", delay_ms: 0, duration_ms: 0 } });
    await call(channel, "POST", "/alerts", { name: "Mit Gelöschtem", doc, expected_revision: 0 }, 400);

    const [row] = await sql(channel, "SELECT trashed_at FROM media WHERE id = ?", media.id);
    const entries = await history(channel);
    expect(entries).toMatchObject([{ ...person(channel), action: "delete", element_kind: "media",
      element_key: String(media.id), element_name: "bild.png", after_print: null, guarded: 1, at: row!.trashed_at,
      operation_id: `media-trash:${String(media.id)}:${String(row!.trashed_at)}` }]);
    expect(entries).toHaveLength(1);
    expect(JSON.parse(entries[0]!.before as string)).toMatchObject({ name: "bild.png", pending_deletion: 0, trashed_at: null });
    expect(entries[0]!.before).not.toContain("r2_key");
  });

  it("ohne Eintrag bleibt das Medium in der Mediathek", async () => {
    const channel = await addChannel();
    const media = await uploaded(channel);
    const remove = (status: number): Promise<Json> => call(channel, "DELETE", `/media/${String(media.id)}`, {}, status);
    const state = (): Promise<Json[]> => sql(channel, "SELECT pending_deletion, trashed_at FROM media WHERE id = ?", media.id);
    await clearHistory(channel);
    await breakTable(channel, "change_element");
    expect(await remove(500)).toEqual({ error: "change_log_failed" });
    await repair(channel);
    await fillHistory(channel);
    expect(await remove(409)).toEqual({ error: "change_history_full" });
    expect(await state()).toEqual([{ pending_deletion: 0, trashed_at: null }]);
    expect(await sql(channel, "SELECT * FROM change_entry")).toEqual([]);
  });

  it("Upload scheitert nie an der Obergrenze des Verlaufs", async () => {
    const channel = await addChannel();
    await fillHistory(channel);
    await uploaded(channel);
  });

  it("Upload prüft die Person vor dem R2-Put", async () => {
    const channel = await addChannel();
    const status = await inChannel(channel, async (_state, instance) => {
      const response = await (instance.fetch as (request: Request) => Promise<Response>).call(instance,
        new Request("https://channel.internal/media", { method: "POST", body: PNG.slice(), headers: {
          "content-type": "image/png", "content-length": String(PNG.byteLength), "x-aw-name": "ohne.png" } }));
      return { status: response.status, body: await response.json() };
    });
    expect(status).toEqual({ status: 500, body: { error: "actor_missing" } });
    expect(await files(channel)).toEqual([]);
  });

  for (const [table, moment] of [["media", "vor der Medienzeile"], ["change_element", "beim Eintrag"]] as const) {
    it(`Abbruch nach dem Put ${moment}: weder Zeile noch Eintrag, die Datei ist vorgemerkt`, async () => {
      const channel = await addChannel();
      await clearHistory(channel);
      await breakTable(channel, table);
      expect((await upload(channel)).status).toBe(500);
      await repair(channel);
      expect(await sql(channel, "SELECT * FROM media WHERE r2_key NOT LIKE 'default/%'")).toEqual([]);
      expect(await history(channel)).toEqual([]);
      await expectAbandoned(channel);
    });
  }

  it("Abbruch nach dem Commit: Zeile, Eintrag und Datei sind alle da", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    const media = await uploaded(channel);
    await restart(channel);
    expect(await sql(channel, "SELECT id FROM media WHERE r2_key NOT LIKE 'default/%'")).toEqual([{ id: media.id }]);
    expect(await history(channel)).toMatchObject([{ action: "create", element_key: String(media.id) }]);
    expect(await files(channel)).toHaveLength(1);
  });
});

describe("Nacherfassen nach einem Rückfall", () => {
  it("jedes im Rückfall gelöschte Medium bekommt beim Start genau einen Eintrag mit Löschzeit", async () => {
    const channel = await addChannel();
    const normal = await uploaded(channel, "normal.png");
    await clearHistory(channel);
    await call(channel, "DELETE", `/media/${String(normal.id)}`);
    const before = await history(channel);
    const trashedAt = Date.now() - 3 * DAY;
    const first = await trashedDuringFallback(channel, "eins.png", trashedAt);
    const second = await trashedDuringFallback(channel, "zwei.png", trashedAt + 1);
    // Its entry would have expired already, and an interrupted deletion is not in the trash.
    await trashedDuringFallback(channel, "uralt.png", Date.now() - CHANGE_RETENTION_MS - DAY);
    await sql(channel, `INSERT INTO media (r2_key, kind, mime, bytes, name, created_at, pending_deletion)
      VALUES ('c/x/media/halb', 'image', 'image/png', 4, 'halb', 1, 1)`);

    await restart(channel);
    const entries = await history(channel);
    expect(entries.slice(0, before.length)).toEqual(before);
    const fallback = { action: "delete", actor_kind: "unknown", actor_id: null, actor_login: null, actor_role: null,
      reason: "fallback", element_kind: "media", before: null, state_version: null, after_print: null, guarded: 0 };
    expect(entries.slice(before.length)).toMatchObject([
      { ...fallback, element_key: String(first), element_name: "eins.png", at: trashedAt,
        expires_at: trashedAt + CHANGE_RETENTION_MS, operation_id: `media-trash:${String(first)}:${String(trashedAt)}` },
      { ...fallback, element_key: String(second), element_name: "zwei.png", at: trashedAt + 1 }]);
    expect(entries).toHaveLength(before.length + 2);

    await restart(channel);
    await call(channel, "GET", "/media");
    await restart(channel);
    expect(await history(channel)).toEqual(entries);
  });

  it("gelingt bei vollem geschützten Platz", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    await fillHistory(channel);
    await trashedDuringFallback(channel, "voll.png", Date.now() - DAY);
    await restart(channel);
    expect(await sql(channel, "SELECT actor_kind FROM change_entry")).toEqual([{ actor_kind: "unknown" }]);
  });

  it("verhindert den Start nie und holt Gescheitertes beim nächsten nach", async () => {
    const channel = await addChannel();
    await clearHistory(channel);
    await trashedDuringFallback(channel, "spaeter.png", Date.now() - DAY);
    await breakTable(channel, "change_element");
    await restart(channel);
    await call(channel, "GET", "/media");
    expect(await sql(channel, "SELECT * FROM change_entry")).toEqual([]);
    await repair(channel);
    await restart(channel);
    expect(await sql(channel, "SELECT actor_kind FROM change_entry")).toEqual([{ actor_kind: "unknown" }]);
  });
});

/** Another account with a role in the channel. */
async function addMember(channel: Channel, role: "manager"): Promise<Channel> {
  const id = uniqueTwitchId();
  sequence += 1;
  const login = `mod_${String(sequence)}`;
  const { epoch } = await directory().touchUser(id, login);
  await directory().addMember(channel.id, id, login, role, channel.id);
  return { id: channel.id, login, cookie: await sessionCookie(id, login, epoch) };
}

async function superAdmin(channel: Channel): Promise<Channel> {
  const { epoch } = await directory().touchUser("9001", "chefin");
  return { id: channel.id, login: "chefin", cookie: await sessionCookie("9001", "chefin", epoch) };
}

async function invitedChannel(): Promise<Channel> {
  const id = uniqueTwitchId();
  sequence += 1;
  const login = `eingeladen_${String(sequence)}`;
  const { epoch } = await directory().touchUser(id, login);
  await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  stubs.add(env.CHANNEL.getByName(id) as unknown as ChannelAlarmStub);
  return { id, login, cookie: await sessionCookie(id, login, epoch) };
}

const trashList = async (channel: Channel): Promise<Json[]> => (await call(channel, "GET", "/media/trash")).media as Json[];
const mediaRow = (channel: Channel, id: number): Promise<Json[]> =>
  sql(channel, "SELECT name, pending_deletion, trashed_at, trim_start_ms, trim_end_ms FROM media WHERE id = ?", id);
const get = (channel: Channel, path: string, headers: Record<string, string> = {}): Promise<Response> =>
  handleRequest(new Request(`https://alertwerk.test${path}`, { headers: { cookie: channel.cookie, ...headers } }), testEnv);
const preview = (channel: Channel, id: number, headers?: Record<string, string>): Promise<Response> =>
  get(channel, `/api/c/${channel.id}/changes/media/${String(id)}`, headers);

async function trashed(channel: Channel, name?: string): Promise<Json> {
  const media = await uploaded(channel, name);
  expect((await send(channel, "DELETE", `/media/${String(media.id)}`)).status).toBe(204);
  return { ...media, ...await purgeBody(channel, media.id as number) };
}

/** What emptying has to name: the deletion the person saw. */
const purgeBody = async (channel: Channel, id: number): Promise<{ trashed_at: number }> =>
  ({ trashed_at: (await mediaRow(channel, id))[0]!.trashed_at as number });

/** One alarm with everything it starts. Alarms are suppressed otherwise. */
async function tick(channel: Channel): Promise<void> {
  const stub = env.CHANNEL.getByName(channel.id) as unknown as Rpc;
  await stub.suppressAlarmsForTest!(false);
  await inChannel(channel, async (_state, instance) => {
    await (instance.alarm as () => Promise<void>).call(instance);
    await instance.mediaPurgeTask;
  });
  await stub.suppressAlarmsForTest!(true);
}

describe("Papierkorb", () => {
  it("nennt Name, Größe, Löschzeit, Frist und Person, ohne R2-Schlüssel", async () => {
    const channel = await addChannel();
    const manager = await addMember(channel, "manager");
    const media = await uploaded(channel);
    await uploaded(channel, "bleibt.png");
    expect(await trashList(channel)).toEqual([]);
    await call(manager, "DELETE", `/media/${String(media.id)}`);
    const fallback = await trashedDuringFallback(channel, "rueckfall.png", Date.now() - 2 * DAY);
    // Past its 30 days: it waits only for the cleanup.
    await trashedDuringFallback(channel, "abgelaufen.png", Date.now() - 31 * DAY);
    await sql(channel, "UPDATE media SET kind = 'video', duration_ms = 4000, trim_start_ms = 500, trim_end_ms = 2000 WHERE id = ?",
      fallback);

    const list = await trashList(channel);
    const [row] = await mediaRow(channel, media.id as number);
    expect(list).toEqual([
      { id: media.id, name: "bild.png", kind: "image", bytes: PNG.byteLength, duration_ms: null,
        trim_start_ms: null, trim_end_ms: null, volume: null, trashed_at: row!.trashed_at,
        expires_at: (row!.trashed_at as number) + 30 * DAY,
        actor: { kind: "user", id: expect.any(String), login: manager.login, role: "manager" } },
      expect.objectContaining({ id: fallback, name: "rueckfall.png", duration_ms: 4000, trim_start_ms: 500, trim_end_ms: 2000,
        actor: { kind: "unknown", id: null, login: null, role: null } })]);
    expect(JSON.stringify(list)).not.toContain(`c/${channel.id}`);
  });

  it("die Belegung zählt Abgelaufenes als „wird gelöscht“, wie der Papierkorb, der es nicht mehr nennt", async () => {
    const channel = await addChannel();
    await trashedDuringFallback(channel, "da.png", Date.now() - 29 * DAY);
    await trashedDuringFallback(channel, "abgelaufen.png", Date.now() - 31 * DAY);
    expect(await trashList(channel)).toHaveLength(1);
    expect((await call(channel, "GET", "/media")).usage).toMatchObject({ count: 2, bytes: 8, deleting: 1,
      trashed: { count: 1, bytes: 4 } });
  });

  it("Zurückholen: Name und Zuschnitt gleich, /media wieder 200, ein Eintrag restore", async () => {
    const channel = await addChannel();
    const media = await uploaded(channel, "clip.png");
    const url = media.url as string;
    await sql(channel, "UPDATE media SET trim_start_ms = 100, trim_end_ms = 2000 WHERE id = ?", media.id);
    await call(channel, "DELETE", `/media/${String(media.id)}`);
    expect((await get(channel, url)).status).toBe(404);
    await clearHistory(channel);

    const restored = await call(channel, "POST", `/media/${String(media.id)}/restore`, {}, 200);
    expect(restored).toMatchObject({ id: media.id, name: "clip.png", url, trim_start_ms: 100, trim_end_ms: 2000, used_by: [] });
    expect(await mediaRow(channel, media.id as number)).toEqual([
      { name: "clip.png", pending_deletion: 0, trashed_at: null, trim_start_ms: 100, trim_end_ms: 2000 }]);
    expect((await get(channel, url)).status).toBe(200);
    expect((await call(channel, "GET", "/media")).media.map((item: Json) => item.id)).toContain(media.id);
    expect(await trashList(channel)).toEqual([]);
    const entries = await history(channel);
    expect(entries).toMatchObject([{ ...person(channel), action: "restore", origin: "restore", element_kind: "media",
      element_key: String(media.id), element_name: "clip.png", before: null, guarded: 0 }]);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.after_print).toBeTruthy();
  });

  it("holt auch ein nacherfasstes Medium zurück, dessen Person unbekannt ist", async () => {
    const channel = await addChannel();
    const media = await uploaded(channel);
    await sql(channel, "UPDATE media SET pending_deletion = 1, trashed_at = ? WHERE id = ?", Date.now() - DAY, media.id);
    await restart(channel);
    await clearHistory(channel);
    // Also without any entry left, as after a rollback longer ago than the history reaches.
    expect(await trashList(channel)).toMatchObject([{ id: media.id, actor: { kind: "unknown" } }]);
    await call(channel, "POST", `/media/${String(media.id)}/restore`, {}, 200);
    expect((await get(channel, media.url as string)).status).toBe(200);
    expect(await history(channel)).toMatchObject([{ ...person(channel), action: "restore", source_seq: null }]);
  });

  it("nach Zurückholen und erneutem Löschen und Leeren steht keine alte Kennung im Weg", async () => {
    const channel = await addChannel();
    const media = await uploaded(channel);
    await clearHistory(channel);
    const path = `/media/${String(media.id)}`;
    // All in the same millisecond, the worst case for identifiers built from the time.
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now);
    for (let round = 0; round < 3; round += 1) {
      await call(channel, "DELETE", path);
      await call(channel, "POST", `${path}/restore`, {}, 200);
    }
    await call(channel, "DELETE", path);
    expect((await send(channel, "POST", `${path}/purge`, await purgeBody(channel, media.id as number))).status).toBe(204);
    vi.restoreAllMocks();
    expect((await history(channel)).map((entry) => entry.action))
      .toEqual(["delete", "restore", "delete", "restore", "delete", "restore", "delete", "purge"]);
  });

  it("Zurückholen nennt die Löschung, die es aufhebt, auch nach mehrfachem Löschen", async () => {
    const channel = await addChannel();
    const media = await uploaded(channel);
    await clearHistory(channel);
    const path = `/media/${String(media.id)}`;
    for (let round = 0; round < 3; round += 1) {
      await call(channel, "DELETE", path);
      await call(channel, "POST", `${path}/restore`, {}, 200);
    }
    const entries = await history(channel);
    expect(entries.map((entry) => entry.action)).toEqual(["delete", "restore", "delete", "restore", "delete", "restore"]);
    for (const index of [1, 3, 5]) expect(entries[index]!.source_seq).toBe(entries[index - 1]!.seq);
    for (const index of [0, 2, 4]) expect(entries[index]!.source_seq).toBeNull();
  });

  it("eine veraltete Bestätigung leert kein zurückgeholtes und erneut gelöschtes Medium", async () => {
    const channel = await addChannel();
    const media = await trashed(channel);
    const path = `/media/${String(media.id)}`;
    await call(channel, "POST", `${path}/restore`, {}, 200);
    await vi.waitFor(() => expect(Date.now()).toBeGreaterThan(media.trashed_at as number));
    await call(channel, "DELETE", path);
    const { trashed_at: current } = await purgeBody(channel, media.id as number);
    expect(current).not.toBe(media.trashed_at);
    await clearHistory(channel);
    expect(await call(channel, "POST", `${path}/purge`, { trashed_at: media.trashed_at }, 409)).toEqual({ error: "media_not_in_trash" });
    expect(await mediaRow(channel, media.id as number)).toMatchObject([{ pending_deletion: 1, trashed_at: current }]);
    expect(await history(channel)).toEqual([]);
    expect((await send(channel, "POST", `${path}/purge`, { trashed_at: current })).status).toBe(204);
  });

  it("Leeren verlangt `trashed_at`, Zurückholen nimmt es nicht an", async () => {
    const channel = await addChannel();
    const media = await trashed(channel);
    const path = `/media/${String(media.id)}`;
    for (const body of [{}, ...[null, "1", 1.5, -1].map((trashed_at) => ({ trashed_at }))]) {
      expect(await call(channel, "POST", `${path}/purge`, body, 400), JSON.stringify(body))
        .toEqual({ error: "validation_failed", fields: [{ field: "trashed_at", code: "trashed_at" in body ? "range" : "required" }] });
    }
    expect(await call(channel, "POST", `${path}/purge`, { trashed_at: media.trashed_at, mehr: 1 }, 400))
      .toEqual({ error: "validation_failed", fields: [{ field: "mehr", code: "unknown_key" }] });
    expect(await call(channel, "POST", `${path}/restore`, { trashed_at: media.trashed_at }, 400))
      .toEqual({ error: "validation_failed", fields: [{ field: "trashed_at", code: "unknown_key" }] });
    expect(await mediaRow(channel, media.id as number)).toMatchObject([{ pending_deletion: 1, trashed_at: media.trashed_at }]);
  });

  it("Manager, Besitzer und Super-Admin dürfen zurückholen und leeren", async () => {
    const channel = await addChannel();
    const manager = await addMember(channel, "manager");
    const admin = await superAdmin(channel);
    const first = await trashed(channel, "eins.png");
    const second = await trashed(channel, "zwei.png");
    const third = await trashed(channel, "drei.png");
    await call(manager, "POST", `/media/${String(first.id)}/restore`, {}, 200);
    await call(admin, "DELETE", `/media/${String(first.id)}`);
    expect((await send(admin, "POST", `/media/${String(first.id)}/purge`, await purgeBody(channel, first.id as number))).status).toBe(204);
    expect((await send(channel, "POST", `/media/${String(second.id)}/purge`, { trashed_at: second.trashed_at })).status).toBe(204);
    expect((await send(manager, "POST", `/media/${String(third.id)}/purge`, { trashed_at: third.trashed_at })).status).toBe(204);
    expect(await sql(channel, "SELECT actor_role FROM change_entry WHERE action = 'purge' ORDER BY seq"))
      .toEqual([{ actor_role: "admin" }, { actor_role: "owner" }, { actor_role: "manager" }]);
  });

  it("der Manager eines anderen Kanals leert nichts", async () => {
    const channel = await addChannel();
    const stranger = await addMember(await addChannel(), "manager");
    const media = await trashed(channel);
    const response = await send({ ...stranger, id: channel.id }, "POST", `/media/${String(media.id)}/purge`,
      { trashed_at: media.trashed_at });
    expect(response.status).toBe(404);
    expect(await mediaRow(channel, media.id as number)).toMatchObject([{ pending_deletion: 1, trashed_at: media.trashed_at }]);
  });

  it("die Rolle zählt aus der zweiten Prüfung, nie aus dem, was der Client schickt", async () => {
    const channel = await addChannel();
    const manager = await addMember(channel, "manager");
    const media = await trashed(channel);
    const body = JSON.stringify({ trashed_at: media.trashed_at });
    const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}/media/${String(media.id)}/purge`, {
      method: "POST", body, headers: { cookie: manager.cookie, origin: "https://alertwerk.test",
        "content-type": "application/json", "x-alertwerk-actor-role": "owner", "x-alertwerk-session-epoch": "0" } }), testEnv);
    expect(response.status).toBe(204);
    expect(await sql(channel, "SELECT actor_role FROM change_entry WHERE action = 'purge'")).toEqual([{ actor_role: "manager" }]);
    const second = await trashed(channel, "zwei.png");
    // Even past the check of the Worker: the object asks the directory itself.
    const direct = await inChannel(channel, async (_state, instance) => {
      const answer = await (instance.fetch as (request: Request) => Promise<Response>).call(instance,
        new Request(`https://channel.internal/media/${String(second.id)}/purge`, { method: "POST",
          body: JSON.stringify({ trashed_at: second.trashed_at }), headers: {
          "content-type": "application/json", "x-alertwerk-actor-kind": "user", "x-alertwerk-actor-id": channel.id,
          "x-alertwerk-actor-login": channel.login, "x-alertwerk-actor-role": "owner" } }));
      return { status: answer.status, body: await answer.json() };
    });
    expect(direct).toEqual({ status: 403, body: { error: "forbidden" } });
    expect(await mediaRow(channel, second.id as number)).toMatchObject([{ trashed_at: expect.any(Number) }]);
  });

  for (const action of ["restore", "purge"] as const) {
    const bodyFor = (media: Json): Json => action === "purge" ? { trashed_at: media.trashed_at } : {};
    // A manager loses the role; the owner loses the session.
    for (const who of ["manager", "owner"] as const) it(
      `Berechtigung entzogen (${who}), während der Body gelesen wird (${action}): 403, nichts geändert`, async () => {
      const channel = await addChannel();
      const manager = who === "manager" ? await addMember(channel, "manager") : null;
      const caller = manager ?? channel;
      const media = await trashed(channel);
      await clearHistory(channel);
      let revoked = false;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (manager) {
            const userId = (await directory().membersFor(channel.id)).find((entry) => entry.login === manager.login)!.userId;
            revoked = await directory().removeMember(channel.id, userId) !== null;
          } else revoked = await directory().bumpEpoch(channel.id) > 0;
          controller.enqueue(new TextEncoder().encode(JSON.stringify(bodyFor(media))));
          controller.close();
        }
      }, { highWaterMark: 0 });
      const response = await handleRequest(new Request(
        `https://alertwerk.test/api/c/${channel.id}/media/${String(media.id)}/${action}`, { method: "POST", body,
          headers: { cookie: caller.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
          duplex: "half" } as RequestInit), testEnv);
      expect(revoked).toBe(true);
      expect(response.status).toBe(403);
      expect(await response.json()).toEqual({ error: "forbidden" });
      expect(await mediaRow(channel, media.id as number)).toMatchObject([{ pending_deletion: 1, trashed_at: expect.any(Number) }]);
      expect(await history(channel)).toEqual([]);
    });

    it(`Directory nicht erreichbar (${action}): 503, nichts geändert`, async () => {
      const channel = await addChannel();
      const media = await trashed(channel);
      await clearHistory(channel);
      await inChannel(channel, (_state, instance) => {
        instance.env = { ...(instance.env as Json), DIRECTORY: { getByName: () => ({
          authorize: async () => { throw new Error("unreachable"); } }) } };
      });
      expect(await call(channel, "POST", `/media/${String(media.id)}/${action}`, bodyFor(media), 503))
        .toEqual({ error: "authorization_unavailable" });
      expect(await mediaRow(channel, media.id as number)).toMatchObject([{ pending_deletion: 1, trashed_at: expect.any(Number) }]);
      expect(await history(channel)).toEqual([]);
      await restart(channel);
    });
  }

  it("nach dem Leeren sofort nicht mehr zurückholbar, nach dem Tick ist die Datei weg, ein Eintrag purge", async () => {
    const channel = await addChannel();
    const media = await trashed(channel);
    await clearHistory(channel);
    const path = `/media/${String(media.id)}`;
    const response = await send(channel, "POST", `${path}/purge`, { trashed_at: media.trashed_at });
    expect(response.status).toBe(204);
    expect(await call(channel, "POST", `${path}/restore`, {}, 409)).toEqual({ error: "media_not_in_trash" });
    expect(await call(channel, "POST", `${path}/purge`, { trashed_at: media.trashed_at }, 409)).toEqual({ error: "media_not_in_trash" });
    expect(await trashList(channel)).toEqual([]);
    expect((await preview(channel, media.id as number)).status).toBe(404);
    expect((await call(channel, "GET", "/media")).usage).toMatchObject({ count: 1, deleting: 1 });
    await tick(channel);
    expect(await files(channel)).toEqual([]);
    expect(await mediaRow(channel, media.id as number)).toEqual([]);
    const entries = await history(channel);
    expect(entries).toMatchObject([{ ...person(channel), action: "purge", element_kind: "media",
      element_key: String(media.id), element_name: "bild.png", before: null, operation_id: `media-purge:${String(media.id)}` }]);
    expect(entries).toHaveLength(1);
  });

  it("Leeren plant den Alarm, der die Datei löscht", async () => {
    const channel = await addChannel();
    const media = await trashed(channel);
    await (env.CHANNEL.getByName(channel.id) as unknown as Rpc).suppressAlarmsForTest!(false);
    const before = Date.now();
    expect((await send(channel, "POST", `/media/${String(media.id)}/purge`, { trashed_at: media.trashed_at })).status).toBe(204);
    await vi.waitFor(async () => {
      const alarm = await inChannel(channel, (state) => state.storage.getAlarm());
      // Either the alarm is due now, or it has already run.
      expect((await files(channel)).length === 0 || alarm !== null && alarm <= before + 5_000).toBe(true);
    });
  });

  it("ohne Eintrag wird nichts endgültig gelöscht", async () => {
    const channel = await addChannel();
    const media = await trashed(channel);
    await breakTable(channel, "change_element");
    expect(await call(channel, "POST", `/media/${String(media.id)}/purge`, { trashed_at: media.trashed_at }, 500)).toEqual({ error: "change_log_failed" });
    expect(await call(channel, "POST", `/media/${String(media.id)}/restore`, {}, 500)).toEqual({ error: "change_log_failed" });
    await repair(channel);
    expect(await mediaRow(channel, media.id as number)).toMatchObject([{ pending_deletion: 1, trashed_at: expect.any(Number) }]);
    expect(await files(channel)).toHaveLength(1);
  });

  it("auf einem späteren Schema wird nichts geleert, weil dort niemand aufräumt", async () => {
    const channel = await addChannel();
    const media = await trashed(channel);
    await sql(channel, "UPDATE kv SET value = '99' WHERE key = 'schema_version'");
    expect(await call(channel, "POST", `/media/${String(media.id)}/purge`, { trashed_at: media.trashed_at }, 503)).toEqual({ error: "delete_locked" });
    expect(await mediaRow(channel, media.id as number)).toMatchObject([{ trashed_at: expect.any(Number) }]);
    await sql(channel, "UPDATE kv SET value = '19' WHERE key = 'schema_version'");
  });

  it("Zurückholen und Leeren gleichzeitig: genau eines gewinnt", async () => {
    const channel = await addChannel();
    for (let round = 0; round < 4; round += 1) {
      const media = await trashed(channel, `rennen-${String(round)}.png`);
      await clearHistory(channel);
      const actions = round % 2 === 0 ? ["restore", "purge"] : ["purge", "restore"];
      const answers = await Promise.all(actions.map((action) => send(channel, "POST", `/media/${String(media.id)}/${action}`,
        action === "purge" ? { trashed_at: media.trashed_at } : {})));
      expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
      expect(answers.find((answer) => !answer.ok)!.status).toBe(409);
      expect(await history(channel)).toHaveLength(1);
      const won = answers[actions.indexOf("restore")]!.ok ? "restore" : "purge";
      expect(await mediaRow(channel, media.id as number)).toMatchObject([
        { pending_deletion: won === "restore" ? 0 : 1, trashed_at: null }]);
    }
  });

  it("Vorschau verlangt Session und Rolle, ein Overlay-Token genügt nicht", async () => {
    const channel = await addChannel();
    const media = await trashed(channel);
    const response = await preview(channel, media.id as number);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG);
    const part = await preview(channel, media.id as number, { range: "bytes=1-3" });
    const outside = await preview(channel, media.id as number, { range: "bytes=99-" });
    expect(outside.status).toBe(416);
    expect(outside.headers.get("content-range")).toBe(`bytes */${String(PNG.byteLength)}`);
    expect(outside.headers.get("cache-control")).toBe("no-store");
    // A file of a user, opened on its own, may neither be read as a page nor load or run anything.
    for (const answer of [response, part, outside]) {
      expect(answer.headers.get("x-content-type-options"), String(answer.status)).toBe("nosniff");
      expect(answer.headers.get("content-security-policy"), String(answer.status)).toBe("default-src 'none'; sandbox");
    }
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 1-3/${String(PNG.byteLength)}`);
    expect(part.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await part.arrayBuffer())).toEqual(PNG.slice(1, 4));

    const { links } = await call(channel, "GET", "/links");
    const token = (links.overlay as string).split("/").at(-1)!;
    const anonymous = await handleRequest(new Request(
      `https://alertwerk.test/api/c/${channel.id}/changes/media/${String(media.id)}?t=${token}`), testEnv);
    expect(anonymous.status).toBe(401);
    expect((await get(channel, `${media.url as string}?t=${token}`)).status).toBe(404);
    const stranger = await addChannel();
    expect((await preview({ ...channel, cookie: stranger.cookie }, media.id as number)).status).toBe(404);
    // Only what is in the trash of this channel.
    const listed = await uploaded(channel, "da.png");
    expect((await preview(channel, listed.id as number)).status).toBe(404);
    expect((await preview(stranger, media.id as number)).status).toBe(404);
  });

  it("alles auch im eingeladenen, noch nicht autorisierten Kanal", async () => {
    const channel = await invitedChannel();
    const media = await trashed(channel);
    expect(await trashList(channel)).toMatchObject([{ id: media.id, actor: { login: channel.login, role: "owner" } }]);
    expect((await preview(channel, media.id as number)).status).toBe(200);
    await call(channel, "POST", `/media/${String(media.id)}/restore`, {}, 200);
    expect((await get(channel, media.url as string)).status).toBe(200);
    await call(channel, "DELETE", `/media/${String(media.id)}`);
    expect((await send(channel, "POST", `/media/${String(media.id)}/purge`, await purgeBody(channel, media.id as number))).status).toBe(204);
    await tick(channel);
    expect(await files(channel)).toEqual([]);
  });

  for (const [limit, count, bytes] of [["100 Dateien", 100, 1], ["500 MB", 10, 50 * 1024 * 1024]] as const) {
    it(`volles Kontingent (${limit}): löschen, endgültig löschen, Tick, Upload gelingt`, async () => {
      const channel = await addChannel();
      const media = await uploaded(channel);
      await sql(channel, "UPDATE media SET bytes = ? WHERE id = ?", bytes, media.id);
      for (let index = 1; index < count; index += 1) {
        await sql(channel, `INSERT INTO media (r2_key, kind, mime, bytes, name, created_at)
          VALUES (?, 'image', 'image/png', ?, ?, 1)`, `c/${channel.id}/media/voll-${String(index)}`, bytes, `voll-${String(index)}`);
      }
      const refused = async (): Promise<void> => {
        const response = await upload(channel, "neu.png");
        expect(response.status).toBe(413);
        expect(await response.json()).toEqual({ error: "media_limit" });
      };
      await refused();
      await call(channel, "DELETE", `/media/${String(media.id)}`);
      await refused();
      expect((await send(channel, "POST", `/media/${String(media.id)}/purge`, await purgeBody(channel, media.id as number))).status).toBe(204);
      await tick(channel);
      await uploaded(channel, "neu.png");
    });
  }
});

describe("Lautstärke eines Videos im Verlauf", () => {
  const volumeOf = async (channel: Channel, id: number): Promise<unknown> =>
    (await sql(channel, "SELECT volume FROM media WHERE id = ?", id))[0]!.volume;
  const newVideo = async (channel: Channel): Promise<number> => (await sql(channel,
    "INSERT INTO media (r2_key, kind, mime, bytes, duration_ms, name, created_at) VALUES (?, 'video', 'video/webm', 4, 5000, 'clip', 1) RETURNING id",
    `c/${channel.id}/media/clip`))[0]!.id as number;
  const newest = async (channel: Channel): Promise<Json> =>
    ((await call(channel, "GET", "/changes?limit=1")).entries as Json[])[0]!;
  const restore = async (channel: Channel, seq: unknown): Promise<void> => {
    const plan = await call(channel, "POST", "/changes/restore/plan", { seqs: [seq] });
    await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id: plan.plan_id });
  };

  it("steht als eigenes Feld im Eintrag und lässt sich zurückholen", async () => {
    const channel = await addChannel();
    const id = await newVideo(channel);
    await clearHistory(channel);
    await call(channel, "PATCH", `/media/${String(id)}`, { volume: 0.5 });
    const first = await newest(channel);
    expect(first).toMatchObject({ elements: [{ kind: "media", summary: { fields: ["volume"] } }] });
    await call(channel, "PATCH", `/media/${String(id)}`, { volume: 0 });

    await restore(channel, (await newest(channel)).seq);
    expect(await volumeOf(channel, id)).toBe(0.5);
    await restore(channel, first.seq);
    expect(await volumeOf(channel, id)).toBe(null);
  });

  it("lässt Stände aus Schema 19 lesbar und zurückholbar", async () => {
    const channel = await addChannel();
    const id = await newVideo(channel);
    await clearHistory(channel);
    await call(channel, "PATCH", `/media/${String(id)}`, { name: "neu" });
    // As schema 19 stored it: no such column.
    await sql(channel, "UPDATE change_element SET state_version = 19, before = json_remove(before, '$.volume')");
    const rename = await newest(channel);

    const plan = await call(channel, "POST", "/changes/restore/plan", { seqs: [rename.seq] });
    expect(plan.elements).toMatchObject([{ status: "full", issues: [] }]);
    await call(channel, "POST", "/changes/restore", { seqs: [rename.seq], plan_id: plan.plan_id });
    expect(await sql(channel, "SELECT name, volume FROM media WHERE id = ?", id)).toEqual([{ name: "clip", volume: null }]);
  });
});

describe("Gemessene Lautheit eines Videos", () => {
  const newVideo = async (channel: Channel): Promise<number> => (await sql(channel,
    "INSERT INTO media (r2_key, kind, mime, bytes, duration_ms, name, created_at) VALUES (?, 'video', 'video/webm', 4, 5000, 'clip', 1) RETURNING id",
    `c/${channel.id}/media/clip`))[0]!.id as number;
  const video = async (channel: Channel, id: number): Promise<Json> =>
    ((await call(channel, "GET", "/media")).media as Json[]).find((item) => item.id === id)!;
  const measure = async (channel: Channel, id: number): Promise<Json> => {
    const { url, trim_start_ms, trim_end_ms } = await video(channel, id);
    return { state: "ok", lufs: -20, url, trim_start_ms, trim_end_ms };
  };
  const restore = async (channel: Channel): Promise<void> => {
    const seq = ((await call(channel, "GET", "/changes?limit=1")).entries as Json[])[0]!.seq;
    const plan = await call(channel, "POST", "/changes/restore/plan", { seqs: [seq] });
    expect(plan.elements).toMatchObject([{ status: "full", issues: [] }]);
    await call(channel, "POST", "/changes/restore", { seqs: [seq], plan_id: plan.plan_id });
  };

  it("braucht wie das Ändern eines Mediums die Herkunft der Seite", async () => {
    const channel = await addChannel();
    const id = await newVideo(channel);
    const foreign = await handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}/media/${String(id)}/loudness`, {
      method: "PUT", headers: { cookie: channel.cookie, origin: "https://fremd.test", "content-type": "application/json" },
      body: JSON.stringify(await measure(channel, id)) }), testEnv);
    expect(foreign.status).toBe(403);
    expect((await video(channel, id)).loudness).toBeNull();
  });

  it("schreibt keinen Eintrag, kommt mit dem Zurückholen wieder und verfällt mit dem zurückgeholten Zuschnitt", async () => {
    const channel = await addChannel();
    const id = await newVideo(channel);
    await clearHistory(channel);
    await call(channel, "PUT", `/media/${String(id)}/loudness`, await measure(channel, id));
    expect(await history(channel)).toEqual([]);

    await call(channel, "DELETE", `/media/${String(id)}`);
    expect(await call(channel, "POST", `/media/${String(id)}/restore`)).toMatchObject({ loudness: { state: "ok", lufs: -20 } });

    await call(channel, "PATCH", `/media/${String(id)}`, { trim_start_ms: 1000, trim_end_ms: 4000 });
    await call(channel, "PUT", `/media/${String(id)}/loudness`, await measure(channel, id));
    await restore(channel);
    expect(await video(channel, id)).toMatchObject({ trim_start_ms: null, loudness: null });
  });
});
