import { env, runInDurableObject } from "cloudflare:test";
// @ts-expect-error The Vitest worker runtime exposes this helper without a public declaration.
import { runDurableObjectAlarm } from "cloudflare:test-internal";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSessionCookie, signLink, signSession, verifyLink } from "../../src/crypto";
import { activateChannel, handleRequest, type HelixLoginResolver, type WorkerEnvironment } from "../../src/index";
import { ChannelObject, EVENTSUB_RECONCILE_LEASE_TTL_MS } from "../../src/channel";
import { DirectoryObject } from "../../src/directory";
import { getUserByLogin as lookupTwitchUser } from "../../src/twitch";
import { OAUTH_REQUIRED_SCOPES } from "../../src/twitch";
import { EVENT_TYPES } from "../../src/shared/types";
import type { AlertDocument } from "../../src/shared/types";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { fixtureFor } from "../../src/fixtures";
import { waitForAbortableGate } from "../abort-aware-gate";
import { CHANGE_RETENTION_MS, type ChangeActor } from "../../src/shared/changes";
import { actorHeaders, testActor } from "./actor";
import { alertInFirstScene } from "./first-scene";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, holdFetchRequest, type ChannelAlarmStub } from "./test-lifecycle";

interface DirectoryFixtureRpc {
  channelStatus(channelId: string): Promise<string | null>;
  touchUser(userId: string, login: string, now?: number): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  identityTokenForValidation(userId: string): Promise<{
    accessToken: string; validatedAt: number; generation: number
  } | null>;
  markIdentityTokenValidated(userId: string, generation: number, validatedAt?: number): Promise<boolean>;
  invalidateIdentityToken(userId: string, generation: number): Promise<number>;
  addChannel(input: {
    broadcasterId: string; login: string; displayName: string; createdBy: string; createdAt?: number
  }): Promise<{ ok: boolean; error?: string }>;
  setStatus(channelId: string, status: "active" | "suspended" | "invited", resuming?: boolean):
    Promise<{ ok: boolean; error?: string }>;
  addMember(channelId: string, userId: string, login: string, role: "owner" | "manager", addedBy: string,
    addedAt?: number): Promise<boolean>;
  bumpEpoch(userId: string, expectedEpoch?: number): Promise<number>;
  removeMember(channelId: string, userId: string): Promise<string | null>;
  sessionIsCurrent(userId: string, epoch: number): Promise<boolean>;
  authorize(userId: string, epoch: number, channelId: string): Promise<string | null>;
  claimChatSlot(channelId: string): Promise<boolean>;
  releaseChatSlot(channelId: string): Promise<boolean>;
  chatSlotEnabled(channelId: string): Promise<boolean>;
  chatSlotCommitted(channelId: string): Promise<boolean>;
  chatSlotReserved(channelId: string): Promise<boolean>;
  syncChatSlot(channelId: string, enabled: boolean, revision: number): Promise<boolean>;
  reserveChatSlot(channelId: string, reservationId: string, now?: number): Promise<boolean>;
  commitChatSlotReservation(channelId: string, reservationId: string, revision: number): Promise<boolean>;
  cancelChatSlotReservation(channelId: string, reservationId: string): Promise<boolean>;
  allChannels(): Promise<Array<{ channelId: string; status: string; login: string }>>;
}

interface ChannelFixtureRpc {
  fetch(request: Request): Promise<Response>;
  deleteAlarmForTest(): Promise<void>;
  activate(channelId: string): Promise<boolean>;
  setSuspended(suspended: boolean, channelId: string | null, actor: ChangeActor): Promise<unknown>;
  onRevocation(type: string, version: string, condition: Record<string, unknown>, status: string,
    subscriptionId: string): Promise<string>;
  eventSubTypes(): Promise<string[]>;
  chatRuleState(): Promise<{ enabled: boolean; revision: number }>;
  getEventSubState(): Promise<{ ids: string[]; enabledTypesById?: Record<string, string> }>;
  eventSubRetryForTest(): Promise<Record<string, unknown> | null>;
  setEventSubState(state: { ids: string[]; observedIds?: string[]; secretVersions?: Record<string, string> }): Promise<void>;
  rowCountsForTest(): Promise<Record<string, number>>;
  ingest(type: unknown, version: unknown, messageId: unknown, firstDeliveryTs: unknown, event: unknown,
    options?: unknown): Promise<string>;
  eventByMessageIdForTest(messageId: string): Promise<Record<string, unknown> | null>;
  setStoredSceneForTest(messageId: string, scene: unknown): Promise<void>;
  setEventStatusForTest(messageId: string, status: "done"): Promise<void>;
  setTopfiSecret(secret: { overlay_url: string; api_url: string; api_key: string }, actor: ChangeActor):
    Promise<{ ok: boolean; error?: string }>;
  setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown;
    headers?: Record<string, string>; text?: string; error?: string; delayMs?: number }>): Promise<void>;
  fetchCallsForTest(): Promise<Array<{ url: string; method: string; headers: Record<string, string>; body: string;
    redirect?: RequestRedirect; topfiApiKeyMatchesSecret?: boolean }>>;
  processTopfiForTest(now: number): Promise<void>;
  eventSubRetryForTest(): Promise<Record<string, unknown> | null>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  scheduleAlarmForTest(at: number): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
}

let fixtureSequence = 0;
const testEnv = env as unknown as WorkerEnvironment;

function request(path: string, init: RequestInit = {}): Request {
  return new Request(`https://alertwerk.test${path}`, init);
}

function directory(): DirectoryFixtureRpc {
  return env.DIRECTORY.getByName("directory") as unknown as DirectoryFixtureRpc;
}

function nextNumericId(): string {
  fixtureSequence += 1;
  return uniqueTwitchId();
}

async function sessionCookie(userId: string, login: string, epoch = 0): Promise<string> {
  const store = directory();
  if (!(await store.identityTokenForValidation(userId))) {
    await store.storeIdentityToken(userId, "fixture-identity-token", Date.now());
  }
  const now = Math.floor(Date.now() / 1_000);
  return (await createSessionCookie(testEnv.SESSION_KEY!, {
    uid: userId, login, epoch, exp: now + 86_400
  }, now)).split(";")[0]!;
}

function sessionRequest(path: string, cookie: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("cookie", cookie);
  return request(path, { ...init, headers });
}

async function addActiveChannel(ownerId = nextNumericId()): Promise<{ channelId: string; login: string }> {
  const store = directory();
  const login = `owner_${fixtureSequence}`;
  await store.touchUser(ownerId, login);
  await store.addChannel({
    broadcasterId: ownerId,
    login,
    displayName: login,
    createdBy: ownerId
  });
  const activated = await activateChannel(testEnv, ownerId);
  if (!activated.ok) throw new Error(`test_channel_activation_failed:${activated.error}`);
  trackedWorkerChannel(ownerId);
  return { channelId: ownerId, login };
}

const workerChannelStubs = new Set<ChannelAlarmStub>();

function trackedWorkerChannel(channelId: string) {
  const stub = env.CHANNEL.getByName(channelId);
  workerChannelStubs.add(stub as unknown as ChannelAlarmStub);
  return stub;
}

afterEach(async () => {
  const store = directory();
  for (const channel of await store.allChannels()) {
    if (channel.status === "active") await store.setStatus(channel.channelId, "suspended");
  }
  await cleanupWorkerTestEnvironment(workerChannelStubs, new Set(), new Set());
});

beforeEach(async () => {
  const store = directory();
  for (const channel of await store.allChannels()) {
    if (channel.status === "active") await store.setStatus(channel.channelId, "suspended");
  }
});

// A delegated job holds the stage, so every case needs its own channel.
async function sendTopfiRuleTest(type: string, ruleType: string, fields?: Record<string, unknown>) {
  const { channelId, login } = await addActiveChannel();
  const topfi = trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc;
  await topfi.suppressAlarmsForTest(true);
  await topfi.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=widget-secret",
    api_url: "https://topfi.example", api_key: "api-secret" }, testActor);
  await topfi.fetch(new Request("https://channel.internal/topfi", {
    method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
  }));
  const cookie = await sessionCookie(channelId, login);
  const api = (path: string, body: unknown) => sessionRequest(`/api/c/${channelId}${path}`, cookie, {
    method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
    body: JSON.stringify(body)
  });
  const created = await handleRequest(api("/rules", {
    event_type: ruleType, name: "Topfi rule test", enabled: true, priority: 1,
    conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
    always_actions: [],
    choices: [{ weight_pct: 100, actions: [{ type: "topfi", fallback_alert_id: 1, after_busy: "fallback" }] }],
    expected_revision: 0
  }), env);
  expect(created.status).toBe(201);
  const { id: ruleId } = await created.json() as { id: number };
  const response = await handleRequest(api("/test", { type, run_fx: true, force_rule_id: ruleId,
    ...(fields ? { fields } : {}) }), env);
  expect(response.status).toBe(202);
  const { message_id: messageId } = await response.json() as { message_id: string };
  await topfi.setFetchFixturesForTest([
    { path: "/api/v1/status", body: { ready: true, reason: null, busy: false, current_job: null,
      budget: { available: true } } },
    { path: "/api/v1/events", status: 202, headers: { "content-type": "application/json" }, body: {
      id: "job_abcdefgh", event_id: messageId, event_type: type, state: "accepted",
      latest_end_at: new Date(Date.now() + 60_000).toISOString(), sent_to_widget: true } }
  ]);
  await topfi.processTopfiForTest(Date.now());
  await topfi.processTopfiForTest(Date.now());
  const post = (await topfi.fetchCallsForTest()).find((call) => call.method === "POST");
  expect(post, `${type} reaches Topfi`).toBeDefined();
  const sent = JSON.parse(post!.body) as { id: string; type: string; event: Record<string, unknown> };
  const stored = JSON.parse((await topfi.eventByMessageIdForTest(messageId))!.payload as string) as
    Record<string, unknown>;
  expect(sent).toMatchObject({ id: messageId, type });
  return { event: sent.event, stored };
}

