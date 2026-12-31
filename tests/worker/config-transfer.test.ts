import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCHEMA_VERSION } from "../../src/channel/schema";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { fixtureFor } from "../../src/fixtures";
import type { ChangeActor } from "../../src/shared/changes";
import { testActor } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface DirectoryRpc {
  touchUser(userId: string, login: string, now?: number): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  identityTokenForValidation(userId: string): Promise<{ accessToken: string } | null>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }):
    Promise<{ ok: boolean; error?: string }>;
  setStatus(channelId: string, status: "active" | "suspended" | "invited"): Promise<{ ok: boolean }>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
}

interface ChannelRpc {
  fetch(request: Request): Promise<Response>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  setTopfiSecret(secret: { overlay_url: string; api_url: string; api_key: string }, actor: ChangeActor): Promise<{ ok: boolean }>;
  addWebhookTarget(name: string, url: string, actor: ChangeActor): Promise<{ ok: boolean; targetId?: string }>;
  createCounter(label: string, actor: ChangeActor): Promise<{ ok: boolean; counter?: { name: string } }>;
  insertMediaForTest(kind: "video" | "image", name: string): Promise<number>;
  ingest(type: string, version: string, messageId: string, ts: number, event: unknown, options?: unknown): Promise<string>;
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const testEnv = env as unknown as WorkerEnvironment;
const stubs = new Set<ChannelAlarmStub>();
let sequence = 0;

const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
const channelStub = (id: string): ChannelRpc => {
  const stub = env.CHANNEL.getByName(id);
  stubs.add(stub as unknown as ChannelAlarmStub);
  return stub as unknown as ChannelRpc;
};
const adminHeaders = (): Record<string, string> => ({
  authorization: `Bearer ${testEnv.ADMIN_TOKEN}`, origin: "https://alertwerk.test", "content-type": "application/json"
});

async function addChannel(): Promise<{ id: string; cookie: string }> {
  const id = uniqueTwitchId();
  sequence += 1;
  const login = `transfer_${sequence}`;
  const store = directory();
  await store.touchUser(id, login);
  await store.addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  const activated = await activateChannel(testEnv, id);
  if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  await channelStub(id).suppressAlarmsForTest(true);
  if (!(await store.identityTokenForValidation(id))) await store.storeIdentityToken(id, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  const cookie = (await createSessionCookie(testEnv.SESSION_KEY!, { uid: id, login, epoch: 0, exp: now + 86_400 }, now))
    .split(";")[0]!;
  return { id, cookie };
}

function api(channel: { id: string; cookie: string }, path: string, method = "GET", body?: unknown): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${path}`, {
    method, headers: { cookie: channel.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  }), env as unknown as WorkerEnvironment);
}

async function apiJson(channel: { id: string; cookie: string }, path: string, method = "GET", body?: unknown,
  status = 200): Promise<Json> {
  const response = await api(channel, path, method, body);
  expect(response.status, `${method} ${path}`).toBe(status);
  return await response.json() as Json;
}

async function exportOf(id: string): Promise<{ response: Response; text: string }> {
  const response = await handleRequest(new Request(`https://alertwerk.test/admin/c/${id}/export`, {
    headers: { authorization: `Bearer ${testEnv.ADMIN_TOKEN}` }
  }), testEnv);
  return { response, text: await response.text() };
}

async function exportJson(id: string): Promise<Json> {
  const { response, text } = await exportOf(id);
  expect(response.status).toBe(200);
  return JSON.parse(text) as Json;
}

