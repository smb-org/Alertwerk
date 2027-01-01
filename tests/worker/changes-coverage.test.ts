import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import adminSource from "../../src/channel/admin.ts?raw";
import apiSource from "../../src/changes-api.ts?raw";
import overlayRoutesSource from "../../src/channel/overlays/routes.ts?raw";
import widgetRoutesSource from "../../src/channel/widgets/routes.ts?raw";
import indexSource from "../../src/index.ts?raw";
import overlaysApiSource from "../../src/overlays-api.ts?raw";
import widgetsApiSource from "../../src/widgets-api.ts?raw";
import { createSessionCookie } from "../../src/crypto";
import { DirectoryObject } from "../../src/directory";
import { activateChannel, ChannelObject, handleRequest, type WorkerEnvironment } from "../../src/index";
import { MEDIA_TRASH_RETENTION_MS, type ChangeActor, type ChangeActorRole } from "../../src/shared/changes";
import { OAUTH_REQUIRED_SCOPES } from "../../src/twitch";
import { alertInFirstScene, widgetInFirstScene } from "./first-scene";
import { readFunction, readHiddenMethods, readRoutes, type Route } from "./route-inventory";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

/*
 * Proves that no change of a channel goes without an entry in its history. Every route and every method the Worker can
 * call on the `ChannelObject` is read from the code and must stand in the inventory below; whatever is `logged` there
 * must name calls, which run through the real entry point and must write exactly one entry each.
 */

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Rpc = Record<string, (...args: unknown[]) => Promise<unknown>>;

interface DirectoryRpc {
  touchUser(userId: string, login: string): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<{ ok: boolean }>;
  addMember(channelId: string, userId: string, login: string, role: "manager", addedBy: string): Promise<boolean>;
  setStatus(channelId: string, status: "suspended"): Promise<{ ok: boolean }>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
}

/** `logged` names the calls that prove it. `not`: why there is none. */
type Coverage = { logged: string[] } | { not: string };

const READS: Coverage = { not: "liest nur" };
const CHECK: Coverage = { not: "gemeinsame Prüfung, keine eigene Route" };
const SESSION: Coverage = { not: "Anmeldung einer Person, betrifft keinen Kanal" };
const EVENT: Coverage = { not: "Ereignis, steht im Event-Log" };
const TOPFI_CHECK: Coverage = { not: "prüft die Verbindung zu Topfi, ändert keine Einstellung" };
const EVENTSUB: Coverage = { not: "Abgleich der Abos mit Twitch, betrieblicher Zustand" };
const CACHE: Coverage = { not: "Abfrage bei Twitch, höchstens Zwischenspeicher" };
const CREATE: Coverage = { not: "wer wann angelegt hat, steht in `channel`" };
const logged = (...calls: string[]): Coverage => ({ logged: calls });

/** `src/index.ts`; paths below `/api/c/<id>` without that prefix. */
const WORKER_ROUTES: Record<string, Coverage> = {
  "ANY /api/c/*(/*)?": { not: "verteilt auf handleChannelApi" },
  "ANY /media/*": { not: "verteilt auf handleMediaGate" },
  "ANY /rules/*": { not: "readChatRule liest die Regel vor dem Speichern" },
  "ANY /stage/*": { not: "antwortet immer 404" },
  "ANY /eventsub": { not: "verteilt auf handleEventSub" },
  "POST in handleEventSub": logged("Widerruf"),
  "GET in handleChannelApi": CHECK, "GET in handleMediaGate": READS,
  "GET in handleRequest": { not: "/admin/c/<id>/export oder import, siehe dort" },
  "GET /": READS, "GET /(o|goal)/*": READS, "GET /s/*": READS, "GET /health": READS, "GET /ws": { not: "Verbindung einer Bühne" },
  "GET /api/channels": { not: "Profilbilder sind ein Zwischenspeicher von Twitch im DirectoryObject" },
  "GET /admin/c/*/topfi/status": READS, "GET /admin/c/*/(export|import)": { not: "Export liest nur" },
  "POST /admin/c/*/(export|import)": logged("Import"),
  "GET /admin/channels": READS, "POST /admin/channels": CREATE,
  "POST /admin/channels/*/suspend": logged("Sperren", "Freigeben", "Sperre im Alarm"),
  "POST /__test/session": { not: "nur mit TEST_MODE auf localhost" },
  "POST /__test/chat": { not: "nur mit TEST_MODE auf localhost, sonst unbekannt" },
  "GET /auth/login": SESSION, "GET /auth/me": SESSION, "POST /auth/logout": SESSION,
  "GET /auth/authorize": { not: "leitet zu Twitch weiter, erst die Rückkehr speichert" },
  "GET /auth/callback": logged("Autorisieren"),
  "GET /status": READS, "GET /links": READS, "GET /subscriptions": READS, "GET /topfi/status": READS,
  "GET /topfi/jobs/*": READS, "GET /counters": READS, "GET /webhook-targets": READS,
  "GET /members": READS, "POST /members": logged("Manager hinzufügen"), "DELETE /members/*": logged("Manager entfernen"),
  "POST /links/(overlay|goal)/rotate": logged("Overlay-Link", "Goal-Link"),
  "POST /webhook-targets": logged("Webhook-Ziel anlegen"), "DELETE /webhook-targets/*": logged("Webhook-Ziel löschen"),
  "POST /counters": logged("Zähler anlegen"), "PATCH /counters/*": logged("Zähler ändern"),
  "PUT /counters/*": logged("Zähler setzen", "Zähler setzen, neu"), "DELETE /counters/*": logged("Zähler löschen"),
  "POST /counters/*/reset": logged("Zähler auf 0"), "POST /counters/*/value": logged("Zähler auf Wert"),
  "PUT /topfi/secrets": logged("Topfi-Zugang setzen"), "DELETE /topfi/secrets": logged("Topfi-Zugang entfernen"),
  "POST /media": logged("Medium hochladen"), "POST /media/*/file": logged("Fehlende Datei ersetzen"),
  "POST /rules": logged("Regel anlegen"), "PUT /rules/*": logged("Regel ändern"), "DELETE /rules/*": logged("Regel löschen"),
  "POST /test": EVENT, "POST /topfi/check": TOPFI_CHECK, "POST /topfi/test": EVENT, "POST /subscriptions/reconcile": EVENTSUB
};

/** `src/changes-api.ts`. */
const CHANGES_ROUTES: Record<string, Coverage> = {
  "GET /media/trash": READS, "GET /changes/media/*": READS, "GET /changes": READS, "GET /changes/*": READS,
  "POST /changes/restore/plan": { not: "prüft nur, was ein Zurückholen ergäbe" },
  "POST /changes/restore": logged("Zurückholen"),
  "POST /media/*/(restore|purge)": logged("Medium zurückholen", "Medium endgültig löschen")
};

const OPERATION: Coverage = { not: "Betrieb, keine Konfiguration" };
const WIDGET_WRITES: Record<string, Coverage> = {
  "POST /widgets": logged("Widget anlegen", "Widget kopieren"), "PUT /widgets/*": logged("Widget ändern"), "DELETE /widgets/*": logged("Widget löschen")
};

/** `src/widgets-api.ts`. */
const WIDGETS_ROUTES: Record<string, Coverage> = { "GET /widgets": READS, "POST /widgets/*/(show|hide)": OPERATION, ...WIDGET_WRITES };

