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
  await directory().storeIdentityToken(id, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  const cookie = (await createSessionCookie(testEnv.SESSION_KEY!, { uid: id, login, epoch, exp: now + 86_400 }, now))
    .split(";")[0]!;
  return { id, login, cookie };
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
    it(`Abbruch nach dem Put ${moment}: weder Zeile noch Eintrag noch Datei`, async () => {
      const channel = await addChannel();
      await clearHistory(channel);
      await breakTable(channel, table);
      expect((await upload(channel)).status).toBe(500);
      await repair(channel);
      expect(await sql(channel, "SELECT * FROM media WHERE r2_key NOT LIKE 'default/%'")).toEqual([]);
      expect(await history(channel)).toEqual([]);
      expect(await files(channel)).toEqual([]);
      expect(await sql(channel, "SELECT * FROM media_upload_reservation")).toEqual([]);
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
