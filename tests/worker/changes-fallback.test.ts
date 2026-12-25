import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface DirectoryRpc {
  touchUser(userId: string, login: string, now?: number): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }):
    Promise<{ ok: boolean; error?: string }>;
  setStatus(channelId: string, status: "active" | "suspended" | "invited"): Promise<{ ok: boolean }>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
}

interface ChannelRpc {
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  prepareSchema17ForTest(): Promise<void>;
  runMigrationsForTest(removeChatLockKey: boolean): Promise<void>;
  runAlarmForTest(): Promise<void>;
  ingest(type: string, version: string, messageId: string, ts: number, event: unknown, options?: unknown): Promise<string>;
}

interface Channel { id: string; cookie: string }
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const testEnv = env as unknown as WorkerEnvironment;
const stubs = new Set<ChannelAlarmStub>();
let sequence = 0;

const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;

function channelStub(id: string): ChannelRpc {
  const stub = env.CHANNEL.getByName(id);
  stubs.add(stub as unknown as ChannelAlarmStub);
  return stub as unknown as ChannelRpc;
}

async function addChannel(): Promise<Channel> {
  const id = uniqueTwitchId();
  sequence += 1;
  const login = `fallback_${sequence}`;
  const store = directory();
  await store.touchUser(id, login);
  await store.addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  const activated = await activateChannel(testEnv, id);
  if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  await channelStub(id).suppressAlarmsForTest(true);
  await store.storeIdentityToken(id, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  const cookie = (await createSessionCookie(testEnv.SESSION_KEY!, { uid: id, login, epoch: 0, exp: now + 86_400 }, now))
    .split(";")[0]!;
  return { id, cookie };
}

function api(channel: Channel, path: string, method = "GET", body?: unknown): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${path}`, {
    method, headers: { cookie: channel.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  }), testEnv);
}

async function apiJson(channel: Channel, path: string, method = "GET", body?: unknown, status = 200): Promise<Json> {
  const response = await api(channel, path, method, body);
  expect(response.status, `${method} ${path}: ${await response.clone().text()}`).toBe(status);
  return await response.json() as Json;
}

function sql(channel: Channel, query: string, ...bindings: SqlStorageValue[]): Promise<Json[]> {
  return runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) =>
    state.storage.sql.exec(query, ...bindings).toArray());
}

async function schemaVersion(channel: Channel): Promise<string> {
  return (await sql(channel, "SELECT value FROM kv WHERE key = 'schema_version'"))[0]!.value as string;
}

/** An own image with its file, as an upload leaves it. */
async function addMedia(channel: Channel, name: string, pending = 0): Promise<{ id: number; key: string }> {
  const key = `c/${channel.id}/media/${name}`;
  await env.MEDIA.put(key, "bild");
  const row = (await sql(channel, `INSERT INTO media (r2_key, kind, mime, bytes, name, created_at, pending_deletion)
    VALUES (?, 'image', 'image/png', 4, ?, ?, ?) RETURNING id`, key, name, Date.now(), pending))[0]!;
  return { id: row.id as number, key };
}

async function createAlert(channel: Channel, name: string): Promise<Json> {
  const { alerts } = await apiJson(channel, "/alerts");
  return apiJson(channel, "/alerts", "POST", { name, doc: alerts[0].doc, expected_revision: 0 }, 201);
}

function createRule(channel: Channel, name: string, alertId: number): Promise<Json> {
  return apiJson(channel, "/rules", "POST", {
    event_type: "channel.cheer", name, enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null,
    cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null, always_actions: [],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertId }] }], expected_revision: 0 }, 201);
}

const identity = (row: Json): Json => ({ expected_revision: row.revision, expected_record_id: row.record_id });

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

describe("fallback state on schema 17", () => {
  it("starts on schema 17 without migrating", async () => {
    const channel = await addChannel();
    await channelStub(channel.id).prepareSchema17ForTest();
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    expect(await schemaVersion(channel)).toBe("17");

    const alert = await createAlert(channel, "Rückfall-Alert");
    const saved = await apiJson(channel, `/alerts/${alert.id}`, "PUT",
      { name: "Rückfall-Alert neu", doc: alert.doc, ...identity(alert) });
    expect(saved.name).toBe("Rückfall-Alert neu");
    const rule = await createRule(channel, "Rückfall-Regel", alert.id);
    const event = fixtureFor("channel.cheer", { broadcasterId: channel.id, actorId: "viewer-fallback" });
    expect(await channelStub(channel.id).ingest("channel.cheer", "1", "fallback-event", Date.now(), event,
      { isTest: true })).toBe("accepted");
    expect(await sql(channel, "SELECT status, rule_id FROM event WHERE message_id = 'fallback-event'"))
      .toEqual([{ status: "queued", rule_id: rule.id }]);
    expect(await schemaVersion(channel)).toBe("17");
  });

  it("rejects schema 18", async () => {
    const channel = await addChannel();
    await channelStub(channel.id).prepareSchema17ForTest();
    await sql(channel, "UPDATE kv SET value = '18' WHERE key = 'schema_version'");
    // Caught inside the object: a rejected RPC call would also surface there as an unhandled error.
    const outcome = await runInDurableObject(env.CHANNEL.getByName(channel.id), async (instance: unknown) => {
      try {
        await (instance as ChannelRpc).runMigrationsForTest(false);
        return "migrated";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    });
    expect(outcome).toBe("invalid_schema_version");
    await sql(channel, "UPDATE kv SET value = '17' WHERE key = 'schema_version'");
  });

  it("moves media to the trash on schema 17", async () => {
    const channel = await addChannel();
    await channelStub(channel.id).prepareSchema17ForTest();
    const media = await addMedia(channel, "papierkorb.png");
    const before = Date.now();

    expect((await api(channel, `/media/${media.id}`, "DELETE", {})).status).toBe(204);
    expect(await env.MEDIA.head(media.key)).not.toBeNull();
    const [row] = await sql(channel, "SELECT pending_deletion, trashed_at FROM media WHERE id = ?", media.id);
    expect(row!.pending_deletion).toBe(1);
    expect(row!.trashed_at).toBeGreaterThanOrEqual(before);
    expect(row!.trashed_at).toBeLessThanOrEqual(Date.now());
    const listed = await apiJson(channel, "/media");
    expect(listed.media.some((item: Json) => item.id === media.id)).toBe(false);
    expect(listed.usage).toMatchObject({ count: 1, bytes: 4, deleting: 1 });

    const again = await api(channel, `/media/${media.id}`, "DELETE", {});
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "media_delete_pending" });
    expect(await sql(channel, "SELECT pending_deletion, trashed_at FROM media WHERE id = ?", media.id)).toEqual([row]);
  });

  it("still deletes the file and row of a medium on schema 16", async () => {
    const channel = await addChannel();
    const media = await addMedia(channel, "endgueltig.png");
    expect((await api(channel, `/media/${media.id}`, "DELETE", {})).status).toBe(204);
    expect(await env.MEDIA.head(media.key)).toBeNull();
    expect(await sql(channel, "SELECT id FROM media WHERE id = ?", media.id)).toEqual([]);
  });

  it("deletes nothing for good on schema 17", async () => {
    const channel = await addChannel();
    // A deletion that was interrupted before the upgrade has no trash time.
    const interrupted = await addMedia(channel, "unterbrochen.png", 1);
    const stub = channelStub(channel.id);
    await stub.prepareSchema17ForTest();
    const media = await addMedia(channel, "alt.png");
    expect((await api(channel, `/media/${media.id}`, "DELETE", {})).status).toBe(204);
    const rows = await sql(channel, "SELECT * FROM media WHERE pending_deletion = 1 ORDER BY id");
    expect(rows.map((row) => row.id)).toEqual([interrupted.id, media.id]);

    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    const later = Date.now() + 31 * 24 * 60 * 60_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    await stub.suppressAlarmsForTest(false);
    await stub.runAlarmForTest();
    await stub.suppressAlarmsForTest(true);
    // The tick reached its maintenance part.
    expect(Number((await sql(channel, "SELECT value FROM kv WHERE key = 'cleanup_next_at'"))[0]!.value))
      .toBeGreaterThan(later);
    vi.restoreAllMocks();

    expect(await sql(channel, "SELECT * FROM media WHERE pending_deletion = 1 ORDER BY id")).toEqual(rows);
    expect(await env.MEDIA.head(media.key)).not.toBeNull();
    expect(await env.MEDIA.head(interrupted.key)).not.toBeNull();
  });

  for (const version of [16, 17]) {
    it(`${version === 16 ? "deletes" : "locks deleting"} alert, rule, list and counter on schema ${version}`, async () => {
      const channel = await addChannel();
      const used = await createAlert(channel, "Verwendet");
      const alert = await createAlert(channel, "Unbenutzt");
      const rule = await createRule(channel, "Löschbar", used.id);
      const list = await apiJson(channel, "/lists", "POST", { name: "Gäste", expected_revision: 0 }, 201);
      const counter = await apiJson(channel, "/counters", "POST", { label: "Tode" }, 201);
      if (version === 17) await channelStub(channel.id).prepareSchema17ForTest();
      const snapshot = async (): Promise<Json[][]> => [
        await sql(channel, "SELECT * FROM alert ORDER BY id"), await sql(channel, "SELECT * FROM rule ORDER BY id"),
        await sql(channel, "SELECT * FROM user_list ORDER BY id"), await sql(channel, "SELECT * FROM counter ORDER BY name"),
        await sql(channel, "SELECT value FROM kv WHERE key = 'counter_name_tombstones'")
      ];
      const before = await snapshot();
      const targets: Array<[string, Json]> = [[`/alerts/${alert.id}`, identity(alert)], [`/rules/${rule.id}`, identity(rule)],
        [`/lists/${list.id}`, identity(list)], [`/counters/${counter.name}`, {}]];

      if (version === 16) {
        for (const [path, body] of targets) expect((await api(channel, path, "DELETE", body)).status, path).toBe(204);
        const after = await snapshot();
        for (const index of [0, 1, 2, 3]) expect(after[index]).toHaveLength(before[index]!.length - 1);
        return;
      }
      // The lock comes before every other check: missing records, stale revisions and records in use.
      for (const [path, body] of [...targets, ["/alerts/9999", {}], ["/rules/9999", {}], ["/lists/9999", {}],
        ["/counters/fehlt", {}], [`/alerts/${used.id}`, identity(used)], [`/alerts/${alert.id}`, {}]] as Array<[string, Json]>) {
        const response = await api(channel, path, "DELETE", body);
        expect(response.status, path).toBe(503);
        expect(await response.json(), path).toEqual({ error: "delete_locked" });
      }
      expect(await snapshot()).toEqual(before);
    });
  }
});