describe("multichannel Worker routes", () => {
  it("returns counter identifiers and display labels from GET /counters", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const json = (path: string, method: string, body?: unknown) => sessionRequest(`/api/c/${channelId}${path}`, cookie, {
      method,
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const created = await handleRequest(json("/counters", "POST", { label: "Twitch Subs" }), env);
    expect(created.status).toBe(201);

    const listed = await handleRequest(json("/counters", "GET"), env);

    expect(listed.status).toBe(200);
    expect(await listed.json()).toMatchObject({ counters: expect.arrayContaining([
      expect.objectContaining({ name: "twitch-subs", label: "Twitch Subs" })
    ]) });
  });

  it("reserves deleted generated counter names against stale reset and delete requests", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const json = (path: string, method: string, body?: unknown) => sessionRequest(`/api/c/${channelId}${path}`, cookie, {
      method,
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const first = await handleRequest(json("/counters", "POST", { label: "Twitch Subs" }), env);
    const firstCounter = await first.json() as { name: string };
    expect(await handleRequest(json(`/counters/${firstCounter.name}`, "DELETE"), env)).toMatchObject({ status: 204 });
    const replacementResponse = await handleRequest(json("/counters", "POST", { label: "Twitch Subs" }), env);
    const replacement = await replacementResponse.json() as { name: string; label: string; value: number; goal: number | null };
    expect(replacementResponse.status).toBe(201);
    expect(replacement.name).toBe("twitch-subs-2");

    const staleReset = await handleRequest(json(`/counters/${firstCounter.name}/reset`, "POST", {}), env);
    const staleDelete = await handleRequest(json(`/counters/${firstCounter.name}`, "DELETE"), env);

    expect(staleReset.status).toBe(404);
    expect(await staleReset.json()).toEqual({ error: "counter_not_found" });
    expect(staleDelete.status).toBe(404);
    expect(await staleDelete.json()).toEqual({ error: "counter_not_found" });
    const listed = await handleRequest(json("/counters", "GET"), env);
    expect(await listed.json()).toMatchObject({ counters: expect.arrayContaining([replacement]) });
  });

  it("creates, updates, resets, and blocks deletion of counters used by rules", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const json = (path: string, method: string, body?: unknown) => sessionRequest(`/api/c/${channelId}${path}`, cookie, {
      method,
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });

    const createdResponse = await handleRequest(json("/counters", "POST", { label: "Meine Subs" }), env);
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json() as { name: string; label: string; value: number; goal: number | null };
    expect(created).toEqual({ name: "meine-subs", label: "Meine Subs", value: 0, goal: null });
    const emptyPatch = await handleRequest(json(`/counters/${created.name}`, "PATCH", {}), env);
    expect(emptyPatch.status).toBe(400);
    const missingPatch = await handleRequest(json("/counters/not-created", "PATCH", { goal: 9 }), env);
    expect(missingPatch.status).toBe(404);
    expect(await missingPatch.json()).toMatchObject({ error: "counter_not_found" });

    const duplicateResponse = await handleRequest(json("/counters", "POST", { label: "  MEINE SUBS " }), env);
    expect(duplicateResponse.status).toBe(409);
    expect(await duplicateResponse.json()).toEqual({ error: "counter_label_taken" });
    const slugCollisionResponse = await handleRequest(json("/counters", "POST", { label: "Meine Sübs" }), env);
    expect(slugCollisionResponse.status).toBe(201);
    expect(await slugCollisionResponse.json()).toMatchObject({ name: "meine-subs-2", label: "Meine Sübs" });

    const renamed = await handleRequest(json(`/counters/${created.name}`, "PATCH", { label: "Abos", goal: 100 }), env);
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({ name: created.name, label: "Abos", value: 0, goal: 100 });
    const duplicateRename = await handleRequest(json(`/counters/${created.name}`, "PATCH", { label: " MEINE SÜBS " }), env);
    expect(duplicateRename.status).toBe(409);
    expect(await duplicateRename.json()).toEqual({ error: "counter_label_taken" });
    const cleared = await handleRequest(json(`/counters/${created.name}`, "PATCH", { goal: null }), env);
    expect(await cleared.json()).toMatchObject({ name: created.name, label: "Abos", goal: null });
    const reset = await handleRequest(json(`/counters/${created.name}/reset`, "POST", {}), env);
    expect(reset.status).toBe(200);

    const firstRule = await handleRequest(json("/rules", "POST", {
      event_type: "channel.follow", name: "Subs zählen", enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "counter", counter: created.name, delta: 1 }], choices: [], expected_revision: 0
    }), env);
    expect(firstRule.status).toBe(201);
    const secondRule = await handleRequest(json("/rules", "POST", {
      event_type: "channel.cheer", name: "Cheer zählen", enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }],
      choices: [{ weight_pct: 100, actions: [{ type: "counter", counter: created.name, delta: 1 }] }],
      expected_revision: 0
    }), env);
    expect(secondRule.status).toBe(201);
    const legacyCountRule = await handleRequest(json("/rules", "POST", {
      event_type: "channel.subscription.gift", name: "Legacy count-as zählen", enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: created.name }], choices: [], expected_revision: 0
    }), env);
    expect(legacyCountRule.status).toBe(201);
    const choiceCountRule = await handleRequest(json("/rules", "POST", {
      event_type: "channel.raid", name: "Choice count-as zählen", enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }],
      choices: [{ weight_pct: 100, actions: [{ type: "ignore", count_as: created.name }] }],
      expected_revision: 0
    }), env);
    expect(choiceCountRule.status).toBe(201);

    const deleteWithoutJson = await handleRequest(sessionRequest(`/api/c/${channelId}/counters/${created.name}`, cookie, {
      method: "DELETE", headers: { origin: "https://alertwerk.test" }
    }), env);
    expect(deleteWithoutJson.status).toBe(403);
    const blockedDelete = await handleRequest(json(`/counters/${created.name}`, "DELETE"), env);
    expect(blockedDelete.status).toBe(409);
    expect(await blockedDelete.json()).toEqual({ error: "counter_in_use",
      rules: ["Subs zählen", "Cheer zählen", "Legacy count-as zählen", "Choice count-as zählen"] });
    const unreferencedDelete = await handleRequest(json("/counters/meine-subs-2", "DELETE"), env);
    expect(unreferencedDelete.status).toBe(204);
    const resetDeletedCounter = await handleRequest(json("/counters/meine-subs-2/reset", "POST", {}), env);
    expect(resetDeletedCounter.status).toBe(404);
    expect(await resetDeletedCounter.json()).toEqual({ error: "counter_not_found" });
    const listedAfterStaleReset = await handleRequest(json("/counters", "GET"), env);
    expect(await listedAfterStaleReset.json()).toMatchObject({
      counters: expect.not.arrayContaining([expect.objectContaining({ name: "meine-subs-2" })])
    });
  });

  it("serves health, clears a session cookie, and requires Twitch configuration for OAuth", async () => {
    const health = await handleRequest(request("/health"), env);
    const logout = await handleRequest(request("/auth/logout", {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }
    }), env);
    const login = await handleRequest(request("/auth/login"), env);
    const callback = await handleRequest(request("/auth/callback?code=stub"), env);

    expect(health.status).toBe(200);
    expect(health.headers.get("cache-control")).toBe("no-store");
    expect(logout.status).toBe(204);
    expect(logout.headers.get("set-cookie")).toContain("__Host-aw_session=");
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(login.status).toBe(302);
    expect(callback.status).toBe(400);
  });

  it("checks owner identity and channel membership before allowing Twitch authorization", async () => {
    const { channelId, login } = await addActiveChannel();
    const ownerCookie = await sessionCookie(channelId, login);
    const outsiderId = nextNumericId();
    await directory().touchUser(outsiderId, "outsider");
    const outsiderCookie = await sessionCookie(outsiderId, "outsider");
    const owner = await handleRequest(sessionRequest(`/auth/authorize?c=${channelId}`, ownerCookie), env);
    const me = await handleRequest(sessionRequest("/auth/me", ownerCookie), env);
    const outsider = await handleRequest(sessionRequest(`/auth/authorize?c=${channelId}`, outsiderCookie), env);
    const wrongAccount = await handleRequest(sessionRequest(`/auth/authorize?c=${nextNumericId()}`, ownerCookie), env);

    expect(owner.status).toBe(302);
    expect(await me.json()).toMatchObject({
      channels: [{ channelId, oauth: { status: "not_authorized", missingScopes: expect.arrayContaining(["channel:read:redemptions"]) } }]
    });
    expect(outsider.status).toBe(403);
    expect(wrongAccount.status).toBe(403);
  });

  it("records the authenticated session actor on a replay, ignoring a forged actor header", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const channel = trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc;
    const messageId = "replay-actor-source";
    const event = fixtureFor("channel.follow", { broadcasterId: channelId, actorId: "viewer-replay-actor" });
    expect(await channel.ingest("channel.follow", "2", messageId, Date.now(), event, { isTest: true })).toBe("accepted");
    await channel.setStoredSceneForTest(messageId, { canvas: { w: 1920, h: 1080 }, layers: [], visible_ms: 5_000 });
    await channel.setEventStatusForTest(messageId, "done");
    const source = await channel.eventByMessageIdForTest(messageId);
    const replayPath = `/api/c/${channelId}/events/${String(source?.seq)}/replay`;
    const wrongOrigin = await handleRequest(sessionRequest(replayPath, cookie, {
      method: "POST", headers: { origin: "https://elsewhere.example", "content-type": "application/json" }, body: "{}"
    }), env);
    const missingOrigin = await handleRequest(sessionRequest(replayPath, cookie, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}"
    }), env);
    const wrongContentType = await handleRequest(sessionRequest(replayPath, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "text/plain" }, body: "{}"
    }), env);
    const invalidJson = await handleRequest(sessionRequest(replayPath, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{"
    }), env);
    expect(wrongOrigin.status).toBe(403);
    expect(missingOrigin.status).toBe(403);
    expect(wrongContentType.status).toBe(403);
    expect(invalidJson.status).toBe(400);
    const replay = await handleRequest(sessionRequest(`/api/c/${channelId}/events/${String(source?.seq)}/replay`, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json",
        "x-alertwerk-actor-id": "forged-session-actor" }, body: "{}"
    }), env);
    expect(replay.status).toBe(202);
    const body = await replay.json() as { seq: number };
    const detail = await channel.fetch(new Request(`https://channel.internal/events/${String(body.seq)}`));
    expect((await detail.json() as { event: { replayed_by: string | null } }).event.replayed_by).toBe(channelId);
  });

  it("replaces every internal header on requests it passes on to a channel", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const seen: Request[] = [];
    const capturingEnv = { ...testEnv, CHANNEL: { getByName: () => ({
      async fetch(forwarded: Request): Promise<Response> { seen.push(forwarded); return Response.json({ rules: [] }); },
      async checkLink(): Promise<boolean> { return true; },
      async chatRuleState(): Promise<{ enabled: boolean; revision: number }> { return { enabled: false, revision: 0 }; }
    }) } } as unknown as WorkerEnvironment;
    const forged = { "x-alertwerk-origin": "rollback", "x-alertwerk-actor-id": "forged", "x-alertwerk-new": "forged",
      "x-alertwerk-session-epoch": "7", "x-other": "kept" };
    const json = { ...forged, origin: "https://alertwerk.test", "content-type": "application/json" };
    const token = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);
    await handleRequest(sessionRequest(`/api/c/${channelId}/media`, cookie, { method: "POST",
      headers: { ...forged, origin: "https://alertwerk.test", "content-type": "application/octet-stream" },
      body: "file-bytes" }), capturingEnv);
    await handleRequest(sessionRequest(`/api/c/${channelId}/rules/2`, cookie,
      { method: "DELETE", headers: json, body: "{}" }), capturingEnv);
    await handleRequest(sessionRequest(`/api/c/${channelId}/lists?x=1`, cookie, { headers: forged }), capturingEnv);
    await handleRequest(request("/ws?r=overlay", {
      headers: { ...forged, upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` }
    }), capturingEnv);

    expect(seen.map((item) => [item.method, new URL(item.url).pathname + new URL(item.url).search])).toEqual(
      [["POST", "/media"], ["DELETE", "/rules/2"], ["GET", "/lists?x=1"], ["GET", "/ws?r=overlay"]]);
    const owner = { "x-alertwerk-actor-kind": "user", "x-alertwerk-actor-id": channelId,
      "x-alertwerk-actor-login": login, "x-alertwerk-actor-role": "owner" };
    for (const [index, item] of seen.entries()) {
      expect(Object.fromEntries([...item.headers].filter(([name]) => name.startsWith("x-alertwerk-"))))
        .toEqual(index === 3 ? {} : index !== 1 ? { ...owner, "x-alertwerk-session-epoch": "0" } : owner);
      expect(item.headers.get("x-other")).toBe("kept");
    }
    expect(await seen[0]!.text()).toBe("file-bytes");
    expect(seen[3]!.headers.get("upgrade")).toBe("websocket");
    expect(seen[3]!.headers.get("sec-websocket-protocol")).toBe(`alertwerk.v1, tok.${token}`);
  });

  it("does not let a media rejection be cached while a deletion is pending", async () => {
    const { channelId, login } = await addActiveChannel();
    await (trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc).suppressAlarmsForTest(true);
    const cookie = await sessionCookie(channelId, login);
    const key = `c/${channelId}/media/loeschen.png`;
    await env.MEDIA.put(key, "bild");
    const setPending = (pending: number): Promise<void> => runInDurableObject(env.CHANNEL.getByName(channelId),
      (_instance: unknown, state: DurableObjectState) => {
        state.storage.sql.exec("UPDATE media SET pending_deletion = ? WHERE r2_key = ?", pending, key);
      });
    await runInDurableObject(env.CHANNEL.getByName(channelId), (_instance: unknown, state: DurableObjectState) => {
      state.storage.sql.exec(`INSERT INTO media (r2_key, kind, mime, bytes, name, created_at)
        VALUES (?, 'image', 'image/png', 4, 'loeschen.png', ?)`, key, Date.now());
    });
    const path = `/media/${encodeURIComponent(key)}`;
    const token = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);
    const requests = {
      session: () => sessionRequest(path, cookie),
      overlay: () => request(`${path}?t=${encodeURIComponent(token)}`)
    };

    await setPending(1);
    const rejected = { ...requests, "invalid link": () => request(`${path}?t=invalid`),
      "unknown prefix": () => request("/media/unknown%2Ffile.png") };
    for (const [name, build] of Object.entries(rejected)) {
      const response = await handleRequest(build(), testEnv);
      expect(response.status, name).toBe(404);
      expect(response.headers.get("cache-control"), name).toBe("no-store");
    }

    await setPending(0);
    for (const [name, build] of Object.entries(requests)) {
      const response = await handleRequest(build(), testEnv);
      expect(response.status, name).toBe(200);
      await response.arrayBuffer();
    }
  });

  it("reaches Helix during OAuth reconciliation and reports an independently failed subscription", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Date.now() + 3_600_000));
    const { channelId, login } = await addActiveChannel();
    const ownerCookie = await sessionCookie(channelId, login);
    const authorize = await handleRequest(sessionRequest(`/auth/authorize?c=${channelId}`, ownerCookie), env);
    const oauthUrl = new URL(authorize.headers.get("location")!);
    const state = oauthUrl.searchParams.get("state")!;
    const stateCookie = authorize.headers.get("set-cookie")!.split(";")[0]!;
    const attemptedTypes: string[] = [];
    const helix = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url.endsWith("/oauth2/token")) {
        const body = String(init?.body ?? "");
        if (body.includes("grant_type=authorization_code")) {
          return Response.json({ access_token: "fixture-user-token", refresh_token: "fixture-refresh-token",
            expires_in: 3600 });
        }
        if (body.includes("grant_type=client_credentials")) {
          return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
        }
      }
      if (url.endsWith("/oauth2/validate")) return Response.json({ client_id: "test-twitch-client-id",
        user_id: channelId, login, scopes: [...OAUTH_REQUIRED_SCOPES], expires_in: 3600 });
      if (url.includes("/eventsub/subscriptions") && method === "GET") return Response.json({ data: [] });
      if (url.includes("/helix/streams")) return Response.json({ data: [] });
      if (url.includes("/eventsub/subscriptions") && method === "POST") {
        const body = JSON.parse(String(init?.body)) as {
          type: string; version: string; condition: Record<string, unknown>
        };
        attemptedTypes.push(body.type);
        if (body.type === "channel.follow") return new Response(null, { status: 503 });
        return Response.json({ data: [{ id: `oauth-${body.type}`, status: "enabled", ...body }] }, { status: 202 });
      }
      throw new Error(`unexpected_oauth_request:${method}:${url}`);
    });
    vi.stubGlobal("fetch", helix);

    const callback = await handleRequest(request(`/auth/callback?code=fixture-code&state=${encodeURIComponent(state)}`, {
      headers: { cookie: `${ownerCookie}; ${stateCookie}` }
    }), env);

    expect(callback.status).toBe(303);
    expect(callback.headers.get("location")).toBe(`https://alertwerk.test/settings/${channelId}?eventsub=partial`);
    expect(helix.mock.calls.some(([input]) => String(input).includes("/eventsub/subscriptions"))).toBe(true);
    expect(attemptedTypes).toContain("channel.follow");
    expect(attemptedTypes).toContain("channel.raid");
    expect(attemptedTypes.slice(0, 2)).toEqual(["stream.online", "stream.offline"]);
    const channelObject = trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc;
    expect(await channelObject.eventSubTypes()).toContain("channel.follow");
    const firstRetry = await channelObject.eventSubRetryForTest();
    expect(firstRetry).toMatchObject({ attempt: 0, reason: "partial_create" });
    expect(Number(firstRetry?.nextAt)).toBeGreaterThan(Date.now());
    expect(await channelObject.getAlarmForTest()).toBe(firstRetry?.nextAt);

    vi.setSystemTime(new Date(Number(firstRetry?.nextAt)));
    await channelObject.scheduleAlarmForTest(Number(firstRetry?.nextAt));
    expect(await runDurableObjectAlarm(trackedWorkerChannel(channelId))).toBe(true);
    expect(attemptedTypes.filter((type) => type === "channel.follow")).toHaveLength(2);
    const nextRetry = await channelObject.eventSubRetryForTest();
    expect(Number(nextRetry?.nextAt)).toBeGreaterThan(Date.now());
    expect(await channelObject.getAlarmForTest()).toBe(nextRetry?.nextAt);
  });

  it("lets a super-admin authorize a channel when the same user owns it", async () => {
    const channelId = "9001";
    const login = "admin";
    await directory().touchUser(channelId, login);
    expect(await directory().addChannel({
      broadcasterId: channelId, login, displayName: "Admin Channel", createdBy: channelId
    })).toEqual({ ok: true });
    expect(await directory().setStatus(channelId, "active")).toEqual({ ok: true });
    const activated = await activateChannel(testEnv, channelId);
    trackedWorkerChannel(channelId);

    const response = await handleRequest(sessionRequest(`/auth/authorize?c=${channelId}`,
      await sessionCookie(channelId, login)), env);

    expect(activated.ok).toBe(true);
    expect(response.status).toBe(302);
  });

  it("bumps the user epoch on logout and clears the cookie", async () => {
    const userId = nextNumericId();
    await directory().touchUser(userId, "logout_user");
    const firstSession = await sessionCookie(userId, "logout_user");
    const secondSession = await sessionCookie(userId, "logout_user");

    const logout = await handleRequest(sessionRequest("/auth/logout", firstSession, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }
    }), env);
    const stillSignedCookie = await handleRequest(sessionRequest("/api/channels", secondSession), env);
    const replayedLogout = await handleRequest(sessionRequest("/auth/logout", firstSession, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }
    }), env);
    const currentCookie = await sessionCookie(userId, "logout_user", 1);
    const currentSession = await handleRequest(sessionRequest("/api/channels", currentCookie), env);

    expect(logout.status).toBe(204);
    expect(logout.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await directory().sessionIsCurrent(userId, 0)).toBe(false);
    expect(stillSignedCookie.status).toBe(401);
    expect(replayedLogout.status).toBe(204);
    expect(await directory().sessionIsCurrent(userId, 1)).toBe(true);
    expect(currentSession.status).toBe(200);
  });

  it("rejects expired and MAC-tampered session cookies at the Worker boundary", async () => {
    const now = Math.floor(Date.now() / 1_000);
    await directory().touchUser("9876", "expired");
    await directory().touchUser("9877", "tampered");
    const expiredToken = await signSession(testEnv.SESSION_KEY!, {
      uid: "9876", login: "expired", epoch: 0, exp: now - 1
    });
    const goodCookie = await sessionCookie("9877", "tampered");
    const [name, token] = goodCookie.split("=");
    const last = token!.at(-1)!;
    const tamperedCookie = `${name}=${token!.slice(0, -1)}${last === "a" ? "b" : "a"}`;

    const validExpiredUser = await handleRequest(request("/api/channels", {
      headers: { cookie: await sessionCookie("9876", "expired") }
    }), env);
    const validTamperedUser = await handleRequest(request("/api/channels", {
      headers: { cookie: goodCookie }
    }), env);
    const expired = await handleRequest(request("/api/channels", {
      headers: { cookie: `__Host-aw_session=${expiredToken}` }
    }), env);
    const tampered = await handleRequest(request("/api/channels", {
      headers: { cookie: tamperedCookie }
    }), env);

    expect(validExpiredUser.status).toBe(200);
    expect(validTamperedUser.status).toBe(200);
    expect(expired.status).toBe(401);
    expect(tampered.status).toBe(401);
  });

  it("revalidates an old identity token lazily and bumps the session epoch after a Twitch 401", async () => {
    const userId = nextNumericId();
    await directory().touchUser(userId, "expired_identity");
    await directory().storeIdentityToken(userId, "expired-identity-token", Date.now() - 60 * 60_000 - 1);
    const cookie = await sessionCookie(userId, "expired_identity");
    const fetcher = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetcher);

    const response = await handleRequest(sessionRequest("/api/channels", cookie), env);

    expect(response.status).toBe(401);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await directory().sessionIsCurrent(userId, 0)).toBe(false);
    expect(await directory().identityTokenForValidation(userId)).toBeNull();
  });

  it("refreshes the identity validation timestamp after a successful lazy check", async () => {
    const userId = nextNumericId();
    await directory().touchUser(userId, "valid_identity");
    const oldValidation = Date.now() - 60 * 60_000 - 1;
    await directory().storeIdentityToken(userId, "old-identity-token", oldValidation);
    const cookie = await sessionCookie(userId, "valid_identity");
    const fetcher = vi.fn(async () => Response.json({
      client_id: testEnv.TWITCH_CLIENT_ID, user_id: userId, login: "valid_identity", scopes: null, expires_in: 3600
    }));
    vi.stubGlobal("fetch", fetcher);

    const response = await handleRequest(sessionRequest("/api/channels", cookie), env);

    expect(response.status).toBe(200);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect((await directory().identityTokenForValidation(userId))?.validatedAt).toBeGreaterThan(oldValidation);
  });

  it("claims Directory capacity before activating the channel object", async () => {
    const calls: string[] = [];
    const fakeEnv = {
      DIRECTORY: { getByName: () => ({
        allChannels: async () => [],
        setStatus: async (_id: string, status: string) => {
          calls.push(`directory:${status}`);
          return { ok: true };
        }
      }) },
      CHANNEL: { getByName: () => ({ activate: async () => { calls.push("channel:activate"); return true; } }) }
    } as unknown as WorkerEnvironment;

    const result = await activateChannel(fakeEnv, "6789");

    expect(result).toEqual({ ok: true });
    expect(calls).toEqual(["directory:active", "channel:activate"]);

    const blockedActivate = vi.fn(async () => true);
    const blocked = await activateChannel({
      DIRECTORY: { getByName: () => ({
        allChannels: async () => [],
        setStatus: async () => ({ ok: false, error: "channel_suspended" })
      }) },
      CHANNEL: { getByName: () => ({ activate: blockedActivate }) }
    } as unknown as WorkerEnvironment, "6789");

    expect(blocked).toEqual({ ok: false, error: "channel_suspended" });
    expect(blockedActivate).not.toHaveBeenCalled();

    const failedCalls: string[] = [];
    const failed = await activateChannel({
      DIRECTORY: { getByName: () => ({
        allChannels: async () => [],
        setStatus: async (_id: string, status: string) => {
          failedCalls.push(`directory:${status}`);
          return { ok: true };
        }
      }) },
      CHANNEL: { getByName: () => ({
        activate: async () => { failedCalls.push("channel:activate"); return false; }
      }) }
    } as unknown as WorkerEnvironment, "6789");

    expect(failed).toEqual({ ok: false, error: "channel_suspended" });
    expect(failedCalls).toEqual(["directory:active", "channel:activate", "directory:invited"]);
  });

  it("preserves an already active Directory status when replacement credentials fail validation", async () => {
    const statuses: string[] = [];
    const result = await activateChannel({
      DIRECTORY: { getByName: () => ({
        allChannels: async () => [{ channelId: "6789", status: "active" }],
        setStatus: async (_id: string, status: string) => {
          statuses.push(status);
          return { ok: true };
        }
      }) },
      CHANNEL: { getByName: () => ({ activate: async () => false }) }
    } as unknown as WorkerEnvironment, "6789");

    expect(result).toEqual({ ok: false, error: "channel_suspended" });
    expect(statuses).toEqual(["active"]);
  });

  it("reports the cause of a failed activation only in local modes and never in the result", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const activateWith = (vars: Partial<WorkerEnvironment>) => activateChannel({
      ...vars,
      DIRECTORY: { getByName: () => ({ allChannels: async () => [], setStatus: async () => ({ ok: true }) }) },
      CHANNEL: { getByName: () => ({ activate: async () => { throw new Error("boom"); } }) }
    } as unknown as WorkerEnvironment, "6789");
    const failure = { ok: false, error: "channel_activation_failed" };
    try {
      expect(await activateWith({})).toEqual(failure);
      expect(await activateWith({ DEV_MODE: "0", TEST_MODE: "0" })).toEqual(failure);
      expect(log).not.toHaveBeenCalled();

      expect(await activateWith({ DEV_MODE: "1" })).toEqual(failure);
      expect(await activateWith({ TEST_MODE: "1" })).toEqual(failure);
      expect(log.mock.calls).toEqual([["channel_activation_failed: boom"], ["channel_activation_failed: boom"]]);
    } finally {
      log.mockRestore();
    }
  });

  it("rejects forged links before calling getByName on every token route", async () => {
    const getByName = vi.fn(() => {
      throw new Error("a forged token must not touch a channel object");
    });
    const fakeEnv = {
      LINK_KEY: testEnv.LINK_KEY,
      CHANNEL: { getByName }
    } as unknown as WorkerEnvironment;
    const forged = `12345.o0.${"0".repeat(64)}`;

    const requests = [
      request(`/o/${forged}`),
      request(`/goal/${forged}?counter=goal-counter`),
      request(`/stage/${forged}`),
      request("/ws?r=overlay", {
        headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${forged}` }
      }),
      request(`/media/c/54321/media/image?t=${forged}`)
    ];
    const responses = await Promise.all(requests.map((item) => handleRequest(item, fakeEnv)));

    expect(responses.every((response) => response.status === 404)).toBe(true);
    expect(getByName).not.toHaveBeenCalled();
  });

  it("returns 404 for the removed stage page", async () => {
    const response = await handleRequest(request("/stage/legacy-stage-token"), env);

    expect(response.status).toBe(404);
  });

  it("accepts the Topfi overlay and API URLs without returning their saved values", async () => {
    const { channelId } = await addActiveChannel();
    const values = { overlay_url: "https://topfi.example/widget#key=overlay-secret",
      api_url: "https://topfi.example", api_key: "api-secret" };
    const setTopfiSecret = vi.fn(async () => ({ ok: true }));
    const fakeEnv = {
      SESSION_KEY: testEnv.SESSION_KEY,
      PUBLIC_BASE_URL: "https://alertwerk.test",
      SUPER_ADMIN_IDS: channelId,
      DIRECTORY: { getByName: () => ({ sessionIsCurrent: async () => true,
        identityTokenForValidation: async () => ({ accessToken: "fixture-token", validatedAt: Date.now(), generation: 1 }),
        markIdentityTokenValidated: async () => true,
        invalidateIdentityToken: async () => 1,
        authorize: async () => "admin",
        channelStatus: async () => "active"
      }) },
      CHANNEL: { getByName: () => ({ setTopfiSecret }) }
    } as unknown as WorkerEnvironment;
    const cookie = await sessionCookie(channelId, "topfi_admin");
    const response = await handleRequest(sessionRequest(`/api/c/${channelId}/topfi/secrets`, cookie, {
      method: "PUT", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify(values)
    }), fakeEnv);

    expect(response.status).toBe(200);
    expect(setTopfiSecret).toHaveBeenCalledWith(values,
      { kind: "user", id: channelId, login: "topfi_admin", role: "admin" });
    const body = await response.text();
    expect(body).not.toContain(values.overlay_url);
    expect(body).not.toContain(values.api_key);
  });

  it("returns 503 when a signing or bearer key is shorter than 32 characters", async () => {
    const channelLookup = vi.fn(() => ({ checkLink: vi.fn(async () => true) }));
    const currentEnv = {
      LINK_KEY: "short-link",
      SESSION_KEY: "short-session",
      ADMIN_TOKEN: "short-admin",
      CHANNEL: { getByName: channelLookup },
      DIRECTORY: { getByName: () => ({
        sessionIsCurrent: async () => true,
        allChannels: async () => []
      }) }
    } as unknown as WorkerEnvironment;
    const longToken = await signLink(testEnv.LINK_KEY!, "6789", "o", 0);

    const link = await handleRequest(request(`/o/${longToken}`), currentEnv);
    const session = await handleRequest(request("/api/channels", {
      headers: { cookie: "__Host-aw_session=invalid" }
    }), currentEnv);
    const admin = await handleRequest(request("/admin/channels", {
      headers: { authorization: "Bearer short-admin" }
    }), currentEnv);

    expect(link.status).toBe(503);
    expect(session.status).toBe(503);
    expect(admin.status).toBe(503);
    expect(channelLookup).not.toHaveBeenCalled();
  });

  it("keeps signed link routing isolated by channel and serves the matching websocket", async () => {
    const { channelId } = await addActiveChannel();
    const token = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);

    const foreignMedia = await handleRequest(request(`/media/c/${nextNumericId()}/media/file?t=${token}`), env);
    const goalToken = await signLink(testEnv.LINK_KEY!, channelId, "g", 0);
    const goalWithCounter = await handleRequest(request(`/goal/${goalToken}?counter=raids`), env);
    const overlay = await handleRequest(request(`/o/${token}`), env);
    const websocket = await handleRequest(request("/ws?r=overlay", {
      headers: {
        upgrade: "websocket",
        "sec-websocket-protocol": `alertwerk.v1, tok.${token}`
      }
    }), env);

    expect(foreignMedia.status).toBe(404);
    expect(goalWithCounter.status).toBe(200);
    expect(await goalWithCounter.text()).toContain("createSocketClient(token,'goal&c='+encodeURIComponent(counter)");
    expect(overlay.status).toBe(200);
    expect(overlay.headers.get("cache-control")).toBe("no-store");
    expect(await overlay.text()).toContain(`const token=${JSON.stringify(token)}`);
    expect(websocket.status).toBe(101);
  });

  it("rechecks media authorization before every protected read", async () => {
    const channelId = nextNumericId();
    const token = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);
    const checkLink = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const mediaGet = vi.fn(async () => ({
      body: new Response("fixture media").body!, size: 13, httpMetadata: { contentType: "text/plain" },
      httpEtag: "fixture-etag", uploaded: new Date()
    }));
    const fakeEnv = {
      LINK_KEY: testEnv.LINK_KEY,
      CHANNEL: { getByName: () => ({ checkLink }) },
      MEDIA: { get: mediaGet }
    } as unknown as WorkerEnvironment;
    const path = `/media/c/${channelId}/media/file.txt?t=${encodeURIComponent(token)}`;

    const first = await handleRequest(request(path), fakeEnv);
    const second = await handleRequest(request(path), fakeEnv);

    expect(first.status).toBe(200);
    expect(second.status).toBe(404);
    expect(checkLink).toHaveBeenCalledTimes(2);
    expect(mediaGet).toHaveBeenCalledTimes(1);
    expect(first.headers.get("content-security-policy")).toBe("default-src 'none'; sandbox");
  });

  it("asks the channel object once for an overlay media request", async () => {
    const channelId = nextNumericId();
    const token = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);
    const calls: unknown[][] = [];
    const stub = new Proxy({}, { get: (_target, name) => async (...args: unknown[]) => {
      calls.push([name, ...args]);
      return true;
    } });
    const fakeEnv = {
      LINK_KEY: testEnv.LINK_KEY,
      CHANNEL: { getByName: () => stub },
      MEDIA: { get: async () => ({
        body: new Response("fixture media").body!, size: 13, httpMetadata: { contentType: "text/plain" },
        httpEtag: "fixture-etag", uploaded: new Date()
      }) }
    } as unknown as WorkerEnvironment;
    const key = `c/${channelId}/media/file.txt`;

    const response = await handleRequest(request(`/media/${key}?t=${encodeURIComponent(token)}`), fakeEnv);

    expect(response.status).toBe(200);
    expect(calls).toEqual([["checkLink", channelId, "o", 0, key]]);
  });

  it.each(["active", "invited"] as const)(
    "serves media to a session only while they are not being deleted (%s channel)", async (status) => {
      let channelId: string;
      let login: string;
      if (status === "active") ({ channelId, login } = await addActiveChannel());
      else {
        channelId = nextNumericId();
        login = `invited_${fixtureSequence}`;
        await directory().touchUser(channelId, login);
        await directory().addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
        trackedWorkerChannel(channelId);
      }
      const cookie = await sessionCookie(channelId, login);
      const bucket = testEnv.MEDIA;
      const key = `c/${channelId}/media/session`;
      const orphan = `c/${channelId}/media/orphan`;
      const unrowed = [`tts/${channelId}/voice.mp3`, "default/without-row.png"];
      for (const name of [key, orphan, ...unrowed]) await bucket.put(name, "abcdef");
      const sql = (query: string) => runInDurableObject(env.CHANNEL.getByName(channelId),
        (_instance: unknown, state: DurableObjectState) => { state.storage.sql.exec(query, key); });
      await sql(`INSERT INTO media (r2_key, kind, mime, bytes, name, created_at)
        VALUES (?, 'image', 'image/png', 6, 'session', 1)`);
      const get = async (name: string, headers: Record<string, string> = {}) => {
        const response = await handleRequest(
          sessionRequest(`/media/${encodeURIComponent(name)}`, cookie, { headers }), env);
        await response.arrayBuffer();
        return response.status;
      };

      for (const name of [key, ...unrowed]) expect(await get(name), name).toBe(200);
      expect(await get(key, { Range: "bytes=1-3" })).toBe(206);
      expect(await get(orphan)).toBe(404);

      await sql("UPDATE media SET pending_deletion = 1 WHERE r2_key = ?");

      expect(await get(key)).toBe(404);
      expect(await get(key, { Range: "bytes=1-3" })).toBe(404);
      for (const name of unrowed) expect(await get(name), name).toBe(200);
      for (const name of [key, orphan, ...unrowed]) await bucket.delete(name);
    });

  it("serves TTS clips only to the matching channel overlay", async () => {
    const channelId = nextNumericId();
    const otherChannelId = nextNumericId();
    const token = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);
    const checkLink = vi.fn(async () => true);
    const mediaGet = vi.fn(async () => ({
      body: new Response("fixture audio").body!, size: 13, httpMetadata: { contentType: "audio/mpeg" },
      httpEtag: "fixture-audio", uploaded: new Date()
    }));
    const fakeEnv = {
      LINK_KEY: testEnv.LINK_KEY,
      CHANNEL: { getByName: () => ({ checkLink }) },
      MEDIA: { get: mediaGet }
    } as unknown as WorkerEnvironment;

    const ownClip = await handleRequest(request(`/media/tts/${channelId}/voice.mp3?t=${encodeURIComponent(token)}`), fakeEnv);
    const otherClip = await handleRequest(request(`/media/tts/${otherChannelId}/voice.mp3?t=${encodeURIComponent(token)}`), fakeEnv);

    expect(ownClip.status).toBe(200);
    expect(new TextDecoder().decode(await ownClip.arrayBuffer())).toBe("fixture audio");
    expect(otherClip.status).toBe(404);
    expect(checkLink).toHaveBeenCalledOnce();
    expect(mediaGet).toHaveBeenCalledOnce();
  });

  it("lets owners and managers list and reconcile EventSub subscriptions, nobody else", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const managerId = nextNumericId();
    const managerLogin = `reconcile_manager_${fixtureSequence}`;
    await directory().touchUser(managerId, managerLogin);
    await directory().addMember(channelId, managerId, managerLogin, "manager", channelId);
    const managerCookie = await sessionCookie(managerId, managerLogin);
    let sequence = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/oauth2/token")) return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      if (new URL(url).pathname.endsWith("/eventsub/subscriptions") && (init?.method ?? "GET") === "GET") {
        return Response.json({ data: [] });
      }
      sequence += 1;
      return Response.json({ data: [{ id: `fixture-sub-${sequence}` }] }, { status: 202 });
    }));

    const reconciled = await handleRequest(sessionRequest(`/api/c/${channelId}/subscriptions/reconcile`, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
    }), env);
    const listed = await handleRequest(sessionRequest(`/api/c/${channelId}/subscriptions`, cookie), env);
    const post = { method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: "{}" };
    const attempt = async (cookie: string) => [
      (await handleRequest(sessionRequest(`/api/c/${channelId}/subscriptions`, cookie), env)).status,
      (await handleRequest(sessionRequest(`/api/c/${channelId}/subscriptions/reconcile`, cookie, post), env)).status
    ];
    const listedForManager = await handleRequest(sessionRequest(`/api/c/${channelId}/subscriptions`, managerCookie), env);
    const byManager = await attempt(managerCookie);
    const stored = await (trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc).getEventSubState();
    const other = await addActiveChannel();
    const strangerId = nextNumericId();
    await directory().touchUser(strangerId, "other_manager");
    await directory().addMember(other.channelId, strangerId, "other_manager", "manager", other.channelId);
    const byStranger = await attempt(await sessionCookie(strangerId, "other_manager"));
    expect(await directory().removeMember(channelId, managerId)).toBe(managerLogin);
    const byRemoved = await attempt(managerCookie);

    expect(reconciled.status).toBe(200);
    expect(await reconciled.json()).toMatchObject({ ok: true, created: 15, subscriptionCount: 15 });
    // The stored state also holds fingerprints of the installation-wide secret; they stay inside the server.
    expect(stored).toHaveProperty("secretVersions");
    for (const response of [listed, listedForManager]) {
      expect(await response.json()).toEqual({
        subscriptions: { ids: Array.from({ length: 15 }, (_, index) => `fixture-sub-${index + 1}`) },
        sync: { status: "ok", updatedAt: expect.any(Number), failedTypes: [] }
      });
    }
    expect(byManager).toEqual([200, 200]);
    // Without a role in this channel, the channel does not exist for them.
    expect(byStranger).toEqual([404, 404]);
    expect(byRemoved).toEqual([404, 404]);
  });

  it("refreshes persisted EventSub coverage after verification-pending subscriptions are enabled", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const channelStub = trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc;
    const remote = new Map<string, Record<string, unknown>>();
    let sequence = 0;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const method = init?.method ?? "GET";
      if (url.pathname.endsWith("/oauth2/token")) {
        return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "GET") {
        return Response.json({ data: [...remote.values()] });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "POST") {
        sequence += 1;
        const requestBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        const item = { id: `pending-sub-${sequence}`, ...requestBody,
          status: "webhook_callback_verification_pending" };
        remote.set(String(item.id), item);
        return Response.json({ data: [item] }, { status: 202 });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && method === "DELETE") {
        remote.delete(url.searchParams.get("id") ?? "");
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected_eventsub_request:${method}:${url.pathname}`);
    }));
    const reconcile = () => handleRequest(sessionRequest(`/api/c/${channelId}/subscriptions/reconcile`, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
    }), env);

    const first = await reconcile();
    expect(first.status).toBe(200);
    expect(await channelStub.getEventSubState()).toMatchObject({ ids: expect.arrayContaining(["pending-sub-1"]) });
    expect(await channelStub.eventSubRetryForTest()).toMatchObject({ reason: "partial_create", attempt: 0 });

    for (const [id, subscription] of remote) remote.set(id, { ...subscription, status: "enabled" });
    const second = await reconcile();

    expect(second.status).toBe(200);
    expect(Object.values((await channelStub.getEventSubState()).enabledTypesById ?? {}))
      .toContain("channel.subscribe");
  });

  it("does not make Twitch subscription changes for an invited channel", async () => {
    const channelId = nextNumericId();
    const login = `invited_${fixtureSequence}`;
    await directory().touchUser(channelId, login);
    await directory().addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
    const cookie = await sessionCookie(channelId, login);
    const fetcher = vi.fn(async () => { throw new Error("inactive_channel_must_not_call_twitch"); });
    vi.stubGlobal("fetch", fetcher);

    const response = await handleRequest(sessionRequest(`/api/c/${channelId}/subscriptions/reconcile`, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
    }), env);

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ error: "channel_not_active" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects goal tokens on the overlay route", async () => {
    const { channelId } = await addActiveChannel();
    const goalToken = await signLink(testEnv.LINK_KEY!, channelId, "g", 0);

    const response = await handleRequest(request(`/o/${goalToken}`), env);

    expect(response.status).toBe(404);
  });

  it("rejects pre-rotation links on both the overlay page and websocket route", async () => {
    const { channelId } = await addActiveChannel();
    const oldToken = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);
    const beforeRotate = await handleRequest(request(`/o/${oldToken}`), env);
    const oldSocketBeforeRotate = await handleRequest(request("/ws?r=overlay", {
      headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${oldToken}` }
    }), env);

    await (trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc).activate(channelId);
    await (trackedWorkerChannel(channelId) as unknown as {
      rotateLink(role: "overlay", actor: ChangeActor): Promise<number | null>
    }).rotateLink("overlay", testActor);
    const overlay = await handleRequest(request(`/o/${oldToken}`), env);
    const socket = await handleRequest(request("/ws?r=overlay", {
      headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${oldToken}` }
    }), env);

    expect(beforeRotate.status).toBe(200);
    expect(oldSocketBeforeRotate.status).toBe(101);
    expect(overlay.status).toBe(404);
    expect(socket.status).toBe(404);
  });

  it("authorizes channel APIs by session role, applies CSRF checks, and revokes stale sessions", async () => {
    const { channelId, login } = await addActiveChannel();
    const managerId = nextNumericId();
    const managerLogin = `manager_${fixtureSequence}`;
    await directory().touchUser(managerId, managerLogin);
    await directory().addMember(channelId, managerId, managerLogin, "manager", channelId);
    const managerCookie = await sessionCookie(managerId, managerLogin);
    const ownerCookie = await sessionCookie(channelId, login);

    const channels = await handleRequest(sessionRequest("/api/channels", managerCookie), env);
    const api = await handleRequest(sessionRequest(`/api/c/${channelId}/rules`, managerCookie), env);
    const eventsApi = await handleRequest(sessionRequest(`/api/c/${channelId}/events`, managerCookie), env);
    const anonymousEvents = await handleRequest(request(`/api/c/${channelId}/events`), env);
    const csrfRejected = await handleRequest(sessionRequest(`/api/c/${channelId}/rules`, managerCookie, {
      method: "POST",
      headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: "{}"
    }), env);
    const managerRotate = await handleRequest(sessionRequest(`/api/c/${channelId}/links/overlay/rotate`, managerCookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: "{}"
    }), env);
    const ownerRotate = await handleRequest(sessionRequest(`/api/c/${channelId}/links/overlay/rotate`, ownerCookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: "{}"
    }), env);
    const rotated = await ownerRotate.json() as { url: string; generation: number };
    const token = rotated.url.split("/").pop()!;
    const verified = await verifyLink(testEnv.LINK_KEY!, token, "o");
    expect(channels.status).toBe(200);
    expect(await channels.json()).toMatchObject({ user_id: managerId, channels: [{ channelId, role: "manager" }] });
    expect(api.status).toBe(200);
    expect(await api.json()).toMatchObject({ rules: expect.arrayContaining([expect.objectContaining({ is_fallback: true })]) });
    expect(eventsApi.status).toBe(200);
    expect(await eventsApi.json()).toMatchObject({ events: [] });
    expect(anonymousEvents.status).toBe(401);
    expect(csrfRejected.status).toBe(403);
    expect(managerRotate.status).toBe(403);
    expect(ownerRotate.status).toBe(200);
    expect(rotated.generation).toBe(1);
    expect(verified).toMatchObject({ channelId, role: "o", generation: 1 });
    expect(await directory().bumpEpoch(managerId)).toBe(1);
    const staleChannelList = await handleRequest(sessionRequest("/api/channels", managerCookie), env);
    expect(staleChannelList.status).toBe(401);
  });

  it("creates counters from labels, renames and sets goals, and protects rule references", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const base = `/api/c/${channelId}`;
    const send = (path: string, method: string, body = "{}") => handleRequest(sessionRequest(`${base}${path}`, cookie, {
      method, headers: { origin: "https://alertwerk.test", "content-type": "application/json" }, body
    }), env);

    const createdResponse = await send("/counters", "POST", JSON.stringify({ label: "Twitch Subs" }));
    expect(createdResponse.status).toBe(201);
    const created = await createdResponse.json() as { name: string; label: string; value: number; goal: number | null };
    expect(created).toEqual({ name: "twitch-subs", label: "Twitch Subs", value: 0, goal: null });
    const duplicateResponse = await send("/counters", "POST", JSON.stringify({ label: "Twitch Subs" }));
    expect(duplicateResponse.status).toBe(409);
    expect(await duplicateResponse.json()).toEqual({ error: "counter_label_taken" });

    const updatedResponse = await send(`/counters/${created.name}`, "PATCH", JSON.stringify({ label: "Subs", goal: 20 }));
    expect(updatedResponse.status).toBe(200);
    expect(await updatedResponse.json()).toMatchObject({ name: created.name, label: "Subs", goal: 20 });
    const rulesRead = await handleRequest(sessionRequest(`${base}/rules?event_type=alertwerk.sub`, cookie), env);
    expect(rulesRead.status).toBe(200);
    const catalogResponse = await handleRequest(sessionRequest(`${base}/catalog`, cookie), env);
    expect(await catalogResponse.json()).toMatchObject({
      rule_event_types: expect.arrayContaining(["alertwerk.sub"]),
      rule_fields_by_event: { "alertwerk.sub": expect.arrayContaining([
        expect.objectContaining({ field: "ctx.sub_kind", label: "Art" }),
        expect.objectContaining({ field: "ctx.sub_months", label: "Monate dabei" }),
        expect.objectContaining({ field: "ctx.sub_streak_months", label: "Monate am Stück" })
      ]) }
    });
    const oldSplitRead = await handleRequest(sessionRequest(`${base}/rules?event_type=channel.subscribe`, cookie), env);
    expect(oldSplitRead.status).toBe(400);

    const oldSplitCreate = await send("/rules", "POST", JSON.stringify({ event_type: "channel.subscribe",
      name: "Rejected split", enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null,
      cooldown_s: 0, cooldown_scope: "rule", always_actions: [{ type: "ignore", count_as: null }], choices: [],
      expected_revision: 0 }));
    expect(oldSplitCreate.status).toBe(400);
    expect(await oldSplitCreate.json()).toMatchObject({ fields: [{ field: "event_type", code: "event_type" }] });
    const createdRuleResponse = await send("/rules", "POST", JSON.stringify({ event_type: "channel.follow",
      name: "Counter reference", enabled: true, priority: 0, conditions: { v: 1, all: [] }, text_override: null,
      cooldown_s: 0, cooldown_scope: "rule", always_actions: [{ type: "counter", counter: created.name, delta: 1 }],
      choices: [], expected_revision: 0 }));
    expect(createdRuleResponse.status).toBe(201);
    const countAsRuleResponse = await send("/rules", "POST", JSON.stringify({ event_type: "channel.follow",
      name: "Counter count-as reference", enabled: true, priority: 0, conditions: { v: 1, all: [] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: created.name }], choices: [], expected_revision: 0 }));
    expect(countAsRuleResponse.status).toBe(201);

    const blockedDelete = await send(`/counters/${created.name}`, "DELETE");
    expect(blockedDelete.status).toBe(409);
    expect(await blockedDelete.json()).toEqual({ error: "counter_in_use", rules: [
      "Counter reference", "Counter count-as reference"
    ] });
    const listed = await handleRequest(sessionRequest(`${base}/counters`, cookie), env);
    expect(await listed.json()).toMatchObject({ counters: [expect.objectContaining({
      name: created.name, label: "Subs", goal: 20
    })] });
  });

  it("does not instantiate a channel object for a valid session on an unknown API channel", async () => {
    const channelLookup = vi.fn(() => {
      throw new Error("unknown API channel must not instantiate a ChannelObject");
    });
    const fakeEnv = {
      SESSION_KEY: testEnv.SESSION_KEY,
      DIRECTORY: { getByName: () => ({
        sessionIsCurrent: async () => true,
        identityTokenForValidation: async () => ({ accessToken: "fixture-token", validatedAt: Date.now(), generation: 1 }),
        markIdentityTokenValidated: async () => true,
        invalidateIdentityToken: async () => 1,
        bumpEpoch: async () => 1,
        authorize: async () => null
      }) },
      CHANNEL: { getByName: channelLookup }
    } as unknown as WorkerEnvironment;
    const response = await handleRequest(sessionRequest(`/api/c/${nextNumericId()}`, await sessionCookie("7788", "reader")), fakeEnv);

    expect(response.status).toBe(404);
    expect(channelLookup).not.toHaveBeenCalled();
  });

  it("hides suspended channels from members and rejects their signed links", async () => {
    const { channelId } = await addActiveChannel();
    const memberId = nextNumericId();
    await directory().touchUser(memberId, "suspended_member");
    await directory().addMember(channelId, memberId, "suspended_member", "manager", channelId);
    const token = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);
    await (trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc).setSuspended(true, null, testActor);
    await directory().setStatus(channelId, "suspended");

    const api = await handleRequest(sessionRequest(`/api/c/${channelId}`, await sessionCookie(memberId, "suspended_member")), env);
    const link = await handleRequest(request(`/o/${token}`), env);

    expect(api.status).toBe(404);
    expect(link.status).toBe(404);
  });

  it("lets owners and managers write Topfi secrets without returning their values", async () => {
    // Behavior changed (issue #83): owner and manager may now write the credentials.
    const { channelId, login } = await addActiveChannel();
    const managerId = nextNumericId();
    await directory().touchUser(managerId, "topfi_manager");
    await directory().addMember(channelId, managerId, "topfi_manager", "manager", channelId);
    const values = { overlay_url: "https://topfi.example/widget#key=overlay-secret",
      api_url: "https://topfi.example", api_key: "api-secret" };
    const body = JSON.stringify(values);
    const headers = { origin: "https://alertwerk.test", "content-type": "application/json" };

    const owner = await handleRequest(sessionRequest(`/api/c/${channelId}/topfi/secrets`,
      await sessionCookie(channelId, login), { method: "PUT", headers, body }), env);
    const manager = await handleRequest(sessionRequest(`/api/c/${channelId}/topfi/secrets`,
      await sessionCookie(managerId, "topfi_manager"), { method: "PUT", headers, body }), env);

    expect(owner.status).toBe(200);
    expect(manager.status).toBe(200);
    for (const text of [await owner.text(), await manager.text()]) {
      expect(text).not.toContain(values.overlay_url);
      expect(text).not.toContain(values.api_key);
    }
  });

  it("rejects Topfi credential writes from non-members and enforces the origin allowlist for owner and manager", async () => {
    const { channelId, login } = await addActiveChannel();
    const managerId = nextNumericId();
    await directory().touchUser(managerId, "topfi_manager");
    await directory().addMember(channelId, managerId, "topfi_manager", "manager", channelId);
    const strangerId = nextNumericId();
    await directory().touchUser(strangerId, "topfi_stranger");
    const headers = { origin: "https://alertwerk.test", "content-type": "application/json" };
    const good = JSON.stringify({ overlay_url: "https://topfi.example/widget#key=k",
      api_url: "https://topfi.example", api_key: "api-secret" });
    const foreign = JSON.stringify({ overlay_url: "https://evil.example/widget#key=k",
      api_url: "https://topfi.example", api_key: "api-secret" });
    const put = async (uid: string, name: string, body: string) => (await handleRequest(
      sessionRequest(`/api/c/${channelId}/topfi/secrets`, await sessionCookie(uid, name),
        { method: "PUT", headers, body }), env)).status;

    expect([403, 404]).toContain(await put(strangerId, "topfi_stranger", good));
    expect(await put(channelId, login, foreign)).toBe(400);
    expect(await put(managerId, "topfi_manager", foreign)).toBe(400);
  });

  it("lets owner and manager remove the Topfi secrets, repeatedly and only from the own origin", async () => {
    const { channelId, login } = await addActiveChannel();
    const managerId = nextNumericId();
    await directory().touchUser(managerId, "topfi_manager");
    await directory().addMember(channelId, managerId, "topfi_manager", "manager", channelId);
    const strangerId = nextNumericId();
    await directory().touchUser(strangerId, "topfi_stranger");
    const url = `/api/c/${channelId}/topfi/secrets`;
    const json = { origin: "https://alertwerk.test", "content-type": "application/json" };
    const remove = async (uid: string, name: string, headers: Record<string, string> = json) => await handleRequest(
      sessionRequest(url, await sessionCookie(uid, name), { method: "DELETE", headers, body: "{}" }), testEnv);
    const topfi = trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc;
    const configure = async () => expect((await topfi.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=widget-secret",
      api_url: "https://topfi.example", api_key: "api-secret" }, testActor)).ok).toBe(true);
    const configured = async () => (await (await handleRequest(sessionRequest(`/api/c/${channelId}/topfi/status`,
      await sessionCookie(channelId, login)), testEnv)).json() as { configured?: boolean }).configured;

    await configure();
    expect([403, 404]).toContain((await remove(strangerId, "topfi_stranger")).status);
    expect((await handleRequest(request(url, { method: "DELETE", headers: json, body: "{}" }), testEnv)).status).toBe(401);
    expect((await remove(channelId, login, { ...json, origin: "https://evil.example" })).status).toBe(403);
    expect((await remove(channelId, login, { "content-type": "application/json" })).status).toBe(403);
    expect((await remove(channelId, login, { origin: json.origin, "content-type": "text/plain" })).status).toBe(403);
    expect(await configured()).toBe(true);

    for (const [uid, name] of [[channelId, login], [managerId, "topfi_manager"]] as const) {
      await configure();
      expect(await configured()).toBe(true);
      const first = await remove(uid, name);
      expect([first.status, await first.text()], name).toEqual([204, ""]);
      expect(await configured()).toBe(false);
      expect((await remove(uid, name)).status, name).toBe(204);
    }
  });

  it.each([["a configured super-admin", true, 204], ["an admin role without the configuration", false, 403]] as const)(
    "answers %s who removes the Topfi secrets", async (_who, listed, expected) => {
      const { channelId } = await addActiveChannel();
      const removeTopfiSecret = vi.fn(async () => ({ ok: true }));
      const fakeEnv = {
        SESSION_KEY: testEnv.SESSION_KEY,
        PUBLIC_BASE_URL: "https://alertwerk.test",
        SUPER_ADMIN_IDS: listed ? channelId : nextNumericId(),
        DIRECTORY: { getByName: () => ({ sessionIsCurrent: async () => true,
          identityTokenForValidation: async () => ({ accessToken: "fixture-token", validatedAt: Date.now(), generation: 1 }),
          markIdentityTokenValidated: async () => true,
          invalidateIdentityToken: async () => 1,
          authorize: async () => "admin",
          channelStatus: async () => "active"
        }) },
        CHANNEL: { getByName: () => ({ removeTopfiSecret }) }
      } as unknown as WorkerEnvironment;
      const response = await handleRequest(sessionRequest(`/api/c/${channelId}/topfi/secrets`,
        await sessionCookie(channelId, "topfi_admin"), {
          method: "DELETE", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
        }), fakeEnv);
      expect(response.status).toBe(expected);
      expect(removeTopfiSecret).toHaveBeenCalledTimes(listed ? 1 : 0);
    });

  it("rejects non-admin sessions from channel administration with or without a wrong bearer", async () => {
    const { channelId } = await addActiveChannel();
    const userId = nextNumericId();
    await directory().touchUser(userId, "regular_user");
    const cookie = await sessionCookie(userId, "regular_user");
    const suspendUrl = `/admin/channels/${channelId}/suspend`;
    const noBearerChannels = await handleRequest(sessionRequest("/admin/channels", cookie), env);
    const wrongBearerChannels = await handleRequest(sessionRequest("/admin/channels", cookie, {
      headers: { authorization: "Bearer wrong-token" }
    }), env);
    const noBearerSuspend = await handleRequest(sessionRequest(suspendUrl, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
    }), env);
    const wrongBearerSuspend = await handleRequest(sessionRequest(suspendUrl, cookie, {
      method: "POST", headers: {
        origin: "https://alertwerk.test", "content-type": "application/json", authorization: "Bearer wrong-token"
      }, body: "{}"
    }), env);

    expect(noBearerChannels.status).toBe(401);
    expect(wrongBearerChannels.status).toBe(401);
    expect(noBearerSuspend.status).toBe(401);
    expect(wrongBearerSuspend.status).toBe(401);
  });

  it("requires JSON and a matching Origin for all state-changing requests", async () => {
    const { channelId, login } = await addActiveChannel();
    const ownerCookie = await sessionCookie(channelId, login);
    const missingOrigin = await handleRequest(sessionRequest(`/api/c/${channelId}/rules`, ownerCookie, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}"
    }), env);
    const plainText = await handleRequest(sessionRequest(`/api/c/${channelId}/rules`, ownerCookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "text/plain" }, body: "{}"
    }), env);
    const wrongOrigin = await handleRequest(sessionRequest(`/api/c/${channelId}/rules`, ownerCookie, {
      method: "POST", headers: { origin: "https://other.example", "content-type": "application/json" }, body: "{}"
    }), env);
    const invalidJson = await handleRequest(sessionRequest(`/api/c/${channelId}/rules`, ownerCookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{"
    }), env);

    expect(missingOrigin.status).toBe(403);
    expect(plainText.status).toBe(403);
    expect(wrongOrigin.status).toBe(403);
    expect(invalidJson.status).toBe(400);
  });

  it("applies Origin and JSON checks to each rule, test, alert, list, and member write route", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const base = `/api/c/${channelId}`;
    const rulesResponse = await handleRequest(sessionRequest(`${base}/rules?event_type=channel.follow`, cookie), env);
    const rules = await rulesResponse.json() as { rules: Array<{ id: number; is_fallback: boolean }> };
    const fallback = rules.rules.find((item) => item.is_fallback)!;
    const alertsResponse = await handleRequest(sessionRequest(`${base}/alerts`, cookie), env);
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const alertDetailsResponse = await handleRequest(sessionRequest(`${base}/alerts/${alerts.alerts[0]!.id}`, cookie), env);
    const alert = await alertDetailsResponse.json() as { id: number };
    const listsResponse = await handleRequest(sessionRequest(`${base}/lists`, cookie), env);
    const lists = await listsResponse.json() as { lists: Array<{ id: number }> };
    const list = lists.lists[0]!;
    const memberId = nextNumericId();
    const writes: Array<{ path: string; method: string }> = [
      { path: "/rules", method: "POST" },
      { path: `/rules/${fallback.id}`, method: "PUT" },
      { path: `/rules/${fallback.id}`, method: "DELETE" },
      { path: "/rules/reorder", method: "POST" },
      { path: `/rules/${fallback.id}/preview`, method: "POST" },
      { path: "/rules/preview", method: "POST" },
      { path: "/test", method: "POST" },
      { path: "/alerts", method: "POST" },
      { path: `/alerts/${alert.id}`, method: "PUT" },
      { path: `/alerts/${alert.id}`, method: "DELETE" },
      { path: "/lists", method: "POST" },
      { path: `/lists/${list.id}`, method: "PUT" },
      { path: `/lists/${list.id}`, method: "DELETE" },
      { path: `/lists/${list.id}/members`, method: "POST" },
      { path: `/lists/${list.id}/members/${memberId}`, method: "DELETE" },
      { path: "/members", method: "POST" },
      { path: `/members/${memberId}`, method: "DELETE" },
      { path: "/counters", method: "POST" },
      { path: "/counters/fixture", method: "PUT" },
      { path: "/counters/fixture", method: "DELETE" },
      { path: "/counters/fixture/reset", method: "POST" }
    ];
    const send = (path: string, method: string, body: string, origin: string | null,
      contentType = "application/json") => {
      const headers = new Headers({ "content-type": contentType });
      if (origin !== null) headers.set("origin", origin);
      return handleRequest(sessionRequest(`${base}${path}`, cookie, { method, headers, body }), env);
    };
    for (const write of writes) {
      expect((await send(write.path, write.method, "{}", "https://elsewhere.example")).status,
        `wrong-origin:${write.method}:${write.path}`).toBe(403);
      expect((await send(write.path, write.method, "{}", null)).status,
        `missing-origin:${write.method}:${write.path}`).toBe(403);
      expect((await send(write.path, write.method, "{}", "https://alertwerk.test", "text/plain")).status,
        `non-json:${write.method}:${write.path}`).toBe(403);
    }
    const parsesBody: Array<{ path: string; method: string }> = [
      { path: "/rules", method: "POST" },
      { path: `/rules/${fallback.id}`, method: "PUT" },
      { path: `/rules/${fallback.id}`, method: "DELETE" },
      { path: "/rules/reorder", method: "POST" },
      { path: `/rules/${fallback.id}/preview`, method: "POST" },
      { path: "/rules/preview", method: "POST" },
      { path: "/test", method: "POST" },
      { path: "/alerts", method: "POST" },
      { path: `/alerts/${alert.id}`, method: "PUT" },
      { path: `/alerts/${alert.id}`, method: "DELETE" },
      { path: "/lists", method: "POST" },
      { path: `/lists/${list.id}`, method: "PUT" },
      { path: `/lists/${list.id}`, method: "DELETE" },
      { path: `/lists/${list.id}/members`, method: "POST" },
      { path: `/lists/${list.id}/members/${memberId}`, method: "DELETE" },
      { path: "/members", method: "POST" },
      { path: "/counters", method: "POST" },
      { path: "/counters/fixture", method: "PUT" }
    ];
    for (const write of parsesBody) {
      expect((await send(write.path, write.method, "{", "https://alertwerk.test")).status,
        `invalid-json:${write.method}:${write.path}`).toBe(400);
    }
    const oversizedWrites: Array<{ path: string; method: string; bytes: number }> = [
      { path: "/rules", method: "POST", bytes: 65 * 1024 },
      { path: `/rules/${fallback.id}`, method: "PUT", bytes: 65 * 1024 },
      { path: `/rules/${fallback.id}`, method: "DELETE", bytes: 65 * 1024 },
      { path: "/rules/reorder", method: "POST", bytes: 17 * 1024 },
      // Ein Entwurf darf so groß sein wie beim Speichern.
      { path: `/rules/${fallback.id}/preview`, method: "POST", bytes: 65 * 1024 },
      { path: "/rules/preview", method: "POST", bytes: 65 * 1024 },
      { path: "/test", method: "POST", bytes: 5 * 1024 },
      { path: "/alerts", method: "POST", bytes: 73 * 1024 },
      { path: `/alerts/${alert.id}`, method: "PUT", bytes: 73 * 1024 },
      { path: `/alerts/${alert.id}`, method: "DELETE", bytes: 376 * 1024 },
      { path: "/lists", method: "POST", bytes: 5 * 1024 },
      { path: `/lists/${list.id}`, method: "PUT", bytes: 5 * 1024 },
      { path: `/lists/${list.id}`, method: "DELETE", bytes: 5 * 1024 },
      { path: `/lists/${list.id}/members`, method: "POST", bytes: 5 * 1024 },
      { path: `/lists/${list.id}/members/${memberId}`, method: "DELETE", bytes: 5 * 1024 },
      { path: "/members", method: "POST", bytes: 3 * 1024 },
      { path: "/counters", method: "POST", bytes: 3 * 1024 },
      { path: "/counters/fixture", method: "PUT", bytes: 3 * 1024 }
    ];
    for (const write of oversizedWrites) {
      let sent = false;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sent) { sent = true; controller.enqueue(new Uint8Array(write.bytes).fill(65)); }
          else controller.close();
        }
      });
      const response = await handleRequest(sessionRequest(`${base}${write.path}`, cookie, {
        method: write.method,
        headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
        body, duplex: "half"
      } as RequestInit & { duplex: "half" }), env);
      expect(response.status, `oversize:${write.method}:${write.path}`).toBe(413);
    }
  });

  it("rejects non-object suspension bodies before touching channel state", async () => {
    const { channelId } = await addActiveChannel();
    const token = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);
    const response = await handleRequest(request(`/admin/channels/${channelId}/suspend`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${testEnv.ADMIN_TOKEN}`,
        origin: "https://alertwerk.test",
        "content-type": "application/json"
      },
      body: "[]"
    }), env);

    expect(response.status).toBe(400);
    expect((await directory().allChannels()).find((row) => row.channelId === channelId)?.status).toBe("active");
    expect((await handleRequest(request(`/o/${token}`), env)).status).toBe(200);
  });

  it("streams JSON size checks and cancels an oversized request body", async () => {
    let cancelled = false;
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        if (pulls === 1) controller.enqueue(new Uint8Array(3_000).fill(65));
        else controller.close();
      },
      cancel() { cancelled = true; }
    });
    const resolve = vi.fn<HelixLoginResolver>(async () => null);
    const oversized = new Request("https://alertwerk.test/admin/channels", {
      method: "POST",
      headers: {
        authorization: `Bearer ${testEnv.ADMIN_TOKEN}`,
        origin: "https://alertwerk.test",
        "content-type": "application/json"
      },
      body,
      duplex: "half"
    } as RequestInit & { duplex: "half" });

    const response = await handleRequest(oversized, env, resolve);

    expect(response.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(resolve).not.toHaveBeenCalled();

    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    let rulesCancelled = false;
    const rulesBody = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(70 * 1024).fill(65)); },
      cancel() { rulesCancelled = true; }
    });
    const oversizedRule = sessionRequest(`/api/c/${channelId}/rules`, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: rulesBody, duplex: "half"
    } as RequestInit & { duplex: "half" });
    const rulesResponse = await handleRequest(oversizedRule, env);
    expect(rulesResponse.status).toBe(413);
    expect(rulesCancelled).toBe(true);
  });

  it("limits Topfi status checks to six per channel per minute", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2099-01-01T00:00:00.000Z"));
    const { channelId, login } = await addActiveChannel();
    await (trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc).setTopfiSecret({
      overlay_url: "https://topfi.example/widget#key=widget-secret", api_url: "https://topfi.example", api_key: "api-secret"
    }, testActor);
    const ownerCookie = await sessionCookie(channelId, login);
    const headers = { origin: "https://alertwerk.test", "content-type": "application/json" };
    const responses = await Promise.all(Array.from({ length: 7 }, () => handleRequest(sessionRequest(
      `/api/c/${channelId}/topfi/check`, ownerCookie, { method: "POST", headers, body: "{}" }
    ), env)));
    const statuses = responses.map((response) => response.status);

    expect(statuses.filter((status) => status === 202)).toHaveLength(6);
    expect(statuses.filter((status) => status === 429)).toHaveLength(1);
    expect(statuses.every((status) => status === 202 || status === 429)).toBe(true);
    expect(await (trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc).fetchCallsForTest()).toEqual([]);
  });

  it("serves nonced Goal and overlay styles allowed by their Content Security Policies", async () => {
    const { channelId } = await addActiveChannel();
    const token = await signLink(testEnv.LINK_KEY!, channelId, "g", 0);
    const overlayToken = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);

    const response = await handleRequest(request(`/goal/${token}`), env);
    const html = await response.text();
    const nonce = html.match(/<style nonce="([^"]+)"/u)?.[1];
    const overlay = await handleRequest(request(`/o/${overlayToken}`), env);
    const overlayHtml = await overlay.text();
    const overlayNonce = overlayHtml.match(/<style nonce="([^"]+)"/u)?.[1];

    expect(response.status).toBe(200);
    expect(nonce).toBeTruthy();
    expect(response.headers.get("content-security-policy")).toContain(`style-src 'nonce-${nonce}'`);
    expect(overlay.status).toBe(200);
    expect(overlayNonce).toBeTruthy();
    expect(overlay.headers.get("content-security-policy")).toContain(`style-src 'nonce-${overlayNonce}'`);
  });

  it("lets managers read the team, and only channel owners add and remove managers", async () => {
    const { channelId, login } = await addActiveChannel();
    expect((await directory().allChannels()).find((channel) => channel.channelId === channelId)?.status).toBe("active");
    const managerId = nextNumericId();
    const ownerCookie = await sessionCookie(channelId, login);
    const managerResolver = vi.fn<HelixLoginResolver>(async (resolvedLogin) => ({
      id: managerId,
      login: resolvedLogin,
      displayName: "Helper"
    }));
    const added = await handleRequest(sessionRequest(`/api/c/${channelId}/members`, ownerCookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ login: "helper" })
    }), env, managerResolver);
    await directory().touchUser(managerId, "helper");
    const managerCookie = await sessionCookie(managerId, "helper");
    const managerList = await handleRequest(sessionRequest(`/api/c/${channelId}/members`, managerCookie), env);
    const managerAdd = await handleRequest(sessionRequest(`/api/c/${channelId}/members`, managerCookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ login: "another" })
    }), env, managerResolver);
    const managerRemove = await handleRequest(sessionRequest(`/api/c/${channelId}/members/${managerId}`, managerCookie, {
      method: "DELETE",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" }
    }), env);
    const ownerList = await handleRequest(sessionRequest(`/api/c/${channelId}/members`, ownerCookie), env);
    const other = await addActiveChannel();
    const strangerId = nextNumericId();
    await directory().touchUser(strangerId, "other_manager");
    await directory().addMember(other.channelId, strangerId, "other_manager", "manager", other.channelId);
    const strangerList = await handleRequest(sessionRequest(`/api/c/${channelId}/members`,
      await sessionCookie(strangerId, "other_manager")), env);
    const removed = await handleRequest(sessionRequest(`/api/c/${channelId}/members/${managerId}`, ownerCookie, {
      method: "DELETE",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" }
    }), env);

    expect(managerResolver).toHaveBeenCalledTimes(1);
    expect(added.status, await added.clone().text()).toBe(201);
    expect(await added.json()).toMatchObject({ user_id: managerId, login: "helper", role: "manager" });
    // A manager reads login, role and time, no ids.
    const addedAt = expect.any(Number);
    expect(await managerList.json()).toEqual({ members: [
      { login: "helper", role: "manager", addedAt }, { login, role: "owner", addedAt }] });
    expect(await ownerList.json()).toEqual({ members: [
      { userId: managerId, login: "helper", role: "manager", addedAt }, { userId: channelId, login, role: "owner", addedAt }] });
    expect(managerAdd.status).toBe(403);
    expect(managerRemove.status).toBe(403);
    expect(strangerList.status).toBe(404);
    expect(removed.status).toBe(204);
    expect(await directory().authorize(managerId, 0, channelId)).toBeNull();
    expect((await handleRequest(sessionRequest(`/api/c/${channelId}/members`, managerCookie), env)).status).toBe(404);
  });

  it("uses manual redirects for Helix requests and reports a 302 as unavailable", async () => {
    const requests: Array<{ url: string; redirect: RequestRedirect | undefined }> = [];
    const addChannel = vi.fn(async () => ({ ok: true }));
    const getAppAccessToken = vi.fn(async () => "access-token");
    const fakeEnv = {
      ADMIN_TOKEN: testEnv.ADMIN_TOKEN,
      PUBLIC_BASE_URL: "https://alertwerk.test",
      TWITCH_CLIENT_ID: "twitch-client-id",
      TWITCH_CLIENT_SECRET: "twitch-client-secret",
      DIRECTORY: { getByName: () => ({ addChannel }) },
      CHANNEL: { getByName: (name: string) => {
        expect(name).toBe("application");
        return { getAppAccessToken, getUserByLogin: async (login: string) =>
          lookupTwitchUser(await getAppAccessToken(), "twitch-client-id", login) };
      } }
    } as unknown as WorkerEnvironment;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), redirect: init?.redirect });
      return new Response(null, { status: 302, headers: { location: "https://api.twitch.tv/helix/redirected" } });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await handleRequest(request("/admin/channels", {
      method: "POST",
      headers: {
        authorization: `Bearer ${testEnv.ADMIN_TOKEN}`,
        origin: "https://alertwerk.test",
        "content-type": "application/json"
      },
      body: JSON.stringify({ login: "redirected" })
    }), fakeEnv);

    expect(requests).toEqual([
      { url: "https://api.twitch.tv/helix/users?login=redirected", redirect: "manual" }
    ]);
    expect(getAppAccessToken).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: "helix_unavailable" });
    expect(addChannel).not.toHaveBeenCalled();
  });

  it("does not rotate a valid link when its signing key or public base is missing", async () => {
    const getByName = vi.fn(() => ({ rotateLink: vi.fn() }));
    const fakeEnv = {
      SESSION_KEY: testEnv.SESSION_KEY,
      PUBLIC_BASE_URL: "https://alertwerk.test",
      DIRECTORY: { getByName: () => ({
        sessionIsCurrent: async () => true,
        identityTokenForValidation: async () => ({ accessToken: "fixture-token", validatedAt: Date.now(), generation: 1 }),
        markIdentityTokenValidated: async () => true,
        invalidateIdentityToken: async () => 1,
        bumpEpoch: async () => 1,
        authorize: async () => "owner",
        channelStatus: async () => "active"
      }) },
      CHANNEL: { getByName }
    } as unknown as WorkerEnvironment;
    const cookie = await sessionCookie("456", "caster");
    const response = await handleRequest(sessionRequest("/api/c/456/links/overlay/rotate", cookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: "{}"
    }), fakeEnv);

    expect(response.status).toBe(503);
    expect(getByName).not.toHaveBeenCalled();
  });

  it("requires an HTTPS public base except for localhost in dev and test", async () => {
    const sessionKey = testEnv.SESSION_KEY!;
    const cookie = await sessionCookie("456", "caster");
    const getByName = vi.fn(() => ({
      getLinkGenerations: async () => ({ overlay: 0, goal: 0 }),
      checkLink: async () => true
    }));
    const envForBase = (base: string, testMode?: string): WorkerEnvironment => ({
      LINK_KEY: testEnv.LINK_KEY,
      SESSION_KEY: sessionKey,
      PUBLIC_BASE_URL: base,
      TEST_MODE: testMode,
      DIRECTORY: { getByName: () => ({
        sessionIsCurrent: async () => true,
        identityTokenForValidation: async () => ({ accessToken: "fixture-token", validatedAt: Date.now(), generation: 1 }),
        markIdentityTokenValidated: async () => true,
        invalidateIdentityToken: async () => 1,
        bumpEpoch: async () => 1,
        authorize: async () => "owner",
        channelStatus: async () => "active"
      }) },
      CHANNEL: { getByName }
    } as unknown as WorkerEnvironment);

    const remoteHttp = await handleRequest(sessionRequest("/api/c/456/links", cookie),
      envForBase("http://alertwerk.example", "1"));
    expect(getByName).not.toHaveBeenCalled();
    const localHttp = await handleRequest(sessionRequest("/api/c/456/links", cookie),
      envForBase("http://localhost:22173", "1"));

    expect(remoteHttp.status).toBe(503);
    expect(localHttp.status).toBe(200);
    expect((await localHttp.json() as { links: Record<string, string> }).links.overlay)
      .toMatch(/^http:\/\/localhost:22173\//u);
  });

  it("flags only configured super-admins in the channel list", async () => {
    const adminId = "9001";
    const ownerId = nextNumericId();
    await directory().touchUser(adminId, "admin");
    await directory().touchUser(ownerId, "plain_user");
    const admin = await handleRequest(sessionRequest("/api/channels", await sessionCookie(adminId, "admin")), env);
    const plain = await handleRequest(sessionRequest("/api/channels", await sessionCookie(ownerId, "plain_user")), env);

    expect((await admin.json() as { super_admin: boolean }).super_admin).toBe(true);
    expect((await plain.json() as { super_admin: boolean }).super_admin).toBe(false);
  });

  it("creates invited channels through an injected Helix resolver and suspends them", async () => {
    const adminId = "9001";
    await directory().touchUser(adminId, "admin");
    const adminCookie = await sessionCookie(adminId, "admin");
    const createdId = nextNumericId();
    const resolver = vi.fn<HelixLoginResolver>(async (login) => ({
      id: createdId,
      login,
      displayName: "New Channel"
    }));
    const created = await handleRequest(sessionRequest("/admin/channels", adminCookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ login: "new_channel" })
    }), env, resolver);
    const createdBody = await created.json() as { channel_id: string; status: string; settings_url: string };
    await directory().touchUser(createdId, "new_channel");
    const invitedOwnerCookie = await sessionCookie(createdId, "new_channel");
    const invitedRotate = await handleRequest(sessionRequest(`/api/c/${createdId}/links/overlay/rotate`,
      invitedOwnerCookie, {
        method: "POST",
        headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
        body: "{}"
      }), env);
    const list = await handleRequest(sessionRequest("/admin/channels", adminCookie), env);
    const suspended = await handleRequest(sessionRequest(`/admin/channels/${createdId}/suspend`, adminCookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: "{}"
    }), env);
    const rows = await directory().allChannels();

    expect(resolver).toHaveBeenCalledWith("new_channel");
    expect(created.status).toBe(201);
    expect(createdBody).toMatchObject({ channel_id: createdId, status: "invited", settings_url: `/settings/${createdId}` });
    expect(invitedRotate.status).toBe(200);
    expect(list.status).toBe(200);
    const listBody = await list.json() as { channels: Array<Record<string, unknown>> };
    expect(listBody.channels).toEqual(expect.arrayContaining([
      expect.objectContaining({ channelId: createdId, status: "invited" })
    ]));
    expect(suspended.status).toBe(200);
    expect(rows.find((row) => row.channelId === createdId)?.status).toBe("suspended");
  });

  it("runs the Topfi status probe from the channel object and never returns its key", async () => {
    const { channelId, login } = await addActiveChannel();
    const topfi = trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc;
    await topfi.suppressAlarmsForTest(true);
    await topfi.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=widget-secret", api_url: "https://topfi.example", api_key: "api-secret" }, testActor);
    await topfi.fetch(new Request("https://channel.internal/topfi", {
      method: "PUT", headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify({ enabled: true })
    }));
    await topfi.setFetchFixturesForTest([{ path: "/api/v1/status", body: {
      ready: true, reason: null, busy: false, current_job: null,
      budget: { available: true, diagnostic: "nested-secret" }, diagnostic: "root-secret", api_key: "reflected-api-secret"
    } }]);
    const cookie = await sessionCookie(channelId, login);
    const check = await handleRequest(sessionRequest(`/api/c/${channelId}/topfi/check`, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" }, body: "{}"
    }), env);
    expect(check.status).toBe(202);
    expect(await topfi.fetchCallsForTest()).toHaveLength(0);
    await topfi.processTopfiForTest(Date.now() + 1_000);
    const response = await handleRequest(request(`/admin/c/${channelId}/topfi/status`, {
      headers: { authorization: `Bearer ${testEnv.ADMIN_TOKEN}` }
    }), env);
    const body = await response.json() as Record<string, unknown>;

    expect(response.status).toBe(200);
    expect(body).toMatchObject({ ready: true, reason: null, busy: false, budget: { available: true } });
    expect(body).not.toHaveProperty("apiKey");
    expect(body).not.toHaveProperty("api_key");
    expect(body).not.toHaveProperty("diagnostic");
    expect(body.budget).not.toHaveProperty("diagnostic");
    const calls = await topfi.fetchCallsForTest();
    expect(calls).toHaveLength(1);
    expect(calls).toMatchObject([{ url: "https://topfi.example/api/v1/status", method: "GET",
      headers: { "x-api-key": "[redacted]" }, redirect: "manual", topfiApiKeyMatchesSecret: true }]);
  });

  const digits = /^[0-9]{1,32}$/u;
  const expectTopfiUser = (event: Record<string, unknown>, stored: Record<string, unknown>) => {
    expect(stored.user_id).toMatch(/^test-/u);
    expect(event.user_id).toMatch(digits);
    expect(event.user_id).not.toBe(stored.user_id);
    expect(event.user_login).toMatch(/^[A-Za-z0-9_]{1,25}$/u);
    expect(typeof event.user_name).toBe("string");
    expect((event.user_name as string).length).toBeGreaterThanOrEqual(1);
    expect((event.user_name as string).length).toBeLessThanOrEqual(50);
    expect(["1000", "2000", "3000"]).toContain(event.tier);
  };

  it("sends the rule test of a sub to Topfi with a digit user ID, and a different one each time", async () => {
    const first = await sendTopfiRuleTest("channel.subscribe", "alertwerk.sub");
    expectTopfiUser(first.event, first.stored);
    expect(typeof first.event.is_gift).toBe("boolean");
    const second = await sendTopfiRuleTest("channel.subscribe", "alertwerk.sub");
    expectTopfiUser(second.event, second.stored);
    expect(second.event.user_id).not.toBe(first.event.user_id);
  });

  it("sends the rule test of a resub to Topfi with a digit user ID", async () => {
    const resub = await sendTopfiRuleTest("channel.subscription.message", "alertwerk.sub");
    expectTopfiUser(resub.event, resub.stored);
    expect(Number.isInteger(resub.event.cumulative_months)).toBe(true);
    expect(resub.event.cumulative_months as number).toBeGreaterThanOrEqual(1);
    expect(typeof (resub.event.message as { text: unknown }).text).toBe("string");
  });

  it("sends the rule test of a gift to Topfi with a digit user ID", async () => {
    const gift = await sendTopfiRuleTest("channel.subscription.gift", "channel.subscription.gift");
    expectTopfiUser(gift.event, gift.stored);
    expect(Number.isInteger(gift.event.total)).toBe(true);
    expect(gift.event.total as number).toBeGreaterThanOrEqual(1);
  });

  it("keeps the user of an anonymous gift test null in the Topfi envelope", async () => {
    const anonymous = await sendTopfiRuleTest("channel.subscription.gift", "channel.subscription.gift",
      { is_anonymous: true });
    expect(anonymous.event).toMatchObject({ is_anonymous: true, user_id: null, user_login: null, user_name: null });
    expect(anonymous.stored.user_id).toBeNull();
    expect(["1000", "2000", "3000"]).toContain(anonymous.event.tier);
    expect(anonymous.event.total as number).toBeGreaterThanOrEqual(1);
  });

  it("does not instantiate an unknown channel for the administrative Topfi status route", async () => {
    const getByName = vi.fn(() => {
      throw new Error("unknown channel should not instantiate a ChannelObject");
    });
    const fakeEnv = {
      ADMIN_TOKEN: "a-long-admin-secret-for-unknown-channel-tests-32",
      DIRECTORY: { getByName: () => ({ allChannels: async () => [] }) },
      CHANNEL: { getByName }
    } as unknown as WorkerEnvironment;
    const response = await handleRequest(request("/admin/c/54321/topfi/status", {
      headers: { authorization: "Bearer a-long-admin-secret-for-unknown-channel-tests-32" }
    }), fakeEnv);

    expect(response.status).toBe(404);
    expect(getByName).not.toHaveBeenCalled();
  });

  it("supports revision-protected rule and list CRUD", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const jsonRequest = (path: string, method: string, body?: unknown): Request => sessionRequest(path, cookie, {
      method,
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });

    const initial = await handleRequest(sessionRequest(`/api/c/${channelId}/rules?event_type=channel.follow`, cookie), env);
    expect(initial.status).toBe(200);
    expect(await initial.json()).toMatchObject({ rules: [expect.objectContaining({ is_fallback: true, revision: 1 })] });

    const counts = await handleRequest(sessionRequest(`/api/c/${channelId}/rules/counts`, cookie), env);
    expect(counts.status).toBe(200);
    expect(await counts.json()).toMatchObject({ counts: { "channel.follow": 1, "channel.raid": 1 } });

    const create = await handleRequest(jsonRequest(`/api/c/${channelId}/lists`, "POST", {
      name: "Fixture List", expected_revision: 0
    }), env);
    expect(create.status).toBe(201);
    const list = await create.json() as { id: number; record_id: string; revision: number };
    expect(list.revision).toBe(1);
    const duplicateList = await handleRequest(jsonRequest(`/api/c/${channelId}/lists`, "POST", {
      name: "Fixture List", expected_revision: 0
    }), env);
    expect(duplicateList.status).toBe(409);
    expect(await duplicateList.json()).toMatchObject({ error: "list_name_exists" });
    const listsResponse = await handleRequest(sessionRequest(`/api/c/${channelId}/lists`, cookie), env);
    const lists = await listsResponse.json() as { lists: Array<{ id: number; name: string; record_id: string; revision: number }> };
    const blocklist = lists.lists.find((item) => item.name === "blocklist")!;
    const protectBlocklistRename = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${blocklist.id}`, "PUT", {
      name: "Renamed blocklist", expected_revision: blocklist.revision, expected_record_id: blocklist.record_id
    }), env);
    const protectBlocklistDelete = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${blocklist.id}`, "DELETE", {
      expected_revision: blocklist.revision, expected_record_id: blocklist.record_id
    }), env);
    expect(protectBlocklistRename.status).toBe(403);
    expect(protectBlocklistDelete.status).toBe(403);

    const addedMember = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${list.id}/members`, "POST", {
      user_id: "1234", login: "fixture_member", display_name: "Fixture Member", expected_revision: list.revision,
      expected_record_id: list.record_id
    }), env);
    expect(addedMember.status).toBe(201);
    expect(await addedMember.json()).toMatchObject({ revision: 2 });
    const listedMembers = await handleRequest(sessionRequest(`/api/c/${channelId}/lists/${list.id}/members`, cookie), env);
    expect(await listedMembers.json()).toMatchObject({ members: [expect.objectContaining({
      user_id: "1234", login: "fixture_member", display_name: "Fixture Member"
    })] });
    const staleMemberDelete = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${list.id}/members/1234`, "DELETE", {
      expected_revision: list.revision, expected_record_id: list.record_id
    }), env);
    expect(staleMemberDelete.status).toBe(409);
    const deletedMember = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${list.id}/members/1234`, "DELETE", {
      expected_revision: 2, expected_record_id: list.record_id
    }), env);
    expect(deletedMember.status).toBe(200);
    expect(await deletedMember.json()).toMatchObject({ revision: 3 });

    const createdRule = await handleRequest(jsonRequest(`/api/c/${channelId}/rules`, "POST", {
      event_type: "channel.follow", name: "Fixture Follow", enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "twitch.user_id", op: "in_list", value: { list_id: list.id } }] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule", tts_user_text: true,
      always_actions: [{ type: "ignore", count_as: null }],
      choices: [], expected_revision: 0
    }), env);
    expect(createdRule.status).toBe(201);
    const savedRule = await createdRule.json() as { id: number; record_id: string; revision: number; tts_user_text: boolean | null };
    expect(savedRule).toMatchObject({ revision: 1, tts_user_text: true });
    const afterCreate = await handleRequest(sessionRequest(`/api/c/${channelId}/rules?event_type=channel.follow`, cookie), env);
    const rulesAfterCreate = await afterCreate.json() as { rules: Array<{
      id: number; record_id: string; revision: number; is_fallback: boolean; name: string
    }> };
    const shiftedFallback = rulesAfterCreate.rules.find((rule) => rule.is_fallback)!;
    expect(shiftedFallback.revision).toBe(1);
    const editedFallback = await handleRequest(jsonRequest(`/api/c/${channelId}/rules/${shiftedFallback.id}`, "PUT", {
      event_type: "channel.follow", name: shiftedFallback.name, enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 1,
      expected_record_id: shiftedFallback.record_id
    }), env);
    expect(editedFallback.status).toBe(200);
    expect(await editedFallback.json()).toMatchObject({ revision: 2 });

    const updatedRule = await handleRequest(jsonRequest(`/api/c/${channelId}/rules/${savedRule.id}`, "PUT", {
      event_type: "channel.follow", name: "Fixture Follow Updated", enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "twitch.user_id", op: "in_list", value: { list_id: list.id } }] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule", tts_user_text: false,
      always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 1,
      expected_record_id: savedRule.record_id
    }), env);
    expect(updatedRule.status).toBe(200);
    expect(await updatedRule.json()).toMatchObject({ name: "Fixture Follow Updated", revision: 2, tts_user_text: false });

    const staleRule = await handleRequest(jsonRequest(`/api/c/${channelId}/rules/${savedRule.id}`, "PUT", {
      event_type: "channel.follow", name: "Stale Follow", enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "twitch.user_id", op: "in_list", value: { list_id: list.id } }] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 1,
      expected_record_id: savedRule.record_id
    }), env);
    expect(staleRule.status).toBe(409);
    expect(await staleRule.json()).toMatchObject({ error: "revision_conflict", revision: 2 });

    const referencedList = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${list.id}`, "DELETE", {
      expected_revision: 3, expected_record_id: list.record_id
    }), env);
    expect(referencedList.status).toBe(409);
    expect(await referencedList.json()).toMatchObject({ error: "in_use", used_by: [
      expect.objectContaining({ kind: "rule", id: savedRule.id })
    ] });
    const deletedRule = await handleRequest(jsonRequest(`/api/c/${channelId}/rules/${savedRule.id}`, "DELETE", {
      expected_revision: 2, expected_record_id: savedRule.record_id
    }), env);
    expect(deletedRule.status).toBe(204);
    const deletedList = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${list.id}`, "DELETE", {
      expected_revision: 3, expected_record_id: list.record_id
    }), env);
    expect(deletedList.status).toBe(204);

    const invalid = await handleRequest(jsonRequest(`/api/c/${channelId}/rules`, "POST", {
      event_type: "channel.follow", name: "Invalid", enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "twitch.not_a_field", op: "eq", value: "x" }] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule", always_actions: [{ type: "ignore", count_as: null }],
      choices: [], expected_revision: 0
    }), env);
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({ fields: [expect.objectContaining({ field: "conditions.all[0].field" })] });

    const seededAlerts = await handleRequest(sessionRequest(`/api/c/${channelId}/alerts`, cookie), env);
    const alertRows = await seededAlerts.json() as { alerts: Array<{ doc: unknown }> };
    const alertDoc = alertRows.alerts[0]!.doc;
    const alertCreate = await handleRequest(jsonRequest(`/api/c/${channelId}/alerts`, "POST", {
      name: "Fixture Alert", doc: alertDoc, expected_revision: 0
    }), env);
    expect(alertCreate.status).toBe(201);
    const savedAlert = await alertCreate.json() as { id: number; record_id: string; revision: number; doc: unknown };
    expect(savedAlert.revision).toBe(1);
    const duplicateAlert = await handleRequest(jsonRequest(`/api/c/${channelId}/alerts`, "POST", {
      name: "Fixture Alert", doc: alertDoc, expected_revision: 0
    }), env);
    expect(duplicateAlert.status).toBe(409);
    expect(await duplicateAlert.json()).toMatchObject({ error: "alert_name_exists" });

    const updateAlert = await handleRequest(jsonRequest(`/api/c/${channelId}/alerts/${savedAlert.id}`, "PUT", {
      name: "Fixture Alert Updated", doc: savedAlert.doc, expected_revision: savedAlert.revision,
      expected_record_id: savedAlert.record_id
    }), env);
    expect(updateAlert.status, await updateAlert.clone().text()).toBe(200);
    expect(await updateAlert.json()).toMatchObject({ name: "Fixture Alert Updated", revision: 2 });
    const staleAlert = await handleRequest(jsonRequest(`/api/c/${channelId}/alerts/${savedAlert.id}`, "PUT", {
      name: "Stale Alert", doc: savedAlert.doc, expected_revision: savedAlert.revision,
      expected_record_id: savedAlert.record_id
    }), env);
    expect(staleAlert.status).toBe(409);

    const unknownAlert = await handleRequest(jsonRequest(`/api/c/${channelId}/rules`, "POST", {
      event_type: "alertwerk.test", name: "Unknown alert reference", enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 99999 }] }], expected_revision: 0
    }), env);
    expect(unknownAlert.status).toBe(400);
    expect(await unknownAlert.json()).toMatchObject({ fields: [{ field: "choices[0].actions[0]", code: "alert_reference" }] });

    const alertRule = await handleRequest(jsonRequest(`/api/c/${channelId}/rules`, "POST", {
      event_type: "alertwerk.test", name: "Uses Fixture Alert", enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: savedAlert.id }] }], expected_revision: 0
    }), env);
    expect(alertRule.status).toBe(201);
    const savedAlertRule = await alertRule.json() as { id: number; record_id: string; revision: number };
    const referencedAlert = await handleRequest(jsonRequest(`/api/c/${channelId}/alerts/${savedAlert.id}`, "DELETE", {
      expected_revision: 2, expected_record_id: savedAlert.record_id
    }), env);
    expect(referencedAlert.status).toBe(409);
    expect(await referencedAlert.json()).toMatchObject({ error: "in_use", used_by: [expect.objectContaining({ kind: "rule" })] });

    const channelObject = trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc;
    const forcedEvent = await handleRequest(jsonRequest(`/api/c/${channelId}/test`, "POST", {
      type: "alertwerk.test", force_rule_id: savedAlertRule.id
    }), env);
    expect(forcedEvent.status).toBe(202);
    const forcedBody = await forcedEvent.json() as { message_id: string };
    expect(await channelObject.eventByMessageIdForTest(forcedBody.message_id)).toMatchObject({ status: "queued" });
    expect((await handleRequest(jsonRequest(`/api/c/${channelId}/rules/${savedAlertRule.id}`, "DELETE", {
      expected_revision: savedAlertRule.revision, expected_record_id: savedAlertRule.record_id
    }), env)).status).toBe(204);
    const referencedQueuedEvent = await handleRequest(jsonRequest(`/api/c/${channelId}/alerts/${savedAlert.id}`, "DELETE", {
      expected_revision: 2, expected_record_id: savedAlert.record_id
    }), env);
    expect(referencedQueuedEvent.status).toBe(409);
    expect(await referencedQueuedEvent.json()).toMatchObject({ error: "in_use", used_by: [
      expect.objectContaining({ kind: "event" })
    ] });

    const invalidAlert = await handleRequest(jsonRequest(`/api/c/${channelId}/alerts`, "POST", {
      name: "Invalid Alert", doc: { v: 9 }, expected_revision: 0
    }), env);
    expect(invalidAlert.status).toBe(400);
    expect(await invalidAlert.json()).toMatchObject({ fields: expect.arrayContaining([
      expect.objectContaining({ field: "v" })
    ]) });

    const unusedAlert = await handleRequest(jsonRequest(`/api/c/${channelId}/alerts`, "POST", {
      name: "Unused Alert", doc: alertDoc, expected_revision: 0
    }), env);
    const unused = await unusedAlert.json() as { id: number; record_id: string; revision: number };
    const deleteUnused = await handleRequest(jsonRequest(`/api/c/${channelId}/alerts/${unused.id}`, "DELETE", {
      expected_revision: unused.revision, expected_record_id: unused.record_id
    }), env);
    expect(deleteUnused.status).toBe(204);

    const reusableAlert = await handleRequest(jsonRequest(`/api/c/${channelId}/alerts`, "POST", {
      name: "Identity Alert", doc: alertDoc, expected_revision: 0
    }), env);
    const oldAlert = await reusableAlert.json() as { id: number; record_id: string; revision: number };
    expect((await handleRequest(jsonRequest(`/api/c/${channelId}/alerts/${oldAlert.id}`, "DELETE", {
      expected_revision: oldAlert.revision, expected_record_id: oldAlert.record_id
    }), env)).status).toBe(204);
    const replacementAlertResponse = await handleRequest(jsonRequest(`/api/c/${channelId}/alerts`, "POST", {
      name: "Replacement Identity Alert", doc: alertDoc, expected_revision: 0
    }), env);
    const replacementAlert = await replacementAlertResponse.json() as { id: number; record_id: string; revision: number };
    expect(replacementAlert.id).toBe(oldAlert.id);
    const staleAlertIdentity = await handleRequest(jsonRequest(`/api/c/${channelId}/alerts/${replacementAlert.id}`, "PUT", {
      name: "Stale replacement", doc: alertDoc, expected_revision: oldAlert.revision,
      expected_record_id: oldAlert.record_id
    }), env);
    expect(staleAlertIdentity.status).toBe(409);
    expect(await staleAlertIdentity.json()).toMatchObject({ error: "record_identity_conflict" });

    const oldListResponse = await handleRequest(jsonRequest(`/api/c/${channelId}/lists`, "POST", {
      name: "Identity List", expected_revision: 0
    }), env);
    const oldList = await oldListResponse.json() as { id: number; record_id: string; revision: number };
    expect((await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${oldList.id}`, "DELETE", {
      expected_revision: oldList.revision, expected_record_id: oldList.record_id
    }), env)).status).toBe(204);
    const replacementListResponse = await handleRequest(jsonRequest(`/api/c/${channelId}/lists`, "POST", {
      name: "Replacement Identity List", expected_revision: 0
    }), env);
    const replacementList = await replacementListResponse.json() as { id: number; record_id: string; revision: number };
    expect(replacementList.id).toBe(oldList.id);
    const staleListIdentity = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${replacementList.id}`, "PUT", {
      name: "Stale list replacement", expected_revision: oldList.revision, expected_record_id: oldList.record_id
    }), env);
    expect(staleListIdentity.status).toBe(409);
    expect(await staleListIdentity.json()).toMatchObject({ error: "record_identity_conflict" });
  });

  it("serves the SPA shell without a session and applies a strict CSP", async () => {
    const fetchAsset = vi.fn(async (asset: RequestInfo | URL) => {
      void asset;
      return new Response('<!doctype html><html><body><div id="root"></div></body></html>', {
        headers: { "content-type": "text/html" }
      });
    });
    const shellEnv = { ASSETS: { fetch: fetchAsset } } as unknown as WorkerEnvironment;

    const shell = await handleRequest(request("/settings/4567"), shellEnv);
    const picker = await handleRequest(request("/channels"), shellEnv);
    const csp = shell.headers.get("content-security-policy") ?? "";

    expect(shell.status).toBe(200);
    expect(picker.status).toBe(200);
    expect(await shell.text()).toContain('<div id="root"></div>');
    expect(await picker.text()).toContain('<div id="root"></div>');
    expect(fetchAsset).toHaveBeenCalledTimes(2);
    expect(new URL(String(fetchAsset.mock.calls[0]?.[0])).pathname).toBe("/");
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("style-src 'self'");
    expect(csp).toContain("font-src 'self'");
    expect(csp).toContain("media-src 'self' blob:");
    expect(csp).not.toContain("unsafe-inline");
    expect(csp).not.toContain("nonce-");
  });

  it("does not serve pages at the removed legacy UI paths", async () => {
    const settings = await handleRequest(request("/legacy/settings/1234"), env);
    const channels = await handleRequest(request("/legacy/channels"), env);

    expect(settings.status).toBe(404);
    expect(channels.status).toBe(404);
  });

  it("redirects the root URL to the channel picker", async () => {
    const response = await handleRequest(request("/"), {} as WorkerEnvironment);

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://alertwerk.test/channels");
  });

  it("tests partial config revisions, voice defaults, and Topfi setting validation", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const json = (path: string, method: string, body?: unknown) => sessionRequest(`/api/c/${channelId}${path}`, cookie, {
      method, headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const before = await handleRequest(sessionRequest(`/api/c/${channelId}/config`, cookie), env);
    const original = await before.json() as { config: Record<string, unknown>; block_terms: string[]; revision: number };
    const saved = await handleRequest(json("/config", "PUT", { expected_revision: original.revision, block_terms: ["blocked"] }), env);
    expect(saved.status).toBe(200);
    const savedData = await saved.json() as typeof original;
    expect(savedData).toMatchObject({ block_terms: ["blocked"], revision: original.revision + 1 });
    expect(savedData.config).toEqual(original.config);
    const conflict = await handleRequest(json("/config", "PUT", { expected_revision: original.revision, block_terms: ["stale"] }), env);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ error: "revision_conflict" });
    const unknown = await handleRequest(json("/config", "PUT", { expected_revision: savedData.revision, stale_field: true }), env);
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ fields: [{ field: "stale_field", code: "unknown_key" }] });

    const voice = await handleRequest(sessionRequest(`/api/c/${channelId}/voices`, cookie), env);
    expect(await voice.json()).toMatchObject({ voice: "de-DE-Neural2-B" });
    const updatedVoice = await handleRequest(json("/voices", "PUT", { voice: "de-DE-Neural2-A" }), env);
    expect(await updatedVoice.json()).toMatchObject({ voice: "de-DE-Neural2-A" });
    const invalidVoice = await handleRequest(json("/voices", "PUT", { voice: "unknown" }), env);
    expect(invalidVoice.status).toBe(400);

    const topfi = await handleRequest(json("/topfi", "PUT", { enabled: false,
      embed: { x: 100, foot: 200, size: 300, subtitles: true } }), env);
    expect(await topfi.json()).toMatchObject({ enabled: false, embed: { x: 100, foot: 200, size: 300, subtitles: true } });
    const unconfiguredTopfi = await handleRequest(json("/topfi", "PUT", { enabled: true,
      embed: { x: 100, foot: 200, size: 300, subtitles: true } }), env);
    expect(unconfiguredTopfi.status).toBe(409);
    expect(await unconfiguredTopfi.json()).toMatchObject({ error: "topfi_not_configured" });
    const invalidTopfi = await handleRequest(json("/topfi", "PUT", { enabled: true,
      embed: { x: -1, foot: 200, size: 300, subtitles: true } }), env);
    expect(invalidTopfi.status).toBe(400);
  });

  it("merges partial Topfi updates while preserving placement fields the user did not edit", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const json = (path: string, method: string, body?: unknown) => sessionRequest(`/api/c/${channelId}${path}`, cookie, {
      method, headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const initialResponse = await handleRequest(sessionRequest(`/api/c/${channelId}/topfi`, cookie), env);
    const initial = await initialResponse.json() as {
      embed: { x: number; foot: number; size: number; subtitles: boolean };
      scene_place: { x: number; y: number; sw: number; scene: unknown };
    };

    const subtitleUpdate = await handleRequest(json("/topfi", "PUT", { embed: { subtitles: false } }), env);
    expect(subtitleUpdate.status).toBe(200);
    expect(await subtitleUpdate.json()).toMatchObject({
      enabled: false,
      embed: { ...initial.embed, subtitles: false },
      scene_place: initial.scene_place
    });

    const coordinateUpdate = await handleRequest(json("/topfi", "PUT", { embed: { x: 900 } }), env);
    expect(coordinateUpdate.status).toBe(200);
    expect(await coordinateUpdate.json()).toMatchObject({
      embed: { x: 900, foot: initial.embed.foot, size: initial.embed.size, subtitles: false }
    });

    const stalePlacementUpdate = await handleRequest(json("/overlays/main/content", "PUT", {
      topfi: { x: { from: initial.scene_place.x, to: initial.scene_place.x } }
    }), env);
    expect(stalePlacementUpdate.status).toBe(409);
    expect(await stalePlacementUpdate.json()).toMatchObject({ error: "revision_conflict" });
    const afterStaleUpdate = await handleRequest(sessionRequest(`/api/c/${channelId}/topfi`, cookie), env);
    expect(await afterStaleUpdate.json()).toMatchObject({ embed: { subtitles: false, x: 900 }, scene_place: { x: 46.875 } });
  });

  it("keeps the test session endpoint unavailable without TEST_MODE or on a remote base URL", async () => {
    const rejected = async (vars: Partial<WorkerEnvironment>): Promise<string> => {
      const response = await handleRequest(new Request("https://alertwerk.test/__test/session", {
        method: "POST", headers: { origin: "http://localhost:22175" }
      }), { SESSION_KEY: testEnv.SESSION_KEY, ...vars } as unknown as WorkerEnvironment);
      expect(response.status).toBe(404);
      expect(response.headers.get("set-cookie")).toBeNull();
      return (await response.json() as { error: string }).error;
    };
    const local = "http://localhost:22175";
    expect(await rejected({ PUBLIC_BASE_URL: local })).toBe("test_mode_disabled");
    expect(await rejected({ PUBLIC_BASE_URL: local, DEV_MODE: "1" })).toBe("test_mode_disabled");
    expect(await rejected({ PUBLIC_BASE_URL: local, TEST_MODE: "0" })).toBe("test_mode_disabled");
    expect(await rejected({ PUBLIC_BASE_URL: local, TEST_MODE: "true" })).toBe("test_mode_disabled");
    expect(await rejected({ TEST_MODE: "1" })).toBe("test_base_invalid");
    expect(await rejected({ TEST_MODE: "1", PUBLIC_BASE_URL: "http://alertwerk.example" })).toBe("test_base_invalid");
    expect(await rejected({ TEST_MODE: "1", PUBLIC_BASE_URL: "https://alertwerk.example" })).toBe("test_host_rejected");
    expect(await rejected({ TEST_MODE: "1", PUBLIC_BASE_URL: "https://localhost.example" })).toBe("test_host_rejected");
  });

  const testRoutes = [["/__test/chat", "invalid_chat_fixture"]] as const;
  it.each(testRoutes)("has the test route %s only in TEST_MODE on localhost", async (route, refused) => {
    const local = "http://localhost:22175";
    const answer = async (path: string, vars: Partial<WorkerEnvironment>, method = "POST"): Promise<unknown> => {
      const response = await handleRequest(new Request(`https://alertwerk.test${path}`, { method,
        headers: { origin: local, "content-type": "application/json" }, ...(method === "POST" ? { body: "[]" } : {}) }),
      { ...testEnv, TEST_MODE: undefined, PUBLIC_BASE_URL: local, ...vars } as unknown as WorkerEnvironment);
      return [response.status, [...response.headers], await response.text()];
    };
    const unknown = await answer("/__test/unbekannt", { TEST_MODE: "1" });
    expect(unknown).toMatchObject([404, expect.anything(), "Not Found"]);
    for (const vars of [{}, { DEV_MODE: "1" }, { TEST_MODE: "0" }, { TEST_MODE: "true" },
      { TEST_MODE: "1", PUBLIC_BASE_URL: undefined }, { TEST_MODE: "1", PUBLIC_BASE_URL: "https://alertwerk.example" },
      { TEST_MODE: "1", PUBLIC_BASE_URL: "https://localhost.example" }]) {
      expect(await answer(route, vars), JSON.stringify(vars)).toEqual(unknown);
    }
    expect(await answer(route, { TEST_MODE: "1" }, "GET")).toEqual(unknown);
    expect(await answer(route, { TEST_MODE: "1" })).toMatchObject([400, expect.anything(), `{"error":"${refused}"}`]);
  });

  it("returns record identities with alert and list collection revisions and list updates", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const jsonRequest = (path: string, method: string, body?: unknown): Request => sessionRequest(path, cookie, {
      method,
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });

    const alertsResponse = await handleRequest(sessionRequest(`/api/c/${channelId}/alerts`, cookie), env);
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number; record_id?: string; revision: number }> };
    expect(alerts.alerts[0]?.record_id).toEqual(expect.any(String));

    const create = await handleRequest(jsonRequest(`/api/c/${channelId}/lists`, "POST", {
      name: "Identity Fixture", expected_revision: 0
    }), env);
    const created = await create.json() as { id: number; record_id: string; revision: number };
    const listsResponse = await handleRequest(sessionRequest(`/api/c/${channelId}/lists`, cookie), env);
    const lists = await listsResponse.json() as { lists: Array<{ id: number; record_id?: string; revision: number }> };
    expect(lists.lists.find((list) => list.id === created.id)?.record_id).toBe(created.record_id);

    const updatedResponse = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${created.id}`, "PUT", {
      name: "Identity Fixture Updated", expected_revision: created.revision, expected_record_id: created.record_id
    }), env);
    expect(updatedResponse.status).toBe(200);
    await expect(updatedResponse.json()).resolves.toMatchObject({
      id: created.id, record_id: created.record_id, revision: created.revision + 1
    });
  });

  it("fires every catalog event fixture through the authenticated test endpoint", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    for (const type of EVENT_TYPES) {
      const response = await handleRequest(sessionRequest(`/api/c/${channelId}/test`, cookie, {
        method: "POST",
        headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
        body: JSON.stringify({ type })
      }), env);
      const body = await response.json() as { result: string };
      expect([200, 202]).toContain(response.status);
      expect(body.result).not.toBe("invalid_input");
    }
  });

  it("does not persist unmatched chat messages or let them leak into the next event-rate snapshot", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const basePath = `/api/c/${channelId}`;
    const alertsResponse = await handleRequest(sessionRequest(`${basePath}/alerts`, cookie), env);
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const createRule = await handleRequest(sessionRequest(`${basePath}/rules`, cookie, {
      method: "POST",
      headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({
        event_type: "channel.chat.message", name: "Trigger only", enabled: true, priority: 0,
        conditions: { v: 1, all: [
          { field: "ctx.message", op: "contains", value: "trigger" },
          { field: "ctx.event_rate", op: "gte", value: 1 },
          { field: "ctx.combo", op: "gte", value: { n: 2, minutes: 1, scope: "any" } },
          { field: "twitch.message_type", op: "in", value: ["text", "power_ups_message_effect"] }
        ] },
        text_override: null, cooldown_s: 5, cooldown_scope: "user",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }], expected_revision: 0
      })
    }), env);
    expect(createRule.status).toBe(201);

    const channelObject = trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc;
    const makeChat = (text: string, chatterId = "1234"): Record<string, unknown> => ({
      broadcaster_user_id: channelId, broadcaster_user_login: login, broadcaster_user_name: login,
      chatter_user_id: chatterId, chatter_user_login: "fixture_chatter", chatter_user_name: "Fixture Chatter",
      message_id: `fixture-${text}`, message_type: "text", message: { text, fragments: [{ type: "text", text }] },
      badges: [], color: null, cheer: { bits: null }, reply: { parent_message_id: null },
      channel_points_custom_reward_id: null
    });
    await expect(channelObject.ingest("channel.chat.message", "1", "chat-silent-fixture", Date.now(),
      makeChat("ordinary message"))).resolves.toBe("silent");
    await expect(channelObject.eventByMessageIdForTest("chat-silent-fixture")).resolves.toBeNull();
    await expect(channelObject.ingest("channel.chat.message", "1", "chat-trigger-fixture", Date.now(),
      makeChat("trigger now", "5678"))).resolves.toBe("accepted");
    const event = await channelObject.eventByMessageIdForTest("chat-trigger-fixture");
    expect(event).toMatchObject({ status: "queued", event_type: "channel.chat.message" });
    expect(JSON.parse(String(event?.plan))).toMatchObject({ ctx: {
      event_rate: 2, combo: { by_minutes: { "1": { any: 2, same_user: 1 } } }
    } });

    await expect(channelObject.ingest("channel.chat.message", "1", "chat-rate-fixture", Date.now(),
      makeChat("trigger again", "5678"))).resolves.toBe("silent");
    await expect(channelObject.ingest("channel.chat.message", "1", "chat-long-fixture", Date.now(),
      makeChat("x".repeat(501), "9012"))).resolves.toBe("silent");
    await expect(channelObject.ingest("channel.chat.message", "1", "chat-type-fixture", Date.now(),
      { ...makeChat("trigger power", "9013"), message_type: "power_ups_message_effect" })).resolves.toBe("accepted");
    await expect(channelObject.eventByMessageIdForTest("chat-type-fixture")).resolves.toMatchObject({ status: "queued" });

    for (let index = 0; index < 8; index += 1) {
      await expect(channelObject.ingest("channel.chat.message", "1", `chat-cap-${index}`, Date.now(),
        makeChat("trigger now", `fixture-chat-${index}`))).resolves.toBe("accepted");
    }
    await expect(channelObject.ingest("channel.chat.message", "1", "chat-cap-exceeded", Date.now(),
      makeChat("trigger over cap", "fixture-chat-over-cap"))).resolves.toBe("silent");
    await expect(channelObject.eventByMessageIdForTest("chat-cap-exceeded")).resolves.toBeNull();
  });

  it("subscribes only to event types with enabled rules while keeping stream status types", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const basePath = `/api/c/${channelId}`;
    const jsonRequest = (path: string, body: unknown): Request => sessionRequest(path, cookie, {
      method: "PUT", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const channelObject = trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc;
    const initialTypes = await channelObject.eventSubTypes();
    expect(initialTypes).toContain("stream.online");
    expect(initialTypes).toContain("stream.offline");
    expect(initialTypes).not.toContain("channel.chat.message");

    const [rulesResponse, alertsResponse] = await Promise.all([
      handleRequest(sessionRequest(`${basePath}/rules?event_type=channel.chat.message`, cookie), env),
      handleRequest(sessionRequest(`${basePath}/alerts`, cookie), env)
    ]);
    const rules = await rulesResponse.json() as { rules: Array<{ id: number; revision: number; record_id: string; is_fallback: boolean }> };
    const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
    const fallback = rules.rules.find((rule) => rule.is_fallback)!;
    const fallbackAttempt = await handleRequest(sessionRequest(`${basePath}/rules/${fallback.id}`, cookie, {
      method: "PUT", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({
        event_type: "channel.chat.message", name: "Sonst", enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5, cooldown_scope: "rule",
        always_actions: [],
        choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }],
        expected_revision: fallback.revision, expected_record_id: fallback.record_id
      })
    }), env);
    expect(fallbackAttempt.status).toBe(200);
    expect(await channelObject.eventSubTypes()).toContain("channel.chat.message");
    await expect(channelObject.ingest("channel.chat.message", "1", "fallback-chat-alert", Date.now(),
      fixtureFor("channel.chat.message", { broadcasterId: channelId, actorId: "viewer-fallback", message: "hello" })))
      .resolves.toBe("accepted");
    await expect(channelObject.eventByMessageIdForTest("fallback-chat-alert")).resolves.toMatchObject({ status: "queued" });
    const fallbackBody = await fallbackAttempt.json() as { revision: number; record_id: string };
    const restoreIgnore = await handleRequest(sessionRequest(`${basePath}/rules/${fallback.id}`, cookie, {
      method: "PUT", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ event_type: "channel.chat.message", name: "Sonst", enabled: true, priority: 0,
        conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5, cooldown_scope: "rule",
        always_actions: [{ type: "ignore", count_as: null }], choices: [],
        expected_revision: fallbackBody.revision, expected_record_id: fallbackBody.record_id })
    }), env);
    expect(restoreIgnore.status).toBe(200);
    expect(await channelObject.eventSubTypes()).not.toContain("channel.chat.message");
    const useAlert = {
      event_type: "channel.chat.message", name: "Chat alert", enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5, cooldown_scope: "rule",
      always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }],
      expected_revision: 0
    };
    const enabled = await handleRequest(sessionRequest(`${basePath}/rules`, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify(useAlert)
    }), env);
    expect(enabled.status).toBe(201);
    expect(await channelObject.eventSubTypes()).toContain("channel.chat.message");
    const created = await enabled.json() as { id: number; revision: number; record_id: string };

    const disabled = await handleRequest(jsonRequest(`${basePath}/rules/${created.id}`, {
      ...useAlert, expected_revision: created.revision, expected_record_id: created.record_id, enabled: false
    }), env);
    expect(disabled.status).toBe(200);
    expect(await channelObject.eventSubTypes()).not.toContain("channel.chat.message");
  });

  it("authorizes preview and forced tests, validates force options, and keeps previews read-only", async () => {
    const first = await addActiveChannel();
    const second = await addActiveChannel();
    const ownerCookie = await sessionCookie(first.channelId, first.login);
    const secondOwnerCookie = await sessionCookie(second.channelId, second.login);
    const managerId = nextNumericId();
    await directory().touchUser(managerId, "preview_manager");
    await directory().addMember(first.channelId, managerId, "preview_manager", "manager", first.channelId);
    const managerCookie = await sessionCookie(managerId, "preview_manager");
    const firstPath = `/api/c/${first.channelId}`;
    const secondPath = `/api/c/${second.channelId}`;
    const json = (path: string, cookie: string, body: unknown): Request => sessionRequest(path, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const channelObject = trackedWorkerChannel(first.channelId) as unknown as ChannelFixtureRpc;
    const before = await channelObject.rowCountsForTest();
    const fallbackResponse = await handleRequest(sessionRequest(`${firstPath}/rules?event_type=channel.raid`, managerCookie), env);
    const fallbackRules = await fallbackResponse.json() as { rules: Array<{ id: number; is_fallback: boolean }> };
    const fallback = fallbackRules.rules.find((item) => item.is_fallback)!;
    const preview = await handleRequest(json(`${firstPath}/rules/${fallback.id}/preview`, managerCookie, {
      event: fixtureFor("channel.raid", { broadcasterId: first.channelId })
    }), env);
    expect(preview.status).toBe(200);
    expect(await preview.json()).toMatchObject({ decision: { kind: "match", rule: { id: fallback.id } } });
    expect(await channelObject.rowCountsForTest()).toEqual(before);

    const alertResponse = await handleRequest(sessionRequest(`${firstPath}/alerts`, managerCookie), env);
    const alerts = await alertResponse.json() as { alerts: Array<{ id: number }> };
    const alertSummary = alerts.alerts[0]!;
    const alertDetailsResponse = await handleRequest(sessionRequest(`${firstPath}/alerts/${alertSummary.id}`, managerCookie), env);
    const alert = await alertDetailsResponse.json() as { id: number; record_id: string; revision: number; doc: AlertDocument };
    const customDoc = structuredClone(alert.doc);
    const mainLayer = customDoc.layers.find((layer) => layer.type === "text" && layer.role === "main");
    if (!mainLayer || mainLayer.type !== "text") throw new Error("seed_alert_main_text_missing");
    mainLayer.text = "Selected main: {event}";
    const updateAlert = await handleRequest(sessionRequest(`${firstPath}/alerts/${alert.id}`, ownerCookie, {
      method: "PUT", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ name: "Standard", doc: customDoc, expected_revision: alert.revision,
        expected_record_id: alert.record_id })
    }), env);
    expect(updateAlert.status, await updateAlert.clone().text()).toBe(200);
    const alternateAlertId = alerts.alerts.find((item) => item.id !== alert.id)!.id;
    const alternateAlertDetailsResponse = await handleRequest(sessionRequest(
      `${firstPath}/alerts/${alternateAlertId}`, managerCookie), env);
    const alternateAlert = await alternateAlertDetailsResponse.json() as {
      id: number; record_id: string; revision: number; doc: AlertDocument
    };
    const neutralDoc = structuredClone(alternateAlert.doc);
    const neutralMain = neutralDoc.layers.find((layer) => layer.type === "text" && layer.role === "main");
    if (!neutralMain || neutralMain.type !== "text") throw new Error("alternate_alert_main_text_missing");
    neutralMain.text = "{message}";
    const neutralCopy = structuredClone(neutralMain);
    neutralCopy.id = "neutral2";
    neutralCopy.name = "Visible neutral copy";
    neutralCopy.role = null;
    neutralCopy.text = "Visible neutral copy";
    neutralCopy.z += 1;
    neutralDoc.layers.push(neutralCopy);
    const updateNeutralAlert = await handleRequest(sessionRequest(`${firstPath}/alerts/${alternateAlert.id}`, ownerCookie, {
      method: "PUT", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ name: "Raid", doc: neutralDoc, expected_revision: alternateAlert.revision,
        expected_record_id: alternateAlert.record_id })
    }), env);
    expect(updateNeutralAlert.status, await updateNeutralAlert.clone().text()).toBe(200);
    expect(await channelObject.ingest("stream.online", "1", "preview-live-state", Date.now(),
      fixtureFor("stream.online", { broadcasterId: first.channelId }))).toBe("accepted");
    const disabledPreviewRule = await handleRequest(json(`${firstPath}/rules`, managerCookie, {
      event_type: "channel.raid", name: "Disabled preview context", enabled: false, priority: 0,
      conditions: { v: 1, all: [
        { field: "ctx.event_rate", op: "gte", value: 1 },
        { field: "ctx.is_live", op: "eq", value: true },
        { field: "ctx.local_time", op: "between", value: { from: "00:00", to: "23:59", days: [1, 2, 3, 4, 5, 6, 7] } },
        { field: "ctx.session_count", op: "gte", value: 1 }
      ] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }], expected_revision: 0
    }), env);
    expect(disabledPreviewRule.status).toBe(201);
    const disabledRule = await disabledPreviewRule.json() as { id: number };
    const disabledPreview = await handleRequest(json(`${firstPath}/rules/${disabledRule.id}/preview`, managerCookie, {
      event: fixtureFor("channel.raid", { broadcasterId: first.channelId })
    }), env);
    expect(disabledPreview.status).toBe(200);
    expect(await disabledPreview.json()).toMatchObject({ matched: true,
      conditions: [
        { field: "ctx.event_rate", matched: true },
        { field: "ctx.is_live", matched: true },
        { field: "ctx.local_time", matched: true },
        { field: "ctx.session_count", matched: true }
      ], text: "Selected main: raidet mit 5 Zuschauern" });
    const neutralPreviewRule = await handleRequest(json(`${firstPath}/rules`, managerCookie, {
      event_type: "channel.cheer", name: "Neutral preview text", enabled: false, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alternateAlert.id }] }], expected_revision: 0
    }), env);
    expect(neutralPreviewRule.status).toBe(201);
    const neutralRule = await neutralPreviewRule.json() as { id: number };
    const neutralPreview = await handleRequest(json(`${firstPath}/rules/${neutralRule.id}/preview`, managerCookie, {
      event: { ...fixtureFor("channel.cheer", { broadcasterId: first.channelId }), is_anonymous: true,
        user_id: null, user_login: null, user_name: null }
    }), env);
    expect(neutralPreview.status).toBe(200);
    expect(await neutralPreview.json()).toMatchObject({ matched: true, text: "RAID!" });
    const created = await handleRequest(json(`${firstPath}/rules`, managerCookie, {
      event_type: "channel.follow", name: "Forced choice", enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "twitch.user_id", op: "eq", value: "never-this-fixture-user" }] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }],
      choices: [{ weight_pct: 100, actions: [{ type: "counter", counter: "simulated", delta: 1 }] }],
      expected_revision: 0
    }), env);
    expect(created.status).toBe(201);
    const forcedRule = await created.json() as { id: number; record_id: string; revision: number };
    const previewConditional = await handleRequest(json(`${firstPath}/rules/${forcedRule.id}/preview`, managerCookie, {
      fields: { user_id: "different-user" }, force_choice: 0
    }), env);
    expect(previewConditional.status).toBe(200);
    expect(await previewConditional.json()).toMatchObject({ matched: false,
      conditions: [{ field: "twitch.user_id", matched: false }], text: null });
    const invalidConditionalChoice = await handleRequest(json(`${firstPath}/rules/${forcedRule.id}/preview`, managerCookie, {
      fields: { user_id: "different-user" }, force_choice: 1
    }), env);
    expect(invalidConditionalChoice.status).toBe(400);
    expect(await invalidConditionalChoice.json()).toMatchObject({ fields: [{ field: "force_choice", code: "range" }] });
    const tested = await handleRequest(json(`${firstPath}/test`, managerCookie, {
      type: "channel.follow", force_choice: 0, force_rule_id: forcedRule.id, run_fx: false
    }), env);
    expect(tested.status).toBe(202);
    const testBody = await tested.json() as { message_id: string };
    expect(await channelObject.eventByMessageIdForTest(testBody.message_id)).toMatchObject({ choice_index: 0,
      rule_id: forcedRule.id, render: expect.stringContaining('"simulated":true') });
    const specShapeTest = await handleRequest(json(`${firstPath}/test`, managerCookie, {
      event_type: "channel.follow", fields: { followed_at: "2025-01-02T03:04:05Z" }, force_rule_id: forcedRule.id,
      force_choice: 0, run_fx: false
    }), env);
    expect(specShapeTest.status).toBe(202);
    const specShapeBody = await specShapeTest.json() as { message_id: string };
    expect(await channelObject.eventByMessageIdForTest(specShapeBody.message_id)).toMatchObject({
      rule_id: forcedRule.id, choice_index: 0, payload: expect.stringContaining("2025-01-02T03:04:05Z")
    });
    const remoteFixtureRuleResponse = await handleRequest(json(`${firstPath}/rules`, managerCookie, {
      event_type: "channel.follow", name: "Remote fixture override", enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "ctx.account_age_days", op: "lte", value: 5 }] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0
    }), env);
    expect(remoteFixtureRuleResponse.status).toBe(201);
    const remoteFixtureRule = await remoteFixtureRuleResponse.json() as { id: number };
    const remoteFixtureTest = await handleRequest(json(`${firstPath}/test`, managerCookie, {
      type: "channel.follow", fields: { "ctx.account_age_days": 1 },
      run_fx: false
    }), env);
    expect(remoteFixtureTest.status).toBe(202);
    const remoteFixtureBody = await remoteFixtureTest.json() as { message_id: string };
    expect(await channelObject.eventByMessageIdForTest(remoteFixtureBody.message_id)).toMatchObject({
      status: "ignored", rule_id: remoteFixtureRule.id
    });
    const remoteFixtureDefaultTest = await handleRequest(json(`${firstPath}/test`, managerCookie, {
      type: "channel.follow", run_fx: false
    }), env);
    expect(remoteFixtureDefaultTest.status).toBe(202);
    const remoteFixtureDefaultBody = await remoteFixtureDefaultTest.json() as { message_id: string };
    const remoteFixtureDefaultRow = await channelObject.eventByMessageIdForTest(remoteFixtureDefaultBody.message_id);
    expect(remoteFixtureDefaultRow).not.toBeNull();
    expect(remoteFixtureDefaultRow?.rule_id).not.toBe(remoteFixtureRule.id);
    const runFx = await handleRequest(json(`${firstPath}/test`, managerCookie, {
      type: "channel.follow", force_rule_id: forcedRule.id, run_fx: true
    }), env);
    expect(runFx.status).toBe(202);
    const runFxBody = await runFx.json() as { message_id: string };
    expect(await channelObject.eventByMessageIdForTest(runFxBody.message_id)).toMatchObject({
      opts: expect.stringContaining('"runFx":true')
    });

    const invalidChoice = await handleRequest(json(`${firstPath}/test`, managerCookie, {
      type: "channel.follow", force_choice: 1, force_rule_id: forcedRule.id
    }), env);
    expect(invalidChoice.status).toBe(400);
    expect(await invalidChoice.json()).toMatchObject({ fields: [{ field: "force_choice", code: "range" }] });
    const ruleTest = async (body: Record<string, unknown>) => handleRequest(json(`${firstPath}/test`, managerCookie, {
      type: "channel.follow", ...body }), env);
    const shown = { force_rule_id: forcedRule.id, force_rule_record_id: forcedRule.record_id, force_rule_revision: forcedRule.revision };
    expect((await ruleTest(shown)).status).toBe(202);
    for (const body of [{ ...shown, force_rule_revision: forcedRule.revision + 1 }, { ...shown, force_rule_record_id: "replaced-record" },
      { ...shown, force_rule_id: 999_999 }]) {
      const changed = await ruleTest(body);
      expect(changed.status).toBe(409);
      expect(await changed.json()).toEqual({ error: "revision_conflict" });
    }
    for (const body of [{ ...shown, force_rule_revision: undefined }, { ...shown, force_rule_record_id: undefined },
      { ...shown, force_rule_id: undefined }, { ...shown, force_rule_revision: "1" }, { ...shown, force_rule_revision: 1.5 },
      { ...shown, force_rule_record_id: "" }, { ...shown, force_rule_record_id: "x".repeat(65) }]) {
      const rejected = await ruleTest(body);
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toMatchObject({ error: "invalid_test_event" });
    }
    const mismatch = await handleRequest(json(`${firstPath}/test`, managerCookie, {
      type: "channel.raid", force_rule_id: forcedRule.id
    }), env);
    expect(mismatch.status).toBe(400);
    expect(await mismatch.json()).toMatchObject({ fields: [{ field: "force_rule_id", code: "event_type" }] });
    const seededAlertList = await (await handleRequest(sessionRequest(`${firstPath}/alerts`, managerCookie), env)).json() as
      { alerts?: Array<{ id: number }> } | Array<{ id: number }>;
    const seededAlertId = (Array.isArray(seededAlertList) ? seededAlertList : seededAlertList.alerts!)[0]!.id;
    const alertTest = async (body: Record<string, unknown>) => handleRequest(json(`${firstPath}/test`, managerCookie, {
      type: "channel.follow", ...body }), env);
    const accepted = await alertTest({ force_alert_id: seededAlertId });
    expect(accepted.status).toBe(202);
    const acceptedBody = await accepted.json() as { message_id: string };
    expect(await channelObject.eventByMessageIdForTest(acceptedBody.message_id)).toMatchObject({
      status: "queued", rule_id: null, is_test: 1 });
    for (const body of [{ force_media_id: 1 }, { force_alert_id: seededAlertId, force_rule_id: forcedRule.id },
      { force_alert_id: seededAlertId, force_choice: 0 }, { force_alert_id: 0 }, { force_alert_id: "1" },
      { force_alert_id: seededAlertId, force_media_id: 0 }]) {
      const rejected = await alertTest(body);
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toMatchObject({ error: "invalid_test_event" });
    }
    const unknownAlert = await alertTest({ force_alert_id: 999_999 });
    expect(unknownAlert.status).toBe(400);
    expect(await unknownAlert.json()).toMatchObject({ error: "validation_failed",
      fields: [{ field: "force_alert_id", code: "not_found" }] });
    const seededRecordId = (Array.isArray(seededAlertList) ? seededAlertList : seededAlertList.alerts!)[0]! as unknown as { record_id: string };
    expect((await alertTest({ force_alert_id: seededAlertId, force_alert_record_id: seededRecordId.record_id })).status).toBe(202);
    for (const body of [{ force_alert_record_id: seededRecordId.record_id }, { force_alert_id: seededAlertId, force_alert_record_id: "" },
      { force_alert_id: seededAlertId, force_alert_record_id: 5 }, { force_alert_id: seededAlertId, force_alert_record_id: "x".repeat(65) }]) {
      const rejected = await alertTest(body);
      expect(rejected.status).toBe(400);
      expect(await rejected.json()).toMatchObject({ error: "invalid_test_event" });
    }
    const replacedAlert = await alertTest({ force_alert_id: seededAlertId, force_alert_record_id: "replaced-record" });
    expect(replacedAlert.status).toBe(400);
    expect(await replacedAlert.json()).toMatchObject({ error: "validation_failed",
      fields: [{ field: "force_alert_id", code: "not_found" }] });
    const unknownMedia = await alertTest({ force_alert_id: seededAlertId, force_media_id: 999_999 });
    expect(unknownMedia.status).toBe(400);
    expect(await unknownMedia.json()).toMatchObject({ error: "validation_failed",
      fields: [{ field: "force_media_id", code: "not_in_list" }] });
    const mediaFixture = channelObject as unknown as { insertMediaForTest(kind: "video", name: string): Promise<number> };
    const listIds = [await mediaFixture.insertMediaForTest("video", "http-a"), await mediaFixture.insertMediaForTest("video", "http-b")];
    const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
    const standard = createStandardAlertDocument();
    const listAlertResponse = await handleRequest(json(`${firstPath}/alerts`, managerCookie, {
      name: "HTTP-Medienliste", expected_revision: 0, doc: { ...standard, layers: [...standard.layers, {
        id: "clip", type: "video", name: "Clip", media_id: listIds[0], audio: false, loop: false, fit: "cover",
        x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: still, exit: still, states: ["normal", "neutral"],
        media_list: { ids: listIds } }] }
    }), env);
    expect(listAlertResponse.status, await listAlertResponse.clone().text()).toBe(201);
    const listAlertId = (await alertInFirstScene(first.channelId, await listAlertResponse.json() as { id: number })).id;
    const forcedMedia = await alertTest({ force_alert_id: listAlertId, force_media_id: listIds[1] });
    expect(forcedMedia.status).toBe(202);
    const forcedMediaBody = await forcedMedia.json() as { accepted: boolean; message_id: string };
    expect(forcedMediaBody.accepted).toBe(true);
    const forcedRow = await channelObject.eventByMessageIdForTest(forcedMediaBody.message_id);
    expect(forcedRow).toMatchObject({ status: "queued", rule_id: null, is_test: 1 });
    expect(JSON.parse(String(forcedRow?.plan))).toMatchObject({ media_choice: {
      alert_id: listAlertId, layer_id: "clip", media_id: listIds[1], forced: true } });
    const wrongOrigin = await handleRequest(sessionRequest(`${firstPath}/test`, managerCookie, {
      method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" },
      body: JSON.stringify({ type: "channel.follow" })
    }), env);
    expect(wrongOrigin.status).toBe(403);
    const nonMember = await handleRequest(json(`${firstPath}/rules/${fallback.id}/preview`, secondOwnerCookie, {
      event: fixtureFor("channel.raid", { broadcasterId: first.channelId })
    }), env);
    expect(nonMember.status).toBe(404);
    const crossChannel = await handleRequest(sessionRequest(`${secondPath}/rules?event_type=channel.raid`, ownerCookie), env);
    expect(crossChannel.status).toBe(404);
    await directory().bumpEpoch(managerId);
    const revoked = await handleRequest(sessionRequest(`${firstPath}/rules`, managerCookie), env);
    expect(revoked.status).toBe(401);
    await (trackedWorkerChannel(second.channelId) as unknown as ChannelFixtureRpc).setSuspended(true, null, testActor);
    await directory().setStatus(second.channelId, "suspended");
    expect((await handleRequest(sessionRequest(`${secondPath}/rules`, secondOwnerCookie), env)).status).toBe(404);
  });

  it("plays the alert of a flagged sub rule for a test gift sent over POST /test", async () => {
    const channel = await addActiveChannel();
    const cookie = await sessionCookie(channel.channelId, channel.login);
    const path = `/api/c/${channel.channelId}`;
    const post = (target: string, body: unknown): Request => sessionRequest(target, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const channelObject = trackedWorkerChannel(channel.channelId) as unknown as ChannelFixtureRpc;
    const alerts = await (await handleRequest(sessionRequest(`${path}/alerts`, cookie), env)).json() as
      { alerts: Array<{ id: number }> };
    const alertId = alerts.alerts[0]!.id;
    const created = await handleRequest(post(`${path}/rules`, {
      event_type: "alertwerk.sub", name: "Mit Haken", enabled: true, priority: 0, include_gifts: true,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertId }] }],
      expected_revision: 0
    }), env);
    expect(created.status, await created.clone().text()).toBe(201);
    const rule = await created.json() as { id: number };
    const tested = await handleRequest(post(`${path}/test`, {
      type: "channel.subscription.gift", force_rule_id: rule.id, run_fx: false
    }), env);
    expect(tested.status, await tested.clone().text()).toBe(202);
    const { message_id: messageId } = await tested.json() as { message_id: string };
    const stored = await channelObject.eventByMessageIdForTest(messageId) as unknown as
      { status: string; rule_id: number; plan: string };
    expect(stored).toMatchObject({ rule_id: rule.id, status: "queued" });
    expect(JSON.parse(stored.plan)).toMatchObject({ actions: [{ type: "alert", alert_id: alertId }] });
  });

  it("enforces the Directory chat-rule capacity when rules are enabled and disabled", async () => {
    const channels: Array<{ channelId: string; login: string; cookie: string }> = [];
    for (let index = 0; index < 3; index += 1) {
      const channelId = nextNumericId();
      const login = `chat_capacity_${fixtureSequence}`;
      await directory().touchUser(channelId, login);
      await directory().addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
      await directory().setStatus(channelId, "active");
      channels.push({ channelId, login, cookie: await sessionCookie(channelId, login) });
    }

    const fakeChannels = new Map<string, {
      fetch(request: Request): Promise<Response>;
      eventSubTypes(): Promise<string[]>;
      chatRuleState(): Promise<{ enabled: boolean; revision: number }>;
      beginEventSubReconcile(): Promise<{ generation: number; state: { ids: string[] }; leaseId: string }>;
      endEventSubReconcile(leaseId: string, completed?: boolean): Promise<void>;
      getAppAccessToken(): Promise<string>;
      getEventSubState(): Promise<{ ids: string[] }>;
      isEventSubReconcileCurrent(generation: number): Promise<boolean>;
      persistEventSubState(generation: number, state: { ids: string[] }): Promise<boolean>;
      setEventSubState(state: { ids: string[] }): Promise<void>;
      setEventSubSyncStatus(status: Record<string, unknown>): Promise<void>;
      pauseNextRuleWrite(): { started: Promise<void>; release(): void };
    }>();
    const makeFakeChannel = (channelId: string) => {
      const fallback = { id: 1, record_id: "fallback", revision: 0, event_type: "channel.chat.message",
        name: "Sonst", enabled: true, is_fallback: true, conditions: { v: 1, all: [] },
        always_actions: [{ type: "ignore", count_as: null }], choices: [] };
      let rule: Record<string, unknown> | null = null;
      let chatRevision = 0;
      let generation = 0;
      let subscriptionState = { ids: [] as string[] };
      let writeGate: { started(): void; wait: Promise<void> } | null = null;
      const canFire = (): boolean => rule?.enabled === true && Array.isArray(rule.always_actions) &&
        rule.always_actions.some((action) => typeof action === "object" && action !== null &&
          (action as Record<string, unknown>).type === "alert");
      const setRule = (next: Record<string, unknown>): void => {
        const before = canFire();
        rule = next;
        if (before !== canFire()) chatRevision += 1;
      };
      const fake = {
        async fetch(request: Request): Promise<Response> {
          const url = new URL(request.url);
          if (url.pathname === "/alerts" && request.method === "GET") {
            return Response.json({ alerts: [{ id: 1, name: "Fixture alert" }] });
          }
          if (url.pathname === "/rules" && request.method === "GET") {
            return Response.json({ rules: rule ? [fallback, rule] : [fallback] });
          }
          if (url.pathname === "/rules" && request.method === "POST") {
            if (writeGate) { const gate = writeGate; writeGate = null; gate.started(); await waitForAbortableGate(gate.wait, request.signal); }
            const body = await request.json() as Record<string, unknown>;
            const created = { ...body, id: 2, record_id: `record-${channelId}`, revision: 1, is_fallback: false };
            setRule(created);
            return Response.json(created, { status: 201 });
          }
          const update = url.pathname.match(/^\/rules\/2$/u);
          if (update && request.method === "PUT" && rule) {
            if (writeGate) { const gate = writeGate; writeGate = null; gate.started(); await waitForAbortableGate(gate.wait, request.signal); }
            const body = await request.json() as Record<string, unknown>;
            const updated = { ...rule, ...body, id: 2, record_id: `record-${channelId}`,
              revision: Number(rule.revision) + 1, is_fallback: false };
            setRule(updated);
            return Response.json(updated);
          }
          return Response.json({ error: "not_found" }, { status: 404 });
        },
        async eventSubTypes(): Promise<string[]> { return canFire() ? ["channel.chat.message"] : []; },
        async chatRuleState(): Promise<{ enabled: boolean; revision: number }> {
          return { enabled: canFire(), revision: chatRevision };
        },
        async beginEventSubReconcile(): Promise<{ generation: number; state: { ids: string[] }; leaseId: string }> {
          generation += 1;
          return { generation, state: { ids: [...subscriptionState.ids] }, leaseId: String(generation) };
        },
        async endEventSubReconcile(): Promise<void> {},
        async getAppAccessToken(): Promise<string> { return "fixture-app-token"; },
        async getEventSubState(): Promise<{ ids: string[] }> { return { ids: [...subscriptionState.ids] }; },
        async isEventSubReconcileCurrent(candidate: number): Promise<boolean> { return candidate === generation; },
        async resolvePendingChatCreateIntent(candidate: number): Promise<boolean> { return candidate === generation; },
        async persistPendingChatCreateIntent(candidate: number): Promise<boolean> { return candidate === generation; },
        async clearPendingChatCreateIntent(candidate: number): Promise<boolean> { return candidate === generation; },
        async persistEventSubState(candidate: number, state: { ids: string[] }): Promise<boolean> {
          if (candidate !== generation) return false;
          subscriptionState = { ids: [...state.ids] };
          return true;
        },
        async setEventSubState(state: { ids: string[] }): Promise<void> {
          subscriptionState = { ids: [...state.ids] };
        },
        async setEventSubSyncStatus(): Promise<void> {},
        pauseNextRuleWrite(): { started: Promise<void>; release(): void } {
          let announceStarted!: () => void;
          let release!: () => void;
          const started = new Promise<void>((resolve) => { announceStarted = resolve; });
          const wait = new Promise<void>((resolve) => { release = resolve; });
          writeGate = { started: announceStarted, wait };
          return { started, release };
        }
      };
      fakeChannels.set(channelId, fake);
      return fake;
    };
    const fakeEnv = {
      ...testEnv,
      CHANNEL: { getByName: (channelId: string) => fakeChannels.get(channelId) ?? makeFakeChannel(channelId) }
    } as unknown as WorkerEnvironment;
    const subscriptions = new Map<string, Record<string, unknown>>();
    let deletedWithSlotHeld: boolean | null = null;
    let chatDeleteChannel = "";
    subscriptions.set("owned-chat-sub", { id: "owned-chat-sub", type: "channel.chat.message", version: "1",
      status: "enabled", condition: { broadcaster_user_id: "", user_id: "" },
      transport: { method: "webhook", callback: "https://alertwerk.test/eventsub" } });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/eventsub/subscriptions") && (init?.method ?? "GET") === "GET") {
        return Response.json({ data: [...subscriptions.values()] });
      }
      if (url.pathname.endsWith("/eventsub/subscriptions") && init?.method === "DELETE") {
        deletedWithSlotHeld = await directory().chatSlotCommitted(chatDeleteChannel);
        subscriptions.delete(url.searchParams.get("id") ?? "");
        return new Response(null, { status: 204 });
      }
      throw new Error(`unexpected_reconcile_request:${init?.method ?? "GET"}:${url.pathname}`);
    }));
    const createChatRule = async (target: { channelId: string; login: string; cookie: string },
      actions: Array<Record<string, unknown>> = [{ type: "alert", alert_id: 1 }]) => {
      const [alertsResponse, rulesResponse] = await Promise.all([
        handleRequest(sessionRequest(`/api/c/${target.channelId}/alerts`, target.cookie), fakeEnv),
        handleRequest(sessionRequest(`/api/c/${target.channelId}/rules?event_type=channel.chat.message`, target.cookie), fakeEnv)
      ]);
      const alerts = await alertsResponse.json() as { alerts: Array<{ id: number }> };
      const existing = await rulesResponse.json() as { rules: Array<{ id: number; is_fallback: boolean }> };
      const fallback = existing.rules.find((rule) => rule.is_fallback)!;
      const body = {
        event_type: "channel.chat.message", name: "Chat capacity", enabled: true, priority: 0,
        conditions: { v: 1, all: [{ field: "ctx.message", op: "contains", value: "capacity" }] },
        text_override: null, cooldown_s: 5, cooldown_scope: "rule",
        always_actions: actions.map((action) => action.type === "alert"
          ? { ...action, alert_id: alerts.alerts[0]!.id } : action), choices: [], expected_revision: 0
      };
      const response = await handleRequest(sessionRequest(`/api/c/${target.channelId}/rules`, target.cookie, {
        method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
        body: JSON.stringify(body)
      }), fakeEnv);
      return { cookie: target.cookie, fallback, body, response };
    };

    const first = await createChatRule(channels[0]!);
    const second = await createChatRule(channels[1]!);
    expect(first.response.status).toBe(201);
    expect(second.response.status).toBe(201);
    expect(await directory().chatSlotEnabled(channels[0]!.channelId)).toBe(true);
    expect(await directory().chatSlotEnabled(channels[1]!.channelId)).toBe(true);
    expect(await directory().chatSlotCommitted(channels[0]!.channelId)).toBe(true);
    expect(await directory().chatSlotCommitted(channels[1]!.channelId)).toBe(true);
    const rejected = await createChatRule(channels[2]!);
    expect(rejected.response.status).toBe(409);
    expect(await rejected.response.json()).toMatchObject({
      fields: [{ field: "always_actions[0]", code: "chat_capacity" }]
    });
    expect(await directory().chatSlotEnabled(channels[2]!.channelId)).toBe(false);
    const rejectedSideEffectOnly = await createChatRule(channels[2]!, [
      { type: "chat_reply", mode: "fixed", text: "Thanks {name}" }
    ]);
    expect(rejectedSideEffectOnly.response.status).toBe(409);
    expect(await rejectedSideEffectOnly.response.json()).toMatchObject({
      fields: [{ field: "always_actions[0]", code: "chat_capacity" }]
    });
    expect(await directory().chatSlotEnabled(channels[2]!.channelId)).toBe(false);

    const createdRule = await first.response.json() as { id: number; revision: number; record_id: string };
    const firstChannel = fakeChannels.get(channels[0]!.channelId)!;
    await firstChannel.setEventSubState({ ids: ["owned-chat-sub"] });
    chatDeleteChannel = channels[0]!.channelId;
    const ownedChat = subscriptions.get("owned-chat-sub")!;
    subscriptions.set("owned-chat-sub", { ...ownedChat, condition: { broadcaster_user_id: chatDeleteChannel,
      user_id: chatDeleteChannel } });
    const reconcileRace = firstChannel.pauseNextRuleWrite();
    const racedUpdate = handleRequest(sessionRequest(`/api/c/${channels[0]!.channelId}/rules/${createdRule.id}`, first.cookie, {
      method: "PUT", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ ...first.body, name: "Concurrent rename", expected_revision: createdRule.revision,
        expected_record_id: createdRule.record_id })
    }), fakeEnv);
    try {
      await reconcileRace.started;
      expect(await directory().chatSlotReserved(channels[0]!.channelId)).toBe(true);
      expect(await directory().syncChatSlot(channels[0]!.channelId, false, 1)).toBe(true);
      expect(await directory().chatSlotCommitted(channels[0]!.channelId)).toBe(false);
      expect((await createChatRule(channels[2]!)).response.status).toBe(409);
    } finally {
      reconcileRace.release();
      await racedUpdate.catch(() => undefined);
    }
    const racedUpdateResponse = await racedUpdate;
    expect(racedUpdateResponse.status).toBe(200);
    expect(await directory().chatSlotCommitted(channels[0]!.channelId)).toBe(true);
    const updatedRule = await racedUpdateResponse.json() as { revision: number; record_id: string };
    const disabledBody = { ...first.body, enabled: false, expected_revision: updatedRule.revision,
      expected_record_id: updatedRule.record_id };
    const disable = await handleRequest(sessionRequest(`/api/c/${channels[0]!.channelId}/rules/${createdRule.id}`, first.cookie, {
      method: "PUT", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify(disabledBody)
    }), fakeEnv);
    expect(disable.status).toBe(200);
    expect(await directory().chatSlotCommitted(channels[0]!.channelId)).toBe(true);
    expect(await createChatRule(channels[2]!).then((result) => result.response.status)).toBe(409);
    const reconciled = await handleRequest(sessionRequest(`/api/c/${channels[0]!.channelId}/subscriptions/reconcile`,
      first.cookie, { method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
        body: "{}" }), fakeEnv);
    expect(reconciled.status, await reconciled.clone().text()).toBe(200);
    expect(deletedWithSlotHeld).toBe(true);
    expect(await directory().chatSlotEnabled(channels[0]!.channelId)).toBe(false);
    expect(await createChatRule(channels[2]!).then((result) => result.response.status)).toBe(201);
    await directory().releaseChatSlot(channels[1]!.channelId);
    await directory().releaseChatSlot(channels[2]!.channelId);
  });

  it("keeps a valid same-channel chat reservation after a concurrent invalid write", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const [alertResponse, rulesResponse] = await Promise.all([
      handleRequest(sessionRequest(`/api/c/${channelId}/alerts`, cookie), env),
      handleRequest(sessionRequest(`/api/c/${channelId}/rules?event_type=channel.chat.message`, cookie), env)
    ]);
    const alerts = await alertResponse.json() as { alerts: Array<{ id: number }> };
    const rules = await rulesResponse.json() as { rules: Array<{ is_fallback: boolean }> };
    expect(rules.rules.some((rule) => rule.is_fallback)).toBe(true);
    const base = { event_type: "channel.chat.message", enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 5, cooldown_scope: "rule",
      always_actions: [],
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alerts.alerts[0]!.id }] }], expected_revision: 0 };
    const post = (name: string, conditions: unknown) => handleRequest(sessionRequest(`/api/c/${channelId}/rules`, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify({ ...base, name, conditions })
    }), env);
    const [valid, invalid] = await Promise.all([
      post("Valid concurrent chat", { v: 1, all: [] }),
      post("Invalid concurrent chat", { v: 1, all: [{ field: "ctx.role", op: "eq", value: "mod" }] })
    ]);
    expect(valid.status).toBe(201);
    expect(invalid.status).toBe(400);
    expect(await directory().chatSlotEnabled(channelId)).toBe(true);
    const state = await (trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc).chatRuleState();
    expect(await directory().syncChatSlot(channelId, false, state.revision - 1)).toBe(true);
    expect(await directory().chatSlotEnabled(channelId)).toBe(true);
    await directory().releaseChatSlot(channelId);
  });

  it("resolves bounded list-member logins through Helix, upserts, and paginates results", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const jsonRequest = (path: string, body: unknown): Request => sessionRequest(path, cookie, {
      method: "POST", headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const listResponse = await handleRequest(jsonRequest(`/api/c/${channelId}/lists`, {
      name: "Login List", expected_revision: 0
    }), env);
    const list = await listResponse.json() as { id: number; record_id: string; revision: number };
    const helixCalls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input));
      if (url.pathname.endsWith("/oauth2/token")) {
        return Response.json({ access_token: "fixture-app-token", expires_in: 3600 });
      }
      helixCalls.push(url.toString());
      const logins = url.searchParams.getAll("login");
      const ids = url.searchParams.getAll("id");
      if (ids.length > 0) return Response.json({ data: ids.map((id) => ({
        id, login: id === "501" ? "alpha" : "beta", display_name: id === "501" ? "Alpha" : "Beta"
      })) });
      return Response.json({ data: logins.filter((userLogin) => userLogin !== "missing_user").map((userLogin) => ({
        id: userLogin === "alpha" ? "501" : "502", login: userLogin,
        display_name: userLogin === "alpha" && helixCalls.length > 1 ? "Alpha Updated" :
          userLogin.charAt(0).toUpperCase() + userLogin.slice(1)
      })) });
    }));
    const add = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${list.id}/members`, {
      logins: ["alpha", "beta"], expected_revision: list.revision, expected_record_id: list.record_id
    }), env);
    expect(add.status).toBe(201);
    expect(helixCalls[0]).toContain("login=alpha&login=beta");
    expect(helixCalls[0]).not.toContain("%2C");
    const firstPage = await handleRequest(sessionRequest(`/api/c/${channelId}/lists/${list.id}/members?limit=1`, cookie), env);
    expect(await firstPage.json()).toMatchObject({ members: [{ login: "alpha" }], next_cursor: "1" });
    const searchPage = await handleRequest(sessionRequest(`/api/c/${channelId}/lists/${list.id}/members?limit=1&search=alpha`, cookie), env);
    expect(await searchPage.json()).toMatchObject({ members: [{ login: "alpha" }], next_cursor: null, total: 1 });
    const secondPage = await handleRequest(sessionRequest(`/api/c/${channelId}/lists/${list.id}/members?limit=1&after=1`, cookie), env);
    expect(await secondPage.json()).toMatchObject({ members: [{ login: "beta" }], next_cursor: null });

    const upsert = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${list.id}/members`, {
      logins: ["alpha"], expected_revision: 2, expected_record_id: list.record_id
    }), env);
    expect(upsert.status).toBe(201);
    expect(await handleRequest(sessionRequest(`/api/c/${channelId}/lists/${list.id}/members?limit=1`, cookie), env)
      .then((response) => response.json())).toMatchObject({ members: [{ display_name: "Alpha Updated" }] });
    const beforeInvalid = helixCalls.length;
    const tooMany = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${list.id}/members`, {
      logins: Array.from({ length: 101 }, (_, index) => `fixture${index}`),
      expected_revision: 3, expected_record_id: list.record_id
    }), env);
    expect(tooMany.status).toBe(400);
    expect(helixCalls).toHaveLength(beforeInvalid);
    const missing = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${list.id}/members`, {
      logins: ["missing_user"], expected_revision: 3, expected_record_id: list.record_id
    }), env);
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ fields: [{ field: "logins", code: "user_not_found" }] });
    const partial = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${list.id}/members`, {
      logins: ["alpha", "missing_user"], expected_revision: 3, expected_record_id: list.record_id
    }), env);
    expect(partial.status).toBe(201);
    expect(await partial.json()).toMatchObject({ added: 1, not_found: { field: "logins", values: ["missing_user"] } });
    const byIds = await handleRequest(jsonRequest(`/api/c/${channelId}/lists/${list.id}/members`, {
      user_ids: ["501"], expected_revision: 4, expected_record_id: list.record_id
    }), env);
    expect(byIds.status).toBe(201);
    expect(helixCalls.at(-1)).toContain("id=501");
  });

  it("protects fallback invariants, dense reorder positions, record identity, and the rule cap", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const jsonRequest = (path: string, method: string, body: unknown): Request => sessionRequest(path, cookie, {
      method, headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      body: JSON.stringify(body)
    });
    const base = `/api/c/${channelId}`;
    const readRules = async (type: string) => {
      const response = await handleRequest(sessionRequest(`${base}/rules?event_type=${type}`, cookie), env);
      return (await response.json() as { rules: Array<Record<string, unknown>> }).rules;
    };
    const fallback = (await readRules("channel.follow")).find((row) => row.is_fallback === true)! as {
      id: number; record_id: string; revision: number; name: string
    };
    const fallbackDisabled = await handleRequest(jsonRequest(`${base}/rules/${fallback.id}`, "PUT", {
      event_type: "channel.follow", name: fallback.name, enabled: false, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: fallback.revision,
      expected_record_id: fallback.record_id
    }), env);
    expect(fallbackDisabled.status).toBe(400);
    expect(await fallbackDisabled.json()).toMatchObject({ error: "fallback_always_on" });
    const fallbackConditions = await handleRequest(jsonRequest(`${base}/rules/${fallback.id}`, "PUT", {
      event_type: "channel.follow", name: fallback.name, enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "twitch.user_id", op: "eq", value: "viewer" }] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: fallback.revision,
      expected_record_id: fallback.record_id
    }), env);
    expect(fallbackConditions.status).toBe(400);
    expect(await fallbackConditions.json()).toMatchObject({ error: "fallback_conditions_empty" });
    const fallbackDeleted = await handleRequest(jsonRequest(`${base}/rules/${fallback.id}`, "DELETE", {
      expected_revision: fallback.revision, expected_record_id: fallback.record_id
    }), env);
    expect(fallbackDeleted.status).toBe(403);

    const makeRule = async (type: string, name: string) => handleRequest(jsonRequest(`${base}/rules`, "POST", {
      event_type: type, name, enabled: true, priority: 0, conditions: { v: 1, all: [] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0
    }), env);
    const createdA = await makeRule("channel.follow", "Move A");
    const createdB = await makeRule("channel.follow", "Move B");
    const a = await createdA.json() as { id: number; revision: number; record_id: string };
    const b = await createdB.json() as { id: number; revision: number; record_id: string };
    const rules = await readRules("channel.follow") as Array<{
      id: number; revision: number; record_id: string; position: number; is_fallback: boolean
    }>;
    expect(rules.map((row) => row.position)).toEqual([0, 1, 2]);
    const expected_revisions = Object.fromEntries(rules.map((row) => [String(row.id), row.revision]));
    const expected_record_ids = Object.fromEntries(rules.map((row) => [String(row.id), row.record_id]));
    const reorder = (ids: number[], revisions = expected_revisions) => jsonRequest(`${base}/rules/reorder`, "POST", {
      event_type: "channel.follow", ids, expected_revisions: revisions, expected_record_ids
    });
    const unknownReorderKey = await handleRequest(jsonRequest(`${base}/rules/reorder`, "POST", {
      event_type: "channel.follow", ids: [a.id, b.id], expected_revisions, expected_record_ids, unexpected: true
    }), env);
    expect(unknownReorderKey.status).toBe(400);
    expect(await unknownReorderKey.json()).toMatchObject({ fields: [{ field: "unexpected", code: "unknown_key" }] });
    expect((await handleRequest(reorder([b.id]), env)).status).toBe(400);
    const reordered = await handleRequest(reorder([b.id, a.id]), env);
    expect(reordered.status).toBe(200);
    expect((await readRules("channel.follow")).map((row) => [row.name, row.position]))
      .toEqual([["Move B", 0], ["Move A", 1], ["Sonst", 2]]);
    expect((await handleRequest(reorder([a.id, b.id]), env)).status).toBe(409);

    const afterReorder = await readRules("channel.follow") as Array<{
      id: number; revision: number; record_id: string; position: number; is_fallback: boolean
    }>;
    const bAfter = afterReorder.find((row) => row.id === b.id)!;
    const deleted = await handleRequest(jsonRequest(`${base}/rules/${b.id}`, "DELETE", {
      expected_revision: bAfter.revision, expected_record_id: b.record_id
    }), env);
    expect(deleted.status).toBe(204);
    expect((await readRules("channel.follow")).map((row) => [row.name, row.position]))
      .toEqual([["Move A", 0], ["Sonst", 1]]);
    const replacementResponse = await makeRule("channel.follow", "Replacement");
    const replacement = await replacementResponse.json() as { id: number; revision: number; record_id: string };
    const stale = await handleRequest(jsonRequest(`${base}/rules/${replacement.id}`, "PUT", {
      event_type: "channel.follow", name: "Stale replacement edit", enabled: true, priority: 0,
      conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 1,
      expected_record_id: b.record_id
    }), env);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: "record_identity_conflict" });
    expect((await readRules("channel.follow")).map((row) => row.position)).toEqual([0, 1, 2]);

    const unknownList = await handleRequest(jsonRequest(`${base}/rules`, "POST", {
      event_type: "channel.follow", name: "Unknown list", enabled: true, priority: 0,
      conditions: { v: 1, all: [{ field: "twitch.user_id", op: "in_list", value: { list_id: 99999 } }] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0
    }), env);
    expect(unknownList.status).toBe(400);
    expect(await unknownList.json()).toMatchObject({ fields: [{ field: "conditions.all[0].value.list_id" }] });

    for (let index = 0; index < 99; index += 1) {
      expect((await makeRule("alertwerk.test", `Cap ${index}`)).status).toBe(201);
    }
    const overLimit = await makeRule("alertwerk.test", "One too many");
    expect(overLimit.status).toBe(409);
    expect(await overLimit.json()).toMatchObject({ error: "rule_limit" });
  });
});

