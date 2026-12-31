import { env, runInDurableObject } from "cloudflare:test";
import { expect, vi } from "vitest";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { signLink } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import type { WorkerEnvironment } from "../../src/index";
import type { ChangeActor } from "../../src/shared/changes";
import type { AlertDocument, ImageLayer, ResolvedScene, VideoLayer } from "../../src/shared/types";
import { actorHeaders, testActor } from "./actor";
import { alertInFirstScene } from "./first-scene";
import { putBack } from "./put-back";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface FetchFixture { path?: string; bodyIncludes?: string; status?: number; body?: unknown;
  headers?: Record<string, string> }

export interface PersonalMediaChannel extends ChannelAlarmStub {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  getLinkGenerations(): Promise<{ overlay: number; goal: number }>;
  ownerHelloAtForTest(role: "overlay" | "goal"): Promise<number | null>;
  ingest(type: string, version: string, id: string, at: number, event: Record<string, unknown>,
    options?: Record<string, unknown>): Promise<string>;
  processQueuedAlertForTest(now?: number): Promise<void>;
  processTopfiForTest(now?: number): Promise<void>;
  runFxForTest(now?: number): Promise<void>;
  eventByMessageIdForTest(id: string): Promise<Record<string, unknown> | null>;
  insertMediaForTest(kind: "video" | "image", name: string, durationMs?: number | null): Promise<number>;
  alertMediaStateForTest(alertId: number): Promise<Record<string, unknown>>;
  setAlertMediaStateForTest(alertId: number, lastId: number | null, nextId: number | null): Promise<void>;
  setAlertDocRawForTest(alertId: number, doc: string): Promise<void>;
  setMediaRandomForTest(values: number[]): Promise<void>;
  setBlocklistedUserForTest(userId: string, blocked: boolean): Promise<void>;
  setEventPayloadForTest(messageId: string, payload: unknown): Promise<void>;
  setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
  setFetchFixturesForTest(responses: FetchFixture[]): Promise<void>;
  fetchCallsForTest(): Promise<Array<{ url: string; method: string; body: string }>>;
  setTopfiSecret(value: { overlay_url: string; api_url: string; api_key: string }, actor: ChangeActor): Promise<{ ok: boolean }>;
}

export interface AlertMessage { id: string; delivery_id: string; deadline_ms: number; scene: ResolvedScene }

const channelStubs = new Set<ChannelAlarmStub>();
const testSockets = new Set<WebSocket>();

export const cleanupPersonalMedia = (): Promise<void> =>
  cleanupWorkerTestEnvironment(channelStubs, new Set(), testSockets);

export const EXACT: AlertDocument["duration"] = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };

export function videoLayer(mediaId: number, patch: Partial<VideoLayer> = {}): VideoLayer {
  return { id: "clip", type: "video", name: "Clip", media_id: mediaId, audio: false, loop: false, fit: "cover",
    x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: still, exit: still, states: ["normal", "neutral"], ...patch };
}

export function imageLayer(mediaId: number, patch: Partial<ImageLayer> = {}): ImageLayer {
  return { id: "image", type: "image", name: "Bild", media_id: mediaId, fit: "cover", x: 0, y: 0, w: 50, h: 50, z: 1,
    opacity: 1, enter: still, exit: still, states: ["normal", "neutral"], ...patch };
}

export function mediaDocument(layers: Array<VideoLayer | ImageLayer>, patch: Partial<AlertDocument> = {}): AlertDocument {
  const doc = createStandardAlertDocument();
  return { ...doc, layers: [...doc.layers, ...layers], ...patch };
}

export const mediaUrl = (alert: AlertMessage, layerId = "clip"): string | undefined =>
  alert.scene.layers.find((layer) => layer.id === layerId)?.media?.url;

export const person = (userId: string, mediaIds: number[]) =>
  ({ user_id: userId, login: `person_${userId.slice(0, 4)}`, display_name: `Person_${userId.slice(0, 4)}`, media_ids: mediaIds });

