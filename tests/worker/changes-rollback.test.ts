import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it } from "vitest";
import type { ChangeContext } from "../../src/channel/changes/context";
import { trashMedia } from "../../src/channel/changes/trash";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import { createSessionCookie, signLink } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { MEDIA_TRASH_RETENTION_MS } from "../../src/shared/changes";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

interface DirectoryRpc {
  touchUser(userId: string, login: string): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<{ ok: boolean }>;
  setStatus(channelId: string, status: "suspended"): Promise<{ ok: boolean }>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
}

type ChannelStub = ChannelAlarmStub & { suppressAlarmsForTest(suppress: boolean): Promise<void>; prepareSchema16ForTest(): Promise<void> };

const testEnv = env as unknown as WorkerEnvironment;
const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
const HOUR = 60 * 60 * 1000;
const MP4 = new Uint8Array([0, 0, 0, 8, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d]);
const id = uniqueTwitchId();
const stub = (): ChannelStub => env.CHANNEL.getByName(id) as unknown as ChannelStub;
let cookie = "";

function api(path: string, method = "GET", body?: Json | Uint8Array<ArrayBuffer>): Promise<Response> {
  const upload = body instanceof Uint8Array;
  return handleRequest(new Request(`https://alertwerk.test/api/c/${id}${path}`, { method, headers: { cookie,
    origin: "https://alertwerk.test", ...(upload ? { "content-type": "video/mp4", "content-length": String(body.byteLength),
      "x-aw-name": "clip.mp4" } : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: upload ? body : JSON.stringify(body) }) }), testEnv);
}

async function apiJson(path: string, method = "GET", body?: Json | Uint8Array<ArrayBuffer>): Promise<Json> {
  const response = await api(path, method, body);
  const text = await response.text();
  expect(response.ok, `${method} ${path}: ${text}`).toBe(true);
  return text ? JSON.parse(text) as Json : {};
}

function inChannel<T>(run: (sql: SqlStorage, changes: ChangeContext) => T): Promise<T> {
  return runInDurableObject(env.CHANNEL.getByName(id), (instance: unknown, state: DurableObjectState) =>
    run(state.storage.sql, (instance as { changeContext(): ChangeContext }).changeContext()));
}

const rows = (query: string): Promise<Json[]> => inChannel((sql) => sql.exec(query).toArray());

/**
 * The version before this one ran on the schema of this one and only knew that it is later than its own. Raising the
 * stored version gives this code the same view: deleting is locked and nothing is cleaned up.
 */
const setSchemaVersion = (version: number): Promise<void> => inChannel((sql) => {
  sql.exec("UPDATE kv SET value = ? WHERE key = 'schema_version'", String(version));
});

const identity = (row: Json): Json => ({ expected_revision: row.revision, expected_record_id: row.record_id });

afterEach(async () => {
  // Otherwise a later start of the object would fail.
  await setSchemaVersion(SCHEMA_VERSION);
  for (const channel of await directory().allChannels()) {
    if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
  }
  await cleanupWorkerTestEnvironment(new Set([stub()]), new Set(), new Set());
});

