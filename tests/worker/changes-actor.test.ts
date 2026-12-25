import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { actorFromHeaders, isChangeActor, systemActor } from "../../src/channel/changes/actor";
import { channelRequest, isRollbackRequest } from "../../src/channel-request";
import { createSessionCookie } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import type { ChangeActor } from "../../src/shared/changes";
import { actorHeaders, testActor } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Rpc = Record<string, (...args: unknown[]) => Promise<unknown>>;

interface DirectoryRpc {
  touchUser(userId: string, login: string): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<{ ok: boolean }>;
  addMember(channelId: string, userId: string, login: string, role: "manager", addedBy: string): Promise<boolean>;
  setStatus(channelId: string, status: "active" | "suspended" | "invited"): Promise<{ ok: boolean }>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
}

interface Person { cookie: string; actor: ChangeActor }
interface Channel { id: string; owner: Person }
/** A write that reached the `ChannelObject`. */
interface Arrival { what: string; actor: unknown; rollback?: boolean }
interface Write { method: string; path: string; body?: unknown; upload?: boolean }

const SUPER_ADMIN_ID = "9001";
const testEnv = env as unknown as WorkerEnvironment;
const stubs = new Set<ChannelAlarmStub>();
const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
let sequence = 0;

const RPC_WRITES = ["addWebhookTarget", "deleteWebhookTarget", "createCounter", "updateCounter", "patchCounter",
  "resetCounter", "deleteCounter", "rotateLink", "setTopfiSecret", "removeTopfiSecret", "storeUserToken", "setSuspended",
  "importConfig"];

async function person(id: string, login: string, role: "owner" | "manager" | "admin"): Promise<Person> {
  const { epoch } = await directory().touchUser(id, login);
  await directory().storeIdentityToken(id, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  const cookie = (await createSessionCookie(testEnv.SESSION_KEY!, { uid: id, login, epoch, exp: now + 86_400 }, now))
    .split(";")[0]!;
  return { cookie, actor: { kind: "user", id, login, role } };
}

async function addChannel(): Promise<Channel> {
  const id = uniqueTwitchId();
  sequence += 1;
  const login = `person_${sequence}`;
  await directory().touchUser(id, login);
  await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  const activated = await activateChannel(testEnv, id);
  if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  const stub = env.CHANNEL.getByName(id) as unknown as ChannelAlarmStub & Rpc;
  stubs.add(stub);
  await stub.suppressAlarmsForTest!(true);
  return { id, owner: await person(id, login, "owner") };
}

/** The Worker's environment with a view of what reaches the channel; `strip` loses the person on the way. */
function watchedEnvironment(arrivals: Arrival[], strip = false, base: WorkerEnvironment = testEnv): WorkerEnvironment {
  return { ...base, CHANNEL: { getByName: (name: string) => {
    const real = env.CHANNEL.getByName(name) as unknown as Rpc & { fetch(request: Request): Promise<Response> };
    return new Proxy({}, { get: (_target, method: string) => {
      if (method === "fetch") return (request: Request) => {
        if (request.method !== "GET") arrivals.push({ what: `${request.method} ${new URL(request.url).pathname}`,
          actor: actorFromHeaders(request.headers), rollback: isRollbackRequest(request) });
        if (!strip) return real.fetch(request);
        const headers = new Headers(request.headers);
        for (const key of [...headers.keys()]) if (key.startsWith("x-alertwerk-actor-")) headers.delete(key);
        return real.fetch(new Request(request, { headers }));
      };
      return (...args: unknown[]) => {
        if (!RPC_WRITES.includes(method)) return real[method]!(...args);
        arrivals.push({ what: method, actor: args.at(-1) });
        return real[method]!(...(strip ? args.slice(0, -1) : args));
      };
    } });
  } } } as unknown as WorkerEnvironment;
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);

function send(channel: Channel, write: Write, environment = testEnv, by = channel.owner,
  extra: Record<string, string> = {}): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${write.path}`, {
    method: write.method, headers: { cookie: by.cookie, origin: "https://alertwerk.test", ...extra,
      ...(write.upload ? { "content-type": "image/png", "content-length": String(PNG.byteLength), "x-aw-name": "bild.png" }
        : { "content-type": "application/json" }) },
    ...(write.upload ? { body: PNG as BodyInit }
      : write.method === "GET" ? {} : { body: JSON.stringify(write.body ?? {}) })
  }), environment);
}

async function sendJson(channel: Channel, write: Write): Promise<Json> {
  const response = await send(channel, write);
  expect(response.ok, `${write.method} ${write.path}: ${await response.clone().text()}`).toBe(true);
  return await response.json() as Json;
}

function admin(path: string, body: unknown, access: { cookie: string } | { authorization: string },
  environment: WorkerEnvironment): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/admin${path}`, { method: "POST", body: JSON.stringify(body),
    headers: { ...access, origin: "https://alertwerk.test", "content-type": "application/json" } }), environment);
}

