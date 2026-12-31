import { env, runInDurableObject } from "cloudflare:test";
import { expect, vi } from "vitest";
import type { DeliveryOverlay } from "../../src/channel/delivery";
import { signLink } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import type { WorkerEnvironment } from "../../src/index";
import type { ChangeActor } from "../../src/shared/changes";
import type { AlertDocument, ScenePlace } from "../../src/shared/types";
import { actorHeaders } from "./actor";
import { alertInFirstScene } from "./first-scene";
import { EXACT, imageLayer, mediaDocument, videoLayer, type AlertMessage } from "./personal-media-fixtures";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, holdFetchRequest, type ChannelAlarmStub } from "./test-lifecycle";

// A channel with pages in one or more scenes, for tests of the delivery of an alert.

interface FetchFixture { path?: string; bodyIncludes?: string; status?: number; body?: unknown;
  headers?: Record<string, string> }

interface StageChannel {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  drainBackgroundWorkForTest(): Promise<void>;
  getLinkGenerations(): Promise<{ overlay: number; goal: number }>;
  ownerHelloAtForTest(role: "overlay" | "goal"): Promise<number | null>;
  setAutoResponseFreshnessForTest(helloAt: number, fresh: boolean): Promise<void>;
  setDeliveryOverlaysForTest(overlays: DeliveryOverlay[] | null): Promise<void>;
  setSocketOverlayForTest(helloAt: number, overlay: string): Promise<void>;
  ingest(type: string, version: string, id: string, at: number, event: Record<string, unknown>,
    options?: Record<string, unknown>): Promise<string>;
  processQueuedAlertForTest(now?: number): Promise<void>;
  advanceDueTransitionsForTest(now: number): Promise<void>;
  setAlarmSuppressionForTest(suppress: boolean): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
  processTopfiForTest(now?: number): Promise<void>;
  eventByMessageIdForTest(id: string): Promise<Record<string, unknown> | null>;
  insertMediaForTest(kind: "video" | "image", name: string, durationMs?: number | null): Promise<number>;
  setLegacyRuleActionsForTest(ruleId: number, alwaysActions: unknown[], choices?: unknown[]): Promise<void>;
  setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
  runFxForTest(now?: number): Promise<void>;
  setFetchFixturesForTest(responses: FetchFixture[]): Promise<void>;
  setTopfiSecret(value: { overlay_url: string; api_url: string; api_key: string }, actor: ChangeActor): Promise<{ ok: boolean }>;
}

export interface Page {
  socket: WebSocket;
  /** Finds the socket of the page in the object. */
  helloAt: number;
  messages: Array<Record<string, unknown>>;
  /** The alerts as they arrived, as text. */
  packets: string[];
  alerts(): AlertMessage[];
}

interface SocketHandlers {
  webSocketMessage(socket: WebSocket, message: string): void;
  webSocketError(socket: WebSocket): void;
}

export interface Attachment { helloAt: number; ownerGen: number; overlay?: string; prefetchKey?: string }

export const CAPS = ["trim", "after_voice", "voice_parts"];
export const IRL_TOKEN = "irl-token";
export const IRL_PLACE: ScenePlace = { scene: { w: 1280, h: 720 }, x: 5, y: 60, sw: 30 };
export const MAIN: DeliveryOverlay = { key: "main", view: null };
export const IRL: DeliveryOverlay = { key: "irl", view: { place: IRL_PLACE, mediaToken: IRL_TOKEN } };
export const FRAME = { w: 800, h: 600, x: 12.5, y: 20, sw: 40 };

const channelStubs = new Set<ChannelAlarmStub>();
const testSockets = new Set<WebSocket>();

/** For `afterEach` of every file that uses `setup`. */
export const cleanupDeliveryTests = (): Promise<void> =>
  cleanupWorkerTestEnvironment(channelStubs, new Set(), testSockets);

/** Answer of the speech service for exactly this text, 4 bytes per millisecond. */
const speech = (text: string, ms: number): FetchFixture =>
  ({ bodyIncludes: JSON.stringify({ text }), body: { audioContent: btoa("x".repeat(ms * 4)) } });
/** Announcement and message as two parts, and as one audio for pages without `voice_parts`. */
const speechAnswers = (): FetchFixture[] =>
  [speech("Danke", 3_000), speech("Hallo zusammen!", 5_000), speech("Danke Hallo zusammen!", 8_000)];