describe("Upgrade, Rückfall und erneutes Upgrade", () => {
  it("verliert nichts: beide Videos im Papierkorb, eines ohne Verweis zurückgeholt und abspielbar", async () => {
    const login = "rueckfall_verlauf";
    const { epoch } = await directory().touchUser(id, login);
    await directory().storeIdentityToken(id, "fixture-identity-token", Date.now());
    await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
    expect(await activateChannel(testEnv, id)).toMatchObject({ ok: true });
    const now = Math.floor(Date.now() / 1_000);
    cookie = (await createSessionCookie(testEnv.SESSION_KEY!, { uid: id, login, epoch, exp: now + 86_400 }, now)).split(";")[0]!;

    // The upgrade from the schema before the history.
    await stub().suppressAlarmsForTest(true);
    await stub().prepareSchema16ForTest();
    await evictDurableObject(env.CHANNEL.getByName(id));
    await stub().suppressAlarmsForTest(true);
    expect(await rows("SELECT value FROM kv WHERE key = 'schema_version'")).toEqual([{ value: String(SCHEMA_VERSION) }]);

    // With history: an alert with the first video is deleted, another one with its rule stays. Nothing names the second.
    const used = await apiJson("/media", "POST", MP4.slice());
    const unused = await apiJson("/media", "POST", MP4.slice());
    const starter = (await apiJson("/alerts")).alerts[0].doc as Json;
    const doc = { ...starter, layers: [...starter.layers, { id: "clip", type: "video", name: "clip", x: 0, y: 0, w: 10, h: 10,
      z: 0, opacity: 1, states: ["normal"], enter: { type: "none", delay_ms: 0, duration_ms: 0 },
      exit: { type: "none", delay_ms: 0, duration_ms: 0 }, media_id: used.id, fit: "contain", audio: false, loop: false }] };
    const gone = await apiJson("/alerts", "POST", { name: "Gelöscht", doc, expected_revision: 0 });
    await apiJson(`/alerts/${String(gone.id)}`, "DELETE", identity(gone));
    const alert = await apiJson("/alerts", "POST", { name: "Bleibt", doc: starter, expected_revision: 0 });
    const other = await apiJson("/alerts", "POST", { name: "Bleibt auch", doc: starter, expected_revision: 0 });
    const choice = (alertId: number, weight: number): Json => ({ weight_pct: weight, actions: [{ type: "alert", alert_id: alertId }] });
    const ruleBody = { event_type: "channel.cheer", name: "Bleibt", enabled: true, priority: 0, conditions: { v: 1, all: [] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null, always_actions: [] };
    const rule = await apiJson("/rules", "POST", { ...ruleBody, choices: [choice(alert.id, 60), choice(other.id, 40)], expected_revision: 0 });

    const history = async (): Promise<Json[][]> => [await rows("SELECT * FROM change_entry ORDER BY seq"),
      await rows("SELECT * FROM change_element ORDER BY id")];
    const configuration = async (): Promise<Json[][]> => [await rows("SELECT * FROM alert ORDER BY id"), await rows("SELECT * FROM rule ORDER BY id")];
    const [historyBefore, configurationBefore] = [await history(), await configuration()];
    const token = await signLink(testEnv.LINK_KEY!, id, "o", 0);
    const keys = Object.fromEntries((await rows("SELECT id, r2_key FROM media")).map((row) => [row.id, row.r2_key as string]));
    const statuses = async (medium: Json): Promise<number[]> => {
      const url = `https://alertwerk.test/media/${encodeURIComponent(keys[medium.id]!)}`;
      const responses = [await handleRequest(new Request(url, { headers: { cookie } }), testEnv),
        await handleRequest(new Request(`${url}?t=${encodeURIComponent(token)}`), testEnv)];
      return Promise.all(responses.map(async (response) => {
        const body = new Uint8Array(await response.arrayBuffer());
        if (response.ok) expect(body).toEqual(MP4);
        return response.status;
      }));
    };
    for (const medium of [used, unused]) expect(await statuses(medium)).toEqual([200, 200]);

    // Fallback. That version deletes a medium with exactly this call and writes no entry.
    await setSchemaVersion(SCHEMA_VERSION + 1);
    const deletedAt = { [used.id]: Date.now() - 50 * HOUR, [unused.id]: Date.now() - 49 * HOUR };
    for (const medium of [used, unused]) await inChannel((_sql, changes) => { trashMedia(changes, medium.id, deletedAt[medium.id]!); });
    for (const [method, path, body] of [
      ["DELETE", `/alerts/${String(alert.id)}`, identity(alert)], ["DELETE", `/rules/${String(rule.id)}`, identity(rule)],
      ["PUT", `/rules/${String(rule.id)}`, { ...ruleBody, choices: [choice(alert.id, 100)], ...identity(rule) }]
    ] as const) {
      const response = await api(path, method, body);
      expect([response.status, await response.json()], `${method} ${path}`).toEqual([503, { error: "delete_locked" }]);
    }
    expect(await history()).toEqual(historyBefore);

    // The upgrade again: the object starts anew on its own schema.
    await setSchemaVersion(SCHEMA_VERSION);
    await evictDurableObject(env.CHANNEL.getByName(id));
    await stub().suppressAlarmsForTest(true);

    const unknown = { kind: "unknown", id: null, login: null, role: null };
    const { media } = await apiJson("/media/trash");
    expect(media).toMatchObject([unused, used].map((medium) => ({ id: medium.id, trashed_at: deletedAt[medium.id],
      expires_at: deletedAt[medium.id]! + MEDIA_TRASH_RETENTION_MS, actor: unknown })));
    expect(media).toHaveLength(2);
    expect(await configuration()).toEqual(configurationBefore);
    const [entries, elements] = await history();
    expect(entries!.slice(0, historyBefore[0]!.length)).toEqual(historyBefore[0]);
    expect(elements!.slice(0, historyBefore[1]!.length)).toEqual(historyBefore[1]);
    const added = entries!.slice(historyBefore[0]!.length);
    expect(added).toMatchObject([used, unused].map((medium) => ({ action: "delete", actor_kind: "unknown", reason: "fallback",
      at: deletedAt[medium.id] })));
    expect(added).toHaveLength(2);

    for (const medium of [used, unused]) expect(await statuses(medium)).toEqual([404, 404]);
    await apiJson(`/media/${String(unused.id)}/restore`, "POST", {});
    expect(await statuses(unused)).toEqual([200, 200]);
    expect(await statuses(used)).toEqual([404, 404]);
    expect((await apiJson("/media/trash")).media.map((item: Json) => item.id)).toEqual([used.id]);
    expect(((await apiJson("/media")).media as Json[]).some((item) => item.id === unused.id)).toBe(true);

    // Another start adds nothing for the one still in the trash.
    const settled = await history();
    await evictDurableObject(env.CHANNEL.getByName(id));
    await stub().suppressAlarmsForTest(true);
    expect(await history()).toEqual(settled);
  });
});
