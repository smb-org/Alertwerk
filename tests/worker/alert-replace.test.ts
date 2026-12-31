import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { alertInFirstScene } from "./first-scene";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface DirectoryRpc {
  touchUser(userId: string, login: string, now?: number): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  addMember(channelId: string, userId: string, login: string, role: "manager", addedBy: string): Promise<unknown>;
  removeMember(channelId: string, userId: string): Promise<unknown>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }):
    Promise<{ ok: boolean; error?: string }>;
  setStatus(channelId: string, status: "active" | "suspended" | "invited"): Promise<{ ok: boolean }>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
}

interface ChannelRpc {
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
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
  const login = `replace_${sequence}`;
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

async function createAlert(channel: Channel, name: string): Promise<Json> {
  const { alerts } = await apiJson(channel, "/alerts");
  return alertInFirstScene(channel.id, await apiJson(channel, "/alerts", "POST", { name, doc: alerts[0].doc, expected_revision: 0 }, 201));
}

const alertAction = (id: number): Json => ({ type: "alert", alert_id: id });
const count = { type: "counter", counter: "jubel", delta: 1 };

function createRule(channel: Channel, name: string, choices: Json[], extra: Json = {}): Promise<Json> {
  return apiJson(channel, "/rules", "POST", {
    event_type: "channel.cheer", name, enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null,
    cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null, always_actions: [], choices, expected_revision: 0,
    ...extra }, 201);
}

const rules = async (channel: Channel): Promise<Json[]> => (await apiJson(channel, "/rules")).rules;
const usage = (channel: Channel, alert: Json): Promise<Json> => apiJson(channel, `/alerts/${alert.id}/usage`);
const identity = (row: Json): Json => ({ expected_revision: row.revision, expected_record_id: row.record_id });
const replacing = (alert: Json | null): Json => alert === null ? { replacement_alert_id: null }
  : { replacement_alert_id: alert.id, replacement_expected_record_id: alert.record_id };
const chosen = (used: Json, replacement: Json | null): Json[] => used.rules.map((rule: Json) =>
  ({ id: rule.id, ...identity(rule), ...replacing(replacement) }));
const remove = (channel: Channel, alert: Json, list?: unknown): Promise<Response> =>
  api(channel, `/alerts/${alert.id}`, "DELETE", { ...identity(alert), ...(list === undefined ? {} : { rules: list }) });

/** Old alert in every kind of place; the seeded rules do not use it. */
async function setup(): Promise<{ channel: Channel; old: Json; next: Json; split: Json; off: Json; voice: Json }> {
  const channel = await addChannel();
  const old = await createAlert(channel, "Alt");
  const next = await createAlert(channel, "Neu");
  const split = await createRule(channel, "Geteilt", [
    { weight_pct: 70, actions: [alertAction(old.id), count] },
    { weight_pct: 20, actions: [alertAction(next.id)] },
    { weight_pct: 10, actions: [alertAction(old.id)] }
  ]);
  const off = await createRule(channel, "Aus", [{ weight_pct: 100, actions: [alertAction(old.id)] }], { enabled: false });
  const voice = await createRule(channel, "Stimme",
    [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: old.id }] }]);
  return { channel, old, next, split, off, voice };
}

/** Entries with their elements, oldest first. */
const history = (channel: Channel, since = 0): Promise<Json[]> => sql(channel, `SELECT entry.seq, entry.action,
  entry.actor_id, entry.actor_role, element.element_kind, element.element_name, element.before, element.guarded
  FROM change_entry AS entry JOIN change_element AS element ON element.seq = entry.seq
  WHERE entry.seq > ? ORDER BY entry.seq, element.id`, since);
const lastSeq = async (channel: Channel): Promise<number> =>
  (await sql(channel, "SELECT COALESCE(MAX(seq), 0) AS seq FROM change_entry"))[0]!.seq as number;
