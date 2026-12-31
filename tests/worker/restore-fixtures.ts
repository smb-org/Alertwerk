import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { createSessionCookie, signLink } from "../../src/crypto";
import { activateChannel, handleRequest, type WorkerEnvironment } from "../../src/index";
import { planRestore, type PlannedRestore } from "../../src/channel/changes/plan";
import { CHANGE_RETENTION_MS, type ChatSlotState } from "../../src/shared/changes";
import { alertInFirstScene } from "./first-scene";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

// Channels, records and history entries for the tests of restoring. Everything a person can do goes through the routes.

export type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type Rpc = Record<string, (...args: unknown[]) => Promise<unknown>>;

export interface DirectoryRpc {
  touchUser(userId: string, login: string): Promise<{ epoch: number }>;
  storeIdentityToken(userId: string, accessToken: string, validatedAt?: number): Promise<boolean>;
  addChannel(input: { broadcasterId: string; login: string; displayName: string; createdBy: string }): Promise<{ ok: boolean }>;
  setStatus(channelId: string, status: "active" | "suspended"): Promise<{ ok: boolean }>;
  allChannels(): Promise<Array<{ channelId: string; status: string }>>;
  addMember(channelId: string, userId: string, login: string, role: "manager", addedBy: string): Promise<unknown>;
  reserveChatSlot(channelId: string, reservationId: string): Promise<boolean>;
  cancelChatSlotReservation(channelId: string, reservationId: string): Promise<boolean>;
  commitChatSlotReservation(channelId: string, reservationId: string, revision: number): Promise<boolean>;
  syncChatSlot(channelId: string, enabled: boolean, revision: number): Promise<boolean>;
  chatSlotCommitted(channelId: string): Promise<boolean>;
  chatSlotReserved(channelId: string): Promise<boolean>;
  chatSlotState(channelId: string): Promise<ChatSlotState>;
  releaseChatSlot(channelId: string): Promise<boolean>;
}

export interface Person { id: string; login: string; cookie: string }
export interface Channel extends Person { rpc: Rpc }

export const testEnv = env as unknown as WorkerEnvironment;
const stubs = new Set<ChannelAlarmStub>();
/** Closed after each test. */
export const sockets = new Set<WebSocket>();
export const directory = (): DirectoryRpc => env.DIRECTORY.getByName("directory") as unknown as DirectoryRpc;
let sequence = 0;

export async function person(id: string, login: string): Promise<Person> {
  const { epoch } = await directory().touchUser(id, login);
  await directory().storeIdentityToken(id, "fixture-identity-token", Date.now());
  const now = Math.floor(Date.now() / 1_000);
  const cookie = (await createSessionCookie(testEnv.SESSION_KEY!, { uid: id, login, epoch, exp: now + 86_400 }, now))
    .split(";")[0]!;
  return { id, login, cookie };
}

/**
 * A channel, active unless told otherwise, with an empty history and only its standard rules and alerts. One that is only
 * `added` is known to the directory, but nobody has opened it yet.
 */
export async function addChannel(status: "active" | "invited" | "added" = "active"): Promise<Channel> {
  const id = uniqueTwitchId();
  sequence += 1;
  const login = `kanal_${String(sequence)}`;
  const owner = await person(id, login);
  await directory().addChannel({ broadcasterId: id, login, displayName: login, createdBy: id });
  const rpc = env.CHANNEL.getByName(id) as unknown as ChannelAlarmStub & Rpc;
  if (status === "active") {
    const activated = await activateChannel(testEnv, id);
    if (!activated.ok) throw new Error(`activation_failed:${activated.error}`);
  } else if (status === "invited") await rpc.prepare!(id);
  stubs.add(rpc);
  await rpc.suppressAlarmsForTest!(true);
  const channel = { ...owner, rpc };
  await sql(channel, "DELETE FROM change_entry");
  await sql(channel, "DELETE FROM change_element");
  return channel;
}

export async function addManager(channel: Channel): Promise<Person> {
  sequence += 1;
  const manager = await person(uniqueTwitchId(), `mod_${String(sequence)}`);
  await directory().addMember(channel.id, manager.id, manager.login, "manager", channel.id);
  return manager;
}

export function send(channel: Channel, method: string, path: string, body?: unknown, by: Person = channel): Promise<Response> {
  return handleRequest(new Request(`https://alertwerk.test/api/c/${channel.id}${path}`, { method,
    headers: { cookie: by.cookie, origin: "https://alertwerk.test", "content-type": "application/json" },
    ...(method === "GET" ? {} : { body: JSON.stringify(body ?? {}) }) }), testEnv);
}

