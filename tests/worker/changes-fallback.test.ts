import { env, evictDurableObject, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alertReferences, losesReferences, ruleReferences } from "../../src/channel/changes/references";
import { raiseRevisionHighWater, nextRestoredRevision } from "../../src/channel/changes/revision";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import { channelRequest, isRollbackRequest } from "../../src/channel-request";
import { createSessionCookie, signLink } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import type { ChangeActor } from "../../src/shared/changes";
import { actorHeaders, testActor } from "./actor";
import { alertInFirstScene, widgetInFirstScene } from "./first-scene";
import { openOverlay, sockets, type Rpc } from "./restore-fixtures";
import { leaveSchema19, raiseToSchema19 } from "./schema-19";
import { uniqueTwitchId } from "./test-ids";
import { LOCAL_CHAT } from "./widget-fixtures";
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
  prepareSchema16ForTest(): Promise<void>;
  prepareSchema17ForTest(): Promise<void>;
  runMigrationsForTest(removeChatLockKey: boolean): Promise<void>;
  runAlarmForTest(): Promise<void>;
  ingest(type: string, version: string, messageId: string, ts: number, event: unknown, options?: unknown): Promise<string>;
  exportConfig(): Promise<{ status: number; json: string }>;
  importConfig(body: Json, allowMissing: boolean, actor: ChangeActor): Promise<{ status: number; json: string }>;
  processQueuedAlertForTest(): Promise<void>;
  setEventSubSyncStatus(status: unknown): Promise<void>;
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

const onLaterSchema = new Set<Channel>();
const onSchema19 = new Set<Channel>();

/**
 * As if a later version had migrated the channel and this state ran after a rollback. Only the version is raised, under the
 * running object; `raiseToSchema19` adds the tables as well.
 */
async function simulateLaterSchema(channel: Channel): Promise<void> {
  onLaterSchema.add(channel);
  await sql(channel, "UPDATE kv SET value = ? WHERE key = 'schema_version'", String(SCHEMA_VERSION + 1));
}

async function goToSchema19(channel: Channel): Promise<void> {
  onSchema19.add(channel);
  await raiseToSchema19(env.CHANNEL.getByName(channel.id));
}

/** Everything that schema 19 adds, with its rows. */
async function schema19Tables(channel: Channel): Promise<Json[][]> {
  return [await sql(channel, "SELECT * FROM overlay ORDER BY id"),
    await sql(channel, "SELECT * FROM overlay_alert ORDER BY overlay, alert_record_id"),
    await sql(channel, "SELECT * FROM widget_live_overlay ORDER BY widget_id, overlay")];
}

async function showNewWidget(channel: Channel): Promise<Json> {
  // Without a subscription for the chat, as in local operation, so that the widget can be shown.
  await channelStub(channel.id).setEventSubSyncStatus(LOCAL_CHAT);
  const widget = await widgetInFirstScene(channel.id, await apiJson(channel, "/widgets", "POST", { kind: "hot_words", name: "Wörter" }, 201));
  expect((await api(channel, `/widgets/${widget.id}/show`, "POST", {})).status).toBe(204);
  return widget;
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
  return alertInFirstScene(channel.id, await apiJson(channel, "/alerts", "POST", { name, doc: alerts[0].doc, expected_revision: 0 }, 201));
}

function createRule(channel: Channel, name: string, alertId: number): Promise<Json> {
  return apiJson(channel, "/rules", "POST", {
    event_type: "channel.cheer", name, enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null,
    cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null, always_actions: [],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertId }] }], expected_revision: 0 }, 201);
}

const identity = (row: Json): Json => ({ expected_revision: row.revision, expected_record_id: row.record_id });

async function highWater(channel: Channel): Promise<number | null> {
  const [row] = await sql(channel, "SELECT value FROM kv WHERE key = 'revision_high_water'");
  return row ? Number(row.value) : null;
}

/** Sends a request as the Worker would, but catches the error inside the object. */
function deleteInObject(channel: Channel, path: string, body: Json): Promise<string> {
  return runInDurableObject(env.CHANNEL.getByName(channel.id), async (instance: unknown) => {
    try {
      const response = await (instance as { fetch(request: Request): Promise<Response> }).fetch(
        new Request(`https://channel.internal${path}`, { method: "DELETE", body: JSON.stringify(body),
          headers: { ...actorHeaders(), "content-type": "application/json" } }));
      return String(response.status);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });
}

/** The environment of a Worker whose Directory loses the chat slot between reserving and committing it. */
function environmentLosingChatSlot(): WorkerEnvironment {
  const real = directory() as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const stub = new Proxy({}, { get: (_target, name: string) => name === "commitChatSlotReservation"
    ? async () => false : (...args: unknown[]) => real[name]!(...args) });
  return { ...testEnv, DIRECTORY: { getByName: () => stub } } as unknown as WorkerEnvironment;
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
  for (const channel of onSchema19) await leaveSchema19(env.CHANNEL.getByName(channel.id));
  onSchema19.clear();
  // No channel is left behind on a later schema.
  for (const channel of onLaterSchema) {
    await sql(channel, "UPDATE kv SET value = ? WHERE key = 'schema_version'", String(SCHEMA_VERSION));
  }
  onLaterSchema.clear();
  await suspendActiveChannels();
  await cleanupWorkerTestEnvironment(stubs, new Set(), sockets);
});