/** `src/channel/widgets/routes.ts`: what `handleRulesCrud` hands on. */
const CHANNEL_WIDGET_ROUTES: Record<string, Coverage> = { "GET /widgets": READS, "POST /widgets/*/show": OPERATION,
  "POST /widgets/*/hide": OPERATION, ...WIDGET_WRITES };

/** `src/overlays-api.ts`, and `src/channel/overlays/routes.ts`: the Worker sends the first scene to `rotateLink`. */
const OVERLAYS_ROUTES: Record<string, Coverage> = {
  "GET /overlays": READS, "POST /overlays": logged("Szene anlegen"), "PUT /overlays/*": logged("Szene ändern"),
  "POST /overlays/*/rotate": logged("Szenen-Link", "Hauptszenen-Link"), "DELETE /overlays/*": logged("Szene löschen"),
  "PUT /overlays/*/content": logged("Szene speichern", "Alert platzieren", "Alert ausschalten", "Regel mit der Szene anlegen"),
  "PUT /topfi/overlay": logged("Topfi verlegen")
};
const CHANNEL_OVERLAY_ROUTES: Record<string, Coverage> = { ...OVERLAYS_ROUTES, "POST /overlays/*/rotate": logged("Szenen-Link") };

/** `handleRulesCrud`: everything the Worker passes on. */
const CHANNEL_ROUTES: Record<string, Coverage> = {
  "GET /alerts": READS, "GET /alerts/*": READS, "GET /alerts/*/usage": READS, "GET /catalog": READS, "GET /config": READS, "GET /events": READS,
  "GET /events/*": READS, "GET /events/timeline": READS, "GET /lists": READS, "GET /lists/*": READS, "GET /lists/*/members": READS, "GET /media": READS,
  "GET /media/trash": READS, "GET /changes": READS, "GET /changes/*": READS, "GET /rules": READS, "GET /rules/counts": READS, "GET /topfi": READS, "GET /voices": READS,
  "GET /users/lookup": CACHE,
  "POST /alerts": logged("Alert anlegen"), "PUT /alerts/*": logged("Alert ändern"),
  "DELETE /alerts/*": logged("Alert löschen", "Alert ersetzen und löschen"),
  "POST /rules": logged("Regel anlegen"), "PUT /rules/*": logged("Regel ändern"), "DELETE /rules/*": logged("Regel löschen"),
  "POST /rules/reorder": logged("Regeln sortieren"),
  "POST /rules/(*/)?preview": { not: "prüft eine Regel oder einen Entwurf, speichert nichts" },
  "POST /lists": logged("Liste anlegen"), "PUT /lists/*": logged("Liste umbenennen"), "DELETE /lists/*": logged("Liste löschen"),
  "POST /lists/*/members": logged("Mitglied hinzufügen", "Mitglieder hinzufügen"), "DELETE /lists/*/members/*": logged("Mitglied entfernen"),
  "PUT /media/*/loudness": { not: "abgeleiteter Messwert aus Datei und Zuschnitt, keine Einstellung; weder Eintrag noch Fingerabdruck (docs/designs/videolautheit.md)" },
  "PUT /config": logged("Einstellungen"), "PUT /voices": logged("Stimme"), "PUT /topfi": logged("Topfi-Einstellungen"),
  "POST /voices/preview": { not: "spielt eine Stimme vor, speichert nur die Zahl der Abrufe" },
  "POST /events/*/replay": EVENT,
  "POST /media": logged("Medium hochladen"), "PATCH /media/*": logged("Medium umbenennen"),
  "POST /media/*/file": logged("Fehlende Datei ersetzen"),
  "DELETE /media/*": logged("Medium löschen"),
  "POST /media/*/(restore|purge)": logged("Medium zurückholen", "Medium endgültig löschen")
};

/** Every method of the `ChannelObject` that is neither private nor protected. */
const CHANNEL_METHODS: Record<string, Coverage> = {
  fetch: { not: "verteilt auf handleRulesCrud, Zeilen siehe CHANNEL_ROUTES" },
  alarm: logged("Papierkorb läuft ab", "Automatischer Zähler", "Token abgelehnt", "Sperre im Alarm"),
  webSocketMessage: EVENT, webSocketClose: EVENT, webSocketError: EVENT,
  prepare: { not: "merkt sich die eigene Kanal-ID beim ersten Zugriff auf einen eingeladenen Kanal, keine Einstellung" },
  activate: { not: "Teil des Autorisierens; dessen Eintrag schreibt storeUserToken, kurz davor im selben Aufruf" },
  ensureSeeded: { not: "Erstausstattung beim allerersten Start, gehört zum Anlegen des Kanals" },
  recordMemberChange: logged("Manager hinzufügen", "Manager entfernen"),
  trim: { not: "räumt Ereignisse und andere Laufzeitdaten auf" },
  inspectSchema: { not: "nur mit TEST_MODE" }, insertFixtureEvents: { not: "nur mit TEST_MODE" },
  ingest: { not: "Ereignis, steht im Event-Log; einen neuen Zähler daraus legt der Alarm an" },
  rotateLink: logged("Overlay-Link", "Goal-Link", "Hauptszenen-Link"),
  addWebhookTarget: logged("Webhook-Ziel anlegen"), deleteWebhookTarget: logged("Webhook-Ziel löschen"),
  createCounter: logged("Zähler anlegen"), updateCounter: logged("Zähler setzen", "Zähler setzen, neu"),
  patchCounter: logged("Zähler ändern"),
  setCounterValue: logged("Zähler auf Wert"), resetCounter: logged("Zähler auf 0"), deleteCounter: logged("Zähler löschen"),
  setTopfiSecret: logged("Topfi-Zugang setzen"), removeTopfiSecret: logged("Topfi-Zugang entfernen"),
  importConfig: logged("Import"), setSuspended: logged("Sperren", "Freigeben", "Sperre im Alarm"),
  storeUserToken: logged("Autorisieren"), onRevocation: logged("Widerruf"), getUserAccessToken: logged("Token abgelehnt"),
  actionStatus: READS, trashedMediaKey: READS, planRestore: READS, applyRestore: logged("Zurückholen"),
  confirmRestoredChatRules: { not: "Teil des Zurückholens; schaltet dessen Chat-Regeln ein, mit eigenem System-Eintrag (changes-chat.test.ts)" },
  listWebhookTargets: READS, listCounters: READS, counterGeneration: READS, exportConfig: READS,
  eventStatuses: READS, eventSubTypes: READS, chatRuleState: READS, getEventSubState: READS, getEventSubSyncStatus: READS,
  oauthStatus: READS, isEventSubReconcileCurrent: READS, hasEventSub: READS, overlayConfig: READS, sceneOverlayConfig: READS, topfiJob: READS,
  getStageHolder: READS, checkLink: READS, checkSceneLink: READS, mediaIsServable: READS, getLinkGenerations: READS, getOverlayLinks: READS,
  topfiStatus: { not: "fragt Topfi, speichert nur das letzte Ergebnis" }, requestTopfiCheck: TOPFI_CHECK, queueTopfiTest: EVENT,
  setEventSubSyncStatus: EVENTSUB, scheduleEventSubPartialRetry: EVENTSUB, noteSubscriptionCoverageFailures: EVENTSUB,
  setEventSubState: EVENTSUB, beginEventSubReconcile: EVENTSUB, endEventSubReconcile: EVENTSUB, persistEventSubState: EVENTSUB,
  resolvePendingChatCreateIntent: EVENTSUB, persistPendingChatCreateIntent: EVENTSUB, clearPendingChatCreateIntent: EVENTSUB,
  getAppAccessToken: CACHE, invalidateAppAccessToken: CACHE, getUserByLogin: CACHE, getUsersByLogins: CACHE, getUsersByIds: CACHE
};