const breakHistory = (channel: Channel, when = "1"): Promise<unknown> => sql(channel,
  `CREATE TRIGGER broken_history BEFORE INSERT ON change_element WHEN ${when} BEGIN SELECT RAISE(ABORT, 'kaputt'); END`);

describe("history of a replaced and deleted alert", () => {
  it("writes one entry with the alert and every switched rule", async () => {
    const { channel, old, next } = await setup();
    const list = chosen(await usage(channel, old), next);
    const since = await lastSeq(channel);
    expect((await remove(channel, old, list)).status).toBe(204);
    const entries = await history(channel, since);
    expect(new Set(entries.map((entry) => entry.seq)).size).toBe(1);
    expect(entries.map((entry) => [entry.element_kind, entry.element_name]).sort())
      .toEqual([["alert", "Alt"], ["rule", "Aus"], ["rule", "Geteilt"], ["rule", "Stimme"]]);
    for (const entry of entries) {
      expect(entry).toMatchObject({ action: "delete", actor_id: channel.id, actor_role: "owner", guarded: 1 });
    }
    const voice = entries.find((entry) => entry.element_name === "Stimme")!;
    expect(JSON.parse(JSON.parse(voice.before as string).choices)[0].actions)
      .toEqual([{ type: "topfi", fallback_alert_id: old.id }]);
  });

  it("changes nothing if a rule cannot be recorded", async () => {
    const { channel, old, next } = await setup();
    const list = chosen(await usage(channel, old), next);
    const untouched = await rules(channel);
    const since = await lastSeq(channel);
    await breakHistory(channel, "NEW.element_kind = 'rule'");
    const response = await remove(channel, old, list);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "change_log_failed" });
    expect(await rules(channel)).toEqual(untouched);
    expect(await history(channel, since)).toEqual([]);
    await apiJson(channel, `/alerts/${old.id}`);
  });

  it("offers a deleted alert neither as replacement nor for usage", async () => {
    const { channel, old, next } = await setup();
    const spare = await createAlert(channel, "Weg");
    expect((await remove(channel, spare)).status).toBe(204);
    const response = await remove(channel, old, chosen(await usage(channel, old), spare));
    expect(await response.json()).toEqual({ error: "replacement_not_found" });
    await apiJson(channel, `/alerts/${spare.id}/usage`, "GET", undefined, 404);
    await apiJson(channel, `/alerts/${next.id}/usage`);
  });
});

describe("history of a counter value", () => {
  const value = (channel: Channel, name: string, body: Json): Promise<Response> =>
    api(channel, `/counters/${name}/value`, "POST", body);
  const stored = async (channel: Channel, name: string): Promise<unknown> =>
    (await sql(channel, "SELECT value FROM counter WHERE name = ?", name))[0]!.value;

  it("records the value before, like a reset", async () => {
    const channel = await addChannel();
    const { name } = await apiJson(channel, "/counters", "POST", { label: "Tode" }, 201);
    expect((await value(channel, name, { value: 4, generation: 0 })).status).toBe(200);
    const since = await lastSeq(channel);
    expect((await value(channel, name, { delta: 3 })).status).toBe(200);
    const [entry, ...more] = await history(channel, since);
    expect(more).toEqual([]);
    expect(entry).toMatchObject({ action: "set_value", element_kind: "counter", element_name: "Tode", actor_id: channel.id,
      actor_role: "owner", guarded: 0 });
    expect(JSON.parse(entry!.before as string)).toMatchObject({ value: 4 });
    expect((await value(channel, name, { delta: 0 })).status).toBe(400);
    expect((await value(channel, "gibtsnicht", { value: 1, generation: 0 })).status).toBe(404);
    expect(await history(channel, since)).toHaveLength(1);
  });

  it("changes nothing if it cannot be recorded", async () => {
    const channel = await addChannel();
    const { name } = await apiJson(channel, "/counters", "POST", { label: "Tode" }, 201);
    await breakHistory(channel);
    const response = await value(channel, name, { value: 9, generation: 0 });
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: "change_log_failed" });
    expect(await stored(channel, name)).toBe(0);
  });
});