export async function call(channel: Channel, method: string, path: string, body?: unknown, by: Person = channel): Promise<Json> {
  const response = await send(channel, method, path, body, by);
  const text = await response.text();
  expect(response.ok, `${method} ${path}: ${text}`).toBe(true);
  return text ? JSON.parse(text) as Json : {};
}

export const sql = (channel: Channel, query: string, ...bindings: SqlStorageValue[]): Promise<Json[]> =>
  runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) =>
    state.storage.sql.exec(query, ...bindings).toArray());

export const identity = (row: Json): Json => ({ expected_revision: row.revision, expected_record_id: row.record_id });
export const lastSeq = async (channel: Channel): Promise<number> =>
  (await sql(channel, "SELECT MAX(seq) AS seq FROM change_entry"))[0]!.seq as number;
export const check = (channel: Channel, seqs: number[], more: Json = {}): Promise<Json> =>
  call(channel, "POST", "/changes/restore/plan", { seqs, ...more });
export const element = (plan: Json, key: string): Json => (plan.elements as Json[]).find((item) => item.key === key)!;
export const codes = (item: Json): string[] => (item.issues as Json[]).map((issue) => issue.code as string);

/** The same plan with its internal steps, straight from the function. Counts what it writes. */
export async function planned(channel: Channel, request: unknown, chat: ChatSlotState = "available", now = Date.now()):
Promise<Extract<PlannedRestore, { ok: true }> & { written: number; lazy: string[] }> {
  return runInDurableObject(env.CHANNEL.getByName(channel.id), (_instance: unknown, state: DurableObjectState) => {
    const cursors: Array<{ rowsWritten: number }> = [];
    const counted = { exec: (query: string, ...bindings: SqlStorageValue[]) => {
      const cursor = state.storage.sql.exec(query, ...bindings);
      cursors.push(cursor);
      return cursor;
    } } as unknown as SqlStorage;
    const readKv = (key: string): string | null =>
      state.storage.sql.exec<{ value: string }>("SELECT value FROM kv WHERE key = ?", key).toArray()[0]?.value ?? null;
    const result = planRestore({ sql: counted, readKv, validateSettings: () => true, widgetKindUsable: () => true,
      webhookTargets: () => JSON.parse(readKv("webhook_targets") ?? "[]") as Array<{ id: string; name: string }> }, request, chat, now);
    if (!result.ok) throw new Error(result.error);
    // Contents that are read on demand can only be read in here. `lazy` names them as `key:property`.
    const lazy = result.steps.flatMap((item) => Object.entries(Object.getOwnPropertyDescriptors(item))
      .filter(([, property]) => property.get).map(([name]) => `${item.key}:${name}`));
    return { ...result, steps: result.steps.map((item) => ({ ...item })), lazy,
      written: cursors.reduce((sum, cursor) => sum + cursor.rowsWritten, 0) };
  });
}

export const step = (plan: { steps: unknown[] }, key: string): Json => (plan.steps as Json[]).find((item) => item.key === key)!;

export async function snapshot(channel: Channel): Promise<Json> {
  const tables = ["alert", "rule", "user_list", "list_member", "counter", "media", "kv", "change_entry", "change_element"];
  const rows: Json = {};
  for (const table of tables) rows[table] = await sql(channel, `SELECT * FROM ${table}`);
  return rows;
}

export const video = (channel: Channel, name: string): Promise<number> =>
  channel.rpc.insertMediaForTest!("video", name) as Promise<number>;

export function documentWith(media: number | number[] | null): Json {
  const layer = (type: string, id: number, name: string): Json => ({ id: name, type, name, x: 0, y: 0, w: 100, h: 60, z: 1, opacity: 1,
    enter: { type: "fade", delay_ms: 0, duration_ms: 400 }, exit: { type: "none", delay_ms: 0, duration_ms: 0 },
    states: ["normal", "neutral"], media_id: id, fit: "contain", ...(type === "video" ? { audio: true, loop: false } : {}) });
  return { v: 2, duration: { mode: "media", min_ms: 3_000, max_ms: 20_000 }, volume: 0.8, sound_media_id: null,
    ai: { enabled: false, prompt: "" }, tts: { enabled: false, provider: "google", voice: "de-DE-Chirp3-HD-Kore", read_user_text: false },
    layers: media === null ? [] : Array.isArray(media)
      ? [{ ...layer("video", media[0]!, "liste"), media_list: { ids: media } }] : [layer("video", media, "video")] };
}

/** An alert in the first scene. */
export const newAlert = async (channel: Channel, name: string, media: number | number[] | null = null): Promise<Json> =>
  alertInFirstScene(channel.id, await call(channel, "POST", "/alerts", { name, doc: documentWith(media), expected_revision: 0 }));