async function openOverlay(instance: PersonalMediaChannel, channelId: string, caps: string[]) {
  const { overlay: generation } = await instance.getLinkGenerations();
  const token = await signLink((env as unknown as WorkerEnvironment).LINK_KEY!, channelId, "o", generation);
  const response = await instance.fetch(new Request("https://alertwerk.test/ws?r=overlay", {
    headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` } }));
  expect(response.status).toBe(101);
  const socket = (response as Response & { webSocket: WebSocket }).webSocket;
  const messages: Array<Record<string, unknown>> = [];
  socket.accept();
  testSockets.add(socket);
  socket.addEventListener("message", (message) => {
    messages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
  });
  const before = await instance.ownerHelloAtForTest("overlay") ?? 0;
  socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, caps }));
  await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(before));
  return { socket, messages,
    alerts: () => messages.filter((message) => message.t === "alert") as unknown as AlertMessage[] };
}

export type Overlay = Awaited<ReturnType<typeof openOverlay>>;

const CAPS = ["trim", "after_voice", "voice_parts"];

/** Kanal mit Overlay. `activate` ersetzt die Aktivierung, etwa durch die über das Verzeichnis. */
export async function setupPersonalMedia(options: { activate?: (channelId: string) => Promise<void> } = {}) {
  const channelId = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(channelId);
  const instance = stub as unknown as PersonalMediaChannel;
  channelStubs.add(instance);
  await instance.suppressAlarmsForTest(true);
  if (options.activate) await options.activate(channelId);
  else await instance.activate(channelId);
  await instance.suppressAlarmsForTest(true);
  const overlay = await openOverlay(instance, channelId, CAPS);

  const sql = <T extends Record<string, SqlStorageValue>>(query: string, ...bindings: SqlStorageValue[]): Promise<T[]> =>
    runInDurableObject(stub, (_instance, state) => state.storage.sql.exec<T>(query, ...bindings).toArray());
  const request = async (path: string, method: string, body: unknown, status: number): Promise<Record<string, unknown>> => {
    const response = await instance.fetch(new Request(`https://channel.internal${path}`, { method,
      headers: { ...actorHeaders(), "content-type": "application/json" },
      ...(method === "GET" ? {} : { body: JSON.stringify(body) }) }));
    expect(response.status, await response.clone().text()).toBe(status);
    return await response.json() as Record<string, unknown>;
  };
  const video = (name: string, durationMs = 5_000): Promise<number> => instance.insertMediaForTest("video", name, durationMs);
  const image = (name: string): Promise<number> => instance.insertMediaForTest("image", name);
  const trash = (id: number, deleted = true): Promise<unknown> =>
    sql("UPDATE media SET pending_deletion = ? WHERE id = ?", deleted ? 1 : 0, id);
  const createAlert = async (doc: AlertDocument): Promise<number> => (await alertInFirstScene(channelId, await request("/alerts", "POST",
    { name: `Alert ${crypto.randomUUID()}`, doc, expected_revision: 0 }, 201))).id as number;
  /** Sub-Regel mit Personentabelle, oben in der Liste; ohne `people` eine Regel ohne Tabelle. */
  const addRule = async (actions: unknown[], people: Array<ReturnType<typeof person>> | null,
    patch: Record<string, unknown> = {}, more: unknown[] = []): Promise<number> => (await request("/rules", "POST", {
    event_type: "alertwerk.sub", name: "Persönlich", enabled: true, priority: 0,
    conditions: { v: 1, all: [...(people ? [{ field: "twitch.user_id", op: "personal_media", value: { people } }] : []), ...more] },
    text_override: null, cooldown_s: 0, cooldown_scope: "rule", always_actions: [],
    choices: [{ weight_pct: 100, actions }], expected_revision: 0, ...patch }, 201)).id as number;

  const enqueue = async (id: string, userId = "1001", patch: Record<string, unknown> = {}): Promise<void> => {
    expect(await instance.ingest("channel.subscribe", "1", id, Date.now(), {
      ...fixtureFor("channel.subscribe", { broadcasterId: channelId, actorId: userId }), ...patch
    }, { isTest: true, runFx: true })).toBe("accepted");
  };
  const row = async (id: string): Promise<Record<string, unknown>> => (await instance.eventByMessageIdForTest(id))!;
  const plan = async (id: string) => JSON.parse(String((await row(id)).plan)) as Record<string, unknown>;
  const render = async (id: string) => JSON.parse(String((await row(id)).render)) as Record<string, unknown>;
  const patchPlan = (id: string, path: string, value: unknown): Promise<unknown> =>
    sql("UPDATE event SET plan = json_set(plan, ?, json(?)) WHERE message_id = ?", path, JSON.stringify(value), id);
  /** Stellt den Kopf der Warteschlange zu, oder was `process` auf die Bühne bringt. */
  const deliver = async (target: Overlay = overlay, process = () => instance.processQueuedAlertForTest()): Promise<AlertMessage> => {
    const before = target.alerts().length;
    await process();
    await vi.waitFor(() => expect(target.alerts()).toHaveLength(before + 1));
    return target.alerts().at(-1)!;
  };
  const finish = async (id: string, alert: AlertMessage, target: Overlay = overlay): Promise<void> => {
    target.socket.send(JSON.stringify({ t: "started", id: alert.id, delivery_id: alert.delivery_id }));
    target.socket.send(JSON.stringify({ t: "done", id: alert.id, delivery_id: alert.delivery_id, reason: "ok" }));
    await vi.waitFor(async () => expect(await row(id)).toMatchObject({ status: "done" }));
  };
  const play = async (id: string, userId?: string): Promise<AlertMessage> => {
    await enqueue(id, userId);
    const alert = await deliver();
    await finish(id, alert);
    return alert;
  };
  /** Verbindliche Wahl des Ereignisses im Plan. */
  const chosen = async (id: string): Promise<number | undefined> =>
    ((await plan(id)).personal_media as { choice?: { media_id: number } } | undefined)?.choice?.media_id;
  /** Inhalt von `personal_media_last`, `null` ohne Eintrag. */
  const lastPlayed = async (): Promise<unknown> => {
    const [stored] = await sql<{ value: string }>("SELECT value FROM kv WHERE key = 'personal_media_last'");
    return stored ? JSON.parse(stored.value) as unknown : null;
  };
  const setLastPlayed = (value: string): Promise<unknown> => sql(
    "INSERT INTO kv (key, value) VALUES ('personal_media_last', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", value);
  const replay = async (id: string): Promise<{ id: string; alert: AlertMessage }> => {
    const { message_id: replayId } = await request(`/events/${String((await row(id)).seq)}/replay`, "POST", {}, 202) as
      { message_id: string };
    const alert = await deliver();
    await finish(replayId, alert);
    return { id: replayId, alert };
  };
  /** Legt das Ereignis zurück in die Warteschlange und öffnet eine neue Overlay-Seite. */
  const reconnect = async (id: string): Promise<Overlay> => {
    await putBack(stub, id, { sentBefore: false });
    return openOverlay(instance, channelId, CAPS);
  };
  const openSecond = (): Promise<Overlay> => openOverlay(instance, channelId, CAPS);
  /** Richtet Topfi ein; danach beantworten `responses` die Anfragen. */
  const useTopfi = async (responses: FetchFixture[]): Promise<void> => {
    expect(await instance.setTopfiSecret({ overlay_url: "https://topfi.example/widget#key=fixture-widget-key",
      api_url: "https://topfi.example", api_key: `api-${crypto.randomUUID()}` }, testActor)).toMatchObject({ ok: true });
    await request("/topfi", "PUT", { enabled: true }, 200);
    await instance.setFetchFixturesForTest([{ path: "/api/v1/status", body: { ready: true, reason: null, busy: false,
      current_job: null, budget: { available: true } } }, ...responses]);
  };
  return { channelId, stub, instance, overlay, sql, request, video, image, trash, createAlert, addRule, enqueue, row, plan,
    render, patchPlan, deliver, finish, play, chosen, lastPlayed, setLastPlayed, replay, reconnect, openSecond, useTopfi };
}

export type PersonalMediaFixture = Awaited<ReturnType<typeof setupPersonalMedia>>;

/**
 * Alert mit eigenen Videos `own-a` und `own-b`, als Medienliste oder ohne sie nur mit `own-a`, dazu die Regel, die
 * `1001` und `1002` die Videos `a` und `b` zuordnet.
 */
export async function personalAlert(test: PersonalMediaFixture, options: { list?: boolean; doc?: Partial<AlertDocument>;
  layer?: Partial<VideoLayer>; durations?: number[] } = {}) {
  const own = [await test.video("own-a"), await test.video("own-b")];
  const videos: number[] = [];
  for (const [index, ms] of (options.durations ?? [5_000, 5_000]).entries()) {
    videos.push(await test.video("abcdef"[index]!, ms));
  }
  const layer = videoLayer(own[0]!, { ...(options.list ? { media_list: { ids: own } } : {}), ...options.layer });
  const alertId = await test.createAlert(mediaDocument([layer], options.doc));
  const ruleId = await test.addRule([{ type: "alert", alert_id: alertId }], [person("1001", videos), person("1002", videos)]);
  return { alertId, ruleId, own, videos, layer };
}