describe("replace and delete a used alert", () => {
  it("lists every rule that uses the alert", async () => {
    const { channel, old, split, off, voice } = await setup();
    const used = await usage(channel, old);
    expect(used.alert).toEqual({ id: old.id, revision: old.revision, record_id: old.record_id });
    expect(used.events).toEqual([]);
    expect(used.rules.map((rule: Json) => rule.id).sort()).toEqual([split.id, off.id, voice.id].sort());
    expect(used.rules.find((rule: Json) => rule.id === off.id)).toEqual({ id: off.id, record_id: off.record_id,
      revision: 1, position: 2, event_type: "channel.cheer", name: "Aus", enabled: false, is_fallback: false,
      is_legacy_fallback: false, topfi_fallback: false });
    expect(used.rules.find((rule: Json) => rule.id === voice.id)).toMatchObject({ topfi_fallback: true });

    const [seeded] = (await apiJson(channel, "/alerts")).alerts;
    const fallbacks = (await usage(channel, seeded)).rules.filter((rule: Json) => rule.is_fallback);
    expect(new Set(fallbacks.map((rule: Json) => rule.event_type)).size).toBeGreaterThan(1);
    await apiJson(channel, "/alerts/999/usage", "GET", undefined, 404);
  });

  it("moves all rules to another alert and deletes in one step", async () => {
    const { channel, old, next, split, off, voice } = await setup();
    const before = await rules(channel);
    const response = await remove(channel, old, chosen(await usage(channel, old), next));
    expect(response.status, await response.clone().text()).toBe(204);
    const after = await rules(channel);
    const find = (list: Json[], rule: Json): Json => list.find((item) => item.id === rule.id)!;
    expect(find(after, split).choices).toEqual([
      { weight_pct: 70, actions: [alertAction(next.id), count] },
      { weight_pct: 20, actions: [alertAction(next.id)] },
      { weight_pct: 10, actions: [alertAction(next.id)] }
    ]);
    expect(find(after, off)).toMatchObject({ enabled: false, revision: 2 });
    expect(find(after, voice).choices[0].actions).toEqual([{ type: "topfi", fallback_alert_id: next.id }]);
    const touched = [split.id, off.id, voice.id];
    expect(after.filter((rule) => !touched.includes(rule.id)))
      .toEqual(before.filter((rule) => !touched.includes(rule.id)));
    await apiJson(channel, `/alerts/${old.id}`, "GET", undefined, 404);
  });

  it("plays nothing where asked, with a choice per rule", async () => {
    const { channel, old, next, split, off, voice } = await setup();
    const list = chosen(await usage(channel, old), null).map((entry) =>
      entry.id === voice.id ? { ...entry, ...replacing(next) } : entry);
    expect((await remove(channel, old, list)).status).toBe(204);
    const after = await rules(channel);
    expect(after.find((rule) => rule.id === split.id)!.choices).toEqual([
      { weight_pct: 70, actions: [count] },
      { weight_pct: 20, actions: [alertAction(next.id)] },
      { weight_pct: 10, actions: [{ type: "ignore", count_as: null }] }
    ]);
    expect(after.find((rule) => rule.id === off.id)!.choices[0].actions).toEqual([{ type: "ignore", count_as: null }]);
  });

  it("changes nothing when the request does not fit", async () => {
    const { channel, old, next, off, voice } = await setup();
    const used = await usage(channel, old);
    const untouched = await rules(channel);
    const rejected = async (list: unknown, status: number, body: Json): Promise<void> => {
      const response = await remove(channel, old, list);
      expect(response.status).toBe(status);
      expect(await response.json()).toMatchObject(body);
      expect(await rules(channel)).toEqual(untouched);
      await apiJson(channel, `/alerts/${old.id}`);
    };
    // "Play nothing" is no option for the fallback alert of a spoken alert.
    await rejected(chosen(used, null), 400, { error: "validation_failed",
      fields: [{ code: "replacement_required" }] });
    await rejected(chosen(used, old), 400, { error: "validation_failed" });
    await rejected("alle", 400, { error: "validation_failed" });
    await rejected([...chosen(used, next), chosen(used, next)[0]], 400, { error: "validation_failed" });
    await rejected(chosen(used, { id: 999, record_id: next.record_id }), 409, { error: "replacement_not_found" });
    await rejected(chosen(used, next).filter((entry) => entry.id !== off.id), 409, { error: "usage_changed" });
    await rejected(chosen(used, next).map((entry) => entry.id === voice.id
      ? { ...entry, expected_revision: 99 } : entry), 409, { error: "usage_changed" });
    await rejected(chosen(used, next).map((entry) => entry.id === voice.id
      ? { ...entry, expected_record_id: "anders" } : entry), 409, { error: "usage_changed" });
    // The number was given to another alert since the choice: nothing may move onto it.
    await rejected(chosen(used, { id: next.id, record_id: "anders" }), 409, { error: "replacement_not_found" });
    await rejected(chosen(used, next).map((entry) => ({ ...entry, replacement_expected_record_id: undefined })),
      400, { error: "validation_failed" });
    // Every rule of every type in one request is larger than the other requests may be.
    await rejected(Array.from({ length: 1500 }, (_, index) =>
      ({ ...chosen(used, next)[0], id: index + 1 })), 409, { error: "usage_changed" });
    // Without `rules` the deletion behaves as before.
    await rejected(undefined, 409, { error: "in_use" });
  });

  it("refuses a manager whose role is taken away while the request is read", async () => {
    const { channel, old, next } = await setup();
    const list = chosen(await usage(channel, old), next);
    const untouched = await rules(channel);
    const manager = uniqueTwitchId();
    await directory().touchUser(manager, "alert_manager");
    await directory().storeIdentityToken(manager, "fixture-identity-token", Date.now());
    await directory().addMember(channel.id, manager, "alert_manager", "manager", channel.id);
    const now = Math.floor(Date.now() / 1_000);
    const cookie = (await createSessionCookie(testEnv.SESSION_KEY!,
      { uid: manager, login: "alert_manager", epoch: 0, exp: now + 86_400 }, now)).split(";")[0]!;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        await directory().removeMember(channel.id, manager);
        controller.enqueue(new TextEncoder().encode(JSON.stringify({
          expected_revision: old.revision, expected_record_id: old.record_id, rules: list })));
        controller.close();
      }
    }, { highWaterMark: 0 });
    const response = await handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}/alerts/${old.id}`, {
      method: "DELETE", body, duplex: "half",
      headers: { cookie, origin: "https://alertwerk.test", "content-type": "application/json" }
    } as RequestInit & { duplex: "half" }), testEnv);
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden" });
    expect(await rules(channel)).toEqual(untouched);
  });

  it("reports a queued alert and keeps everything until it is gone", async () => {
    const { channel, old, next } = await setup();
    await apiJson(channel, "/test", "POST", { type: "channel.cheer", force_alert_id: old.id }, 202);
    const used = await usage(channel, old);
    expect(used.events).toEqual([{ seq: expect.any(Number), status: "queued" }]);
    const untouched = await rules(channel);
    const response = await remove(channel, old, chosen(used, next));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "in_use",
      used_by: [{ kind: "event", id: used.events[0].seq, name: "queued" }] });
    expect(await rules(channel)).toEqual(untouched);
  });

  it("stays locked while the channel runs on a newer schema", async () => {
    const { channel, old, next } = await setup();
    const list = chosen(await usage(channel, old), next);
    const untouched = await rules(channel);
    await sql(channel, "UPDATE kv SET value = '23' WHERE key = 'schema_version'");
    const response = await remove(channel, old, list);
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "delete_locked" });
    expect(await rules(channel)).toEqual(untouched);
    await sql(channel, "UPDATE kv SET value = '22' WHERE key = 'schema_version'");
  });
});