/** Reached only from within the object, so the Worker cannot be seen calling them. */
const INTERNAL_METHODS = ["alarm", "getUserAccessToken"];

const INVENTORY = { WORKER_ROUTES, CHANGES_ROUTES, WIDGETS_ROUTES, OVERLAYS_ROUTES, CHANNEL_ROUTES, CHANNEL_WIDGET_ROUTES, CHANNEL_OVERLAY_ROUTES,
  CHANNEL_METHODS };

const SUPER_ADMIN_ID = "9001";
const DAY = 24 * 60 * 60 * 1000;
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
const testEnv = env as unknown as WorkerEnvironment;
const stubs = new Set<ChannelAlarmStub>();
const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
let sequence = 0;

interface Person { cookie: string; actor: ChangeActor }
interface Channel { id: string; owner: Person; rpc: Rpc }
interface Write { method: string; path: string; body?: Json; upload?: boolean }
/** What of the inventory a call has passed: `POST /lists` or the name of a method. */
type Passed = Set<string>;

interface Expected { action: string; kinds: string[]; reason?: string; origin?: string }
interface Call extends Expected {
  /** Prepares the channel as its owner and returns the one write, which owner and manager then send. */
  write?: (channel: Channel) => Promise<Write>;
  /** The manager is refused. */
  ownerOnly?: true;
  /** For super admins, once with a session and once with the admin token. */
  admin?: (channel: Channel) => Promise<{ path: string; body: Json }>;
  /** Everything else; returns the step to observe and who is behind it. */
  act?: (channel: Channel) => Promise<{ by: ChangeActor; run: (environment: WorkerEnvironment) => Promise<void> }>;
}

async function person(id: string, login: string, role: ChangeActorRole): Promise<Person> {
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
  const login = `luecke_${String(sequence)}`;
  await directory().touchUser(id, login);
  await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  const activated = await activateChannel(testEnv, id);
  if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  const rpc = env.CHANNEL.getByName(id) as unknown as ChannelAlarmStub & Rpc;
  stubs.add(rpc);
  await rpc.suppressAlarmsForTest!(true);
  return { id, owner: await person(id, login, "owner"), rpc };
}

async function addManager(channel: Channel): Promise<Person> {
  const id = uniqueTwitchId();
  sequence += 1;
  const login = `mod_${String(sequence)}`;
  const manager = await person(id, login, "manager");
  await directory().addMember(channel.id, id, login, "manager", channel.id);
  return manager;
}

/** The Worker's environment, which notes what reaches the `ChannelObject`. */
function watched(passed: Passed, base: WorkerEnvironment = testEnv): WorkerEnvironment {
  return { ...base, CHANNEL: { getByName: (name: string) => {
    const real = env.CHANNEL.getByName(name) as unknown as Rpc & { fetch(request: Request): Promise<Response> };
    return new Proxy({}, { get: (_target, method: string) => method === "fetch" ? (request: Request) => {
      passed.add(`${request.method} ${new URL(request.url).pathname}`);
      return real.fetch(request);
    } : (...args: unknown[]) => {
      passed.add(method);
      return real[method]!(...args);
    } });
  } } } as unknown as WorkerEnvironment;
}

function send(channel: Channel, write: Write, by = channel.owner, environment = testEnv): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${write.path}`, { method: write.method,
    headers: { cookie: by.cookie, origin: "https://alertwerk.test", ...(write.upload
      ? { "content-type": "image/png", "content-length": String(PNG.byteLength), "x-aw-name": "bild.png" }
      : { "content-type": "application/json" }) },
    ...(write.upload ? { body: PNG.slice() } : write.method === "GET" ? {} : { body: JSON.stringify(write.body ?? {}) })
  }), environment);
}

async function call(channel: Channel, method: string, path: string, body?: Json, upload = false): Promise<Json> {
  const response = await send(channel, { method, path, upload, ...(body ? { body } : {}) });
  const text = await response.text();
  expect(response.ok, `${method} ${path}: ${text}`).toBe(true);
  return text ? JSON.parse(text) as Json : {};
}

function sql(channel: Channel, query: string, ...bindings: SqlStorageValue[]): Promise<Json[]> {
  return runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) =>
    state.storage.sql.exec(query, ...bindings).toArray());
}

async function lastEntry(channel: Channel): Promise<number> {
  return Number((await sql(channel, "SELECT COALESCE(MAX(seq), 0) AS seq FROM change_entry"))[0]!.seq);
}

/** Entries after `seq`, each with the kinds of its elements. */
async function entriesAfter(channel: Channel, seq: number): Promise<Json[]> {
  const entries = await sql(channel, "SELECT * FROM change_entry WHERE seq > ? ORDER BY seq", seq);
  return Promise.all(entries.map(async (entry) => ({ ...entry, kinds: (await sql(channel,
    "SELECT DISTINCT element_kind FROM change_element WHERE seq = ? ORDER BY element_kind", entry.seq as number))
    .map((row) => row.element_kind as string) })));
}

/** One alarm with everything it starts. */
async function alarm(channel: Channel): Promise<void> {
  await channel.rpc.suppressAlarmsForTest!(false);
  await runInDurableObject(env.CHANNEL.getByName(channel.id), async (instance: unknown) => {
    const object = instance as { alarm(): Promise<void>; mediaPurgeTask: Promise<void> | null };
    await object.alarm();
    await object.mediaPurgeTask;
  });
  await channel.rpc.suppressAlarmsForTest!(true);
}

const SYSTEM: ChangeActor = { kind: "system", id: null, login: null, role: null };
const ADMIN_TOKEN: ChangeActor = { kind: "admin_token", id: null, login: null, role: null };
const bearer = { authorization: `Bearer ${testEnv.ADMIN_TOKEN}` };

function admin(path: string, body: Json, access: Record<string, string>, environment = testEnv): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test${path}`, { method: "POST", body: JSON.stringify(body),
    headers: { ...access, origin: "https://alertwerk.test", "content-type": "application/json" } }), environment);
}

const identity = (row: Json): Json => ({ expected_revision: row.revision, expected_record_id: row.record_id });
const alertDoc = async (channel: Channel): Promise<Json> => (await call(channel, "GET", "/alerts")).alerts[0].doc as Json;
const newAlert = async (channel: Channel): Promise<Json> => alertInFirstScene(channel.id,
  await call(channel, "POST", "/alerts", { name: "Alert", doc: await alertDoc(channel), expected_revision: 0 }));
const ruleBody = (values: Json = {}): Json => ({ event_type: "channel.cheer", name: "Regel", enabled: true, priority: 0,
  conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null,
  always_actions: [], choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: 1 }] }], ...values });
const newRule = (channel: Channel, values?: Json): Promise<Json> =>
  call(channel, "POST", "/rules", { ...ruleBody(values), expected_revision: 0 });
const newList = (channel: Channel): Promise<Json> => call(channel, "POST", "/lists", { name: "Gäste", expected_revision: 0 });
const newWidget = async (channel: Channel): Promise<Json> =>
  widgetInFirstScene(channel.id, await call(channel, "POST", "/widgets", { kind: "hot_words", name: "Wörter" }));