describe("lifting a channel suspension", () => {
  type Status = "active" | "suspended" | "invited";
  type StatusWrite = (status: Status, commit: () => { ok: boolean; error?: string }) => unknown;
  const channelOf = (channelId: string) => trackedWorkerChannel(channelId) as unknown as ChannelFixtureRpc;
  const statusOf = async (channelId: string) =>
    (await directory().allChannels()).find((row) => row.channelId === channelId)?.status;
  const callSuspend = (channelId: string, body: unknown, headers: Record<string, string> = {}) =>
    handleRequest(request(`/admin/channels/${channelId}/suspend`, {
      method: "POST",
      headers: { authorization: `Bearer ${testEnv.ADMIN_TOKEN}`, origin: "https://alertwerk.test",
        "content-type": "application/json", ...headers },
      body: JSON.stringify(body)
    }), testEnv);
  const condition = (channelId: string) => ({ broadcaster_user_id: channelId, moderator_user_id: channelId });
  const follow = (channelId: string, messageId: string, subscriptionId = `follow-${channelId}`) =>
    channelOf(channelId).ingest("channel.follow", "2", messageId, Date.now(),
      fixtureFor("channel.follow", { broadcasterId: channelId }),
      { eventSub: { subscriptionId, condition: condition(channelId) } });
  // An unknown subscription is rejected without a write, but only after the suspension check.
  const isBlocked = async (channelId: string) => await follow(channelId, "probe", "unknown-sub") === "suspended";
  const expectState = async (channelId: string, status: Status) => {
    expect({ status: await statusOf(channelId), blocked: await isBlocked(channelId) })
      .toEqual({ status, blocked: status === "suspended" });
  };
  const suspend = async (channelId: string) => {
    expect((await callSuspend(channelId, { suspended: true })).status).toBe(200);
    await expectState(channelId, "suspended");
  };
  const addInvitedChannel = async () => {
    const channelId = nextNumericId();
    const login = `invited_${fixtureSequence}`;
    await directory().touchUser(channelId, login);
    await directory().addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
    trackedWorkerChannel(channelId);
    return channelId;
  };
  const provideTwitch = (channelId: string, subscriptions: { status?: number; body: unknown }) =>
    channelOf(channelId).setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3600 } },
      { path: "/helix/eventsub/subscriptions", ...subscriptions }
    ]);
  const originalSetStatus = DirectoryObject.prototype.setStatus;
  const interceptStatus = (handler: StatusWrite) =>
    vi.spyOn(DirectoryObject.prototype, "setStatus").mockImplementation(function (this: DirectoryObject,
      ...args: Parameters<typeof originalSetStatus>) {
      return handler(args[1], () => originalSetStatus.apply(this, args)) as ReturnType<typeof originalSetStatus>;
    });
  // Polls because a promise must not be resolved from another Durable Object's request context.
  const gate = () => {
    const state = { entered: false, open: false };
    const until = async (key: keyof typeof state) => {
      while (!state[key]) await new Promise((resolve) => setTimeout(resolve, 5));
    };
    return { pause: async () => { state.entered = true; await until("open"); },
      entered: () => until("entered"), release: () => { state.open = true; } };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

  it("accepts events, links and sessions again after a suspension is lifted", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const token = await signLink(testEnv.LINK_KEY!, channelId, "o", 0);
    const channel = channelOf(channelId);
    await channel.setEventSubState({ ids: [`follow-${channelId}`] });
    await provideTwitch(channelId, { body: { data: [] } });
    await suspend(channelId);
    expect(await follow(channelId, "while-suspended")).toBe("suspended");
    // Only the entries of the history will expire.
    expect(await channel.getAlarmForTest()).toBeGreaterThan(Date.now() + CHANGE_RETENTION_MS - 3_600_000);
    expect((await handleRequest(request(`/o/${token}`), env)).status).toBe(404);
    expect((await handleRequest(sessionRequest(`/api/c/${channelId}/status`, cookie), env)).status).toBe(404);

    const resumed = await callSuspend(channelId, { suspended: false });

    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toEqual({ channel_id: channelId, status: "active" });
    await expectState(channelId, "active");
    expect(await channel.eventSubRetryForTest()).toMatchObject({ reason: "resume" });
    expect(await channel.getAlarmForTest()).not.toBeNull();
    expect(["accepted", "silent"]).toContain(await follow(channelId, "after-resume"));
    expect(await channel.eventByMessageIdForTest("after-resume")).not.toBeNull();
    expect((await handleRequest(request(`/o/${token}`), env)).status).toBe(200);
    expect((await handleRequest(sessionRequest(`/api/c/${channelId}/status`, cookie), env)).status).toBe(200);
  });

  it("leaves a channel untouched when it is not suspended or already resumed", async () => {
    const { channelId } = await addActiveChannel();
    const invitedId = await addInvitedChannel();
    for (const [id, status] of [[channelId, "active"], [invitedId, "invited"]] as const) {
      const response = await callSuspend(id, { suspended: false });
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ channel_id: id, status });
      await expectState(id, status);
      expect(await channelOf(id).eventSubRetryForTest()).toBeNull();
    }

    await suspend(channelId);
    expect((await callSuspend(channelId, { suspended: false })).status).toBe(200);
    const retry = await channelOf(channelId).eventSubRetryForTest();
    const again = await callSuspend(channelId, { suspended: false });
    expect(await again.json()).toEqual({ channel_id: channelId, status: "active" });
    expect(await channelOf(channelId).eventSubRetryForTest()).toEqual(retry);
  });

  it("returns a never activated channel to invited and lets its owner activate it later", async () => {
    const channelId = await addInvitedChannel();
    await suspend(channelId);

    const resumed = await callSuspend(channelId, { suspended: false });

    expect(resumed.status).toBe(200);
    expect(await resumed.json()).toEqual({ channel_id: channelId, status: "invited" });
    await expectState(channelId, "invited");
    expect(await activateChannel(testEnv, channelId)).toEqual({ ok: true });
    await expectState(channelId, "active");
  });

  it("finishes the interrupted suspension of a never activated channel in the alarm", async () => {
    const channelId = await addInvitedChannel();
    interceptStatus(() => { throw new Error("unreachable"); });
    expect((await callSuspend(channelId, { suspended: true })).status).toBe(503);
    expect(await isBlocked(channelId)).toBe(true);
    vi.restoreAllMocks();
    expect(await runDurableObjectAlarm(trackedWorkerChannel(channelId))).toBe(true);
    await expectState(channelId, "suspended");
  });

  it("returns a channel with a revoked authorization to invited", async () => {
    const { channelId } = await addActiveChannel();
    await channelOf(channelId).setEventSubState({ ids: [`follow-${channelId}`] });
    expect(await channelOf(channelId).onRevocation("channel.follow", "2", condition(channelId),
      "authorization_revoked", `follow-${channelId}`)).toBe("handled");
    await suspend(channelId);
    const resumed = await callSuspend(channelId, { suspended: false });
    expect(await resumed.json()).toEqual({ channel_id: channelId, status: "invited" });
    await expectState(channelId, "invited");
  });

  it("returns to invited when the authorization is revoked during the Directory write", async () => {
    const { channelId } = await addActiveChannel();
    await channelOf(channelId).setEventSubState({ ids: [`follow-${channelId}`] });
    await provideTwitch(channelId, { body: { data: [] } });
    await suspend(channelId);
    const write = gate();
    interceptStatus(async (status, commit) => {
      if (status === "active") await write.pause();
      return commit();
    });
    const resuming = callSuspend(channelId, { suspended: false });
    await write.entered();
    expect(await channelOf(channelId).onRevocation("channel.follow", "2", condition(channelId),
      "authorization_revoked", `follow-${channelId}`)).toBe("handled");
    write.release();

    expect(await (await resuming).json()).toEqual({ channel_id: channelId, status: "invited" });
    await expectState(channelId, "invited");
  });

  it("never opens the channel while a resume fails at the active channel limit", async () => {
    const { channelId } = await addActiveChannel();
    await channelOf(channelId).setEventSubState({ ids: [`follow-${channelId}`] });
    await provideTwitch(channelId, { body: { data: [] } });
    await suspend(channelId);
    await addActiveChannel();
    await addActiveChannel();
    const lastId = await addInvitedChannel();
    const write = gate();
    interceptStatus(async (status, commit) => {
      if (status === "active") await write.pause();
      return commit();
    });
    // The last slot is taken while the resume waits for the Directory.
    const resuming = callSuspend(channelId, { suspended: false });
    await write.entered();
    const during = await follow(channelId, "during-failed-resume");
    vi.restoreAllMocks();
    expect(await directory().setStatus(lastId, "active")).toEqual({ ok: true });
    write.release();
    const response = await resuming;

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "active_channel_limit" });
    expect(during).toBe("suspended");
    expect(await channelOf(channelId).eventByMessageIdForTest("during-failed-resume")).toBeNull();
    expect(await channelOf(channelId).eventSubRetryForTest()).toBeNull();
    await expectState(channelId, "suspended");
  });

  it("stays suspended when the Directory fails before or after its write", async () => {
    const { channelId } = await addActiveChannel();
    await suspend(channelId);
    for (const committed of [false, true]) {
      interceptStatus((status, commit) => {
        if (status === "suspended") return commit();
        if (committed) commit();
        throw new Error("unreachable");
      });
      const response = await callSuspend(channelId, { suspended: false });
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "directory_unavailable" });
      vi.restoreAllMocks();
      await expectState(channelId, "suspended");
    }
  });

  it("suspends the Directory again in the alarm when a failed resume cannot restore it", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    const apiStatus = async () =>
      (await handleRequest(sessionRequest(`/api/c/${channelId}/status`, cookie), env)).status;
    await suspend(channelId);
    const unreachable = (commitActive: boolean) => interceptStatus((status, commit) => {
      if (commitActive && status === "active") commit();
      throw new Error("unreachable");
    });
    unreachable(true);
    expect((await callSuspend(channelId, { suspended: false })).status).toBe(503);
    expect(await statusOf(channelId)).toBe("active");
    expect(await isBlocked(channelId)).toBe(true);

    // The Directory is still down in the first alarm, so it has to try again.
    const stub = trackedWorkerChannel(channelId);
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    expect(await channelOf(channelId).getAlarmForTest()).not.toBeNull();
    expect(await statusOf(channelId)).toBe("active");
    vi.restoreAllMocks();
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await expectState(channelId, "suspended");
    expect(await apiStatus()).toBe(404);
    expect(await channelOf(channelId).getAlarmForTest()).toBeGreaterThan(Date.now() + CHANGE_RETENTION_MS - 3_600_000);

    expect((await callSuspend(channelId, { suspended: false })).status).toBe(200);
    await expectState(channelId, "active");
    expect(await apiStatus()).toBe(200);
  });

  it("suspends the Directory again in the alarm when the object dies during a resume", async () => {
    const { channelId, login } = await addActiveChannel();
    const cookie = await sessionCookie(channelId, login);
    await suspend(channelId);
    const write = gate();
    interceptStatus(async (status, commit) => {
      const result = commit();
      if (status === "active") await write.pause();
      return result;
    });
    const resuming = callSuspend(channelId, { suspended: false });
    await write.entered();
    // While the resume still holds the lease, the alarm must not interfere.
    expect(await runDurableObjectAlarm(trackedWorkerChannel(channelId))).toBe(true);
    expect(await statusOf(channelId)).toBe("active");
    await runInDurableObject(env.CHANNEL.getByName(channelId), (_: unknown, state: DurableObjectState) => {
      state.abort("test_object_died");
    }).catch(() => undefined);
    // Stubs of the dead instance stay broken; later calls track fresh ones for the cleanup.
    workerChannelStubs.clear();
    write.release();
    expect((await resuming).status).toBe(503);
    vi.restoreAllMocks();

    expect(await isBlocked(channelId)).toBe(true);
    expect(await runDurableObjectAlarm(env.CHANNEL.getByName(channelId))).toBe(true);
    await expectState(channelId, "suspended");
    expect((await handleRequest(sessionRequest(`/api/c/${channelId}/status`, cookie), env)).status).toBe(404);
  });

  const expireLease = () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + EVENTSUB_RECONCILE_LEASE_TTL_MS + 1);
  };

  it.each(["read", "write"])("does not let a resume that lost its lease during the Directory %s undo a newer suspension",
    async (held) => {
      const { channelId } = await addActiveChannel();
      await suspend(channelId);
      const step = gate();
      const readAll = DirectoryObject.prototype.allChannels;
      let reads = 0;
      vi.spyOn(DirectoryObject.prototype, "allChannels").mockImplementation(function (this: DirectoryObject) {
        const rows = readAll.call(this);
        reads += 1;
        // The first read is the existence check of the Worker, the second one belongs to the channel object.
        return (held === "read" && reads === 2 ? step.pause().then(() => rows) : rows) as ReturnType<typeof readAll>;
      });
      interceptStatus(async (status, commit) => {
        if (held === "write" && status === "active") await step.pause();
        return commit();
      });
      const stale = callSuspend(channelId, { suspended: false });
      await step.entered();
      expireLease();
      expect((await callSuspend(channelId, { suspended: true })).status).toBe(200);
      step.release();
      expect((await stale).status).toBe(503);
      vi.restoreAllMocks();
      // Only a write that was already on its way can land late; the alarm corrects it.
      if (held === "write") expect(await runDurableObjectAlarm(trackedWorkerChannel(channelId))).toBe(true);
      await expectState(channelId, "suspended");
    });

  it("does not let a suspension that lost its lease undo a newer resume", async () => {
    const { channelId } = await addActiveChannel();
    await channelOf(channelId).setEventSubState({ ids: [`follow-${channelId}`] });
    await channelOf(channelId).setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3600 } },
      { path: "/helix/eventsub/subscriptions", body: { data: [] } }
    ]);
    const held = await holdFetchRequest(channelOf(channelId), "/oauth2/token");
    const stale = callSuspend(channelId, { suspended: true });
    await held.reached();
    expect(await isBlocked(channelId)).toBe(true);
    expireLease();
    expect((await callSuspend(channelId, { suspended: false })).status).toBe(200);
    await held.release();
    expect((await stale).status).toBe(503);
    await expectState(channelId, "active");
  });

  it("starts a fresh EventSub retry series after a resume", async () => {
    const { channelId } = await addActiveChannel();
    const channel = channelOf(channelId);
    await runInDurableObject(env.CHANNEL.getByName(channelId), (_: unknown, state: DurableObjectState) => {
      state.storage.sql.exec("INSERT OR REPLACE INTO kv (key, value) VALUES ('eventsub_reconcile_retry', ?)",
        JSON.stringify({ attempt: 4, nextAt: Date.now() + 3_600_000, reason: "partial_create", generation: 1 }));
    });
    expect(await channel.eventSubRetryForTest()).toMatchObject({ attempt: 4 });
    await suspend(channelId);
    expect((await callSuspend(channelId, { suspended: false })).status).toBe(200);
    const retry = await channel.eventSubRetryForTest();
    expect(retry).toMatchObject({ attempt: 0, reason: "resume" });
    expect(Number(retry?.nextAt)).toBeLessThanOrEqual(Date.now() + 5_000);
  });

  it("reports an unavailable Directory instead of failing the existence check", async () => {
    const { channelId } = await addActiveChannel();
    vi.spyOn(DirectoryObject.prototype, "allChannels").mockImplementation(() => { throw new Error("unreachable"); });
    const responses = [];
    for (const suspended of [true, false]) responses.push(await callSuspend(channelId, { suspended }));
    vi.restoreAllMocks();
    for (const response of responses) {
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: "directory_unavailable" });
    }
    await expectState(channelId, "active");
  });

  it("repairs a resume that stopped between the Directory and the channel", async () => {
    const { channelId } = await addActiveChannel();
    for (const suspended of [false, true]) {
      await suspend(channelId);
      expect(await directory().setStatus(channelId, "active", true)).toEqual({ ok: true });
      expect(await isBlocked(channelId)).toBe(true);
      expect((await callSuspend(channelId, { suspended })).status).toBe(200);
      await expectState(channelId, suspended ? "suspended" : "active");
    }
  });

  it("blocks an open channel behind a suspended Directory row when its resume fails", async () => {
    const { channelId } = await addActiveChannel();
    expect(await directory().setStatus(channelId, "suspended")).toEqual({ ok: true });
    for (let index = 0; index < 3; index += 1) await addActiveChannel();
    expect((await callSuspend(channelId, { suspended: false })).status).toBe(409);
    await expectState(channelId, "suspended");
  });

  it.each([
    { first: "suspend", heldWrite: 1 }, { first: "suspend", heldWrite: 2 }, { first: "resume", heldWrite: 1 }
  ])("keeps both sides consistent when a $first with a held Directory write $heldWrite is overlapped",
    async ({ first, heldWrite }) => {
      const { channelId } = await addActiveChannel();
      const suspending = first === "suspend";
      if (!suspending) await suspend(channelId);
      const write = gate();
      let writes = 0;
      interceptStatus(async (status, commit) => {
        if (status === (suspending ? "suspended" : "active")) {
          writes += 1;
          if (writes === heldWrite) await write.pause();
        }
        return commit();
      });
      const one = callSuspend(channelId, { suspended: suspending });
      await Promise.race([write.entered(), one]);
      const two = callSuspend(channelId, { suspended: !suspending });
      await settle();
      write.release();
      expect((await Promise.all([one, two])).map((response) => response.status)).toEqual([200, 200]);
      await expectState(channelId, suspending ? "active" : "suspended");
    });

  it("keeps the chat slot while a failed resume leaves a live chat subscription", async () => {
    const { channelId } = await addActiveChannel();
    const channel = channelOf(channelId);
    expect(await directory().claimChatSlot(channelId)).toBe(true);
    await channel.setEventSubState({ ids: ["chat-sub"] });
    await provideTwitch(channelId, { status: 503, body: {} });
    expect((await callSuspend(channelId, { suspended: true })).status).toBe(503);
    expect(await isBlocked(channelId)).toBe(true);

    interceptStatus((status, commit) => {
      if (status === "suspended") return commit();
      throw new Error("unreachable");
    });
    expect((await callSuspend(channelId, { suspended: false })).status).toBe(503);

    expect(await isBlocked(channelId)).toBe(true);
    expect(await channel.getEventSubState()).toMatchObject({ ids: ["chat-sub"] });
    expect(await directory().chatSlotCommitted(channelId)).toBe(true);
    expect((await channel.fetchCallsForTest()).filter((call) => call.method === "POST" &&
      call.url.includes("/eventsub/subscriptions"))).toEqual([]);
  });

  it("reports an unreachable channel object without a Directory change", async () => {
    const { channelId } = await addActiveChannel();
    await suspend(channelId);
    vi.spyOn(ChannelObject.prototype, "setSuspended").mockRejectedValue(new Error("unreachable"));
    const response = await callSuspend(channelId, { suspended: false });
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "channel_unavailable" });
    vi.restoreAllMocks();
    await expectState(channelId, "suspended");
  });

  it("guards the release like the suspension and validates its body", async () => {
    const { channelId } = await addActiveChannel();
    await suspend(channelId);
    const unknown = await callSuspend(nextNumericId(), { suspended: false });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toEqual({ error: "channel_not_found" });
    expect((await callSuspend(channelId, { suspended: false }, { authorization: "Bearer wrong" })).status).toBe(401);
    expect((await callSuspend(channelId, { suspended: false }, { origin: "https://evil.example" })).status).toBe(403);
    expect((await callSuspend(channelId, { suspended: false }, { "content-type": "text/plain" })).status).toBe(403);
    expect((await callSuspend(channelId, { suspended: false, padding: "x".repeat(1_100) })).status).toBe(413);
    for (const suspended of ["false", 0, null, {}]) {
      const response = await callSuspend(channelId, { suspended });
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_suspended_state" });
    }
    await expectState(channelId, "suspended");
  });
});