/** Channel without an open page. The rule plays an alert with place, image, trimmed video, sound and an order of speech. */
export async function setup(options: { ordered?: boolean; overlays?: DeliveryOverlay[] } = {}) {
  const channelId = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(channelId);
  channelStubs.add(stub as unknown as ChannelAlarmStub);
  const instance = stub as unknown as StageChannel;
  await instance.suppressAlarmsForTest(true);
  await instance.activate(channelId);
  await instance.setDeliveryOverlaysForTest(options.overlays ?? [MAIN, IRL]);
  const { overlay: generation } = await instance.getLinkGenerations();
  const token = await signLink((env as unknown as WorkerEnvironment).LINK_KEY!, channelId, "o", generation);

  const attachments = (): Promise<Attachment[]> => runInDurableObject(stub, (_instance, state) =>
    state.getWebSockets("overlay").map((socket) => socket.deserializeAttachment() as Attachment));
  const sayHello = async (page: Pick<Page, "socket" | "helloAt">, caps: string[] | null = CAPS): Promise<number> => {
    const before = Math.max(0, ...(await attachments()).map(({ helloAt }) => helloAt));
    page.socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, ...(caps ? { caps } : {}) }));
    let helloAt = 0;
    await vi.waitFor(async () => {
      helloAt = Math.max(0, ...(await attachments()).map((attachment) => attachment.helloAt));
      expect(helloAt).toBeGreaterThan(before);
    });
    page.helloAt = helloAt;
    return helloAt;
  };
  /** Opens a page of a scene; it becomes the page of its scene. */
  const connect = async (overlay = "main", caps: string[] | null = CAPS): Promise<Page> => {
    const upgrade = await instance.fetch(new Request("https://alertwerk.test/ws?r=overlay", {
      headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` }
    }));
    expect(upgrade.status).toBe(101);
    const socket = (upgrade as Response & { webSocket: WebSocket }).webSocket;
    const messages: Page["messages"] = [];
    const packets: string[] = [];
    socket.accept();
    testSockets.add(socket);
    socket.addEventListener("message", (message) => {
      const text = String(message.data);
      if (text === "pong") { messages.push({ t: "pong" }); return; }
      const value = JSON.parse(text) as { t: string };
      messages.push(value);
      if (value.t === "alert") packets.push(text);
    });
    const page: Page = { socket, helloAt: 0, messages, packets,
      alerts: () => messages.filter((message) => message.t === "alert") as unknown as AlertMessage[] };
    await sayHello(page, caps);
    if (overlay !== "main") await instance.setSocketOverlayForTest(page.helloAt, overlay);
    return page;
  };
  /** Everything sent so far has arrived: the pong travels behind it on the same socket. */
  const settle = async (...pages: Page[]): Promise<void> => {
    await instance.drainBackgroundWorkForTest();
    for (const page of pages) {
      const pongs = () => page.messages.filter((message) => message.t === "pong").length;
      const before = pongs();
      page.socket.send("ping");
      await vi.waitFor(() => expect(pongs()).toBe(before + 1));
    }
  };

  const request = async (path: string, method: string, body: unknown, status: number): Promise<Record<string, unknown>> => {
    const response = await instance.fetch(new Request(`https://channel.internal${path}`, { method,
      headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(body) }));
    expect(response.status, await response.clone().text()).toBe(status);
    return status === 204 ? {} : await response.json() as Record<string, unknown>;
  };
  const video = await instance.insertMediaForTest("video", "clip", 12_000);
  await request(`/media/${String(video)}`, "PATCH", { trim_start_ms: 2_000, trim_end_ms: 8_000 }, 200);
  const image = await instance.insertMediaForTest("image", "bild");
  const sound = await instance.insertMediaForTest("video", "ton", 1_000);
  await runInDurableObject(stub, (_instance, state) => {
    state.storage.sql.exec("UPDATE media SET kind = 'audio' WHERE id = ?", sound);
  });
  const base = mediaDocument([videoLayer(video, { audio: true }), imageLayer(image)],
    { duration: EXACT, frame: FRAME, sound_media_id: sound });
  const doc: AlertDocument = { ...base, tts: { ...base.tts, enabled: options.ordered === true, text: "Danke",
    read_user_text: true, order: { announcement: "before", message: "after" } } };
  const alertId = (await request("/alerts", "POST", { name: "Ziele", doc, expected_revision: 0 }, 201)).id as number;
  await alertInFirstScene(channelId, { id: alertId });
  const ruleId = await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec<{ id: number }>(
    "SELECT id FROM rule WHERE event_type = 'channel.cheer' AND is_fallback = 1").one().id);
  const setAction = (action: unknown): Promise<void> =>
    instance.setLegacyRuleActionsForTest(ruleId, [], [{ weight_pct: 100, actions: [action] }]);
  await setAction({ type: "alert", alert_id: alertId });
  await instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
  await instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [] } }, ...speechAnswers()]);

  const row = async (id: string): Promise<Record<string, unknown>> => (await instance.eventByMessageIdForTest(id))!;
  const render = async (id: string) => JSON.parse(String((await row(id)).render)) as Record<string, unknown>;
  const enqueue = async (id: string, isTest = true): Promise<void> => {
    expect(await instance.ingest("channel.cheer", "1", id, Date.now(),
      fixtureFor("channel.cheer", { broadcasterId: channelId, actorId: uniqueTwitchId() }), { isTest })).toBe("accepted");
  };
  const deliver = async (...pages: Page[]): Promise<void> => {
    await instance.processQueuedAlertForTest();
    await settle(...pages);
  };
  /** Starts the preparation and stops it at the network; `finish` lets it go on to the end. */
  const prepare = async (id: string) => {
    await enqueue(id);
    const held = await holdFetchRequest(instance, "/helix/users");
    const processing = instance.processQueuedAlertForTest();
    await held.reached();
    expect(await row(id)).toMatchObject({ status: "playing", phase: "prep" });
    return { finish: async (...pages: Page[]): Promise<void> => {
      await held.release();
      await processing;
      await settle(...pages);
    } };
  };
  const close = async (page: Page): Promise<void> => {
    const open = (await attachments()).length;
    page.socket.close(1000, "gone");
    await vi.waitFor(async () => expect(await attachments()).toHaveLength(open - 1));
  };
  /** Calls a handler of the object with the socket of the page, so its effect is there when this returns. */
  const inObject = async (page: Page, run: (object: SocketHandlers, socket: WebSocket) => void): Promise<void> => {
    await runInDurableObject(stub, (object, state) => {
      const socket = state.getWebSockets("overlay").find((candidate) =>
        (candidate.deserializeAttachment() as Attachment).helloAt === page.helloAt);
      if (!socket) throw new Error("page_socket_missing");
      run(object as unknown as SocketHandlers, socket);
    });
    await instance.drainBackgroundWorkForTest();
  };
  /** A page reports on an alert, not necessarily one it got itself. */
  const report = (page: Page, t: "started" | "done", { id, delivery_id }: AlertMessage, reason = "ok"): Promise<void> =>
    inObject(page, (object, socket) => object.webSocketMessage(socket,
      JSON.stringify({ t, id, delivery_id, ...(t === "done" ? { reason } : {}) })));
  /** The connection of a page breaks. */
  const breakOff = (page: Page, how: "close" | "error"): Promise<void> => how === "close" ? close(page)
    : inObject(page, (object, socket) => object.webSocketError(socket));
  /** Two pages, one alert on both of them and one that waits. */
  const playing = async (isTest = true) => {
    const main = await connect();
    const irl = await connect("irl");
    await enqueue("current", isTest);
    await enqueue("next", isTest);
    await deliver(main, irl);
    expect([main.packets.length, irl.packets.length]).toEqual([1, 1]);
    return { main, irl, alert: main.alerts()[0]! };
  };
  /** The stage is taken: nothing is sent, and the row still holds its deadline. */
  const expectTaken = async (...pages: Page[]): Promise<void> => {
    const before = pages.map((page) => page.packets.length);
    await deliver(...pages);
    expect(pages.map((page) => page.packets.length)).toEqual(before);
    expect((await row("current")).deadline_at).toEqual(expect.any(Number));
    expect(await row("next")).toMatchObject({ status: "queued" });
  };
  /** The stage is free: the row has let go of it, and the waiting alert goes to exactly these pages. */
  const expectFree = async (...pages: Page[]): Promise<void> => {
    expect((await row("current")).deadline_at).toBeNull();
    await deliver(...pages);
    const seq = String((await row("next")).seq);
    const alerts = pages.map((page) => page.alerts().at(-1));
    expect(alerts.map((alert) => alert?.id)).toEqual(pages.map(() => seq));
    expect(new Set(alerts.map((alert) => alert?.delivery_id)).size).toBe(1);
  };
  /** Ends the current alert at its deadline, and not before. */
  const passDeadline = async (): Promise<void> => {
    const deadlineAt = Number((await row("current")).deadline_at);
    await instance.advanceDueTransitionsForTest(deadlineAt - 1);
    expect((await row("current")).deadline_at).toBe(deadlineAt);
    await instance.advanceDueTransitionsForTest(deadlineAt);
  };
  return { channelId, stub, instance, alertId, attachments, sayHello, connect, settle, request, setAction, row, render, enqueue,
    deliver, prepare, close, report, breakOff, playing, expectTaken, expectFree, passDeadline, ruleId, mainToken: token };
}