const newOverlay = (channel: Channel): Promise<Json> => call(channel, "POST", "/overlays", { name: "IRL", w: 1080, h: 1920 });
const MEMBER = { user_id: "71", login: "gast", display_name: "Gast" };
const newMedium = async (channel: Channel): Promise<string> =>
  `/media/${String((await call(channel, "POST", "/media", undefined, true)).id)}`;
const trashedMedium = async (channel: Channel): Promise<string> => {
  const path = await newMedium(channel);
  await call(channel, "DELETE", path);
  return path;
};
const trashedAt = async (channel: Channel, path: string): Promise<number> =>
  (await sql(channel, "SELECT trashed_at FROM media WHERE id = ?", Number(path.split("/").at(-1))))[0]!.trashed_at as number;
const newCounter = async (channel: Channel): Promise<string> =>
  `/counters/${String((await call(channel, "POST", "/counters", { label: "Tode" })).name)}`;
const WEBHOOK = { name: "Discord", url: "https://discord.com/api/webhooks/1/fake-token" };
const TOPFI = { overlay_url: "https://topfi.example/widget#key=widget-secret", api_url: "https://topfi.example",
  api_key: "api-secret" };
const storeToken = async (channel: Channel): Promise<void> => {
  expect(await channel.rpc.storeUserToken!(channel.id, { accessToken: "fixture-token", refreshToken: "fixture-refresh",
    expiresAt: Date.now() + 3_600_000, scopes: [...OAUTH_REQUIRED_SCOPES] }, channel.owner.actor)).toEqual({ ok: true });
};

async function hmacHex(secret: string, value: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(value))),
    (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function revoke(channel: Channel, subscriptionId: string, environment: WorkerEnvironment): Promise<void> {
  const body = JSON.stringify({ subscription: { id: subscriptionId, type: "channel.follow", version: "2",
    status: "authorization_revoked", condition: { broadcaster_user_id: channel.id, moderator_user_id: channel.id },
    transport: { method: "webhook", callback: "https://alertwerk.test/eventsub" } } });
  const [id, at] = [`widerruf-${channel.id}`, new Date().toISOString()];
  const response = await handleRequest(new Request("https://alertwerk.test/eventsub", { method: "POST", body, headers: {
    "content-type": "application/json", "Twitch-Eventsub-Message-Id": id, "Twitch-Eventsub-Message-Timestamp": at,
    "Twitch-Eventsub-Message-Type": "revocation",
    "Twitch-Eventsub-Message-Signature": `sha256=${await hmacHex(testEnv.EVENTSUB_SECRET!, id + at + body)}` } }), environment);
  expect(response.status, await response.text()).toBe(204);
}

/** Through Twitch and back, on a local address, where no subscriptions are created. */
async function authorize(channel: Channel, environment: WorkerEnvironment): Promise<void> {
  const local = { ...environment, PUBLIC_BASE_URL: "http://localhost:22173" } as WorkerEnvironment;
  const start = await handleRequest(new Request(`https://alertwerk.test/auth/authorize?c=${channel.id}`,
    { headers: { cookie: channel.owner.cookie } }), local);
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.endsWith("/token")) return Response.json({ access_token: "a", refresh_token: "r", expires_in: 3600 });
    if (url.includes("/helix/")) return new Response(null, { status: 503 });
    return Response.json({ client_id: testEnv.TWITCH_CLIENT_ID, user_id: channel.id, login: channel.owner.actor.login,
      scopes: [...OAUTH_REQUIRED_SCOPES], expires_in: 3600 });
  }));
  const callback = await handleRequest(new Request(
    `https://alertwerk.test/auth/callback?code=code&state=${encodeURIComponent(state)}`,
    { headers: { cookie: `${start.headers.get("set-cookie")!.split(";")[0]!}; ${channel.owner.cookie}` } }), local);
  expect(callback.headers.get("location"), await callback.text()).toContain("eventsub=skipped_local");
}