function importInto(id: string, body: unknown, query = ""): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/admin/c/${id}/import${query}`, {
    method: "POST", headers: adminHeaders(), body: typeof body === "string" ? body : JSON.stringify(body)
  }), testEnv);
}

/** Export with ids replaced by names, so two channels compare equal when only their internal ids differ. */
function semantic(exported: Json): Json {
  const names = (items: Json[]): Map<number, string> => new Map(items.map((item) => [item.id as number, item.name as string]));
  const alerts = names(exported.alerts);
  const lists = names(exported.lists);
  const media = names(exported.media);
  const webhooks = new Map<string, string>((exported.webhook_targets as Json[]).map((item) => [item.id, item.name]));
  const walk = (value: unknown, key = ""): unknown => {
    if (Array.isArray(value)) {
      if (key === "ids") return value.map((id) => media.get(id as number));
      return value.map((item) => walk(item));
    }
    if (value !== null && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, walk(item, name)]));
    }
    if (key === "alert_id" || key === "fallback_alert_id") return alerts.get(value as number);
    if (key === "list_id") return lists.get(value as number);
    if (key === "media_id" || key === "sound_media_id") return typeof value === "number" ? media.get(value) : value;
    if (key === "target_id") return webhooks.get(value as string);
    return value;
  };
  const strip = (items: Json[]): unknown[] => items.map((item) => { const rest = { ...item }; delete rest.id; return walk(rest); });
  return { ...exported, rules: strip(exported.rules), alerts: strip(exported.alerts), lists: strip(exported.lists),
    media: strip(exported.media), webhook_targets: strip(exported.webhook_targets),
    settings: walk(exported.settings) as Json };
}

const WEBHOOK_URL = "https://discord.com/api/webhooks/1/secret-hook-token";

async function seedSource(source: { id: string; cookie: string }): Promise<void> {
  const stub = channelStub(source.id);
  await stub.addWebhookTarget("Discord", WEBHOOK_URL, testActor);
  await stub.createCounter("Tode", testActor);
  const spare = await apiJson(source, "/alerts", "POST", {
    name: "Ersatz", doc: (await exportJson(source.id)).alerts[0].doc, expected_revision: 0 }, 201);
  const fresh = await apiJson(source, "/alerts", "POST", {
    name: "Frisch", doc: (await exportJson(source.id)).alerts[0].doc, expected_revision: 0 }, 201);
  const removed = await api(source, `/alerts/${spare.id}`, "DELETE", {
    expected_revision: spare.revision, expected_record_id: spare.record_id });
  expect(removed.status).toBe(204);
  const list = await apiJson(source, "/lists", "POST", { name: "Stammgäste", expected_revision: 0 }, 201);
  await apiJson(source, `/lists/${list.id}/members`, "POST", {
    user_id: "1234", login: "fixture_member", display_name: "Fixture Member",
    expected_revision: list.revision, expected_record_id: list.record_id }, 201);
  await apiJson(source, "/rules", "POST", {
    event_type: "channel.follow", name: "Stammgast-Follow", enabled: true, priority: 0,
    conditions: { v: 1, all: [{ field: "twitch.user_id", op: "in_list", value: { list_id: list.id } }] },
    text_override: "Hallo {user}", cooldown_s: 5, cooldown_scope: "user", tts_user_text: true,
    always_actions: [{ type: "webhook", target_id: (await exportJson(source.id)).webhook_targets[0].id, template: "neu" },
      { type: "counter", counter: (await exportJson(source.id)).counters[0].name, delta: 1 }],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: fresh.id }] }],
    expected_revision: 0 }, 201);
  const config = await apiJson(source, "/config");
  await apiJson(source, "/config", "PUT", { expected_revision: config.revision, timezone: "Europe/Vienna",
    block_terms: ["spoiler"], alert_box: { preset: "custom", w: 1280, h: 720 }, queue_max: 7,
    chat_global_cap_per_min: 33 });
}

beforeEach(async () => {
  for (const channel of await directory().allChannels()) {
    if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
  }
});

afterEach(async () => {
  for (const channel of await directory().allChannels()) {
    if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
  }
  await cleanupWorkerTestEnvironment(stubs, new Set(), new Set());
});

describe("channel export and import", () => {
  it("exports the configuration without secrets, files or runtime data", async () => {
    const source = await addChannel();
    const stub = channelStub(source.id);
    await stub.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=widget-secret",
      api_url: "https://topfi.example", api_key: "api-secret" }, testActor);
    await seedSource(source);
    const { response, text } = await exportOf(source.id);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    for (const secret of ["api-secret", "widget-secret", "topfi.example", "secret-hook-token", "discord.com",
      "\"kid\"", "\"iv\"", "r2_key", "access_token"]) expect(text).not.toContain(secret);
    const exported = JSON.parse(text) as Json;
    expect(Object.keys(exported).sort()).toEqual(["alerts", "counters", "format", "lists", "media", "overlays", "rules",
      "settings", "version", "webhook_targets"]);
    expect(exported).toMatchObject({ format: "alertwerk-channel-export", version: 2,
      webhook_targets: [{ name: "Discord" }], counters: [{ label: "Tode" }] });
    expect(Object.keys(exported.webhook_targets[0]).sort()).toEqual(["id", "name"]);
    expect(exported.settings).toMatchObject({ timezone: "Europe/Vienna", block_terms: ["spoiler"],
      alert_box: { w: 1280, h: 720 },
      queue_max: 7, chat_global_cap_per_min: 33 });
    expect(exported.settings).not.toHaveProperty("install_at");
    expect(exported.lists.find((list: Json) => list.name === "Stammgäste").members).toEqual([
      { user_id: "1234", login: "fixture_member", display_name: "Fixture Member" }]);
    expect(exported.rules.some((rule: Json) => rule.name === "Stammgast-Follow")).toBe(true);
  });

  it("imports an export into another channel and remaps every internal id", async () => {
    const source = await addChannel();
    const target = await addChannel();
    await seedSource(source);
    const targetStub = channelStub(target.id);
    const targetHook = await targetStub.addWebhookTarget("Discord", "https://discord.com/api/webhooks/2/other-token", testActor);
    const oldRules = await apiJson(target, "/rules?event_type=channel.follow");
    const oldRule = oldRules.rules[0];
    const oldSettings = await apiJson(target, "/config");
    const highest = Math.max(...[oldRules.rules, (await apiJson(target, "/alerts")).alerts, (await apiJson(target, "/lists")).lists]
      .flat().map((record: Json) => record.revision as number));
    const sourceExport = await exportJson(source.id);
    expect(sourceExport.alerts.map((alert: Json) => alert.id)).toContain(5);

    const response = await importInto(target.id, sourceExport);
    const result = await response.json() as Json;
    expect(response.status, JSON.stringify(result)).toBe(200);
    expect(result).toMatchObject({ ok: true, missing_media: [], missing_webhook_targets: [] });

    const targetExport = await exportJson(target.id);
    expect(targetExport.alerts.map((alert: Json) => alert.id)).not.toEqual(sourceExport.alerts.map((alert: Json) => alert.id));
    const comparable = semantic(targetExport);
    const original = semantic(sourceExport);
    expect(comparable.rules).toEqual(original.rules);
    expect(comparable.alerts).toEqual(original.alerts);
    expect(comparable.lists).toEqual(original.lists);
    expect(comparable.counters).toEqual(original.counters);
    expect(comparable.settings).toEqual(original.settings);
    const imported = targetExport.rules.find((rule: Json) => rule.name === "Stammgast-Follow");
    expect(imported.always_actions[0].target_id).toBe(targetHook.targetId);

    // Open dashboards must hit a conflict instead of overwriting the import.
    const stale = await api(target, `/rules/${oldRule.id}`, "PUT", { ...oldRule, expected_revision: oldRule.revision,
      expected_record_id: oldRule.record_id });
    expect(stale.status).toBe(409);
    const staleSettings = await api(target, "/config", "PUT", { expected_revision: oldSettings.revision, timezone: "UTC" });
    expect(staleSettings.status).toBe(409);
    const refreshed = await apiJson(target, "/lists");
    expect(refreshed.lists.find((list: Json) => list.name === "Stammgäste")).toMatchObject({ revision: highest + 1 });
  });

  it("keeps the layer timing through export and import", async () => {
    const source = await addChannel();
    const target = await addChannel();
    const template = (await exportJson(source.id)).alerts[0].doc;
    const still = { type: "none", delay_ms: 0, duration_ms: 0 };
    const shape = { type: "shape", name: "Fläche", shape: "rect", fill: null, border: null, glow: null,
      x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: still, exit: still, states: ["normal"] };
    const layers = [{ ...shape, id: "later", start: "after_voice" }, { ...shape, id: "until", end: "with_voice" }];
    await apiJson(source, "/alerts", "POST", { name: "Ablauf", doc: { ...template, layers }, expected_revision: 0 }, 201);
    const timed = (exported: Json): Json => exported.alerts.find((alert: Json) => alert.name === "Ablauf").doc.layers;

    const sourceExport = await exportJson(source.id);
    expect(timed(sourceExport)).toEqual(layers);
    const response = await importInto(target.id, sourceExport);
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
    expect(timed(await exportJson(target.id))).toEqual(layers);
  });

  it("keeps the positions of the voice through export, import and another export", async () => {
    const source = await addChannel();
    const target = await addChannel();
    const template = (await exportJson(source.id)).alerts[0].doc;
    for (const channel of [source, target]) await channelStub(channel.id).insertMediaForTest("video", "Ablauf-Video");
    const clip = (await exportJson(source.id)).media.find((item: Json) => item.name === "Ablauf-Video").id as number;
    const still = { type: "none", delay_ms: 0, duration_ms: 0 };
    const layer = { type: "video", id: "video", name: "Video", media_id: clip, audio: true, loop: false, fit: "contain",
      x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: still, exit: still, states: ["normal"] };
    const order = { announcement: "after", message: "after" };
    await apiJson(source, "/alerts", "POST", { name: "Ablauf", expected_revision: 0,
      doc: { ...template, tts: { ...template.tts, order }, layers: [{ ...layer, start: "after_voice" }] } }, 201);
    const found = (exported: Json): Json => (semantic(exported).alerts as Json[]).find((alert) => alert.name === "Ablauf")!.doc;

    const sourceExport = await exportJson(source.id);
    expect(found(sourceExport)).toMatchObject({ tts: { order }, layers: [{ ...layer, media_id: "Ablauf-Video" }] });
    expect(found(sourceExport).layers[0]).not.toHaveProperty("start");
    const response = await importInto(target.id, sourceExport);
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
    expect(found(await exportJson(target.id))).toEqual(found(sourceExport));
  });

  it("changes nothing when a single rule is invalid", async () => {
    const source = await addChannel();
    const target = await addChannel();
    await seedSource(source);
    const before = (await exportOf(target.id)).text;
    const broken = await exportJson(source.id);
    broken.rules[broken.rules.length - 1].name = "";
    broken.counters.push({ name: "neu", label: "Neu", value: 1, goal: null });

    const response = await importInto(target.id, broken);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "validation_failed",
      fields: [expect.objectContaining({ code: "text" })] });
    expect((await exportOf(target.id)).text).toBe(before);

    const brokenReference = await exportJson(source.id);
    brokenReference.rules.find((rule: Json) => rule.name === "Stammgast-Follow").conditions.all[0].value.list_id = 999;
    const referenceResponse = await importInto(target.id, brokenReference, "?allow_missing=1");
    expect(referenceResponse.status).toBe(400);
    expect((await exportOf(target.id)).text).toBe(before);
  });

  it("reports missing media and webhook targets and clears them only on request", async () => {
    const source = await addChannel();
    const target = await addChannel();
    await seedSource(source);
    const sourceStub = channelStub(source.id);
    const pictureId = await sourceStub.insertMediaForTest("image", "Hintergrund");
    const config = await apiJson(source, "/config");
    await apiJson(source, "/config", "PUT", { expected_revision: config.revision,
      scene_bg: { kind: "image", media_id: pictureId } });
    const before = (await exportOf(target.id)).text;
    const sourceExport = await exportJson(source.id);

    const rejected = await importInto(target.id, sourceExport);
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({ error: "missing_references",
      missing_media: [{ id: pictureId, name: "Hintergrund", kind: "image", bytes: 1 }],
      missing_webhook_targets: [{ name: "Discord" }] });
    expect((await exportOf(target.id)).text).toBe(before);

    const allowed = await importInto(target.id, sourceExport, "?allow_missing=1");
    const allowedBody = await allowed.json() as Json;
    expect(allowed.status, JSON.stringify(allowedBody)).toBe(200);
    expect(allowedBody.missing_media).toHaveLength(1);
    expect(allowedBody.missing_webhook_targets).toHaveLength(1);
    const imported = await exportJson(target.id);
    expect(imported.settings.scene_bg).toEqual({ kind: "checker" });
    const rule = imported.rules.find((item: Json) => item.name === "Stammgast-Follow");
    expect(rule.always_actions.map((action: Json) => action.type)).toEqual(["counter"]);
  });

  it("asks again when more is missing than was confirmed", async () => {
    const source = await addChannel();
    const target = await addChannel();
    await seedSource(source);
    const pictureId = await channelStub(source.id).insertMediaForTest("image", "Hintergrund");
    const config = await apiJson(source, "/config");
    await apiJson(source, "/config", "PUT", { expected_revision: config.revision,
      scene_bg: { kind: "image", media_id: pictureId } });
    const sourceExport = await exportJson(source.id);
    const before = (await exportOf(target.id)).text;
    const webhooks = (await (await importInto(target.id, sourceExport)).json() as Json).missing_webhook_targets
      .map((item: Json) => item.id).join(",");

    const stale = await importInto(target.id, sourceExport,
      `?allow_missing=1&missing_media=&missing_webhooks=${webhooks}`);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: "missing_references", missing_media: [{ id: pictureId }] });
    expect((await exportOf(target.id)).text).toBe(before);

    const confirmed = await importInto(target.id, sourceExport,
      `?allow_missing=1&missing_media=${String(pictureId)}&missing_webhooks=${webhooks}`);
    expect(confirmed.status).toBe(200);
  });

  it("saves as many block terms of full length as it allows", async () => {
    const channel = await addChannel();
    // Three bytes per character is the most a term can take; umlauts take two.
    const terms = Array.from({ length: 100 }, (_, index) => `${"€".repeat(97)}${String(index).padStart(3, "0")}`);
    const config = await apiJson(channel, "/config");
    const saved = await apiJson(channel, "/config", "PUT", { expected_revision: config.revision, block_terms: terms,
      platform_gift_user_id: "1234", suppress_anonymous_gifts: true });
    expect(saved.block_terms).toHaveLength(100);
  });

  it("serves the routes to super admins only and rejects unknown channels and formats", async () => {
    const source = await addChannel();
    const stranger = await addChannel();
    const anonymous = await handleRequest(new Request(`https://alertwerk.test/admin/c/${source.id}/export`), testEnv);
    expect(anonymous.status).toBe(401);
    const wrongBearer = await handleRequest(new Request(`https://alertwerk.test/admin/c/${source.id}/export`, {
      headers: { authorization: "Bearer not-the-token" } }), testEnv);
    expect(wrongBearer.status).toBe(401);
    // A channel owner is not a super admin, neither for export nor for import.
    const owner = await handleRequest(new Request(`https://alertwerk.test/admin/c/${source.id}/export`, {
      headers: { cookie: stranger.cookie } }), testEnv);
    expect(owner.status).toBe(401);
    const ownerImport = await handleRequest(new Request(`https://alertwerk.test/admin/c/${source.id}/import`, {
      method: "POST", headers: { cookie: stranger.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
      body: "{}" }), testEnv);
    expect(ownerImport.status).toBe(401);

    const unknown = await handleRequest(new Request("https://alertwerk.test/admin/c/54321/export", {
      headers: { authorization: `Bearer ${testEnv.ADMIN_TOKEN}` } }), testEnv);
    expect(unknown.status).toBe(404);
    const getByName = vi.fn(() => { throw new Error("unknown channel must not instantiate a ChannelObject"); });
    const fakeEnv = { PUBLIC_BASE_URL: "https://alertwerk.test", ADMIN_TOKEN: "a-long-admin-secret-for-unknown-channel-tests-32",
      DIRECTORY: { getByName: () => ({ allChannels: async () => [] }) }, CHANNEL: { getByName } } as unknown as WorkerEnvironment;
    const unknownImport = await handleRequest(new Request("https://alertwerk.test/admin/c/54321/import", {
      method: "POST", headers: { authorization: "Bearer a-long-admin-secret-for-unknown-channel-tests-32",
        origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}" }), fakeEnv);
    expect(unknownImport.status).toBe(404);
    expect(getByName).not.toHaveBeenCalled();

    const noOrigin = await handleRequest(new Request(`https://alertwerk.test/admin/c/${source.id}/import`, {
      method: "POST", headers: { authorization: `Bearer ${testEnv.ADMIN_TOKEN}`, "content-type": "application/json" },
      body: "{}" }), testEnv);
    expect(noOrigin.status).toBe(403);
    const notJson = await importInto(source.id, "not json");
    expect(notJson.status).toBe(400);
    for (const body of ["[]", "null", "\"text\""]) {
      const response = await importInto(source.id, body);
      expect(response.status, body).toBe(400);
      expect(await response.json(), body).toEqual({ error: "invalid_export" });
    }

    const exported = await exportJson(source.id);
    const before = (await exportOf(source.id)).text;
    for (const mutation of [{ version: 3 }, { version: undefined }, { format: "something-else" }, { extra: [] },
      { rules: {} }]) {
      const response = await importInto(source.id, { ...exported, ...mutation });
      expect(response.status, JSON.stringify(mutation)).toBe(400);
    }
    const mismatch = await importInto(source.id, { ...exported, version: 3 });
    expect(await mismatch.json()).toMatchObject({ error: "unsupported_version", supported: [1, 2] });
    const oversized = await handleRequest(new Request(`https://alertwerk.test/admin/c/${source.id}/import`, {
      method: "POST", headers: { ...adminHeaders(), "content-length": String(9 * 1024 * 1024) }, body: "{}" }), testEnv);
    expect(oversized.status).toBe(413);
    expect((await exportOf(source.id)).text).toBe(before);
  });

  it("restores a channel from its own export", async () => {
    const source = await addChannel();
    await seedSource(source);
    const exported = await exportJson(source.id);
    const response = await importInto(source.id, exported);
    expect(response.status, JSON.stringify(await response.clone().json())).toBe(200);
    expect(semantic(await exportJson(source.id))).toEqual(semantic(exported));
  });
  it("rejects an import while an event is queued and changes nothing", async () => {
    const source = await addChannel();
    const target = await addChannel();
    const stub = channelStub(target.id);
    const event = fixtureFor("channel.follow", { broadcasterId: target.id, actorId: "viewer-busy" });
    expect(await stub.ingest("channel.follow", "2", "busy-import-event", Date.now(), event, { isTest: true }))
      .toBe("accepted");
    const before = (await exportOf(target.id)).text;
    const response = await importInto(target.id, await exportJson(source.id));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "channel_busy" });
    expect((await exportOf(target.id)).text).toBe(before);
  });

  it("locks the import on a later schema before any other check, while the export still works", async () => {
    const source = await addChannel();
    const target = await addChannel();
    await seedSource(source);
    await seedSource(target);
    const valid = await exportJson(source.id);
    valid.settings = { ...valid.settings, timezone: "Europe/Berlin", voice: "de-DE-Neural2-C" };
    // Raised under the running object: a start would reject a version above the own one.
    const setSchemaVersion = (version: number): Promise<void> => runInDurableObject(env.CHANNEL.getByName(target.id),
      (_instance: unknown, state: DurableObjectState) => {
        state.storage.sql.exec("UPDATE kv SET value = ? WHERE key = 'schema_version'", String(version));
      });
    await setSchemaVersion(SCHEMA_VERSION + 1);
    const before = await exportOf(target.id);
    expect(before.response.status).toBe(200);

    for (const [body, query] of [[valid, ""], [valid, "?allow_missing=1"], [{}, ""], [{ ...valid, version: 2 }, ""],
      [{ ...valid, rules: "keine Liste" }, "?allow_missing=1"]] as const) {
      const response = await importInto(target.id, body, query);
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "delete_locked" });
    }
    // Valid JSON that is no object is locked too; the Worker still rejects what it cannot read.
    for (const body of ["[]", "null", "\"text\""]) {
      const response = await importInto(target.id, body);
      expect(response.status, body).toBe(503);
      expect(await response.json(), body).toEqual({ error: "delete_locked" });
    }
    expect((await importInto(target.id, "not json")).status).toBe(400);
    const oversized = await handleRequest(new Request(`https://alertwerk.test/admin/c/${target.id}/import`, {
      method: "POST", headers: { ...adminHeaders(), "content-length": String(9 * 1024 * 1024) }, body: "{}" }), testEnv);
    expect(oversized.status).toBe(413);
    const after = await exportOf(target.id);
    expect(after.response.status).toBe(200);
    expect(after.text).toBe(before.text);

    await setSchemaVersion(SCHEMA_VERSION);
    expect((await importInto(target.id, valid, "?allow_missing=1")).status).toBe(200);
  });

  it("schedules exactly one subscription reconcile when the import needs new subscriptions", async () => {
    const source = await addChannel();
    const target = await addChannel();
    const full = await exportJson(source.id);
    // The seeded channel has no chat subscription; an enabled chat rule needs one.
    full.rules.unshift({ id: 9_000, event_type: "channel.chat.message", position: -1, enabled: true, name: "Chat-Alert",
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 60, cooldown_scope: "rule", priority: 0,
      is_fallback: false, is_legacy_fallback: false, include_gifts: false,
      always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: full.alerts[0].id }] }], tts_user_text: null });
    const reconciles = await runInDurableObject(env.CHANNEL.getByName(target.id), async (instance) => {
      const internals = instance as unknown as { queueEventSubReconcile(): Promise<void> };
      const original = internals.queueEventSubReconcile.bind(instance);
      let calls = 0;
      internals.queueEventSubReconcile = () => { calls += 1; return original(); };
      const result = (instance as unknown as { importConfig(body: unknown, allow: boolean, actor: ChangeActor): Promise<{ status: number }> })
        .importConfig(full, false, testActor);
      const outcome = await result;
      expect(outcome.status, (outcome as { json?: string }).json).toBe(200);
      return calls;
    });
    expect(reconciles).toBe(1);
  });
});