describe("schema 17 and the fallback from a later schema", () => {
  it("starts on schema 18 without migrating", async () => {
    const channel = await addChannel();
    await channelStub(channel.id).prepareSchema17ForTest();
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    expect(await schemaVersion(channel)).toBe("22");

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
    expect(await schemaVersion(channel)).toBe("22");
  });

  it("startet auf Schema 19 neu, ohne zu migrieren", async () => {
    const channel = await addChannel();
    const alert = await createAlert(channel, "Vor dem Rückfall");
    await createRule(channel, "Regel", alert.id);
    await showNewWidget(channel);
    await goToSchema19(channel);
    await sql(channel, `INSERT INTO overlay (record_id, name, w, h, link_id, updated_at)
      VALUES ('record-zweite', 'Zweite', 1280, 720, 'link-zweite', 1)`);
    await sql(channel, `INSERT INTO overlay_alert (overlay, alert_record_id, x, y, sw, "on")
      SELECT 'record-zweite', record_id, 1, 2, 3, 1 FROM alert WHERE id = ?`, alert.id);
    const before = await schema19Tables(channel);
    // Of the alerts one row each in the first scene, and the one above.
    const count = (await sql(channel, "SELECT COUNT(*) AS count FROM alert"))[0]!.count as number;
    expect(before.map((rows) => rows.length)).toEqual([1, count + 1, 1]);

    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    const { alerts } = await apiJson(channel, "/alerts");

    expect((alerts as Json[]).map((item) => item.id)).toContain(alert.id);
    expect(await schemaVersion(channel)).toBe("22");
    expect(await schema19Tables(channel)).toEqual(before);
  });

  it("spielt auf Schema 19 einen in main ausgeschalteten Alert erst wieder, wenn er an ist", async () => {
    const channel = await addChannel();
    const stub = channelStub(channel.id);
    const alert = await createAlert(channel, "In main aus");
    await createRule(channel, "Regel", alert.id);
    const overlay = await openOverlay({ ...channel, login: "", rpc: env.CHANNEL.getByName(channel.id) as unknown as Rpc });
    const delivered = (): Json[] => overlay.messages.filter((message) => message.t === "alert");
    const play = async (messageId: string): Promise<Json> => {
      const count = delivered().length;
      const event = fixtureFor("channel.cheer", { broadcasterId: channel.id, actorId: "viewer-fallback" });
      expect(await stub.ingest("channel.cheer", "1", messageId, Date.now(), event, { isTest: true })).toBe("accepted");
      await stub.processQueuedAlertForTest();
      await vi.waitFor(() => expect(delivered()).toHaveLength(count + 1));
      const message = delivered()[count]!;
      for (const t of ["started", "done"]) {
        overlay.socket.send(JSON.stringify({ t, id: message.id, delivery_id: message.delivery_id, reason: "ok" }));
      }
      await vi.waitFor(async () => expect(await sql(channel, "SELECT status FROM event WHERE message_id = ?", messageId))
        .toEqual([{ status: "done" }]));
      return message;
    };
    const onEighteen = await play("on-schema-18");
    await goToSchema19(channel);
    await sql(channel, `INSERT OR REPLACE INTO overlay_alert (overlay, alert_record_id, "on")
      SELECT 'main', record_id, 0 FROM alert WHERE id = ?`, alert.id);

    const waiting = fixtureFor("channel.cheer", { broadcasterId: channel.id, actorId: "viewer-fallback" });
    expect(await stub.ingest("channel.cheer", "1", "off", Date.now(), waiting, { isTest: true })).toBe("accepted");
    await stub.processQueuedAlertForTest();
    expect(await sql(channel, "SELECT status, render ->> '$.reason' AS reason FROM event WHERE message_id = 'off'"))
      .toEqual([{ status: "expired", reason: "no_scene" }]);
    expect(delivered()).toHaveLength(1);
    await sql(channel, "DELETE FROM event WHERE message_id = 'off'");
    await sql(channel, `UPDATE overlay_alert SET "on" = 1`);
    const onNineteen = await play("on-schema-19");

    expect(onNineteen.scene).toEqual(onEighteen.scene);
    expect(delivered()).toHaveLength(2);
  });

  it("läuft auf Schema 19 im Alarm durch", async () => {
    const channel = await addChannel();
    const stub = channelStub(channel.id);
    await showNewWidget(channel);
    await goToSchema19(channel);
    await evictDurableObject(env.CHANNEL.getByName(channel.id));
    // The start itself hides what is due, so the widget only becomes due after it.
    await apiJson(channel, "/alerts");
    expect(await sql(channel, "SELECT widget_id FROM widget_live")).toHaveLength(1);

    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    const later = Date.now() + 31 * 24 * 60 * 60_000;
    vi.spyOn(Date, "now").mockReturnValue(later);
    await stub.suppressAlarmsForTest(false);
    await stub.runAlarmForTest();
    await stub.suppressAlarmsForTest(true);
    vi.restoreAllMocks();

    expect(Number((await sql(channel, "SELECT value FROM kv WHERE key = 'cleanup_next_at'"))[0]!.value))
      .toBeGreaterThan(later);
    expect(await sql(channel, "SELECT widget_id FROM widget_live")).toEqual([]);
    expect(await schemaVersion(channel)).toBe("22");
  });

  it("rejects schema 24", async () => {
    const channel = await addChannel();
    await channelStub(channel.id).prepareSchema17ForTest();
    await sql(channel, "UPDATE kv SET value = '24' WHERE key = 'schema_version'");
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
    await sql(channel, "UPDATE kv SET value = '22' WHERE key = 'schema_version'");
  });

  it("loses nothing while the history of a later version is out of reach", async () => {
    const channel = await addChannel();
    const stub = channelStub(channel.id);
    const videos = [await addMedia(channel, "aktiv.mp4"), await addMedia(channel, "ohne-verweis.mp4")];
    await sql(channel, "UPDATE media SET kind = 'video', mime = 'video/mp4'");

    // The later version deleted an alert that showed the first video.
    const gone = await createAlert(channel, "Gelöscht");
    const doc = { ...gone.doc, layers: [...gone.doc.layers, { id: "clip", type: "video", name: "clip", x: 0, y: 0, w: 10,
      h: 10, z: 0, opacity: 1, states: ["normal"], enter: { type: "none", delay_ms: 0, duration_ms: 0 },
      exit: { type: "none", delay_ms: 0, duration_ms: 0 }, media_id: videos[0]!.id, fit: "contain", audio: false,
      loop: false }] };
    const saved = await apiJson(channel, `/alerts/${gone.id}`, "PUT", { name: gone.name, doc, ...identity(gone) });
    const [goneRow] = await sql(channel, "SELECT * FROM alert WHERE id = ?", gone.id);
    expect((await api(channel, `/alerts/${gone.id}`, "DELETE", identity(saved))).status).toBe(204);

    const alert = await createAlert(channel, "Bleibt");
    const other = await createAlert(channel, "Zweite Variante");
    const rule = await apiJson(channel, "/rules", "POST", {
      event_type: "channel.cheer", name: "Bleibt", enabled: true, priority: 0, conditions: { v: 1, all: [] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null, always_actions: [],
      choices: [{ weight_pct: 60, actions: [{ type: "alert", alert_id: alert.id }] },
        { weight_pct: 40, actions: [{ type: "alert", alert_id: other.id }] }], expected_revision: 0 }, 201);

    await simulateLaterSchema(channel);
    const now = Date.now();
    await sql(channel, `INSERT INTO change_entry (seq, at, expires_at, actor_kind, action)
      VALUES (1000, ?, ?, 'unknown', 'delete')`, now, now + 90 * 24 * 60 * 60_000);
    await sql(channel, `INSERT INTO change_element (seq, element_kind, element_key, element_name, summary, state_version,
      before, guarded) VALUES (1000, 'alert', ?, 'Gelöscht', '{}', 17, ?, 1)`, String(gone.id), JSON.stringify(goneRow));
    const history = async (): Promise<Json[][]> => [await sql(channel, "SELECT * FROM change_entry ORDER BY seq"),
      await sql(channel, "SELECT * FROM change_element ORDER BY id")];
    const configuration = async (): Promise<Json[][]> => [await sql(channel, "SELECT * FROM alert ORDER BY id"),
      await sql(channel, "SELECT * FROM rule ORDER BY id")];
    const historyBefore = await history();
    const configurationBefore = await configuration();

    const token = await signLink(testEnv.LINK_KEY!, channel.id, "o", 0);
    const fetchStatus = async (key: string): Promise<number[]> => {
      const url = `https://alertwerk.test/media/${encodeURIComponent(key)}`;
      const responses = [
        await handleRequest(new Request(`${url}?t=${encodeURIComponent(token)}`), testEnv),
        await handleRequest(new Request(url, { headers: { cookie: channel.cookie } }), testEnv)];
      for (const response of responses) await response.arrayBuffer();
      return responses.map((response) => response.status);
    };
    for (const { key } of videos) expect(await fetchStatus(key)).toEqual([200, 200]);

    for (const { id } of videos) expect((await api(channel, `/media/${id}`, "DELETE", {})).status).toBe(204);
    for (const [path, body] of [[`/alerts/${alert.id}`, identity(alert)], [`/rules/${rule.id}`, identity(rule)]] as const) {
      const response = await api(channel, path, "DELETE", body);
      expect(await response.json(), path).toEqual({ error: "delete_locked" });
      expect(response.status, path).toBe(503);
    }
    const { rules } = await apiJson(channel, "/rules?event_type=channel.cheer");
    const current = (rules as Json[]).find((item) => item.id === rule.id)!;
    const edit = await api(channel, `/rules/${rule.id}`, "PUT", { event_type: current.event_type, name: current.name,
      enabled: true, priority: 0, conditions: current.conditions, text_override: null, cooldown_s: 0,
      cooldown_scope: "rule", tts_user_text: null, always_actions: [],
      choices: [{ ...current.choices[0], weight_pct: 100 }], ...identity(current) });
    expect(await edit.json()).toEqual({ error: "delete_locked" });
    expect(edit.status).toBe(503);
    const exported = JSON.parse((await stub.exportConfig()).json) as Json;
    const imported = await stub.importConfig(exported, true, testActor);
    expect(imported.status, imported.json).toBe(503);
    expect(JSON.parse(imported.json)).toEqual({ error: "delete_locked" });

    for (const { id, key } of videos) {
      const [row] = await sql(channel, "SELECT pending_deletion, trashed_at FROM media WHERE id = ?", id);
      expect(row!.pending_deletion).toBe(1);
      expect(row!.trashed_at).toBeGreaterThanOrEqual(now);
      expect(await env.MEDIA.head(key)).not.toBeNull();
      expect(await fetchStatus(key)).toEqual([404, 404]);
    }
    expect(await configuration()).toEqual(configurationBefore);
    // Nothing of the history is touched. The media deletions add their entries, which keeps the next start from adding
    // them a second time.
    const [entries, elements] = await history();
    expect(entries!.slice(0, historyBefore[0]!.length)).toEqual(historyBefore[0]);
    expect(elements!.slice(0, historyBefore[1]!.length)).toEqual(historyBefore[1]);
    const added = entries!.slice(historyBefore[0]!.length);
    expect(added).toMatchObject(videos.map(() => ({ action: "delete", actor_kind: "user", actor_id: channel.id })));
    expect(elements!.slice(historyBefore[1]!.length)).toMatchObject(videos.map(({ id }, index) =>
      ({ seq: added[index]!.seq, element_kind: "media", element_key: String(id) })));
    expect(added).toHaveLength(videos.length);
  });

  it("moves media to the trash on schema 18", async () => {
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
    expect(listed.usage).toMatchObject({ count: 1, bytes: 4, deleting: 0, trashed: { count: 1, bytes: 4 } });

    const again = await api(channel, `/media/${media.id}`, "DELETE", {});
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: "media_delete_pending" });
    expect(await sql(channel, "SELECT pending_deletion, trashed_at FROM media WHERE id = ?", media.id)).toEqual([row]);
  });

  it("deletes nothing for good on a later schema", async () => {
    const channel = await addChannel();
    // A deletion that was interrupted before the upgrade has no trash time.
    const interrupted = await addMedia(channel, "unterbrochen.png", 1);
    const stub = channelStub(channel.id);
    await simulateLaterSchema(channel);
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

  for (const later of [false, true]) {
    it(`${later ? "locks deleting" : "deletes"} alert, rule, list and counter on ${later ? "a later" : "the own"} schema`, async () => {
      const channel = await addChannel();
      const used = await createAlert(channel, "Verwendet");
      const alert = await createAlert(channel, "Unbenutzt");
      const rule = await createRule(channel, "Löschbar", used.id);
      const list = await apiJson(channel, "/lists", "POST", { name: "Gäste", expected_revision: 0 }, 201);
      const counter = await apiJson(channel, "/counters", "POST", { label: "Tode" }, 201);
      if (later) await simulateLaterSchema(channel);
      const snapshot = async (): Promise<Json[][]> => [
        await sql(channel, "SELECT * FROM alert ORDER BY id"), await sql(channel, "SELECT * FROM rule ORDER BY id"),
        await sql(channel, "SELECT * FROM user_list ORDER BY id"), await sql(channel, "SELECT * FROM counter ORDER BY name"),
        await sql(channel, "SELECT value FROM kv WHERE key = 'counter_name_tombstones'")
      ];
      const before = await snapshot();
      const targets: Array<[string, Json]> = [[`/alerts/${alert.id}`, identity(alert)], [`/rules/${rule.id}`, identity(rule)],
        [`/lists/${list.id}`, identity(list)], [`/counters/${counter.name}`, {}]];

      if (!later) {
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

  it("applies the given method to a passed-on client request", async () => {
    const source = new Request("https://alertwerk.test/x", { method: "POST", body: "inhalt",
      headers: { "x-alertwerk-origin": "rollback" } });
    const request = channelRequest("/rules/1", source, { method: "PUT" });
    expect(request.method).toBe("PUT");
    expect(await request.text()).toBe("inhalt");
    expect(isRollbackRequest(request)).toBe(false);
  });

  it("ignores an origin header sent by the client", async () => {
    const channel = await addChannel();
    const used = await createAlert(channel, "Verwendet");
    const alert = await createAlert(channel, "Unbenutzt");
    const rule = await createRule(channel, "Löschbar", used.id);
    const list = await apiJson(channel, "/lists", "POST", { name: "Gäste", expected_revision: 0 }, 201);
    const counter = await apiJson(channel, "/counters", "POST", { label: "Tode" }, 201);
    await simulateLaterSchema(channel);
    for (const [path, body] of [[`/alerts/${alert.id}`, identity(alert)], [`/rules/${rule.id}`, identity(rule)],
      [`/lists/${list.id}`, identity(list)], [`/counters/${counter.name}`, {}]] as Array<[string, Json]>) {
      const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${path}`, {
        method: "DELETE", body: JSON.stringify(body), headers: { cookie: channel.cookie,
          origin: "https://alertwerk.test", "content-type": "application/json", "x-alertwerk-origin": "rollback" }
      }), testEnv);
      expect(response.status, path).toBe(503);
      expect(await response.json(), path).toEqual({ error: "delete_locked" });
    }
    expect(await sql(channel, "SELECT id FROM rule WHERE id = ?", rule.id)).toHaveLength(1);
  });

  it("still takes back a new chat rule without a chat slot on a later schema", async () => {
    const channel = await addChannel();
    await simulateLaterSchema(channel);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    const before = await sql(channel, "SELECT id FROM rule ORDER BY id");
    const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}/rules`, {
      method: "POST", headers: { cookie: channel.cookie, origin: "https://alertwerk.test",
        "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.chat.message", name: "Ohne Platz", enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5, cooldown_scope: "rule",
        always_actions: [{ type: "chat_reply", mode: "fixed", text: "Danke" }], choices: [], expected_revision: 0 })
    }), environmentLosingChatSlot());
    expect(response.status, await response.clone().text()).toBe(409);
    expect(await response.json()).toMatchObject({ fields: [{ code: "chat_capacity" }] });
    expect(await sql(channel, "SELECT id FROM rule ORDER BY id")).toEqual(before);
  });
});

describe("revision high water", () => {
  const tables = { alerts: "alert", rules: "rule", lists: "user_list" } as const;

  it("raises the revision high water to the deleted record, never below", async () => {
    const channel = await addChannel();
    const used = await createAlert(channel, "Verwendet");
    const create: Record<keyof typeof tables, () => Promise<Json>> = {
      alerts: () => createAlert(channel, "Unbenutzt"),
      rules: () => createRule(channel, "Löschbar", used.id),
      lists: () => apiJson(channel, "/lists", "POST", { name: "Gäste", expected_revision: 0 }, 201)
    };
    expect(await highWater(channel)).toBeNull();
    let expected = 0;
    for (const [path, table] of Object.entries(tables) as Array<[keyof typeof tables, string]>) {
      const record = await create[path]();
      const revision = expected + 5;
      await sql(channel, `UPDATE ${table} SET revision = ? WHERE id = ?`, revision, record.id);
      expect((await api(channel, `/${path}/${record.id}`, "DELETE", identity({ ...record, revision }))).status).toBe(204);
      expected = revision;
      expect(await highWater(channel), path).toBe(expected);
    }
    const low = await create.alerts();
    expect((await api(channel, `/alerts/${low.id}`, "DELETE", identity(low))).status).toBe(204);
    expect(await highWater(channel)).toBe(expected);
  });

  it("leaves the high water alone when deleting fails", async () => {
    const channel = await addChannel();
    const used = await createAlert(channel, "Verwendet");
    const records: Array<[string, string, Json]> = [
      ["alerts", "alert", await createAlert(channel, "Unbenutzt")],
      ["rules", "rule", await createRule(channel, "Bleibt", used.id)],
      ["lists", "user_list", await apiJson(channel, "/lists", "POST", { name: "Gäste", expected_revision: 0 }, 201)]];
    for (const [path, table, record] of records) {
      await sql(channel, `CREATE TRIGGER block_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'blocked'); END`);
      expect(await deleteInObject(channel, `/${path}/${record.id}`, identity(record))).toContain("blocked");
      await sql(channel, "DROP TRIGGER block_delete");
      expect(await highWater(channel), path).toBeNull();
    }
  });

  it("raises the high water to the highest revision an import replaces", async () => {
    const channel = await addChannel();
    const stub = channelStub(channel.id);
    const alert = await createAlert(channel, "Alt");
    await createRule(channel, "Alte Regel", alert.id);
    await apiJson(channel, "/lists", "POST", { name: "Gäste", expected_revision: 0 }, 201);
    const exported = JSON.parse((await stub.exportConfig()).json) as Json;
    const tableNames = Object.values(tables);
    /** Gives one record of `top` the highest revision; every other record stays far below. */
    const raise = async (top: string, revision: number): Promise<void> => {
      for (const table of tableNames) await sql(channel, `UPDATE ${table} SET revision = 2`);
      await sql(channel, `UPDATE ${top} SET revision = ? WHERE id = (SELECT MAX(id) FROM ${top})`, revision);
    };
    await raise("alert", 9);

    const rejected = await stub.importConfig({ ...exported, alerts: "nein" }, true, testActor);
    expect(rejected.status).toBe(400);
    // Fails inside the transaction: the rule points at an alert the file does not contain.
    const aborted = await stub.importConfig({ ...exported, alerts: [] }, true, testActor);
    expect(aborted.status, aborted.json).toBe(400);
    expect(JSON.parse(aborted.json)).toMatchObject({ error: "validation_failed",
      fields: expect.arrayContaining([expect.objectContaining({ code: "alert_reference" })]) });
    expect(await highWater(channel)).toBeNull();

    for (const [index, table] of tableNames.entries()) {
      const revision = 9 + index * 10;
      await raise(table, revision);
      const imported = await stub.importConfig(exported, true, testActor);
      expect(imported.status, imported.json).toBe(200);
      // The imported records take the next one.
      expect(await highWater(channel), table).toBe(revision + 1);
    }
  });

  it("numbers restored records above the high water", () => {
    const kv = new Map<string, string>();
    const ctx = { readKv: (key: string) => kv.get(key) ?? null,
      writeKv: (key: string, value: string) => { kv.set(key, value); } };
    raiseRevisionHighWater(ctx, 7);
    raiseRevisionHighWater(ctx, 3);
    expect(nextRestoredRevision(ctx)).toBe(8);
    expect(nextRestoredRevision(ctx)).toBe(9);
    expect(kv.get("revision_high_water")).toBe("9");
  });
});

describe("references on a later schema", () => {
  interface Setup { channel: Channel; a: Json; b: Json; list: Json; other: Json; rule: Json }

  const alertAction = (alert: Json): Json => ({ type: "alert", alert_id: alert.id });
  const listCondition = (list: Json, op = "in_list"): Json =>
    ({ field: "twitch.user_id", op, value: { list_id: list.id } });
  const cloneOf = (value: Json): Json => structuredClone(value);

  /** A rule with every kind of reference. */
  async function setup(later = true): Promise<Setup> {
    const channel = await addChannel();
    const a = await createAlert(channel, "Alert A");
    const b = await createAlert(channel, "Alert B");
    const list = await apiJson(channel, "/lists", "POST", { name: "Gäste", expected_revision: 0 }, 201);
    const other = await apiJson(channel, "/lists", "POST", { name: "Andere", expected_revision: 0 }, 201);
    const target = await apiJson(channel, "/webhook-targets", "POST",
      { name: "Ziel", url: "https://discord.com/api/webhooks/1234/abcdefghijklmnopqrstuvwxyz" }, 201);
    const rule = await apiJson(channel, "/rules", "POST", {
      event_type: "channel.cheer", name: "Alles", enabled: true, priority: 0, text_override: null, cooldown_s: 0,
      cooldown_scope: "rule", tts_user_text: null,
      conditions: { v: 1, all: [{ field: "twitch.bits", op: "gte", value: 5 }, listCondition(list)] },
      always_actions: [{ type: "counter", counter: "tode", delta: 1 }, { type: "ignore", count_as: "still" },
        { type: "webhook", target_id: target.target_id, template: "Hallo" },
        { type: "chat_reply", mode: "fixed", text: "Danke" }],
      choices: [
        { weight_pct: 40, actions: [alertAction(a)] }, { weight_pct: 30, actions: [alertAction(a)] },
        { weight_pct: 20, actions: [alertAction(b), { type: "counter", counter: "tode", delta: 1 }] },
        { weight_pct: 10, actions: [{ type: "topfi", fallback_alert_id: a.id }] }
      ], expected_revision: 0 }, 201);
    if (later) await simulateLaterSchema(channel);
    return { channel, a, b, list, other, rule };
  }

  const ruleBody = (rule: Json): Json => ({ ...Object.fromEntries(["event_type", "name", "enabled", "priority",
    "conditions", "text_override", "cooldown_s", "cooldown_scope", "tts_user_text", "always_actions", "choices",
    "include_gifts"].map((key) => [key, cloneOf(rule)[key]])), ...identity(rule) });
  const readRow = async (channel: Channel, table: "rule" | "alert", id: number): Promise<Json> =>
    (await sql(channel, `SELECT * FROM ${table} WHERE id = ?`, id))[0]!;

  const RULE_CONTENT = ["name", "enabled", "priority", "conditions", "text_override", "cooldown_s", "cooldown_scope",
    "tts_user_text", "always_actions", "choices"] as const;
  const storedPart = (body: Json): Json => Object.fromEntries(RULE_CONTENT.map((key) => [key, body[key]]));
  /** A row of `rule` in the shape of the request body. */
  const storedRule = (row: Json): Json => storedPart({ ...row, enabled: row.enabled === 1,
    tts_user_text: row.tts_user_text === null ? null : row.tts_user_text === 1,
    conditions: JSON.parse(row.conditions), always_actions: JSON.parse(row.always_actions),
    choices: JSON.parse(row.choices) });

  type RuleEdit = (body: Json, setup: Setup) => void;
  const lockedRuleEdits: Record<string, RuleEdit> = {
    "alert variant removed": (body) => { body.choices.splice(2, 1); body.choices[0].weight_pct = 60; },
    "one of two variants of the same alert removed": (body) => { body.choices.splice(1, 1); body.choices[0].weight_pct = 70; },
    "alert replaced in a variant": (body, { a }) => { body.choices[2].actions[0].alert_id = a.id; },
    "topfi fallback changed": (body, { b }) => { body.choices[3].actions[0].fallback_alert_id = b.id; },
    "topfi replaced by its fallback": (body, { a }) => { body.choices[3].actions = [alertAction(a)]; },
    "list condition removed": (body) => { body.conditions.all.pop(); },
    "list replaced": (body, { other }) => { body.conditions.all[1].value.list_id = other.id; },
    "counter removed from the always actions": (body) => { body.always_actions.shift(); },
    "counter removed from a variant": (body) => { body.choices[2].actions.pop(); },
    "counter replaced": (body) => { body.always_actions[0].counter = "siege"; },
    "counter of an ignore action removed": (body) => { body.always_actions[1].count_as = null; }
  };
  const allowedRuleEdits: Record<string, RuleEdit> = {
    "variant added": (body, { b }) => { body.choices[0].weight_pct = 30; body.choices.push({ weight_pct: 10, actions: [alertAction(b)] }); },
    weights: (body) => { body.choices[0].weight_pct = 0; body.choices[1].weight_pct = 70; },
    "name, text and switches": (body) => {
      Object.assign(body, { name: "Neu", text_override: "Text", enabled: false, priority: 1, cooldown_s: 9,
        cooldown_scope: "user", tts_user_text: true });
    },
    "other conditions": (body) => { body.conditions.all.shift(); },
    "operator of the list condition": (body, { list }) => { body.conditions.all[1] = listCondition(list, "not_in_list"); },
    "webhook and chat actions removed": (body) => { body.always_actions.splice(2, 2); },
    "counter step": (body) => { body.always_actions[0].delta = 5; },
    "order of variants and actions": (body) => { body.choices.reverse(); body.always_actions.reverse(); }
  };

  it("keeps a rule whose edit would lose a reference", async () => {
    const context = await setup();
    const before = await readRow(context.channel, "rule", context.rule.id);
    for (const [name, edit] of Object.entries(lockedRuleEdits)) {
      const body = ruleBody(context.rule);
      edit(body, context);
      const response = await api(context.channel, `/rules/${context.rule.id}`, "PUT", body);
      expect(await response.json(), name).toEqual({ error: "delete_locked" });
      expect(response.status, name).toBe(503);
      expect(await readRow(context.channel, "rule", context.rule.id), name).toEqual(before);
    }
  });

  it("saves rule edits that keep every reference", async () => {
    const context = await setup();
    let rule = context.rule;
    for (const [name, edit] of Object.entries(allowedRuleEdits)) {
      const body = ruleBody(rule);
      edit(body, context);
      const response = await api(context.channel, `/rules/${rule.id}`, "PUT", body);
      expect(response.status, `${name}: ${await response.clone().text()}`).toBe(200);
      expect(storedRule(await readRow(context.channel, "rule", rule.id)), name).toEqual(storedPart(body));
      // The next edit starts from the original content again.
      await sql(context.channel, "UPDATE rule SET conditions = ?, always_actions = ?, choices = ? WHERE id = ?",
        JSON.stringify(context.rule.conditions), JSON.stringify(context.rule.always_actions),
        JSON.stringify(context.rule.choices), rule.id);
      rule = { ...context.rule, revision: (await response.json() as Json).revision };
    }
    const { rules } = await apiJson(context.channel, "/rules?event_type=channel.cheer");
    const second = await createRule(context.channel, "Zweite", context.a.id);
    const all = [...rules.filter((item: Json) => !item.is_fallback && !item.is_legacy_fallback), second];
    const current = (await apiJson(context.channel, "/rules?event_type=channel.cheer")).rules as Json[];
    await apiJson(context.channel, "/rules/reorder", "POST", { event_type: "channel.cheer",
      ids: all.map((item) => item.id).reverse(),
      expected_revisions: Object.fromEntries(current.map((item) => [item.id, item.revision])),
      expected_record_ids: Object.fromEntries(current.map((item) => [item.id, item.record_id])) });
  });

  const layer = (id: string, type: "image" | "video", mediaId: number, ids?: number[]): Json => ({
    id, type, name: id, x: 0, y: 0, w: 10, h: 10, z: 0, opacity: 1, states: ["normal"],
    enter: { type: "none", delay_ms: 0, duration_ms: 0 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 }, media_id: mediaId, fit: "contain", ...(type === "video" ? { audio: false, loop: false } : {}),
    ...(ids ? { media_list: { ids } } : {}) });

  /** An alert with a media list, a second layer and a sound; `extra` is not used yet. */
  async function setupAlert(later = true): Promise<{ channel: Channel; alert: Json; media: Record<string, number> }> {
    const channel = await addChannel();
    const media: Record<string, number> = {};
    for (const name of ["one", "two", "single", "extra", "clip", "sound", "sound2"]) {
      media[name] = (await addMedia(channel, name)).id;
    }
    await sql(channel, "UPDATE media SET kind = 'audio', mime = 'audio/mpeg' WHERE name IN ('sound', 'sound2')");
    await sql(channel, "UPDATE media SET kind = 'video', mime = 'video/mp4' WHERE name = 'clip'");
    const base = await createAlert(channel, "Medien");
    const doc = { ...base.doc, sound_media_id: media.sound,
      layers: [...base.doc.layers, layer("list", "image", media.one!, [media.one!, media.two!]), layer("single", "image", media.single!)] };
    const alert = await apiJson(channel, `/alerts/${base.id}`, "PUT", { name: base.name, doc, ...identity(base) });
    if (later) await simulateLaterSchema(channel);
    return { channel, alert, media };
  }

  type AlertEdit = (body: Json, media: Record<string, number>) => void;
  const layerOf = (body: Json, id: string): Json => body.doc.layers.find((item: Json) => item.id === id);
  const lockedAlertEdits: Record<string, AlertEdit> = {
    "medium removed from the list": (body, { one }) => { layerOf(body, "list").media_list.ids = [one]; },
    "list turned into a single medium": (body) => { delete layerOf(body, "list").media_list; },
    "layer removed": (body) => { body.doc.layers = body.doc.layers.filter((item: Json) => item.id !== "single"); },
    "medium of a layer replaced": (body, { extra }) => { layerOf(body, "single").media_id = extra; },
    "sound removed": (body) => { body.doc.sound_media_id = null; },
    "sound replaced": (body, { sound2 }) => { body.doc.sound_media_id = sound2; }
  };
  const allowedAlertEdits: Record<string, AlertEdit> = {
    name: (body) => { body.name = "Neuer Name"; },
    "texts, duration and animation": (body) => {
      body.doc.layers.find((item: Json) => item.type === "text").text = "Neu";
      body.doc.duration = { mode: "fixed", min_ms: 5_000, max_ms: 5_000 };
      layerOf(body, "single").enter = { type: "fade", delay_ms: 0, duration_ms: 300 };
    },
    "additional medium in the list": (body, { extra }) => { layerOf(body, "list").media_list.ids.push(extra); },
    // The layer then shows the first entry or the first video, its old medium stays in the list.
    "order of the list": (body, { one, two }) => {
      Object.assign(layerOf(body, "list"), { media_id: two, media_list: { ids: [two, one] } });
    },
    "video added to a list of images": (body, { one, two, clip }) => {
      body.doc.layers = body.doc.layers.map((item: Json) => item.id === "list"
        ? layer("list", "video", clip!, [one!, two!, clip!]) : item);
    },
    "additional layer": (body, { extra }) => { body.doc.layers.push(layer("more", "image", extra!)); }
  };

  it("keeps an alert whose edit would lose a medium", async () => {
    const { channel, alert, media } = await setupAlert();
    const before = await readRow(channel, "alert", alert.id);
    for (const [name, edit] of Object.entries(lockedAlertEdits)) {
      const body = { name: alert.name, doc: cloneOf(alert.doc), ...identity(alert) };
      edit(body, media);
      const response = await api(channel, `/alerts/${alert.id}`, "PUT", body);
      expect(await response.json(), name).toEqual({ error: "delete_locked" });
      expect(response.status, name).toBe(503);
      expect(await readRow(channel, "alert", alert.id), name).toEqual(before);
    }
  });

  it("saves alert edits that keep every medium", async () => {
    const { channel, alert, media } = await setupAlert();
    let revision = alert.revision;
    for (const [name, edit] of Object.entries(allowedAlertEdits)) {
      await sql(channel, "UPDATE alert SET doc = ? WHERE id = ?", JSON.stringify(alert.doc), alert.id);
      const body = { name: alert.name, doc: cloneOf(alert.doc), ...identity({ ...alert, revision }) };
      edit(body, media);
      const response = await api(channel, `/alerts/${alert.id}`, "PUT", body);
      expect(response.status, `${name}: ${await response.clone().text()}`).toBe(200);
      const stored = await readRow(channel, "alert", alert.id);
      expect({ name: stored.name, doc: JSON.parse(stored.doc) }, name).toEqual({ name: body.name, doc: body.doc });
      revision = (await response.json() as Json).revision;
    }
  });

  it("reports known errors before the lock", async () => {
    const context = await setup();
    const { channel, a, b, rule } = context;
    const losing = (): Json => { const body = ruleBody(rule); body.choices = []; return body; };
    const cases: Array<[string, Json, number, string]> = [
      ["/rules/9999", losing(), 404, "rule_not_found"],
      [`/rules/${rule.id}`, { ...losing(), expected_revision: 99 }, 409, "revision_conflict"],
      [`/rules/${rule.id}`, { ...losing(), expected_record_id: "fremd" }, 409, "record_identity_conflict"],
      [`/rules/${rule.id}`, { ...losing(), name: "" }, 400, "validation_failed"],
      [`/rules/${rule.id}`, { ...losing(), choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 9999 }] }] },
        400, "validation_failed"]
    ];
    const image = await addMedia(channel, "bild");
    const doc = { ...a.doc, layers: [...a.doc.layers, layer("single", "image", image.id)] };
    const saved = await apiJson(channel, `/alerts/${a.id}`, "PUT", { name: a.name, doc, ...identity(a) });
    cases.push([`/alerts/${a.id}`, { name: b.name, doc: a.doc, ...identity(saved) }, 409, "alert_name_exists"],
      [`/alerts/${a.id}`, { name: a.name, doc: a.doc, ...identity(a) }, 409, "revision_conflict"],
      [`/alerts/${a.id}`, { name: a.name, doc: { ...a.doc, v: 1 }, ...identity(saved) }, 400, "validation_failed"]);
    for (const [path, body, status, error] of cases) {
      const response = await api(channel, path, "PUT", body);
      expect(await response.json(), `${path} ${error}`).toMatchObject({ error });
      expect(response.status, `${path} ${error}`).toBe(status);
    }
  });

  it("locks nothing of this on the own schema", async () => {
    const context = await setup(false);
    let revision = context.rule.revision;
    for (const [name, edit] of Object.entries(lockedRuleEdits)) {
      await sql(context.channel, "UPDATE rule SET conditions = ?, always_actions = ?, choices = ? WHERE id = ?",
        JSON.stringify(context.rule.conditions), JSON.stringify(context.rule.always_actions),
        JSON.stringify(context.rule.choices), context.rule.id);
      const body = ruleBody({ ...context.rule, revision });
      edit(body, context);
      const response = await api(context.channel, `/rules/${context.rule.id}`, "PUT", body);
      expect(response.status, `${name}: ${await response.clone().text()}`).toBe(200);
      revision = (await response.json() as Json).revision;
    }
    const { channel, alert, media } = await setupAlert(false);
    revision = alert.revision;
    for (const [name, edit] of Object.entries(lockedAlertEdits)) {
      const body = { name: alert.name, doc: cloneOf(alert.doc), ...identity({ ...alert, revision }) };
      edit(body, media);
      const response = await api(channel, `/alerts/${alert.id}`, "PUT", body);
      expect(response.status, `${name}: ${await response.clone().text()}`).toBe(200);
      revision = (await response.json() as Json).revision;
    }
  });

  it("refuses to overwrite defective stored JSON on a later schema", async () => {
    const context = await setup();
    const { channel, rule, a } = context;
    for (const column of ["conditions", "always_actions", "choices"]) {
      const [stored] = await sql(channel, `SELECT ${column} AS value FROM rule WHERE id = ?`, rule.id);
      await sql(channel, `UPDATE rule SET ${column} = '{defekt' WHERE id = ?`, rule.id);
      const response = await api(channel, `/rules/${rule.id}`, "PUT", ruleBody(rule));
      expect(response.status, column).toBe(503);
      expect(await response.json(), column).toEqual({ error: "delete_locked" });
      expect((await readRow(channel, "rule", rule.id))[column]).toBe("{defekt");
      await sql(channel, `UPDATE rule SET ${column} = ? WHERE id = ?`, stored!.value, rule.id);
    }
    await sql(channel, "UPDATE alert SET doc = '{defekt' WHERE id = ?", a.id);
    const response = await api(channel, `/alerts/${a.id}`, "PUT", { name: a.name, doc: a.doc, ...identity(a) });
    expect(response.status).toBe(503);
    expect((await readRow(channel, "alert", a.id)).doc).toBe("{defekt");
  });

  it("takes back an edited chat rule even if that removes a reference", async () => {
    const channel = await addChannel();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    const alert = await createAlert(channel, "Chat-Alert");
    const rule = await apiJson(channel, "/rules", "POST", { event_type: "channel.chat.message", name: "Chat",
      enabled: false, priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5,
      cooldown_scope: "rule", always_actions: [{ type: "chat_reply", mode: "fixed", text: "Danke" }], choices: [],
      expected_revision: 0 }, 201);
    await simulateLaterSchema(channel);
    const body = { ...ruleBody(rule), enabled: true, choices: [{ weight_pct: 100, actions: [alertAction(alert)] }] };
    const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}/rules/${rule.id}`, {
      method: "PUT", body: JSON.stringify(body), headers: { cookie: channel.cookie, origin: "https://alertwerk.test",
        "content-type": "application/json" } }), environmentLosingChatSlot());
    expect(response.status, await response.clone().text()).toBe(409);
    expect(await response.json()).toMatchObject({ fields: [{ code: "chat_capacity" }] });
    // Written once and taken back once.
    expect(await readRow(channel, "rule", rule.id)).toMatchObject({ enabled: 0, choices: "[]", revision: rule.revision + 2 });
  });

  it("does not let the client claim to be the rollback", async () => {
    const { channel, rule } = await setup();
    const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}/rules/${rule.id}`, {
      method: "PUT", body: JSON.stringify({ ...ruleBody(rule), choices: [] }), headers: { cookie: channel.cookie,
        origin: "https://alertwerk.test", "content-type": "application/json", "x-alertwerk-origin": "rollback" } }), testEnv);
    expect(response.status).toBe(503);
  });

  it("counts references by kind and id", () => {
    const rule = ruleReferences({ conditions: { v: 1, all: [listCondition({ id: 3 }), listCondition({ id: 3 }, "not_in_list")] },
      always_actions: [{ type: "counter", counter: "tode", delta: 1 }, { type: "ignore", count_as: "tode" },
        { type: "webhook", target_id: "ziel", template: "" }],
      choices: [{ weight_pct: 50, actions: [{ type: "alert", alert_id: 1 }] },
        { weight_pct: 50, actions: [{ type: "topfi", fallback_alert_id: 1 }] }] })!;
    expect(Object.fromEntries([...rule].map(([kind, ids]) => [kind, [...ids]]))).toEqual({
      alert: [[1, 1]], fallback_alert: [[1, 1]], list: [[3, 2]], counter: [["tode", 2]] });
    const doc = alertReferences({ sound_media_id: 7, layers: [{ type: "text" },
      { type: "image", media_id: 1, media_list: { ids: [1, 2] } }, { type: "image", media_id: 1 }] })!;
    expect([...doc.get("media")!]).toEqual([[7, 1], [1, 2], [2, 1]]);
    expect(losesReferences(doc, doc)).toBe(false);
    expect(losesReferences(null, doc)).toBe(true);
  });
});