const CALLS: Record<string, Call> = {
  "Alert anlegen": { action: "create", kinds: ["alert"], write: async (channel) =>
    ({ method: "POST", path: "/alerts", body: { name: "Neu", doc: await alertDoc(channel), expected_revision: 0 } }) },
  "Alert ändern": { action: "update", kinds: ["alert"], write: async (channel) => {
    const alert = await newAlert(channel);
    return { method: "PUT", path: `/alerts/${String(alert.id)}`, body: { name: "Umbenannt", doc: alert.doc, ...identity(alert) } };
  } },
  "Alert löschen": { action: "delete", kinds: ["alert"], write: async (channel) => {
    const alert = await newAlert(channel);
    return { method: "DELETE", path: `/alerts/${String(alert.id)}`, body: identity(alert) };
  } },
  "Alert ersetzen und löschen": { action: "delete", kinds: ["alert", "rule"], write: async (channel) => {
    const alert = await newAlert(channel);
    await call(channel, "POST", "/rules", { ...ruleBody(), expected_revision: 0,
      choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alert.id }] }] });
    const { rules } = await call(channel, "GET", `/alerts/${String(alert.id)}/usage`);
    return { method: "DELETE", path: `/alerts/${String(alert.id)}`, body: { ...identity(alert),
      rules: (rules as Json[]).map((rule) => ({ id: rule.id, ...identity(rule), replacement_alert_id: null })) } };
  } },
  "Regel anlegen": { action: "create", kinds: ["rule"], write: async () =>
    ({ method: "POST", path: "/rules", body: { ...ruleBody(), expected_revision: 0 } }) },
  "Regel ändern": { action: "update", kinds: ["rule"], write: async (channel) => {
    const rule = await newRule(channel);
    return { method: "PUT", path: `/rules/${String(rule.id)}`, body: { ...ruleBody({ enabled: false }), ...identity(rule) } };
  } },
  "Regel löschen": { action: "delete", kinds: ["rule"], write: async (channel) => {
    const rule = await newRule(channel);
    return { method: "DELETE", path: `/rules/${String(rule.id)}`, body: identity(rule) };
  } },
  "Regeln sortieren": { action: "reorder", kinds: ["rule_order"], write: async (channel) => {
    for (const name of ["Eins", "Zwei"]) await newRule(channel, { name, event_type: "channel.raid" });
    const rules = (await call(channel, "GET", "/rules?event_type=channel.raid")).rules as Json[];
    return { method: "POST", path: "/rules/reorder", body: { event_type: "channel.raid",
      ids: rules.filter((rule) => !rule.is_fallback).map((rule) => rule.id as number).reverse(),
      expected_revisions: Object.fromEntries(rules.map((rule) => [rule.id, rule.revision])),
      expected_record_ids: Object.fromEntries(rules.map((rule) => [rule.id, rule.record_id])) } };
  } },
  "Liste anlegen": { action: "create", kinds: ["list"], write: async () =>
    ({ method: "POST", path: "/lists", body: { name: "Neu", expected_revision: 0 } }) },
  "Liste umbenennen": { action: "update", kinds: ["list"], write: async (channel) => {
    const list = await newList(channel);
    return { method: "PUT", path: `/lists/${String(list.id)}`, body: { name: "Umbenannt", ...identity(list) } };
  } },
  "Liste löschen": { action: "delete", kinds: ["list"], write: async (channel) => {
    const list = await newList(channel);
    return { method: "DELETE", path: `/lists/${String(list.id)}`, body: identity(list) };
  } },
  "Mitglied hinzufügen": { action: "update", kinds: ["list_members"], write: async (channel) => {
    const list = await newList(channel);
    return { method: "POST", path: `/lists/${String(list.id)}/members`, body: { ...MEMBER, ...identity(list) } };
  } },
  // Several people at once take another way through the same route.
  "Mitglieder hinzufügen": { action: "update", kinds: ["list_members"], write: async (channel) => {
    const list = await newList(channel);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith("/token")) return Response.json({ access_token: "app-token", expires_in: 3600, token_type: "bearer" });
      return Response.json({ data: ["71", "72"].map((id) => ({ id, login: `gast_${id}`, display_name: `gast_${id}`,
        profile_image_url: "", created_at: "2020-01-01T00:00:00Z" })) });
    }));
    return { method: "POST", path: `/lists/${String(list.id)}/members`, body: { user_ids: ["71", "72"], ...identity(list) } };
  } },
  "Mitglied entfernen": { action: "delete", kinds: ["list_members"], write: async (channel) => {
    const list = await newList(channel);
    const path = `/lists/${String(list.id)}/members`;
    const { revision } = await call(channel, "POST", path, { ...MEMBER, ...identity(list) });
    return { method: "DELETE", path: `${path}/${MEMBER.user_id}`,
      body: { expected_revision: revision, expected_record_id: list.record_id } };
  } },
  "Widget anlegen": { action: "create", kinds: ["widget"], write: async () =>
    ({ method: "POST", path: "/widgets", body: { kind: "hot_words", name: "Neu" } }) },
  "Widget kopieren": { action: "create", kinds: ["widget"], write: async (channel) => {
    const original = await call(channel, "POST", "/widgets", { kind: "web_page", name: "Original", address: "https://widget.example/seite" });
    return { method: "POST", path: "/widgets", body: { name: "Kopie", copy_of: original.record_id } };
  } },
  "Widget ändern": { action: "update", kinds: ["widget"], write: async (channel) => {
    const widget = await newWidget(channel);
    return { method: "PUT", path: `/widgets/${String(widget.id)}`, body: { name: "Umbenannt", ...identity(widget) } };
  } },
  "Widget löschen": { action: "delete", kinds: ["widget"], write: async (channel) => {
    const widget = await newWidget(channel);
    return { method: "DELETE", path: `/widgets/${String(widget.id)}`, body: identity(widget) };
  } },
  "Szene anlegen": { action: "create", kinds: ["overlay"], write: async () =>
    ({ method: "POST", path: "/overlays", body: { name: "Neu", w: 1920, h: 1080 } }) },
  "Szene ändern": { action: "update", kinds: ["overlay"], write: async (channel) => {
    const overlay = await newOverlay(channel);
    return { method: "PUT", path: `/overlays/${String(overlay.key)}`, body: { name: "Umbenannt", ...identity(overlay) } };
  } },
  "Szene löschen": { action: "delete", kinds: ["overlay"], write: async (channel) => {
    const overlay = await newOverlay(channel);
    return { method: "DELETE", path: `/overlays/${String(overlay.key)}`, body: identity(overlay) };
  } },
  "Alert platzieren": { action: "update", kinds: ["alert"], write: async (channel) => {
    const [overlay, alert] = [await newOverlay(channel), await newAlert(channel)];
    return { method: "PUT", path: `/overlays/${String(overlay.key)}/content`, body: { alerts: [{ id: alert.id,
      record_id: alert.record_id, placed: true, x: { from: 0, to: 10 }, y: { from: 0, to: 20 }, sw: { from: 100, to: 30 } }] } };
  } },
  "Alert ausschalten": { action: "update", kinds: ["alert"], write: async (channel) => {
    const alert = await newAlert(channel);
    return { method: "PUT", path: "/overlays/main/content", body: { alerts: [{ id: alert.id, record_id: alert.record_id, on: false }] } };
  } },
  // Together with a place the scene has an entry of its own.
  "Regel mit der Szene anlegen": { action: "create", kinds: ["rule"], write: async (channel) => {
    const alert = await newAlert(channel);
    return { method: "PUT", path: "/overlays/main/content", body: { rules: [{ record_id: crypto.randomUUID(), event_type: "channel.raid",
      name: "Bei Raid", alert: { id: alert.id, record_id: alert.record_id } }] } };
  } },
  "Szene speichern": { action: "update", kinds: ["alert", "overlay", "settings", "widget"], write: async (channel) => {
    const [overlay, alert, widget] = [await newOverlay(channel), await newAlert(channel), await newWidget(channel)];
    await call(channel, "PUT", "/topfi/overlay", { overlay: overlay.key });
    const { scene_place: place } = await call(channel, "PUT", "/topfi", { embed: { x: 0 } });
    return { method: "PUT", path: `/overlays/${String(overlay.key)}/content`, body: {
      size: { from: { w: 1080, h: 1920 }, to: { w: 720, h: 1280 } }, alerts: [{ id: alert.id, record_id: alert.record_id, placed: true }],
      widgets: [{ id: widget.id, record_id: widget.record_id, placed: true, shown: false }], topfi: { x: { from: place.x, to: 10 } } } };
  } },
  "Szenen-Link": { action: "rotate", kinds: ["link"], ownerOnly: true, write: async (channel) =>
    ({ method: "POST", path: `/overlays/${String((await newOverlay(channel)).key)}/rotate` }) },
  "Hauptszenen-Link": { action: "rotate", kinds: ["link"], ownerOnly: true, write: async () =>
    ({ method: "POST", path: "/overlays/main/rotate" }) },
  "Einstellungen": { action: "update", kinds: ["settings"], write: async (channel) => ({ method: "PUT", path: "/config",
    body: { queue_max: 7, expected_revision: (await call(channel, "GET", "/config")).revision } }) },
  "Stimme": { action: "update", kinds: ["settings"], write: async (channel) => {
    const { voice, voices } = await call(channel, "GET", "/voices");
    return { method: "PUT", path: "/voices", body: { voice: (voices as string[]).find((name) => name !== voice) } };
  } },
  "Topfi-Einstellungen": { action: "update", kinds: ["settings"], write: async () =>
    ({ method: "PUT", path: "/topfi", body: { embed: { x: 1 } } }) },
  "Topfi verlegen": { action: "update", kinds: ["settings"], write: async (channel) =>
    ({ method: "PUT", path: "/topfi/overlay", body: { overlay: (await newOverlay(channel)).key } }) },
  "Topfi-Zugang setzen": { action: "update", kinds: ["topfi_secret"], write: async () =>
    ({ method: "PUT", path: "/topfi/secrets", body: TOPFI }) },
  "Topfi-Zugang entfernen": { action: "delete", kinds: ["settings", "topfi_secret"], write: async (channel) => {
    await call(channel, "PUT", "/topfi/secrets", TOPFI);
    await call(channel, "PUT", "/topfi", { enabled: true });
    return { method: "DELETE", path: "/topfi/secrets" };
  } },
  "Medium hochladen": { action: "create", kinds: ["media"], write: async () => ({ method: "POST", path: "/media", upload: true }) },
  "Fehlende Datei ersetzen": { action: "update", kinds: ["media"], reason: "media_file", write: async (channel) => {
    const path = await newMedium(channel);
    const [row] = await sql(channel, "SELECT r2_key FROM media WHERE id = ?", Number(path.split("/").at(-1)));
    await env.MEDIA.delete(String(row!.r2_key));
    return { method: "POST", path: `${path}/file`, upload: true };
  } },
  "Medium umbenennen": { action: "update", kinds: ["media"], write: async (channel) =>
    ({ method: "PATCH", path: await newMedium(channel), body: { name: "neu.png" } }) },
  "Medium löschen": { action: "delete", kinds: ["media"], write: async (channel) =>
    ({ method: "DELETE", path: await newMedium(channel) }) },
  "Medium zurückholen": { action: "restore", kinds: ["media"], origin: "restore", write: async (channel) =>
    ({ method: "POST", path: `${await trashedMedium(channel)}/restore` }) },
  "Medium endgültig löschen": { action: "purge", kinds: ["media"], write: async (channel) => {
    const path = await trashedMedium(channel);
    return { method: "POST", path: `${path}/purge`, body: { trashed_at: await trashedAt(channel, path) } };
  } },
  "Zurückholen": { action: "restore", kinds: ["alert"], origin: "restore", write: async (channel) => {
    const alert = await newAlert(channel);
    await call(channel, "DELETE", `/alerts/${String(alert.id)}`, identity(alert));
    const seqs = [await lastEntry(channel)];
    const { plan_id } = await call(channel, "POST", "/changes/restore/plan", { seqs });
    return { method: "POST", path: "/changes/restore", body: { seqs, plan_id } };
  } },
  "Webhook-Ziel anlegen": { action: "create", kinds: ["webhook_target"], write: async () =>
    ({ method: "POST", path: "/webhook-targets", body: WEBHOOK }) },
  "Webhook-Ziel löschen": { action: "delete", kinds: ["webhook_target"], write: async (channel) =>
    ({ method: "DELETE", path: `/webhook-targets/${String((await call(channel, "POST", "/webhook-targets", WEBHOOK)).target_id)}` }) },
  "Zähler anlegen": { action: "create", kinds: ["counter"], write: async () =>
    ({ method: "POST", path: "/counters", body: { label: "Neu" } }) },
  "Zähler ändern": { action: "update", kinds: ["counter"], write: async (channel) =>
    ({ method: "PATCH", path: await newCounter(channel), body: { goal: 5 } }) },
  "Zähler setzen": { action: "update", kinds: ["counter"], write: async (channel) =>
    ({ method: "PUT", path: await newCounter(channel), body: { goal: 5 } }) },
  "Zähler setzen, neu": { action: "create", kinds: ["counter"], write: async () =>
    ({ method: "PUT", path: "/counters/neu", body: { label: "Neu" } }) },
  "Zähler auf 0": { action: "reset", kinds: ["counter"], write: async (channel) =>
    ({ method: "POST", path: `${await newCounter(channel)}/reset` }) },
  "Zähler auf Wert": { action: "set_value", kinds: ["counter"], write: async (channel) =>
    ({ method: "POST", path: `${await newCounter(channel)}/value`, body: { value: 7, generation: 0 } }) },
  "Zähler löschen": { action: "delete", kinds: ["counter"], write: async (channel) =>
    ({ method: "DELETE", path: await newCounter(channel) }) },
  "Overlay-Link": { action: "rotate", kinds: ["link"], ownerOnly: true, write: async () =>
    ({ method: "POST", path: "/links/overlay/rotate" }) },
  "Goal-Link": { action: "rotate", kinds: ["link"], ownerOnly: true, write: async () =>
    ({ method: "POST", path: "/links/goal/rotate" }) },

  "Manager hinzufügen": { action: "create", kinds: ["member"], ownerOnly: true, write: async () => {
    const id = uniqueTwitchId();
    sequence += 1;
    const login = `helfer_${String(sequence)}`;
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith("/token")) return Response.json({ access_token: "app-token", expires_in: 3600, token_type: "bearer" });
      return Response.json({ data: [{ id, login, display_name: login, profile_image_url: "",
        created_at: "2020-01-01T00:00:00Z" }] });
    }));
    return { method: "POST", path: "/members", body: { login } };
  } },
  "Manager entfernen": { action: "delete", kinds: ["member"], ownerOnly: true, write: async (channel) => {
    const manager = await addManager(channel);
    return { method: "DELETE", path: `/members/${manager.actor.id!}` };
  } },

  "Import": { action: "import", kinds: ["alert", "list", "rule", "settings"], admin: async (channel) => {
    await newList(channel);
    const exported = await handleRequest(new Request(`https://alertwerk.test/admin/c/${channel.id}/export`, { headers: bearer }), testEnv);
    await call(channel, "PUT", "/config", { queue_max: 7, expected_revision: (await call(channel, "GET", "/config")).revision });
    return { path: `/admin/c/${channel.id}/import`, body: await exported.json() as Json };
  } },
  "Sperren": { action: "suspend", kinds: ["channel"], admin: async (channel) =>
    ({ path: `/admin/channels/${channel.id}/suspend`, body: { suspended: true } }) },
  "Freigeben": { action: "resume", kinds: ["channel"], admin: async (channel) => {
    const path = `/admin/channels/${channel.id}/suspend`;
    expect((await admin(path, { suspended: true }, bearer)).status).toBe(200);
    return { path, body: { suspended: false } };
  } },
  "Sperre im Alarm": { action: "suspend", kinds: ["channel"], act: async (channel) => ({ by: ADMIN_TOKEN,
    run: async (environment) => {
      vi.spyOn(DirectoryObject.prototype, "setStatus").mockImplementation(() => { throw new Error("unreachable"); });
      expect((await admin(`/admin/channels/${channel.id}/suspend`, { suspended: true }, bearer, environment)).status).toBe(503);
      vi.restoreAllMocks();
      await alarm(channel);
    } }) },
  "Autorisieren": { action: "authorize", kinds: ["oauth"], act: async (channel) => ({ by: channel.owner.actor,
    run: (environment) => authorize(channel, environment) }) },

  "Widerruf": { action: "delete", kinds: ["oauth"], reason: "authorization_revoked", act: async (channel) => {
    await storeToken(channel);
    // Unique, because the Directory counts each revocation only once.
    const subscriptionId = `abo-${channel.id}`;
    await channel.rpc.setEventSubState!({ ids: [subscriptionId] });
    return { by: SYSTEM, run: (environment) => revoke(channel, subscriptionId, environment) };
  } },
  "Token abgelehnt": { action: "delete", kinds: ["oauth"], reason: "token_rejected", act: async (channel) => {
    await storeToken(channel);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 401 })));
    return { by: SYSTEM, run: () => alarm(channel) };
  } },
  "Automatischer Zähler": { action: "create", kinds: ["counter"], reason: "counter_action", act: async (channel) => {
    const path = await newCounter(channel);
    const rule = await newRule(channel, { choices: [],
      always_actions: [{ type: "counter", counter: path.split("/").at(-1), delta: 1 }] });
    // A rule cannot be saved with an unknown counter; older ones exist.
    await sql(channel, "UPDATE rule SET always_actions = ? WHERE id = ?",
      JSON.stringify([{ type: "counter", counter: "von_selbst", delta: 1 }]), rule.id);
    return { by: SYSTEM, run: async (environment) => {
      const response = await send(channel, { method: "POST", path: "/test",
        body: { type: "channel.cheer", force_rule_id: rule.id, run_fx: true } }, channel.owner, environment);
      expect(response.status, await response.text()).toBe(202);
      await alarm(channel);
      expect(await sql(channel, "SELECT value FROM counter WHERE name = 'von_selbst'")).toEqual([{ value: 1 }]);
    } };
  } },
  "Papierkorb läuft ab": { action: "purge", kinds: ["media"], reason: "trash_expired", act: async (channel) => {
    await trashedMedium(channel);
    return { by: SYSTEM, run: async () => {
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + MEDIA_TRASH_RETENTION_MS + DAY);
      await alarm(channel);
      vi.restoreAllMocks();
    } };
  } }
};