describe("preparing an invited channel", () => {
  async function addInvited(): Promise<{ channelId: string; login: string }> {
    const channelId = nextNumericId();
    const login = `invited_${fixtureSequence}`;
    await directory().touchUser(channelId, login);
    await directory().addChannel({ broadcasterId: channelId, login, displayName: login, createdBy: channelId });
    trackedWorkerChannel(channelId);
    return { channelId, login };
  }

  function apiCall(channelId: string, cookie: string, resolver?: Parameters<typeof handleRequest>[2]) {
    return (path: string, method = "GET", body?: unknown) => handleRequest(sessionRequest(`/api/c/${channelId}${path}`, cookie, {
      method, headers: { origin: "https://alertwerk.test", "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    }), env, resolver);
  }

  async function addManager(channelId: string): Promise<ReturnType<typeof apiCall>> {
    await directory().touchUser("2469", "manager_user");
    await (directory() as unknown as { addMember(c: string, u: string, l: string, r: "manager", by: string): Promise<boolean> })
      .addMember(channelId, "2469", "manager_user", "manager", channelId);
    return apiCall(channelId, await sessionCookie("2469", "manager_user"));
  }

  const followRule = (name: string) => ({
    event_type: "channel.follow", name, enabled: true, priority: 0,
    conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule",
    always_actions: [{ type: "ignore", count_as: null }], choices: [], expected_revision: 0
  });

  it("gives the event timeline to the same roles as the event list", async () => {
    const { channelId } = await addInvited();
    await directory().touchUser("9001", "admin");
    await directory().touchUser("7777", "stranger");
    const owner = apiCall(channelId, await sessionCookie(channelId, "owner"));
    const stranger = apiCall(channelId, await sessionCookie("7777", "stranger"));
    const callers = [owner, await addManager(channelId), apiCall(channelId, await sessionCookie("9001", "admin")), stranger];
    for (const path of ["/events", "/events/timeline"]) {
      expect(await Promise.all(callers.map(async (call) => (await call(path)).status)), path).toEqual([200, 200, 200, 404]);
      expect((await handleRequest(request(`/api/c/${channelId}${path}`), env)).status, path).toBe(401);
    }
  });

  it("lets a super-admin read and write the configuration of an invited channel", async () => {
    const { channelId } = await addInvited();
    await directory().touchUser("9001", "admin");
    const call = apiCall(channelId, await sessionCookie("9001", "admin"));

    expect((await call("/rules")).status).toBe(200);
    const rule = await call("/rules", "POST", followRule("Vorbereitet"));
    expect(rule.status).toBe(201);
    const counter = await call("/counters", "POST", { label: "Vorbereitet" });
    expect(counter.status).toBe(201);
    const alerts = await (await call("/alerts")).json() as { alerts: Array<{ doc: unknown }> };
    const alert = await call("/alerts", "POST", { name: "Vorbereitet", doc: alerts.alerts[0]!.doc, expected_revision: 0 });
    expect(alert.status).toBe(201);
    expect((await call("/voices")).status).toBe(200);
    const upload = await call("/media", "POST", {});
    expect(upload.status).not.toBe(503);
    expect(upload.status).not.toBe(404);
  });

  it("lets managers read and write an invited channel while strangers stay out", async () => {
    const { channelId } = await addInvited();
    await directory().touchUser("2468", "stranger");
    expect((await apiCall(channelId, await sessionCookie("2468", "stranger"))("/rules")).status).toBe(404);
    const call = await addManager(channelId);
    expect((await call("/rules")).status).toBe(200);
    expect((await call("/rules", "POST", followRule("Manager"))).status).toBe(201);
  });

  it("lets a manager prepare a rule that survives the later activation without duplicates", async () => {
    const { channelId } = await addInvited();
    const call = await addManager(channelId);
    expect((await call("/rules", "POST", followRule("Vorbereitet"))).status).toBe(201);
    expect(await activateChannel(testEnv, channelId)).toEqual({ ok: true });
    const after = await (await call("/rules")).json() as { rules: Array<{ name: string }> };
    expect(after.rules.filter((rule) => rule.name === "Vorbereitet")).toHaveLength(1);
  });

  it("lets a super-admin add a manager to an invited channel who can then open it", async () => {
    const { channelId } = await addInvited();
    await directory().touchUser("9001", "admin");
    await directory().touchUser("2469", "helper");
    const admin = apiCall(channelId, await sessionCookie("9001", "admin"),
      async (login) => ({ id: "2469", login, displayName: login }));
    const added = await admin("/members", "POST", { login: "helper" });
    expect(added.status).toBe(201);
    expect(await added.json()).toMatchObject({ user_id: "2469", login: "helper", role: "manager" });
    expect((await admin("/members", "POST", { login: "helper" })).status).toBe(409);
    const manager = apiCall(channelId, await sessionCookie("2469", "helper"));
    expect((await manager("/rules")).status).toBe(200);
  });

  it("lists invited channels for their managers", async () => {
    const { channelId } = await addInvited();
    await addManager(channelId);
    const response = await handleRequest(sessionRequest("/api/channels", await sessionCookie("2469", "manager_user")), env);
    const body = await response.json() as { channels: Array<{ channelId: string; role: string; status: string }> };
    expect(body.channels).toContainEqual(expect.objectContaining({ channelId, role: "manager", status: "invited" }));
  });

  it("answers Twitch-dependent endpoints of an invited channel with channel_not_active", async () => {
    const { channelId } = await addInvited();
    await directory().touchUser("9001", "admin");
    const call = apiCall(channelId, await sessionCookie("9001", "admin"));
    const fetcher = vi.fn(async () => { throw new Error("inactive_channel_must_not_call_twitch"); });
    vi.stubGlobal("fetch", fetcher);

    for (const [path, method, body] of [
      ["/subscriptions/reconcile", "POST", {}]
    ] as const) {
      const response = await call(path, method, body);
      expect(response.status, path).toBe(409);
      expect(await response.json(), path).toMatchObject({ error: "channel_not_active" });
    }
    const members = apiCall(channelId, await sessionCookie("9001", "admin"),
      async (login) => ({ id: nextNumericId(), login, displayName: login }));
    expect((await members("/members", "POST", { login: "someone" })).status).toBe(201);
    const chatRule = await call("/rules", "POST", { ...followRule("Chat"), event_type: "channel.chat.message",
      always_actions: [{ type: "chat_reply", mode: "fixed", text: "Hallo" }] });
    expect(chatRule.status).toBe(409);
    expect(await chatRule.json()).toMatchObject({ error: "channel_not_active" });
    expect(fetcher).not.toHaveBeenCalled();
    const test = await call("/test", "POST", { type: "channel.follow" });
    expect(test.status).toBeLessThan(500);
    expect(fetcher).not.toHaveBeenCalled();
  });

  describe("overlay links before the owner authorizes (#241)", () => {
    async function invited() {
      const { channelId } = await addInvited();
      await directory().touchUser("9001", "admin");
      const call = apiCall(channelId, await sessionCookie("9001", "admin"));
      const fetcher = vi.fn(async () => { throw new Error("inactive_channel_must_not_call_twitch"); });
      vi.stubGlobal("fetch", fetcher);
      return { channelId, call, fetcher };
    }
    async function links(call: ReturnType<typeof apiCall>): Promise<{ overlay: string; goal: string }> {
      const response = await call("/links");
      expect(response.status).toBe(200);
      return (await response.json<{ links: { overlay: string; goal: string } }>()).links;
    }
    const tokenOf = (url: string): string => url.slice(url.lastIndexOf("/") + 1);
    const page = async (url: string): Promise<number> =>
      (await handleRequest(request(new URL(url).pathname), env)).status;
    async function connect(url: string, role: "overlay" | "goal") {
      const response = await handleRequest(request(`/ws?r=${role}`, {
        headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${tokenOf(url)}` }
      }), env);
      expect(response.status).toBe(101);
      const socket = (response as Response & { webSocket: WebSocket }).webSocket;
      const messages: Array<Record<string, unknown>> = [];
      let closed: string | null = null;
      socket.addEventListener("message", (event) => {
        if (typeof event.data === "string" && event.data !== "pong") messages.push(JSON.parse(event.data));
      });
      socket.addEventListener("close", (event) => { closed = event.reason; });
      socket.accept();
      return { socket, messages, closed: () => closed };
    }

    it("plays a test alert, keeps real events and chat closed and keeps the address after activation", async () => {
      const { channelId, call, fetcher } = await invited();
      const before = await links(call);
      expect(await page(before.overlay)).toBe(200);
      expect(await page(before.goal)).toBe(200);
      const overlay = await connect(before.overlay, "overlay");
      await connect(before.goal, "goal");
      overlay.socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));

      expect(await (await call("/test", "POST", { type: "channel.follow" })).json())
        .toMatchObject({ accepted: true });
      const channel = env.CHANNEL.getByName(channelId);
      await vi.waitFor(async () => {
        await runDurableObjectAlarm(channel);
        expect(overlay.messages.some((message) => message.t === "alert")).toBe(true);
      });
      const real = await (channel as unknown as { ingest(...input: unknown[]): Promise<string> }).ingest(
        "channel.follow", "2", "real-follow", Date.now(), { broadcaster_user_id: channelId, user_id: "1" },
        { eventSub: { subscriptionId: "sub", condition: { broadcaster_user_id: channelId, moderator_user_id: channelId } } });
      expect(real).toBe("unsubscribed");
      const chatRule = await call("/rules", "POST", { ...followRule("Chat"), event_type: "channel.chat.message",
        always_actions: [{ type: "chat_reply", mode: "fixed", text: "Hallo" }] });
      expect(chatRule.status).toBe(409);
      expect(fetcher).not.toHaveBeenCalled();

      vi.unstubAllGlobals();
      expect(await activateChannel(testEnv, channelId)).toEqual({ ok: true });
      expect(await links(call)).toEqual(before);
      expect(await page(before.overlay)).toBe(200);
      expect(overlay.closed()).toBeNull();
    });

    it("rotates the address before authorization and keeps the new one afterwards", async () => {
      const { channelId, call } = await invited();
      const before = await links(call);
      const overlay = await connect(before.overlay, "overlay");

      const rotated = await call("/links/overlay/rotate", "POST", {});
      expect(rotated.status).toBe(200);
      const { url } = await rotated.json<{ url: string }>();
      expect(url).not.toBe(before.overlay);
      await vi.waitFor(() => expect(overlay.closed()).toBe("link_rotated"));
      expect(await page(before.overlay)).toBe(404);
      expect(await page(url)).toBe(200);

      vi.unstubAllGlobals();
      expect(await activateChannel(testEnv, channelId)).toEqual({ ok: true });
      expect(await links(call)).toEqual({ overlay: url, goal: before.goal });
    });

    it("keeps the address when the activation fails", async () => {
      const { channelId, call } = await invited();
      const before = await links(call);
      const stored = await (env.CHANNEL.getByName(channelId) as unknown as { storeUserToken(id: string, token: object, actor: ChangeActor): Promise<{ ok: boolean }> })
        .storeUserToken(channelId,
        { accessToken: "expired", refreshToken: "revoked", expiresAt: 0, scopes: [] }, testActor);
      expect(stored.ok).toBe(true);
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ message: "Invalid refresh token" }, { status: 400 })));

      expect((await activateChannel(testEnv, channelId)).ok).toBe(false);
      expect(await directory().channelStatus(channelId)).toBe("invited");
      expect(await links(call)).toEqual(before);
      expect(await page(before.overlay)).toBe(200);
    });

    it("opens channels that were prepared without the marker on the next dashboard request", async () => {
      const { channelId, call } = await invited();
      const before = await links(call);
      await runInDurableObject(env.CHANNEL.getByName(channelId), (_instance, state) => {
        state.storage.sql.exec("DELETE FROM kv WHERE key = 'awaiting_authorization'");
      });
      expect(await page(before.overlay)).toBe(404);
      expect(await links(call)).toEqual(before);
      expect(await page(before.overlay)).toBe(200);
    });

    it("gives suspended and unknown channels nothing", async () => {
      const { channelId, call } = await invited();
      const before = await links(call);
      const overlay = await connect(before.overlay, "overlay");
      await (env.CHANNEL.getByName(channelId) as unknown as ChannelFixtureRpc).setSuspended(true, channelId, testActor);

      await vi.waitFor(() => expect(overlay.closed()).toBe("channel_suspended"));
      expect(await page(before.overlay)).toBe(404);
      expect(await page(before.goal)).toBe(404);
      expect((await call("/links")).status).not.toBe(200);
      expect((await call("/links/overlay/rotate", "POST", {})).status).not.toBe(200);
      const unknown = await signLink(testEnv.LINK_KEY!, nextNumericId(), "o", 0);
      expect((await handleRequest(request(`/o/${unknown}`), env)).status).toBe(404);
    });
  });

  it("keeps prepared rules and alerts, without duplicates, when the owner authorizes later", async () => {
    const { channelId } = await addInvited();
    await directory().touchUser("9001", "admin");
    const call = apiCall(channelId, await sessionCookie("9001", "admin"));
    expect((await call("/rules", "POST", followRule("Vorbereitet"))).status).toBe(201);
    const alerts = await (await call("/alerts")).json() as { alerts: Array<{ id: number; name: string; doc: unknown }> };
    expect((await call("/alerts", "POST", { name: "Vorbereitet", doc: alerts.alerts[0]!.doc, expected_revision: 0 })).status).toBe(201);
    const rulesBefore = await (await call("/rules")).json() as { rules: Array<{ id: number; name: string }> };
    const alertsBefore = await (await call("/alerts")).json() as { alerts: Array<{ id: number; name: string }> };

    const activated = await activateChannel(testEnv, channelId);
    expect(activated).toEqual({ ok: true });
    await call("/rules", "GET");

    const rulesAfter = await (await call("/rules")).json() as { rules: Array<{ id: number; name: string }> };
    const alertsAfter = await (await call("/alerts")).json() as { alerts: Array<{ id: number; name: string }> };
    expect(rulesAfter.rules.map((rule) => [rule.id, rule.name])).toEqual(rulesBefore.rules.map((rule) => [rule.id, rule.name]));
    expect(alertsAfter.alerts.map((row) => [row.id, row.name])).toEqual(alertsBefore.alerts.map((row) => [row.id, row.name]));
    expect(rulesAfter.rules.filter((rule) => rule.name === "Vorbereitet")).toHaveLength(1);
    expect((await call("/links")).status).toBe(200);
  });
});