/** Every row of every table, the files of the channel and its status in the directory. */
async function snapshot(channel: Channel): Promise<Json> {
  const tables = await runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) =>
    state.storage.sql.exec<{ name: string }>(`SELECT name FROM sqlite_master WHERE type = 'table'
      AND name NOT LIKE 'sqlite%' AND name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY name`).toArray()
      .map(({ name }) => [name, state.storage.sql.exec(`SELECT * FROM "${name}"`).toArray()]));
  const files = (await env.MEDIA.list({ prefix: `c/${channel.id}/` })).objects.map((item) => item.key).sort();
  const status = (await directory().allChannels()).find((item) => item.channelId === channel.id)?.status;
  return { tables, files, status };
}

const identity = (row: Json): Json => ({ expected_revision: row.revision, expected_record_id: row.record_id });
const ruleBody = (alertId: number, name = "Regel"): Json => ({ event_type: "channel.cheer", name, enabled: true, priority: 0,
  conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null,
  always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertId }] }] });
const topfiSecret = { overlay_url: "https://topfi.example/widget#key=widget-secret", api_url: "https://topfi.example",
  api_key: "api-secret" };

/** One valid write per route of the channel API, each on its own record, so their order does not matter. */
async function everyWrite(channel: Channel): Promise<Write[]> {
  const make = (path: string, body: unknown): Promise<Json> => sendJson(channel, { method: "POST", path, body });
  const { alerts } = await sendJson(channel, { method: "GET", path: "/alerts" });
  const doc = alerts[0].doc as Json;
  const newAlert = (name: string): Promise<Json> => make("/alerts", { name, doc, expected_revision: 0 });
  const [used, changed, deleted] = [await newAlert("Verwendet"), await newAlert("Geändert"), await newAlert("Gelöscht")];
  const newRule = (name: string): Promise<Json> => make("/rules", { ...ruleBody(used.id, name), expected_revision: 0 });
  const [rule, oldRule] = [await newRule("Geändert"), await newRule("Gelöscht")];
  for (const name of ["Raid eins", "Raid zwei"]) {
    await make("/rules", { ...ruleBody(used.id, name), event_type: "channel.raid", expected_revision: 0 });
  }
  const raidRules = (await sendJson(channel, { method: "GET", path: "/rules?event_type=channel.raid" })).rules as Json[];
  const newList = (name: string): Promise<Json> => make("/lists", { name, expected_revision: 0 });
  const [list, oldList, open, filled] = [await newList("Eins"), await newList("Zwei"), await newList("Drei"), await newList("Vier")];
  const member = { user_id: "71", login: "gast", display_name: "Gast" };
  const withMember = await make(`/lists/${filled.id}/members`, { ...member, ...identity(filled) });
  const upload = (): Promise<Json> => sendJson(channel, { method: "POST", path: "/media", upload: true });
  const [media, oldMedia] = [await upload(), await upload()];
  const newCounter = async (label: string): Promise<string> => (await make("/counters", { label })).name as string;
  const [patched, put, reset, oldCounter] = [await newCounter("Eins"), await newCounter("Zwei"), await newCounter("Drei"),
    await newCounter("Vier")];
  const hook = { name: "Discord", url: "https://discord.com/api/webhooks/1/fake-token" };
  const { target_id } = await make("/webhook-targets", hook);
  const { revision } = await sendJson(channel, { method: "GET", path: "/config" });
  return [
    { method: "PUT", path: "/config", body: { queue_max: 7, expected_revision: revision } },
    { method: "PUT", path: "/voices", body: { voice: (await sendJson(channel, { method: "GET", path: "/voices" })).voices[1] } },
    { method: "PUT", path: "/topfi", body: { embed: { x: 1 } } },
    { method: "POST", path: "/rules", body: { ...ruleBody(used.id, "Neu"), event_type: "channel.follow", expected_revision: 0 } },
    { method: "POST", path: "/rules/reorder", body: { event_type: "channel.raid",
      ids: raidRules.filter((item) => !item.is_fallback && !item.is_legacy_fallback).map((item) => item.id).reverse(),
      expected_revisions: Object.fromEntries(raidRules.map((item) => [item.id, item.revision])),
      expected_record_ids: Object.fromEntries(raidRules.map((item) => [item.id, item.record_id])) } },
    { method: "PUT", path: `/rules/${rule.id}`, body: { ...ruleBody(used.id, "Umbenannt"), ...identity(rule) } },
    { method: "DELETE", path: `/rules/${oldRule.id}`, body: identity(oldRule) },
    { method: "POST", path: "/alerts", body: { name: "Neu", doc, expected_revision: 0 } },
    { method: "PUT", path: `/alerts/${changed.id}`, body: { name: "Umbenannt", doc, ...identity(changed) } },
    { method: "DELETE", path: `/alerts/${deleted.id}`, body: identity(deleted) },
    { method: "POST", path: "/media", upload: true },
    { method: "PATCH", path: `/media/${media.id}`, body: { name: "Umbenannt" } },
    { method: "DELETE", path: `/media/${oldMedia.id}` },
    { method: "POST", path: "/lists", body: { name: "Neu", expected_revision: 0 } },
    { method: "PUT", path: `/lists/${list.id}`, body: { name: "Umbenannt", ...identity(list) } },
    { method: "DELETE", path: `/lists/${oldList.id}`, body: identity(oldList) },
    { method: "POST", path: `/lists/${open.id}/members`, body: { ...member, ...identity(open) } },
    { method: "DELETE", path: `/lists/${filled.id}/members/71`,
      body: { expected_revision: withMember.revision, expected_record_id: filled.record_id } },
    { method: "POST", path: "/webhook-targets", body: { ...hook, name: "Zweites" } },
    { method: "DELETE", path: `/webhook-targets/${target_id}` },
    { method: "POST", path: "/counters", body: { label: "Neu" } },
    { method: "PATCH", path: `/counters/${patched}`, body: { goal: 5 } },
    { method: "PUT", path: `/counters/${put}`, body: { goal: 5 } },
    { method: "POST", path: `/counters/${reset}/reset` },
    { method: "DELETE", path: `/counters/${oldCounter}` },
    { method: "POST", path: "/links/overlay/rotate" },
    { method: "PUT", path: "/topfi/secrets", body: topfiSecret },
    { method: "DELETE", path: "/topfi/secrets" }
  ];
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

describe("the person as a value", () => {
  it("accepts only complete persons", () => {
    expect(isChangeActor(testActor)).toBe(true);
    expect(isChangeActor(systemActor)).toBe(true);
    for (const kind of ["admin_token", "system", "unknown"]) {
      expect(isChangeActor({ kind, id: null, login: null, role: null }), kind).toBe(true);
      expect(isChangeActor({ ...testActor, kind }), kind).toBe(false);
    }
    for (const invalid of [undefined, null, "user", {}, { ...testActor, kind: "robot" }, { ...testActor, id: null },
      { ...testActor, id: "abc" }, { ...testActor, login: null }, { ...testActor, login: "Kein Login" },
      { ...testActor, role: null }, { ...testActor, role: "viewer" }]) {
      expect(isChangeActor(invalid), JSON.stringify(invalid)).toBe(false);
    }
  });

  it("travels from channelRequest to actorFromHeaders", () => {
    for (const actor of [testActor, { ...testActor, role: "manager" }, systemActor,
      { kind: "admin_token", id: null, login: null, role: null }] as ChangeActor[]) {
      expect(actorFromHeaders(channelRequest("/rules", null, { actor }).headers)).toEqual(actor);
    }
    expect(actorFromHeaders(new Headers(actorHeaders()))).toEqual(testActor);
    expect(actorFromHeaders(new Headers(actorHeaders("manager")))).toEqual({ ...testActor, role: "manager" });
    expect(actorFromHeaders(new Headers())).toBeNull();
    const forged = new Request("https://alertwerk.test/", { headers: actorHeaders() });
    expect(actorFromHeaders(channelRequest("/rules", forged).headers)).toBeNull();
    // Nothing of the client may fill the gaps of a person without an account.
    const token: ChangeActor = { kind: "admin_token", id: null, login: null, role: null };
    expect(actorFromHeaders(channelRequest("/rules", forged, { actor: token }).headers)).toEqual(token);
  });
});

describe("writing needs a person", () => {
  it("writes nothing on any writing route without a valid person", async () => {
    const channel = await addChannel();
    const writes = await everyWrite(channel);
    const before = await snapshot(channel);
    const arrivals: Arrival[] = [];
    for (const write of writes) {
      const name = `${write.method} ${write.path}`;
      const response = await send(channel, write, watchedEnvironment(arrivals, true));
      expect(response.status, `${name}: ${await response.clone().text()}`).toBe(500);
      expect(await response.json(), name).toEqual({ error: "actor_missing" });
      expect(await snapshot(channel), name).toEqual(before);
    }
    expect(arrivals).toHaveLength(writes.length);
  });

  it("writes on the same routes with a person, and the owner arrives", async () => {
    const channel = await addChannel();
    for (const write of await everyWrite(channel)) {
      const arrivals: Arrival[] = [];
      const response = await send(channel, write, watchedEnvironment(arrivals));
      expect(response.ok, `${write.method} ${write.path}: ${await response.clone().text()}`).toBe(true);
      expect(arrivals.map((item) => item.actor), `${write.method} ${write.path}`).toEqual([channel.owner.actor]);
    }
  });

  it("refuses an incomplete person like a missing one", async () => {
    const channel = await addChannel();
    const before = await snapshot(channel);
    const stub = env.CHANNEL.getByName(channel.id) as unknown as Rpc & { fetch(request: Request): Promise<Response> };
    for (const headers of [{ "x-alertwerk-actor-role": "" }, { "x-alertwerk-actor-id": "abc" },
      { "x-alertwerk-actor-kind": "robot" }, { "x-alertwerk-actor-kind": "admin_token" }] as Array<Record<string, string>>) {
      const response = await stub.fetch(new Request("https://channel.internal/lists", { method: "POST",
        headers: { "content-type": "application/json", ...actorHeaders(), ...headers },
        body: JSON.stringify({ name: "Gäste", expected_revision: 0 }) }));
      expect(response.status, JSON.stringify(headers)).toBe(500);
      expect(await response.json()).toEqual({ error: "actor_missing" });
    }
    expect(await stub.createCounter!("Tode", { ...testActor, login: null })).toEqual({ ok: false, error: "actor_missing" });
    // Also before it tells whether the counter exists.
    for (const name of ["fehlt", "Kein Name"]) {
      expect(await stub.patchCounter!(name, { goal: 5 }, { ...testActor, login: null }), name)
        .toEqual({ ok: false, error: "actor_missing" });
    }
    expect(await snapshot(channel)).toEqual(before);
  });

  it("refuses suspension, import and a new token without a person", async () => {
    const channel = await addChannel();
    const before = await snapshot(channel);
    const environment = watchedEnvironment([], true);
    const access = { authorization: `Bearer ${testEnv.ADMIN_TOKEN}` };
    const exported = await (await handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}/export`,
      { headers: access }), testEnv)).json();
    for (const [path, body] of [[`/channels/${channel.id}/suspend`, {}], [`/c/${channel.id}/import`, exported]] as const) {
      const response = await admin(path, body, access, environment);
      expect(response.status, path).toBe(500);
      expect(await response.json(), path).toEqual({ error: "actor_missing" });
    }
    const stub = env.CHANNEL.getByName(channel.id) as unknown as Rpc;
    expect(await stub.storeUserToken!(channel.id, { accessToken: "neu", refreshToken: "neu",
      expiresAt: Date.now() + 60_000, scopes: [] })).toEqual({ ok: false, error: "actor_missing" });
    expect(await snapshot(channel)).toEqual(before);
  });

  it("still reads, tests rules, previews voices and replays without a person", async () => {
    const channel = await addChannel();
    const stub = env.CHANNEL.getByName(channel.id);
    const call = (path: string, method = "GET", body?: unknown): Promise<Response> => stub.fetch(
      new Request(`https://channel.internal${path}`, { method, headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
    for (const path of ["/events", "/catalog", "/config", "/voices", "/topfi", "/rules", "/rules/counts", "/alerts",
      "/alerts/1", "/media", "/lists", "/lists/1", "/lists/1/members"]) {
      const response = await call(path);
      expect(response.status, path).toBe(200);
      await response.arrayBuffer();
    }
    const { rules } = await (await call("/rules?event_type=channel.cheer")).json() as { rules: Json[] };
    expect((await call(`/rules/${rules[0]!.id}/preview`, "POST", { fields: { "event.bits": 100 } })).status).toBe(200);
    // Both get past the check and fail at their own validation.
    expect(await (await call("/voices/preview", "POST", { voice: "fehlt" })).json()).not.toEqual({ error: "actor_missing" });
    expect(await (await call("/events/9999/replay", "POST", {})).json()).toEqual({ error: "event_not_found" });
  });
});

describe("the person who arrives", () => {
  it("is not changed by forged headers", async () => {
    const channel = await addChannel();
    const { alerts } = await sendJson(channel, { method: "GET", path: "/alerts" });
    const forged = { "x-alertwerk-actor-kind": "system", "x-alertwerk-actor-id": "4711",
      "x-alertwerk-actor-login": "jemand_anders", "x-alertwerk-actor-role": "admin", "x-alertwerk-origin": "rollback" };
    for (const write of [
      { method: "POST", path: "/rules", body: { ...ruleBody(alerts[0].id), expected_revision: 0 } },
      { method: "POST", path: "/media", upload: true },
      { method: "POST", path: "/lists", body: { name: "Gäste", expected_revision: 0 } },
      { method: "POST", path: "/events/9999/replay" }
    ] as Write[]) {
      const arrivals: Arrival[] = [];
      await (await send(channel, write, watchedEnvironment(arrivals), channel.owner, forged)).arrayBuffer();
      expect(arrivals, write.path).toEqual([{ what: `POST ${write.path}`, actor: channel.owner.actor, rollback: false }]);
    }
  });

  it("is the owner, manager, super admin or admin token with the right kind and role", async () => {
    const channel = await addChannel();
    const managerId = uniqueTwitchId();
    const manager = await person(managerId, "person_manager", "manager");
    await directory().addMember(channel.id, managerId, "person_manager", "manager", channel.id);
    const superAdmin = await person(SUPER_ADMIN_ID, "super_admin", "admin");
    const arrivals: Arrival[] = [];
    const environment = watchedEnvironment(arrivals);
    for (const [index, by] of [channel.owner, manager, superAdmin].entries()) {
      for (const write of [{ method: "POST", path: "/lists", body: { name: `Liste ${index}`, expected_revision: 0 } },
        { method: "POST", path: "/counters", body: { label: `Zähler ${index}` } }]) {
        expect((await send(channel, write, environment, by)).status).toBe(201);
      }
      expect(arrivals.splice(0).map((item) => item.actor)).toEqual([by.actor, by.actor]);
    }

    const token: ChangeActor = { kind: "admin_token", id: null, login: null, role: null };
    const exported = await (await handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}/export`,
      { headers: { cookie: superAdmin.cookie } }), testEnv)).json();
    for (const [access, actor] of [[{ cookie: superAdmin.cookie }, superAdmin.actor],
      [{ authorization: `Bearer ${testEnv.ADMIN_TOKEN}` }, token]] as const) {
      const imported = await admin(`/c/${channel.id}/import?allow_missing=1`, exported, access, environment);
      expect(imported.status, await imported.clone().text()).toBe(200);
      for (const suspended of [true, false]) {
        const response = await admin(`/channels/${channel.id}/suspend`, { suspended }, access, environment);
        expect(response.status, await response.clone().text()).toBe(200);
      }
      expect(arrivals.splice(0)).toEqual([{ what: "importConfig", actor }, { what: "setSuspended", actor },
        { what: "setSuspended", actor }]);
    }
  });

  it("is a super admin even as a member of the channel", async () => {
    const channel = await addChannel();
    const superAdmin = await person(SUPER_ADMIN_ID, "super_admin", "admin");
    await directory().addMember(channel.id, SUPER_ADMIN_ID, "super_admin", "manager", channel.id);
    const arrivals: Arrival[] = [];
    expect((await send(channel, { method: "POST", path: "/lists", body: { name: "Gäste", expected_revision: 0 } },
      watchedEnvironment(arrivals), superAdmin)).status).toBe(201);
    expect(arrivals.map((item) => item.actor)).toEqual([superAdmin.actor]);
  });

  it("is the person of the session if a request also has the admin token", async () => {
    const channel = await addChannel();
    const superAdmin = await person(SUPER_ADMIN_ID, "super_admin", "admin");
    const arrivals: Arrival[] = [];
    const access = { cookie: superAdmin.cookie, authorization: `Bearer ${testEnv.ADMIN_TOKEN}` };
    expect((await admin(`/channels/${channel.id}/suspend`, { suspended: true }, access, watchedEnvironment(arrivals))).status)
      .toBe(200);
    expect(arrivals).toEqual([{ what: "setSuspended", actor: superAdmin.actor }]);
  });

  it("is the same when the Worker takes back a chat rule", async () => {
    const channel = await addChannel();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    const chatRule = { ...ruleBody(1, "Chat"), event_type: "channel.chat.message", cooldown_s: 5,
      always_actions: [{ type: "chat_reply", mode: "fixed", text: "Danke" }], choices: [] };
    const disabled = await sendJson(channel, { method: "POST", path: "/rules",
      body: { ...chatRule, enabled: false, expected_revision: 0 } });
    const real = directory() as unknown as Rpc;
    const losingSlot = { ...testEnv, DIRECTORY: { getByName: () => new Proxy({}, { get: (_target, name: string) =>
      name === "commitChatSlotReservation" ? async () => false : (...args: unknown[]) => real[name]!(...args) }) }
    } as unknown as WorkerEnvironment;
    for (const [write, taken] of [
      [{ method: "POST", path: "/rules", body: { ...chatRule, expected_revision: 0 } }, "DELETE"],
      [{ method: "PUT", path: `/rules/${disabled.id}`, body: { ...chatRule, ...identity(disabled) } }, "PUT"]] as const) {
      const arrivals: Arrival[] = [];
      const response = await send(channel, write, watchedEnvironment(arrivals, false, losingSlot));
      expect(response.status, await response.clone().text()).toBe(409);
      expect(arrivals).toEqual([
        { what: `${write.method} ${write.path}`, actor: channel.owner.actor, rollback: false },
        { what: expect.stringMatching(new RegExp(`^${taken} /rules/\\d+$`, "u")), actor: channel.owner.actor, rollback: true }]);
    }
  });
});