export const play = (alert: Json, weight = 100, ...more: Json[]): Json =>
  ({ weight_pct: weight, actions: [{ type: "alert", alert_id: alert.id }, ...more] });
export const chat = (text: string): Json => ({ type: "chat_reply", mode: "fixed", text });
export const IGNORE = { weight_pct: 100, actions: [{ type: "ignore" }] };

export const ruleBody = (choices: Json[], values: Json = {}): Json => ({ event_type: "channel.cheer", name: "Regel", enabled: true,
  priority: 0, conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", tts_user_text: null,
  always_actions: [], choices, ...values });
export const newRule = (channel: Channel, choices: Json[], values: Json = {}): Promise<Json> =>
  call(channel, "POST", "/rules", { ...ruleBody(choices, values), expected_revision: 0 });

/** Saves a rule with other values and returns it with the entry of the change. */
export async function save(channel: Channel, rule: Json, choices: Json[], values: Json = {}, by: Person = channel): Promise<Json> {
  const saved = await call(channel, "PUT", `/rules/${String(rule.id)}`, { ...ruleBody(choices, { event_type: rule.event_type,
    ...values }), ...identity(rule) }, by);
  return { ...saved, seq: await lastSeq(channel) };
}

export async function remove(channel: Channel, path: string, row: Json, by: Person = channel): Promise<number> {
  await call(channel, "DELETE", `${path}/${String(row.id)}`, identity(row), by);
  return lastSeq(channel);
}

export async function insertEntry(channel: Channel, values: Json = {}): Promise<number> {
  const entry = { at: Date.now(), action: "delete", kind: "user", login: "beispiel", ...values };
  const [row] = await sql(channel, `INSERT INTO change_entry (at, expires_at, actor_kind, actor_id, actor_login, actor_role, action)
    VALUES (?, ?, 'user', '77', ?, 'owner', ?) RETURNING seq`, entry.at, Date.now() + CHANGE_RETENTION_MS, entry.login, entry.action);
  return row!.seq as number;
}

export async function insertElement(channel: Channel, seq: number, values: Json): Promise<void> {
  await sql(channel, `INSERT INTO change_element (seq, element_kind, element_key, element_name, summary, refs, removed, state_version,
    before, after_print, source_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, seq, values.kind, values.key, values.name ?? values.key,
  JSON.stringify(values.summary ?? {}), values.refs ? JSON.stringify(values.refs) : null,
  values.removed ? JSON.stringify(values.removed) : null, values.state_version === undefined ? 17 : values.state_version,
  values.before === undefined ? null : typeof values.before === "string" ? values.before : JSON.stringify(values.before),
  values.after_print ?? null, values.source_seq ?? null);
}

/** Puts the elements of several entries into the first one, as one common deletion writes them. */
export async function merge(channel: Channel, into: number, ...others: number[]): Promise<void> {
  for (const seq of others) {
    await sql(channel, "UPDATE change_element SET seq = ? WHERE seq = ?", into, seq);
    await sql(channel, "DELETE FROM change_entry WHERE seq = ?", seq);
  }
}

/** Connects an overlay that gets the alerts of the channel. */
export async function openOverlay(channel: Channel): Promise<{ socket: WebSocket; messages: Json[]; isClosed: () => boolean }> {
  const { overlay: generation } = await channel.rpc.getLinkGenerations!() as { overlay: number };
  const token = await signLink(testEnv.LINK_KEY!, channel.id, "o", generation);
  const response = await env.CHANNEL.getByName(channel.id).fetch(new Request("https://alertwerk.test/ws?r=overlay",
    { headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` } }));
  const socket = response.webSocket!;
  const messages: Json[] = [];
  let isClosed = false;
  socket.accept();
  sockets.add(socket);
  socket.addEventListener("message", (message) => { messages.push(JSON.parse(String(message.data)) as Json); });
  socket.addEventListener("close", () => { isClosed = true; });
  socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
  await vi.waitFor(async () => expect(await channel.rpc.ownerHelloAtForTest!("overlay")).toBeGreaterThan(0));
  return { socket, messages, isClosed: () => isClosed };
}

async function suspendActiveChannels(): Promise<void> {
  for (const channel of await directory().allChannels()) {
    if (channel.status === "active") await directory().setStatus(channel.channelId, "suspended");
  }
}

/** Call it once per file: one active channel at a time, and nothing is left running. */
export function manageChannels(): void {
  beforeEach(suspendActiveChannels);
  afterEach(async () => {
    vi.restoreAllMocks();
    await suspendActiveChannels();
    await cleanupWorkerTestEnvironment(stubs, new Set(), sockets);
  });
}