/** Runs one step and expects exactly one entry with the right person, action and kind of element. */
async function observe(channel: Channel, expected: Expected, by: ChangeActor, step: () => Promise<void>): Promise<void> {
  const before = await lastEntry(channel);
  await step();
  const entries = await entriesAfter(channel, before);
  expect(entries).toMatchObject([{ action: expected.action, kinds: expected.kinds, origin: expected.origin ?? null,
    reason: expected.reason ?? null, actor_kind: by.kind, actor_id: by.id, actor_login: by.login, actor_role: by.role }]);
  expect(entries).toHaveLength(1);
}

const channelSources = import.meta.glob<string>(["../../src/channel.ts", "../../src/channel/*.ts"],
  { query: "?raw", import: "default", eager: true });
const ROUTES: Record<Exclude<keyof typeof INVENTORY, "CHANNEL_METHODS">, Route[]> = {
  WORKER_ROUTES: readRoutes(indexSource),
  CHANGES_ROUTES: readRoutes(apiSource),
  WIDGETS_ROUTES: readRoutes(widgetsApiSource),
  CHANNEL_ROUTES: readRoutes(readFunction(adminSource, "protected async handleRulesCrud(")),
  CHANNEL_WIDGET_ROUTES: readRoutes(widgetRoutesSource),
  OVERLAYS_ROUTES: readRoutes(overlaysApiSource),
  CHANNEL_OVERLAY_ROUTES: readRoutes(overlayRoutesSource)
};

/** All methods of the class and what it inherits, without what TypeScript hides and without the hooks for tests. */
function channelMethods(): string[] {
  const hidden = new Set(Object.values(channelSources).flatMap(readHiddenMethods));
  const names = new Set<string>();
  for (let prototype = ChannelObject.prototype as object; Object.getPrototypeOf(prototype) !== Object.prototype;
    prototype = Object.getPrototypeOf(prototype) as object) {
    for (const name of Object.getOwnPropertyNames(prototype)) names.add(name);
  }
  return [...names].filter((name) => name !== "constructor" && !hidden.has(name) && !name.endsWith("ForTest"));
}

/** The rows of the inventory a call has to prove. */
function rowsOf(name: string): Array<{ table: keyof typeof INVENTORY; row: string }> {
  return (Object.keys(INVENTORY) as Array<keyof typeof INVENTORY>).flatMap((table) =>
    Object.entries(INVENTORY[table]).filter(([, coverage]) => "logged" in coverage && coverage.logged.includes(name))
      .map(([row]) => ({ table, row })));
}

/** A row only counts as proven if the call really went that way. */
function expectPassed(name: string, sent: Passed, reached: Passed): void {
  for (const { table, row } of rowsOf(name)) {
    if (table === "CHANNEL_METHODS") {
      if (!INTERNAL_METHODS.includes(row)) expect([...reached], row).toContain(row);
      continue;
    }
    const route = ROUTES[table].find((item) => item.key === row)!;
    if (row.includes(" in ")) continue;
    const paths = [...table.startsWith("CHANNEL_") ? reached : sent].filter((item) => item.startsWith(`${route.method} `))
      .map((item) => item.slice(route.method.length + 1));
    expect(paths.some(route.matches), `${row} by ${paths.join(", ")}`).toBe(true);
  }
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

describe("Inventur", () => {
  for (const table of ["WORKER_ROUTES", "CHANGES_ROUTES", "WIDGETS_ROUTES", "OVERLAYS_ROUTES", "CHANNEL_ROUTES", "CHANNEL_WIDGET_ROUTES",
    "CHANNEL_OVERLAY_ROUTES"] as const) {
    it(`jede Route im Quelltext ist zugeordnet, und nichts Erfundenes (${table})`, () => {
      expect(ROUTES[table].map((route) => route.key).sort()).toEqual(Object.keys(INVENTORY[table]).sort());
    });
  }

  it("jede Methode, die der Worker am ChannelObject rufen kann, ist zugeordnet", () => {
    expect(channelMethods().sort()).toEqual(Object.keys(CHANNEL_METHODS).sort());
  });

  it("jede protokollierte Zeile hat einen Aufruf, jeder Aufruf eine Zeile, alles andere einen Grund", () => {
    const named = new Set<string>();
    for (const [table, rows] of Object.entries(INVENTORY)) for (const [row, coverage] of Object.entries(rows)) {
      if ("logged" in coverage) {
        expect(coverage.logged.length, `${table} ${row}`).toBeGreaterThan(0);
        for (const name of coverage.logged) named.add(name);
      } else expect(coverage.not, `${table} ${row}`).toBeTruthy();
    }
    expect([...named].sort()).toEqual(Object.keys(CALLS).sort());
  });

  it("erkennt eine neue Route in jeder Schreibweise und eine neue Methode", () => {
    const keys = (source: string): string[] => readRoutes(source).map((route) => route.key);
    expect(keys(`if (channelPath === "/neu" && request.method === "POST") return a();`)).toEqual(["POST /neu"]);
    expect(keys(`const neu = path.match(/^\\/neu\\/([1-9][0-9]*)$/u);
      if (neu && (request.method === "PUT" || request.method === "PATCH")) { b(); }`)).toEqual(["PATCH /neu/*", "PUT /neu/*"]);
    expect(keys(`if (path === "/neu") { if (request.method === "GET") { c(); }
      if (request.method !== "DELETE") return d(); }`)).toEqual(["DELETE /neu", "GET /neu"]);
    expect(keys(`const both = request.method === "POST" && path === "/a" || request.method === "PUT" && /^\\/b$/u.test(path);
      if (both) { e(); }`)).toEqual(["POST /a", "PUT /b"]);
    expect(keys(`if (url.pathname === "/neu") return f();`)).toEqual(["ANY /neu"]);
    expect(keys(`function g() { if (request.method === "POST") h(); }`)).toEqual(["POST in g"]);
    expect(() => keys(`switch (request.method) { case "POST": i(); }`)).toThrow("unknown use of the method");
    expect(readHiddenMethods("  private async eins(a) {\n  protected zwei<T>(\n  async drei(\n  vier() {\n")).toEqual(["eins", "zwei"]);
  });
});

describe("Wirkung", () => {
  for (const [name, item] of Object.entries(CALLS)) {
    if (item.write) for (const role of ["owner", "manager"] as const) {
      const refused = role === "manager" && item.ownerOnly;
      it(`${name}: ${refused ? "der Manager darf nicht, kein Eintrag" : `ein Eintrag, ${role}`}`, async () => {
        const channel = await addChannel();
        const by = role === "owner" ? channel.owner : await addManager(channel);
        const write = await item.write!(channel);
        const reached: Passed = new Set();
        const run = (): Promise<Response> => send(channel, write, by, watched(reached));
        if (refused) {
          const before = await lastEntry(channel);
          expect((await run()).status).toBe(403);
          expect(await entriesAfter(channel, before)).toEqual([]);
          return;
        }
        await observe(channel, item, by.actor, async () => {
          const response = await run();
          expect(response.ok, await response.text()).toBe(true);
        });
        expectPassed(name, new Set([`${write.method} ${write.path}`]), reached);
      });
    }
    if (item.admin) for (const access of ["Super-Admin", "Admin-Token"] as const) {
      it(`${name}: ein Eintrag, ${access}`, async () => {
        const channel = await addChannel();
        const chief = await person(SUPER_ADMIN_ID, "super_admin", "admin");
        const { path, body } = await item.admin!(channel);
        const reached: Passed = new Set();
        await observe(channel, item, access === "Super-Admin" ? chief.actor : ADMIN_TOKEN, async () => {
          const response = await admin(path, body, access === "Super-Admin" ? { cookie: chief.cookie } : bearer, watched(reached));
          expect(response.status, await response.text()).toBe(200);
        });
        expectPassed(name, new Set([`POST ${path}`]), reached);
      });
    }
    if (item.act) it(`${name}: ein Eintrag`, async () => {
      const channel = await addChannel();
      const { by, run } = await item.act!(channel);
      const reached: Passed = new Set();
      await observe(channel, item, by, () => run(watched(reached)));
      expectPassed(name, new Set(name === "Autorisieren" ? ["GET /auth/callback"]
        : [`POST /admin/channels/${channel.id}/suspend`]), reached);
    });
  }

  // Only the channel itself is suspended here, not the Directory, so that every call still reaches it.
  // Restoring needs the entries that are deleted here, so `changes-apply.test.ts` has a test of its own for it.
  const suspendedCalls = Object.entries(CALLS).filter(([name, item]) => item.write && name !== "Zurückholen" || ["Import", "Widerruf"].includes(name));
  for (const [name, item] of suspendedCalls) {
    it(`${name}: Im gesperrten Kanal ist der Ablauf des Eintrags geplant`, async () => {
      const channel = await addChannel();
      let run: () => Promise<void>;
      if (item.write) {
        const write = await item.write(channel);
        run = async () => { await (await send(channel, write)).arrayBuffer(); };
      } else if (item.admin) {
        const { path, body } = await item.admin(channel);
        run = async () => { expect((await admin(path, body, bearer)).status).toBe(200); };
      } else {
        const step = await item.act!(channel);
        run = () => step.run(testEnv);
      }
      for (const query of ["DELETE FROM change_entry", "DELETE FROM change_element", "DELETE FROM kv WHERE key LIKE 'change_%'",
        `INSERT OR REPLACE INTO kv (key, value) VALUES ('admin', '{"suspended":true}')`]) await sql(channel, query);
      await channel.rpc.suppressAlarmsForTest!(false);
      await channel.rpc.deleteAlarmForTest!();
      await run();
      const [{ at }] = await sql(channel, "SELECT MIN(expires_at) AS at FROM change_entry") as [Json];
      if (name.endsWith("-Link")) {
        expect(at, "a suspended channel gets no new link").toBeNull();
        return;
      }
      expect(at).toEqual(expect.any(Number));
      // Media can be due earlier.
      await vi.waitFor(async () => {
        const planned = await channel.rpc.getAlarmForTest!();
        expect(planned).toEqual(expect.any(Number));
        expect(planned).toBeLessThanOrEqual(at as number);
      });
    });
  }

  it("Autorisieren: Im gesperrten Kanal ist der Ablauf des Eintrags geplant", async () => {
    const channel = await addChannel();
    await sql(channel, "DELETE FROM change_entry");
    await sql(channel, `INSERT OR REPLACE INTO kv (key, value) VALUES ('admin', '{"suspended":true}')`);
    await channel.rpc.suppressAlarmsForTest!(false);
    await channel.rpc.deleteAlarmForTest!();
    await storeToken(channel);
    const [entry] = await sql(channel, "SELECT expires_at FROM change_entry WHERE action = 'authorize'");
    expect(await channel.rpc.getAlarmForTest!()).toBe(entry!.expires_at);
  });

  it("was bewusst nicht protokolliert wird, ändert keine Konfiguration", async () => {
    const channel = await addChannel();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(null, { status: 503 })));
    await call(channel, "PUT", "/topfi/secrets", TOPFI);
    await call(channel, "PUT", "/topfi", { enabled: true });
    const rule = await newRule(channel);
    const widget = await newWidget(channel);
    const configuration = (): Promise<Json[][]> => Promise.all([
      "SELECT id, record_id, name, doc, revision FROM alert ORDER BY id", "SELECT * FROM rule ORDER BY id",
      "SELECT * FROM user_list ORDER BY id", "SELECT * FROM list_member ORDER BY list_id, user_id", "SELECT * FROM counter ORDER BY name",
      "SELECT * FROM media ORDER BY id", "SELECT * FROM widget ORDER BY id", "SELECT * FROM widget_place ORDER BY widget_id, overlay",
      `SELECT key, value FROM kv WHERE key IN ('config', 'block_terms', 'settings_revision', 'voice_default', 'topfi', 'topfi_secret',
        'webhook_targets', 'link_gen', 'user_token', 'admin', 'channel_active', 'oauth_status', 'counter_name_tombstones') ORDER BY key`
    ].map((query) => sql(channel, query)));
    const [entry, before] = [await lastEntry(channel), await configuration()];
    const sent = new Set<string>();
    const post = async (path: string, body: Json = {}): Promise<number> => {
      sent.add(`POST ${path}`);
      const response = await send(channel, { method: "POST", path, body });
      await response.arrayBuffer();
      return response.status;
    };
    expect(await post("/test", { type: "channel.cheer", force_rule_id: rule.id })).toBe(202);
    const [{ seq }] = await sql(channel, "SELECT MAX(seq) AS seq FROM event") as [Json];
    await channel.rpc.processQueuedAlertForTest!();
    expect(await post(`/rules/${String(rule.id)}/preview`, { fields: { "event.bits": 100 } })).toBe(200);
    expect(await post("/topfi/check")).toBe(202);
    expect(await post("/topfi/test")).toBe(202);
    // Without Twitch, Google and a played scene these end early; what they write before is part of the comparison.
    for (const path of ["/subscriptions/reconcile", "/voices/preview", `/events/${String(seq)}/replay`]) await post(path);
    await channel.rpc.setEventSubSyncStatus!({ status: "skipped_local" });
    for (const action of ["show", "hide"]) expect(await post(`/widgets/${String(widget.id)}/${action}`)).toBe(204);
    await alarm(channel);

    expect(await configuration()).toEqual(before);
    expect(await entriesAfter(channel, entry)).toEqual([]);
    // Every writing route without an entry has been sent, so a new one has to be added here too.
    const silent = [["WORKER_ROUTES", WORKER_ROUTES], ["CHANNEL_ROUTES", CHANNEL_ROUTES],
      ["WIDGETS_ROUTES", WIDGETS_ROUTES], ["CHANNEL_WIDGET_ROUTES", CHANNEL_WIDGET_ROUTES]] as const;
    const missing = silent.flatMap(([table, rows]) => ROUTES[table].filter((route) => "not" in rows[route.key]! &&
      !["GET", "ANY"].includes(route.method) && ![...sent].some((item) => route.matches(item.slice("POST ".length)))))
      .map((route) => route.key);
    // A measured loudness is stored in the row of the medium, but is no configuration: `media-loudness.test.ts` covers it.
    expect(missing).toEqual(["POST /__test/chat", "POST /__test/session", "POST /admin/channels", "POST /auth/logout",
      "PUT /media/*/loudness"]);
  });
});
