import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareAlertSpeech, type AlertSpeechRequest } from "../../src/channel/alert-speech";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { signLink } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import type { WorkerEnvironment } from "../../src/index";
import type { ChangeActor } from "../../src/shared/changes";
import type { AlertDocument, ResolvedScene, VideoLayer, VoiceOrder, VoicePosition } from "../../src/shared/types";
import { voicePartsNext, type VoicePartsState } from "../../src/shared/voice-parts-run";
import { actorHeaders, testActor } from "./actor";
import { serviceAccount } from "./google-account";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface FetchFixture { path?: string; bodyIncludes?: string; status?: number; body?: unknown; delayMs?: number }

interface StageChannel {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  getLinkGenerations(): Promise<{ overlay: number; goal: number }>;
  rotateLink(role: "overlay" | "goal", actor: ChangeActor): Promise<number | string | null>;
  ownerHelloAtForTest(role: "overlay" | "goal"): Promise<number | null>;
  ingest(type: string, version: string, id: string, at: number, event: Record<string, unknown>,
    options?: Record<string, unknown>): Promise<string>;
  processQueuedAlertForTest(now?: number): Promise<void>;
  processTopfiForTest(now?: number): Promise<void>;
  eventByMessageIdForTest(id: string): Promise<Record<string, unknown> | null>;
  insertMediaForTest(kind: "video" | "image", name: string, durationMs?: number | null): Promise<number>;
  setAlertDocRawForTest(alertId: number, doc: string): Promise<void>;
  setStoredRenderFxForTest(messageId: string, fx: unknown[]): Promise<void>;
  runAlarmForTest(deadlineMs?: number): Promise<void>;
  runFxForTest(now?: number): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
  listCounters(): Promise<Array<Record<string, unknown>>>;
  alertMediaStateForTest(alertId: number): Promise<Record<string, unknown>>;
  setBlockTermsForTest(terms: string[]): Promise<void>;
  setLegacyRuleActionsForTest(ruleId: number, alwaysActions: unknown[], choices?: unknown[]): Promise<void>;
  setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
  /** Leert auch das Protokoll der Anfragen, s. `spoken`. */
  setFetchFixturesForTest(responses: FetchFixture[]): Promise<void>;
  fetchCallsForTest(): Promise<Array<{ url: string; headers: Record<string, string>; body: string }>>;
}

interface TickFetchBudget { requestCount: number; activeConnections: number; connectionWaiters: Array<() => void> }

interface AlertMessage { id: string; delivery_id: string; deadline_ms: number; scene: ResolvedScene }

type EventType = Parameters<typeof fixtureFor>[0];

const SPEECH_MS = 5_000;
const CAPS = ["trim", "after_voice", "voice_parts"];
const OLD_CAPS = ["trim", "after_voice"];
const AFTER: VoiceOrder = { announcement: "after", message: "after" };
const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
const channelStubs = new Set<ChannelAlarmStub>();
const testSockets = new Set<WebSocket>();

afterEach(async () => cleanupWorkerTestEnvironment(channelStubs, new Set(), testSockets));

/** Die Antwort des Sprachdienstes trägt 4 Bytes je Millisekunde und reicht für eine Synthese. */
const audio = (patch: FetchFixture = {}): FetchFixture =>
  ({ body: { audioContent: btoa("x".repeat(SPEECH_MS * 4)) }, ...patch });

const ANNOUNCEMENT = "Danke", MESSAGE = "Fixture message";
const ANNOUNCEMENT_MS = 3_000, MESSAGE_MS = 5_000;

/** Antwort nur für genau diesen Text. Zwei Anfragen starten gleichzeitig, ihre Reihenfolge ist nicht zugesichert. */
const speech = (text: string, ms: number, patch: FetchFixture = {}): FetchFixture =>
  ({ bodyIncludes: JSON.stringify({ text }), body: { audioContent: btoa("x".repeat(ms * 4)) }, ...patch });
const announcementAudio = (patch?: FetchFixture) => speech(ANNOUNCEMENT, ANNOUNCEMENT_MS, patch);
const messageAudio = (patch?: FetchFixture) => speech(MESSAGE, MESSAGE_MS, patch);
const login = (patch: FetchFixture = {}): FetchFixture =>
  ({ path: "/token", body: { access_token: "fixture-token", expires_in: 3600 }, ...patch });
/** Ansage und Nachricht in einem Audio, für Seiten ohne `voice_parts`. */
const joinedAudio = (patch?: FetchFixture) => speech(`${ANNOUNCEMENT} ${MESSAGE}`, ANNOUNCEMENT_MS + MESSAGE_MS, patch);

/** Startfall: Video von 12 s, danach Ansage „Danke“ und die Nachricht. */
function voiceDocument(mediaId: number, tts: Partial<AlertDocument["tts"]> = {}): AlertDocument {
  const doc = createStandardAlertDocument();
  const clip: VideoLayer = { id: "clip", type: "video", name: "Clip", media_id: mediaId, audio: true, loop: false,
    fit: "cover", x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: still, exit: still, states: ["normal"] };
  return { ...doc, duration: { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true },
    tts: { ...doc.tts, enabled: true, text: "Danke", read_user_text: true, order: AFTER, ...tts },
    layers: [...doc.layers, clip] };
}

async function setup(options: { trimmed?: boolean; caps?: string[]; tts?: Partial<AlertDocument["tts"]>; videoMs?: number } = {}) {
  const channelId = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(channelId);
  channelStubs.add(stub as unknown as ChannelAlarmStub);
  const instance = stub as unknown as StageChannel;
  await instance.suppressAlarmsForTest(true);
  await instance.activate(channelId);
  const alerts: AlertMessage[] = [];
  let socket!: WebSocket;
  let token = "";
  const hello = async (target: WebSocket, caps: string[]): Promise<void> => {
    const before = await instance.ownerHelloAtForTest("overlay") ?? 0;
    target.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, caps }));
    await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(before));
  };
  /** Öffnet eine Overlay-Seite mit dem aktuellen Link; sie wird Besitzer. */
  const connect = async (caps: string[]): Promise<void> => {
    const { overlay: generation } = await instance.getLinkGenerations();
    token = await signLink((env as unknown as WorkerEnvironment).LINK_KEY!, channelId, "o", generation);
    const upgrade = await instance.fetch(new Request("https://alertwerk.test/ws?r=overlay", {
      headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` }
    }));
    expect(upgrade.status).toBe(101);
    const opened = (upgrade as Response & { webSocket: WebSocket }).webSocket;
    opened.accept();
    testSockets.add(opened);
    opened.addEventListener("message", (message) => {
      const value = JSON.parse(String(message.data)) as { t: string };
      if (value.t === "alert") alerts.push(value as unknown as AlertMessage);
    });
    await hello(opened, caps);
    socket = opened;
  };
  await connect(options.caps ?? CAPS);

  const request = async (path: string, method: string, body: unknown, status: number): Promise<Record<string, unknown>> => {
    const response = await instance.fetch(new Request(`https://channel.internal${path}`, { method,
      headers: { ...actorHeaders(), "content-type": "application/json" },
      ...(method === "GET" ? {} : { body: JSON.stringify(body) }) }));
    expect(response.status, await response.clone().text()).toBe(status);
    return await response.json() as Record<string, unknown>;
  };
  const mediaId = await instance.insertMediaForTest("video", "clip", options.videoMs ?? 12_000);
  if (options.trimmed) await request(`/media/${String(mediaId)}`, "PATCH", { trim_start_ms: 2_000, trim_end_ms: 8_000 }, 200);
  const alertId = (await request("/alerts", "POST",
    { name: "Startfall", doc: voiceDocument(mediaId, options.tts), expected_revision: 0 }, 201)).id as number;
  const ruleId = await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec<{ id: number }>(
    "SELECT id FROM rule WHERE event_type = 'channel.cheer' AND is_fallback = 1").one().id);
  const setAction = (...actions: unknown[]): Promise<void> =>
    instance.setLegacyRuleActionsForTest(ruleId, [], [{ weight_pct: 100, actions }]);
  await setAction({ type: "alert", alert_id: alertId });
  await instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
  await instance.setFetchFixturesForTest([audio()]);

  const row = async (id: string): Promise<Record<string, unknown>> => (await instance.eventByMessageIdForTest(id))!;
  const render = async (id: string): Promise<Record<string, unknown>> =>
    JSON.parse(String((await row(id)).render)) as Record<string, unknown>;
  const enqueue = async (id: string, type: EventType = "channel.cheer", event: Record<string, unknown> = {},
    extra: Record<string, unknown> = {}): Promise<void> => {
    const fixture = fixtureFor(type, { broadcasterId: channelId, actorId: "viewer-fixture" }) as Record<string, unknown>;
    expect(await instance.ingest(type, type === "channel.follow" ? "2" : "1", id, Date.now(), { ...fixture, ...event },
      { isTest: true, ...extra })).toBe("accepted");
  };
  /** Wartet auf den Alert, den `process` auf die Bühne bringt, und meldet ihn als gespielt. */
  const played = async (id: string, process = () => instance.processQueuedAlertForTest()): Promise<AlertMessage> => {
    const before = alerts.length;
    await process();
    await vi.waitFor(() => expect(alerts).toHaveLength(before + 1));
    const alert = alerts.at(-1)!;
    socket.send(JSON.stringify({ t: "started", id: alert.id, delivery_id: alert.delivery_id }));
    socket.send(JSON.stringify({ t: "done", id: alert.id, delivery_id: alert.delivery_id, reason: "ok" }));
    await vi.waitFor(async () => expect(await row(id)).toMatchObject({ status: "done" }));
    return alert;
  };
  const play = async (id: string, type?: EventType, event?: Record<string, unknown>): Promise<AlertMessage> => {
    await enqueue(id, type, event, type && type !== "channel.cheer" ? { forceAlertId: alertId } : {});
    return await played(id);
  };
  const replay = async (id: string): Promise<{ alert: AlertMessage; id: string }> => {
    const { message_id: replayId } = await request(`/events/${String((await row(id)).seq)}/replay`, "POST", {}, 202) as
      { message_id: string };
    return { alert: await played(replayId), id: replayId };
  };
  /** Texte der Anfragen an den Sprachdienst. */
  const spoken = async (): Promise<string[]> => (await instance.fetchCallsForTest())
    .filter((call) => call.url.includes("text:synthesize"))
    .map((call) => (JSON.parse(call.body) as { input: { text: string } }).input.text);
  const detail = async (id: string) => await request(`/events/${String((await row(id)).seq)}`, "GET", null, 200) as
    { actions: Array<{ type: string; reason: string | null }>; playback: Record<string, unknown> };
  const setDoc = (doc: AlertDocument): Promise<void> => instance.setAlertDocRawForTest(alertId, JSON.stringify(doc));
  /** Ersetzt den Audio-Speicher des Kanals durch einen, bei dem `method` hängt; die Rückgabe gibt ihn frei. */
  const hangStorage = async (method: StorageCall): Promise<() => Promise<void>> => {
    const release: Array<() => void> = [];
    let original: unknown;
    await runInDurableObject(stub, (object) => {
      const target = object as unknown as { env: Record<string, unknown> };
      original = target.env;
      target.env = { ...target.env, MEDIA: hangingBucket(method, release) };
    });
    return () => runInDurableObject(stub, (object) => {
      (object as unknown as { env: unknown }).env = original;
      for (const resolve of release.splice(0)) resolve();
    });
  };
  /** Die Seite geht weg; nach `send` und vor `started` wird das Ereignis neu eingereiht. */
  const disconnect = (): void => socket.close(1000, "gone");
  /** Zählt, was der Kanal ab jetzt in den Audio-Speicher schreibt; danach ist ein Teil fertig. */
  const countStored = async (): Promise<{ value: number }> => {
    const count = { value: 0 };
    await runInDurableObject(stub, (object) => {
      const target = object as unknown as { env: Record<string, unknown> };
      const media = target.env.MEDIA as R2Bucket;
      target.env = { ...target.env, MEDIA: { head: (key: string) => media.head(key),
        put: async (key: string, value: ArrayBuffer, extra: R2PutOptions) => {
          await media.put(key, value, extra);
          count.value += 1;
        } } };
    });
    return count;
  };
  const forgetAudio = async (): Promise<void> => {
    const { objects } = await env.MEDIA.list({ prefix: `tts/${channelId}/` });
    await env.MEDIA.delete(objects.map(({ key }) => key));
  };
  /** Ändert das Budget des laufenden Ticks genau vor der ersten Synthese, als hätte andere Arbeit es verbraucht. */
  const beforeFirstSynthesis = (change: (budget: TickFetchBudget) => void): Promise<void> =>
    runInDurableObject(stub, (object) => {
      const target = object as unknown as { fetchActionNetwork: (...args: unknown[]) => Promise<Response> };
      const original = target.fetchActionNetwork;
      target.fetchActionNetwork = function (this: unknown, ...args: unknown[]) {
        if (String(args[0]).includes("text:synthesize")) {
          Reflect.deleteProperty(target, "fetchActionNetwork");
          change(args[2] as TickFetchBudget);
        }
        return original.apply(target, args);
      };
    });
  /** Kurze feste Töne liegen nur als Zeile vor; das Overlay lädt hier nichts. */
  const insertSound = (ms: number): Promise<number> => runInDurableObject(stub, (_instance, state) =>
    state.storage.sql.exec<{ id: number }>(`INSERT INTO media (r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at)
      VALUES (?, 'audio', 'audio/mpeg', 1, ?, NULL, NULL, 'sound', 1) RETURNING id`, `c/fixture/media/sound-${String(ms)}`, ms).one().id);
  /** Führt `process` aus; während der `requests` Synthesen meldet dieselbe Verbindung andere Fähigkeiten. */
  const switchCaps = async (caps: string[], process = () => instance.processQueuedAlertForTest(), requests = 1): Promise<void> => {
    const pending = process();
    await vi.waitFor(async () => expect(await spoken()).toHaveLength(requests));
    await hello(socket, caps);
    await pending;
  };
  return { instance, stub, countStored, forgetAudio, beforeFirstSynthesis, insertSound, switchCaps, mediaId, alertId, alerts, disconnect, hangStorage, token: () => token, connect, hello: (caps: string[]) => hello(socket, caps),
    setAction, setDoc, row, render, enqueue, played, play, replay, spoken, detail };
}

type StorageCall = "head" | "put";

/** `head` findet nichts, `put` gelingt; `method` bleibt offen, bis `release` abgearbeitet wird. */
function hangingBucket(method: StorageCall, release: Array<() => void>) {
  const hang = () => new Promise<null>((resolve) => { release.push(() => resolve(null)); });
  return { head: method === "head" ? hang : async () => null, put: method === "put" ? hang : async () => null };
}

/** Scheitert, statt mit einem hängenden Aufruf selbst zu hängen. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`not finished after ${String(ms)} ms`)), ms);
  });
  try { return await Promise.race([work, late]); } finally { clearTimeout(timer); }
}

/** Ansage 3 s, Nachricht 5 s, Video 10 s; gespeichert über die Schnittstelle, beide Antworten liegen bereit. */
async function setupParts(order: VoiceOrder, options: Omit<NonNullable<Parameters<typeof setup>[0]>, "tts"> = {}) {
  const test = await setup({ videoMs: 10_000, ...options, tts: { order } });
  await test.instance.setFetchFixturesForTest([announcementAudio(), messageAudio()]);
  return test;
}

const realSetTimeout = globalThis.setTimeout.bind(globalThis);
const pause = () => new Promise<void>((resolve) => realSetTimeout(resolve, 10));

/** Wie `vi.waitFor`, das bei gestellter Uhr aber die Zeit weiterdreht. */
async function eventually(check: () => boolean | Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (await check()) return;
    await pause();
  }
  throw new Error("condition not met");
}

type TurnClock = (ms: number) => Promise<void>;

/** Stellt die Uhr, auch für `AbortSignal.timeout`; Speicher und Kryptografie laufen weiter. */
async function withClock(stub: DurableObjectStub, run: (turn: TurnClock) => Promise<void>): Promise<void> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), ms);
    return controller.signal;
  });
  // Abgelaufene Timer brechen Anfragen des Kanals ab, das geht nur in dessen Kontext.
  try { await run((ms) => runInDurableObject(stub, async () => { await vi.advanceTimersByTimeAsync(ms); })); } finally {
    timeout.mockRestore();
    vi.useRealTimers();
  }
}

/** Dreht die Uhr auf `ms`: Bis dahin geht kein Alert hinaus, dann genau einer. */
async function expectSentAfter(alerts: AlertMessage[], turn: TurnClock, ms: number): Promise<void> {
  await turn(ms - 1);
  for (let round = 0; round < 5; round += 1) await pause();
  expect(alerts).toHaveLength(0);
  await turn(1);
  await eventually(() => alerts.length > 0);
  expect(alerts).toHaveLength(1);
}

const ttsIssues = (actions: Array<{ type: string; reason: string | null }>) =>
  actions.filter(({ type }) => type === "tts").map(({ reason }) => reason);

/** Alle Medienadressen eines Werts, gleich in welchem Feld. */
function mediaUrls(value: unknown): string[] {
  if (typeof value === "string") return value.startsWith("/media/") ? [value] : [];
  return value && typeof value === "object" ? Object.values(value).flatMap(mediaUrls) : [];
}

/** Startfall: Video von 0 an, danach ein Teil von 5 s und 2 s Nachlauf. */
function expectStartCase(alert: AlertMessage, videoMs = 12_000): void {
  expect(alert.scene.voice_order!.parts).toEqual([{ url: alert.scene.tts!.url, ms: SPEECH_MS, at: "after" }]);
  expect(alert.scene.voice_order!.plan).toMatchObject({ first_ms: videoMs, last_at: "after",
    video: { layers: ["clip"], ms: videoMs } });
  expect(alert.scene).toMatchObject({ visible_ms: videoMs + SPEECH_MS + 2_000, start_wait_ms: 2_000,
    tts: { start_ms: videoMs, ms: SPEECH_MS } });
  expect(alert.scene).not.toHaveProperty("after_voice");
  expect(alert.deadline_ms).toBe(60_000);
}

type Span = [fromMs: number, toMs: number];
interface Delivery { announcement?: Span; message?: Span; videoMs: number; endMs: number }

/** Spielt den gesendeten Plan mit den Schritten des Overlays durch. */
function playedTimes({ parts, plan }: NonNullable<ResolvedScene["voice_order"]>): { videoMs: number | null; spans: Span[] } {
  const state: VoicePartsState = { plan, videoStartedMs: null, videoEndedMs: null,
    parts: parts.map(({ at }) => ({ at, state: "waiting", endedMs: null, heard: false })) };
  const spans: Span[] = [];
  for (let round = 0; round < parts.length + 2; round += 1) {
    const { startVideoMs, speak } = voicePartsNext(state);
    if (state.videoStartedMs === null && startVideoMs !== null) {
      state.videoStartedMs = startVideoMs;
      state.videoEndedMs = startVideoMs + plan.video!.ms;
    } else if (speak) {
      const span: Span = [speak.atMs, speak.atMs + parts[speak.index]!.ms];
      Object.assign(state.parts[speak.index]!, { state: "done", endedMs: span[1], heard: true });
      spans[speak.index] = span;
    }
  }
  return { videoMs: state.videoStartedMs, spans };
}

/** Teile, Stellen und Zeiten der gesendeten Szene; die Länge eines Teils verrät, welcher Text in ihm steckt. */
function expectDelivery({ scene, deadline_ms }: AlertMessage, order: VoiceOrder, expected: Delivery): void {
  const parts = [
    ...(expected.announcement ? [{ at: order.announcement, ms: ANNOUNCEMENT_MS, span: expected.announcement }] : []),
    ...(expected.message ? [{ at: order.message, ms: MESSAGE_MS, span: expected.message }] : [])
  ].sort((left, right) => left.span[0] - right.span[0]);
  const sent = scene.voice_order!;
  expect(sent.parts).toEqual(parts.map(({ at, ms }) => ({ at, ms, url: expect.stringMatching(/^\/media\/tts\//u) })));
  expect(new Set(sent.parts.map(({ url }) => url)).size).toBe(parts.length);
  expect(playedTimes(sent)).toEqual({ videoMs: expected.videoMs, spans: parts.map(({ span }) => span) });
  const first = parts[0]!;
  expect(sent.plan.first_ms).toBe(first.span[0]);
  expect(scene.tts).toEqual({ url: sent.parts[0]!.url, start_ms: first.span[0], ms: first.ms });
  expect(scene.visible_ms).toBe(expected.endMs);
  // Hält ein Teil das Video zurück, wartet der Start der Uhr nicht auf dessen Bereitschaft.
  expect(scene.start_wait_ms).toBe(parts.some(({ at }) => at === "before") ? undefined : 2_000);
  expect(scene).not.toHaveProperty("after_voice");
  expect(deadline_ms).toBe(60_000);
}

function expectSilent(alert: AlertMessage): void {
  expect(alert.scene).not.toHaveProperty("voice_order");
  expect(alert.scene.tts).toBeNull();
}

describe("speech after the video on the stage", () => {
  it("speaks announcement and message in one audio after the video", async () => {
    const test = await setup();
    expectStartCase(await test.play("message"));
    expect(await test.spoken()).toEqual(["Danke Fixture message"]);
    expect(await test.render("message")).toMatchObject({ tts_text: "Danke Fixture message", cache_hit: false,
      deadline_ms: 60_000 });
    expect(ttsIssues((await test.detail("message")).actions)).toEqual([]);

    await test.play("again");
    expect(await test.spoken()).toHaveLength(1);
    expect(await test.render("again")).toMatchObject({ cache_hit: true });
  });

  it("plans the trimmed video", async () => {
    const test = await setup({ trimmed: true });
    expectStartCase(await test.play("trimmed"), 6_000);
  });

  it("speaks only the announcement when the message is not read", async () => {
    const test = await setup({ tts: { read_user_text: false } });
    expectStartCase(await test.play("announcement"));
    expect(await test.spoken()).toEqual(["Danke"]);
  });

  // Beide laufen über den Alert-Test (`force_alert_id`).
  it.each(["channel.follow", "channel.subscription.gift"] as const)("speaks only the announcement of an alert test: %s", async (type) => {
    const test = await setup();
    expectStartCase(await test.play("no-message", type));
    expect(await test.spoken()).toEqual(["Danke"]);
  });

  it("speaks the AI greeting as the announcement, followed by the message", async () => {
    const test = await setup();
    const doc = voiceDocument(test.mediaId);
    await test.setDoc({ ...doc, ai: { enabled: true, prompt: "Begrüße" } });
    await test.instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key", CF_ACCOUNT_ID: "test-account",
      AI_GATEWAY_ID: "test-gateway", AI_GATEWAY_TOKEN: "test-gateway-token", ANTHROPIC_API_KEY: "test-anthropic-key" });
    await test.instance.setFetchFixturesForTest([
      { path: "/v1/test-account/test-gateway/anthropic/v1/messages",
        body: { stop_reason: "end_turn", content: [{ type: "text", text: "Willkommen im Stream" }] } },
      audio()
    ]);
    expectStartCase(await test.play("greeting"));
    expect(await test.spoken()).toEqual(["Willkommen im Stream Fixture message"]);
    expect(await test.render("greeting")).toMatchObject({ ai_origin: "claude",
      tts_text: "Willkommen im Stream Fixture message" });
  });

  it("has no block for a neutral alert and with the voice off", async () => {
    const test = await setup();
    expectSilent(await test.play("neutral", "channel.cheer", { is_anonymous: true }));
    await test.setDoc(voiceDocument(test.mediaId, { enabled: false }));
    expectSilent(await test.play("off"));
    expect(await test.spoken()).toEqual([]);
  });

  it("delivers without the voice when the speech service answers too late", async () => {
    const test = await setup();
    await test.instance.setFetchFixturesForTest([audio({ delayMs: 5_000 })]);
    await test.enqueue("late");
    const startedAt = Date.now();
    const alert = await test.played("late");
    expect(Date.now() - startedAt).toBeLessThan(4_500);
    expectSilent(alert);
    expect(ttsIssues((await test.detail("late")).actions)).toEqual(["unavailable"]);
    expect(await test.render("late")).toMatchObject({ tts_text: "Danke Fixture message", cache_hit: null });
  });

  it("asks for nothing and reports nothing when there is nothing to say", async () => {
    const test = await setup({ tts: { text: "{message}" } });
    expectSilent(await test.play("empty", "channel.follow"));
    expect(await test.spoken()).toEqual([]);
    expect(ttsIssues((await test.detail("empty")).actions)).toEqual([]);
    expect(await test.render("empty")).toMatchObject({ tts_text: null, tts_voice: null, cache_hit: null });
  });

  it("stays silent when a blocked term is in the announcement", async () => {
    const test = await setup();
    await test.instance.setBlockTermsForTest(["Danke"]);
    expectSilent(await test.play("policy"));
    expect(await test.spoken()).toEqual([]);
    expect(ttsIssues((await test.detail("policy")).actions)).toEqual(["policy"]);
  });

  it("reports a blocked message that was all there was to say", async () => {
    const test = await setup({ tts: { text: "{message}" } });
    await test.instance.setBlockTermsForTest(["message"]);
    expectSilent(await test.play("policy"));
    expect(await test.spoken()).toEqual([]);
    expect(ttsIssues((await test.detail("policy")).actions)).toEqual(["policy"]);
  });

  it("reports a missing speech service", async () => {
    const test = await setup();
    await test.instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: null, GOOGLE_SA_KEY_B64: null });
    expectSilent(await test.play("unconfigured"));
    expect(ttsIssues((await test.detail("unconfigured")).actions)).toEqual(["unconfigured"]);
  });

  it.each([
    ["an unknown position", { announcement: "before", message: "later" }],
    ["the spelling of no order", { announcement: "with", message: "with" }]
  ])("plays an invalid stored order as if there was none: %s", async (_name, order) => {
    const test = await setup();
    await test.setDoc(voiceDocument(test.mediaId, { order: order as VoiceOrder }));
    const ordered = await test.play("invalid");
    expect(await test.spoken()).toEqual(["Danke Fixture message"]);
    expect(ordered.scene.tts).toMatchObject({ start_ms: 0, ms: SPEECH_MS });
    expect(ordered.scene).not.toHaveProperty("voice_order");
    await test.setDoc(voiceDocument(test.mediaId, { order: undefined }));
    const plain = await test.play("plain");
    expect(ordered.scene).toEqual(plain.scene);
    expect(ordered.deadline_ms).toBe(plain.deadline_ms);
  });

  it.each([["untrimmed", false], ["trimmed", true]] as const)(
    "sends the same order for the local fallback of Topfi (%s)", async (_name, trimmed) => {
      const test = await setup({ trimmed });
      await test.setAction({ type: "topfi", fallback_alert_id: test.alertId, after_busy: "fallback" });
      await test.enqueue("fallback");
      expectStartCase(await test.played("fallback", () => test.instance.processTopfiForTest()), trimmed ? 6_000 : 12_000);
      expect(await test.spoken()).toEqual(["Danke Fixture message"]);
    });
});

describe("overlay page without voice_parts", () => {
  it("gets the alert as if it had no order", async () => {
    const test = await setup({ caps: OLD_CAPS });
    const ordered = await test.play("ordered");
    const orderedRender = await test.render("ordered");
    await test.setDoc(voiceDocument(test.mediaId, { order: undefined }));
    const plain = await test.play("plain");
    expect(ordered.scene).toEqual(plain.scene);
    expect(ordered.scene.tts).toMatchObject({ start_ms: 0, ms: SPEECH_MS });
    expect(ordered.scene).not.toHaveProperty("voice_order");
    expect(ordered.deadline_ms).toBe(plain.deadline_ms);
    const plainRender = await test.render("plain");
    expect(orderedRender.tts_text).toBe("Danke Fixture message");
    for (const key of ["scene", "deadline_ms", "tts_text"]) expect(orderedRender[key]).toEqual(plainRender[key]);
  });

  it("gets the alert built anew when it takes over during the synthesis", async () => {
    const test = await setup();
    await test.instance.setFetchFixturesForTest([audio({ delayMs: 700 }), audio()]);
    await test.enqueue("takeover");
    const first = test.instance.processQueuedAlertForTest();
    await vi.waitFor(async () => expect(await test.spoken()).toHaveLength(1));
    await test.connect(OLD_CAPS);
    await first;
    expect(test.alerts).toHaveLength(0);
    expect(await test.row("takeover")).toMatchObject({ status: "queued" });
    const alert = await test.played("takeover");
    expect(alert.scene).not.toHaveProperty("voice_order");
    expect(alert.scene.tts).toMatchObject({ start_ms: 0, ms: SPEECH_MS });
  });

  it("never gets the block by a replay", async () => {
    const test = await setup();
    const original = await test.play("original");
    await test.hello(OLD_CAPS);
    const { alert: again, id } = await test.replay("original");
    const plain = { ...original.scene };
    delete plain.voice_order;
    expect(again.scene).toEqual(plain);
    expect(again.scene.tts).toMatchObject({ start_ms: 12_000, ms: SPEECH_MS });
    // Gespeichert bleibt der Ablauf, eine neue Seite spielt ihn wieder.
    expect((await test.render(id)).scene).toHaveProperty("voice_order");
    await test.hello(CAPS);
    expectStartCase((await test.replay("original")).alert);
  });
});

describe("overlay page that changes voice_parts during the synthesis", () => {
  type Test = Awaited<ReturnType<typeof setup>>;

  /** Zurück in der Warteschlange, ohne Spuren der verworfenen Szene. */
  async function expectRequeued(test: Test, id: string): Promise<void> {
    expect(test.alerts).toHaveLength(0);
    expect(await test.row(id)).toMatchObject({ status: "queued", phase: null, deadline_at: null, delivery_id: null,
      owner_gen: null });
    const render = await test.render(id);
    expect(render.reason).toBe("owner_changed");
    for (const key of ["scene", "deadline_ms", "trim", "tts_text", "cache_hit"]) expect(render).not.toHaveProperty(key);
    expect((render.fx as Array<{ type: string }> | undefined ?? []).filter(({ type }) => type === "tts")).toEqual([]);
  }

  /** Ein Audio mit beiden Texten am Anfang, aus dem Cache des ersten Versuchs. */
  async function expectOneAudio(test: Test, id: string, alert: AlertMessage): Promise<void> {
    expect(test.alerts).toHaveLength(1);
    expect(alert.scene).not.toHaveProperty("voice_order");
    expect(alert.scene.tts).toMatchObject({ start_ms: 0, ms: SPEECH_MS });
    expect(await test.spoken()).toEqual(["Danke Fixture message"]);
    const render = await test.render(id);
    expect(render).toMatchObject({ tts_text: "Danke Fixture message", cache_hit: true });
    expect(render.scene).not.toHaveProperty("voice_order");
    expect(ttsIssues((await test.detail(id)).actions)).toEqual([]);
  }

  it.each([["the queue", false], ["the local fallback of Topfi", true]] as const)(
    "builds the alert anew when voice_parts is gone: %s", async (_name, topfi) => {
      const test = await setup();
      if (topfi) await test.setAction({ type: "topfi", fallback_alert_id: test.alertId, after_busy: "fallback" });
      await test.instance.setFetchFixturesForTest([audio({ delayMs: 700 }), audio()]);
      await test.enqueue("downgrade");
      await test.switchCaps(OLD_CAPS, topfi ? () => test.instance.processTopfiForTest() : undefined);
      await expectRequeued(test, "downgrade");
      // Der Ersatz-Alert bleibt örtlich: Den nächsten Versuch übernimmt die Warteschlange, nicht Topfi.
      await expectOneAudio(test, "downgrade", await test.played("downgrade"));
    });

  it.each([["the queue", false], ["the local fallback of Topfi", true]] as const)(
    "wakes the channel at once for the next attempt: %s", async (_name, topfi) => {
      const test = await setup();
      if (topfi) await test.setAction({ type: "topfi", fallback_alert_id: test.alertId, after_busy: "fallback" });
      await test.instance.setFetchFixturesForTest([audio({ delayMs: 700 }), audio()]);
      await test.enqueue("tick");
      await test.instance.suppressAlarmsForTest(false);
      await test.switchCaps(OLD_CAPS, () => test.instance.runAlarmForTest());
      await expectRequeued(test, "tick");
      expect(await test.instance.getAlarmForTest()).toBeLessThanOrEqual(Date.now());
      await expectOneAudio(test, "tick", await test.played("tick", () => test.instance.runAlarmForTest()));
    });

  it("keeps the chosen medium and runs actions once", async () => {
    const test = await setup();
    const other = await test.instance.insertMediaForTest("video", "other", 12_000);
    const doc = voiceDocument(test.mediaId);
    await test.setDoc({ ...doc, layers: doc.layers.map((layer) =>
      layer.type === "video" ? { ...layer, media_list: { ids: [test.mediaId, other] } } : layer) });
    await test.setAction({ type: "alert", alert_id: test.alertId }, { type: "counter", counter: "requeue", delta: 1 });
    await test.instance.setFetchFixturesForTest([audio({ delayMs: 700 }), audio()]);
    await test.enqueue("choice", undefined, {}, { runFx: true });
    await test.instance.runFxForTest();
    await test.switchCaps(OLD_CAPS);
    await expectRequeued(test, "choice");
    const choiceOf = async () => (JSON.parse(String((await test.row("choice")).plan)) as Record<string, unknown>).media_choice;
    const chosen = await choiceOf() as { media_id: number };
    expect([test.mediaId, other]).toContain(chosen.media_id);
    const { fx } = await test.render("choice");
    expect(fx).toEqual([expect.objectContaining({ type: "counter", state: "done" })]);
    const mediaState = await test.instance.alertMediaStateForTest(test.alertId);

    const alert = await test.played("choice");
    await test.instance.runFxForTest();
    await expectOneAudio(test, "choice", alert);
    expect(await choiceOf()).toEqual(chosen);
    expect(await test.render("choice")).toMatchObject({ fx, media_choice: { media_id: chosen.media_id } });
    expect(await test.instance.alertMediaStateForTest(test.alertId)).toEqual(mediaState);
    expect(await test.instance.listCounters())
      .toContainEqual(expect.objectContaining({ name: "requeue", value: 1 }));
  });

  it("gives up after the time limit of the queue", async () => {
    const test = await setup();
    await test.instance.setFetchFixturesForTest([audio({ delayMs: 700 })]);
    await test.enqueue("expired");
    await test.switchCaps(OLD_CAPS);
    await expectRequeued(test, "expired");
    await test.instance.processQueuedAlertForTest(Date.now() + 120_000);
    expect(await test.row("expired")).toMatchObject({ status: "expired" });
    expect(test.alerts).toHaveLength(0);
  });

  it.each([
    ["voice_parts is added", OLD_CAPS, CAPS, {}, {}, { start_ms: 0, ms: SPEECH_MS }],
    ["an alert without order", CAPS, OLD_CAPS, { order: undefined }, {}, { start_ms: 0, ms: SPEECH_MS }],
    ["an alert left without audio", CAPS, OLD_CAPS, {}, { status: 500 }, null]
  ] as const)("delivers once without a new attempt: %s", async (_name, before, after, tts, answer, voice) => {
    const test = await setup({ caps: [...before], tts });
    await test.instance.setFetchFixturesForTest([audio({ delayMs: 700, ...answer })]);
    await test.enqueue("once");
    const alert = await test.played("once", async () => {
      await test.switchCaps([...after]);
      expect(await test.row("once")).toMatchObject({ status: "playing", phase: "sent" });
      expect(await test.render("once")).not.toHaveProperty("reason");
    });
    expect(test.alerts).toHaveLength(1);
    expect(alert.scene).not.toHaveProperty("voice_order");
    if (voice) expect(alert.scene.tts).toMatchObject(voice);
    else expect(alert.scene.tts).toBeNull();
    expect(await test.spoken()).toHaveLength(1);
  });
});

describe("audio storage that hangs with one audio at the start", () => {
  it.each([
    ["an alert without order", "head", CAPS, { order: undefined }],
    ["an alert without order", "put", CAPS, { order: undefined }],
    ["an order on a page without voice_parts", "head", OLD_CAPS, {}],
    ["an order on a page without voice_parts", "put", OLD_CAPS, {}]
  ] as const)("frees the stage for the next alert: %s, hanging %s", async (_name, method, caps, tts) => {
    const test = await setup({ caps: [...caps], tts });
    const release = await test.hangStorage(method);
    await test.enqueue("hanging");
    // Der Tick endet 8 s nach `now`, hier also nach 1,5 s.
    const pending = test.instance.processQueuedAlertForTest(Date.now() - 6_500);
    try {
      const alert = await test.played("hanging", () => within(3_000, pending));
      expectSilent(alert);
      expect(ttsIssues((await test.detail("hanging")).actions)).toEqual(["unavailable"]);
      expect(await test.render("hanging")).toMatchObject({ tts_text: "Danke Fixture message", cache_hit: null });
    } finally {
      await release();
      await pending;
    }
    await test.instance.setFetchFixturesForTest([audio()]);
    expect((await test.play("next")).scene.tts).toMatchObject({ ms: SPEECH_MS });
  });
});

describe("redelivery after the overlay is lost before started", () => {
  it.each([["without order", { order: undefined }], ["with after, after", {}]] as const)(
    "replaces the voice diagnosis of the earlier attempt (%s)", async (_name, tts) => {
      const test = await setup({ tts });
      await test.setAction({ type: "alert", alert_id: test.alertId },
        { type: "webhook", target_id: "fixture-target", template: "{name}" });
      await test.instance.setFetchFixturesForTest([audio({ status: 500 })]);
      await test.enqueue("redelivery");
      await test.instance.processQueuedAlertForTest();
      await vi.waitFor(() => expect(test.alerts).toHaveLength(1));
      const fxOf = async () => ((await test.render("redelivery")).fx ?? []) as Array<Record<string, unknown>>;
      const before = await fxOf();
      expect(before.at(-1)).toEqual({ type: "tts", reason: "unavailable" });
      test.disconnect();
      await vi.waitFor(async () => expect(await test.row("redelivery")).toMatchObject({ status: "queued" }));

      await test.connect(CAPS);
      await test.instance.setFetchFixturesForTest([audio({ delayMs: 700 })]);
      // Eine Aktion schreibt, während die zweite Synthese läuft.
      const action = { i: 1, type: "webhook", state: "done", at: 1 };
      const alert = await test.played("redelivery", async () => {
        const pending = test.instance.processQueuedAlertForTest();
        await vi.waitFor(async () => expect(await test.spoken()).toHaveLength(1));
        await test.instance.setStoredRenderFxForTest("redelivery", [...await fxOf(), action]);
        await pending;
      });
      expect(alert.scene.tts).toMatchObject({ ms: SPEECH_MS });
      expect(await fxOf()).toEqual([...before.filter((entry) => entry.type !== "tts"), action]);
      const { actions } = await test.detail("redelivery");
      expect(ttsIssues(actions)).toEqual([]);
      expect(actions.map((entry) => entry.type)).toEqual(["alert", "webhook"]);
    });
});

const NR2: VoiceOrder = { announcement: "before", message: "with" };
const NR3: VoiceOrder = { announcement: "before", message: "after" };
const NR4: VoiceOrder = { announcement: "with", message: "before" };
const NR6: VoiceOrder = { announcement: "with", message: "after" };
const NR7: VoiceOrder = { announcement: "after", message: "before" };
const NR8: VoiceOrder = { announcement: "after", message: "with" };
const RANK: Record<VoicePosition, number> = { before: 0, with: 1, after: 2 };

describe("announcement and message at different positions", () => {
  // Tabelle 2.2 der Spec: Video 10 s, Ansage 3 s, Nachricht 5 s.
  it.each<[string, VoiceOrder, Delivery, Delivery]>([
    ["2", NR2, { announcement: [0, 3_000], message: [3_000, 8_000], videoMs: 3_000, endMs: 13_000 },
      { announcement: [0, 3_000], videoMs: 3_000, endMs: 13_000 }],
    ["3", NR3, { announcement: [0, 3_000], message: [13_000, 18_000], videoMs: 3_000, endMs: 20_000 },
      { announcement: [0, 3_000], videoMs: 3_000, endMs: 13_000 }],
    ["4", NR4, { announcement: [5_000, 8_000], message: [0, 5_000], videoMs: 5_000, endMs: 15_000 },
      { announcement: [0, 3_000], videoMs: 0, endMs: 10_000 }],
    ["6", NR6, { announcement: [0, 3_000], message: [10_000, 15_000], videoMs: 0, endMs: 17_000 },
      { announcement: [0, 3_000], videoMs: 0, endMs: 10_000 }],
    ["7", NR7, { announcement: [15_000, 18_000], message: [0, 5_000], videoMs: 5_000, endMs: 20_000 },
      { announcement: [10_000, 13_000], videoMs: 0, endMs: 15_000 }],
    ["8", NR8, { announcement: [10_000, 13_000], message: [0, 5_000], videoMs: 0, endMs: 15_000 },
      { announcement: [10_000, 13_000], videoMs: 0, endMs: 15_000 }]
  ])("delivers row %s with and without a message", async (_nr, order, full, alone) => {
    const test = await setupParts(order);
    const lastAt = RANK[order.message] > RANK[order.announcement] ? order.message : order.announcement;
    const alert = await test.play("both");
    expectDelivery(alert, order, full);
    expect(alert.scene.voice_order!.plan.last_at).toBe(lastAt);
    expect((await test.spoken()).sort()).toEqual([ANNOUNCEMENT, MESSAGE]);
    const text = RANK[order.message] < RANK[order.announcement] ? `${MESSAGE} ${ANNOUNCEMENT}` : `${ANNOUNCEMENT} ${MESSAGE}`;
    expect(await test.render("both")).toMatchObject({ tts_text: text, cache_hit: false, deadline_ms: 60_000 });
    expect(ttsIssues((await test.detail("both")).actions)).toEqual([]);

    await test.forgetAudio();
    await test.instance.setFetchFixturesForTest([announcementAudio()]);
    const without = await test.play("alone", "channel.cheer", { message: "" });
    expectDelivery(without, order, alone);
    expect(without.scene.voice_order!.plan.last_at).toBe(lastAt);
    expect(await test.spoken()).toEqual([ANNOUNCEMENT]);
    expect(await test.render("alone")).toMatchObject({ tts_text: ANNOUNCEMENT, cache_hit: false });
    expect(ttsIssues((await test.detail("alone")).actions)).toEqual([]);
  });

  it.each<[string, VoiceOrder, number, Delivery]>([
    ["2", NR2, 1_500, { announcement: [1_500, 4_500], message: [4_500, 9_500], videoMs: 4_500, endMs: 14_500 }],
    ["2", NR2, 6_000, { announcement: [4_000, 7_000], message: [7_000, 12_000], videoMs: 7_000, endMs: 17_000 }],
    ["4", NR4, 1_500, { announcement: [6_500, 9_500], message: [1_500, 6_500], videoMs: 6_500, endMs: 16_500 }],
    ["4", NR4, 6_000, { announcement: [9_000, 12_000], message: [4_000, 9_000], videoMs: 9_000, endMs: 19_000 }],
    ["6", NR6, 1_500, { announcement: [1_500, 4_500], message: [10_000, 15_000], videoMs: 0, endMs: 17_000 }],
    ["6", NR6, 6_000, { announcement: [4_000, 7_000], message: [10_000, 15_000], videoMs: 0, endMs: 17_000 }]
  ])("lets the first part of row %s wait for a fixed sound of $2 ms", async (_nr, order, soundMs, expected) => {
    const test = await setupParts(order);
    await test.setDoc({ ...voiceDocument(test.mediaId, { order }), sound_media_id: await test.insertSound(soundMs) });
    const alert = await test.play("sound");
    expect(alert.scene.sound).not.toBeNull();
    expectDelivery(alert, order, expected);
  });

  it("asks only for the part that is not in the cache", async () => {
    const test = await setupParts(NR3);
    const first = await test.play("first");
    const again = await test.play("again");
    expect(again.scene).toEqual(first.scene);
    expect(await test.spoken()).toHaveLength(2);
    expect(await test.render("again")).toMatchObject({ cache_hit: true });

    await test.instance.setFetchFixturesForTest([speech("Zweite Botschaft", MESSAGE_MS)]);
    const other = await test.play("other", "channel.cheer", { message: "Zweite Botschaft" });
    expectDelivery(other, NR3, { announcement: [0, 3_000], message: [13_000, 18_000], videoMs: 3_000, endMs: 20_000 });
    const [announcement, message] = first.scene.voice_order!.parts;
    expect(other.scene.voice_order!.parts[0]).toEqual(announcement);
    expect(other.scene.voice_order!.parts[1]!.url).not.toBe(message!.url);
    expect(await test.spoken()).toEqual(["Zweite Botschaft"]);
    expect(await test.render("other")).toMatchObject({ cache_hit: false });
  });

  it("signs in once for both parts", async () => {
    const test = await setupParts(NR6);
    await test.instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: null,
      GOOGLE_SA_KEY_B64: await serviceAccount("two-parts@example.test") });
    await test.instance.setFetchFixturesForTest([login(), announcementAudio(), messageAudio()]);
    expectDelivery(await test.play("account"), NR6,
      { announcement: [0, 3_000], message: [10_000, 15_000], videoMs: 0, endMs: 17_000 });
    const calls = (await test.instance.fetchCallsForTest()).filter(({ url }) => url.includes("googleapis.com"));
    expect(calls.filter(({ url }) => url.endsWith("/token"))).toHaveLength(1);
    expect(calls.filter(({ url }) => url.includes("text:synthesize")).map(({ headers }) => headers.authorization))
      .toEqual(["Bearer fixture-token", "Bearer fixture-token"]);
    expect((await test.spoken()).sort()).toEqual([ANNOUNCEMENT, MESSAGE]);
  });

  it("keeps the order for an alert test and the local fallback of Topfi", async () => {
    const test = await setupParts(NR3);
    const expected: Delivery = { announcement: [0, 3_000], message: [13_000, 18_000], videoMs: 3_000, endMs: 20_000 };
    await test.enqueue("alert-test", "channel.cheer", {}, { forceAlertId: test.alertId });
    expectDelivery(await test.played("alert-test"), NR3, expected);
    expect((await test.spoken()).sort()).toEqual([ANNOUNCEMENT, MESSAGE]);

    await test.forgetAudio();
    await test.instance.setFetchFixturesForTest([announcementAudio(), messageAudio()]);
    await test.setAction({ type: "topfi", fallback_alert_id: test.alertId, after_busy: "fallback" });
    await test.enqueue("fallback");
    expectDelivery(await test.played("fallback", () => test.instance.processTopfiForTest()), NR3, expected);
    expect((await test.spoken()).sort()).toEqual([ANNOUNCEMENT, MESSAGE]);
    expect(ttsIssues((await test.detail("fallback")).actions)).toEqual([]);
  });

  it.each([
    ["3, from the stored anchor", NR3, "after_voice", 18_000],
    ["6", NR6, undefined, 10_000]
  ] as const)("speaks both texts in one audio at the start on a page without voice_parts: row %s",
    async (_nr, order, start, endMs) => {
      const test = await setupParts(order, { caps: OLD_CAPS });
      await test.instance.setFetchFixturesForTest([joinedAudio()]);
      const { scene } = await test.play("old-page");
      expect(await test.spoken()).toEqual([`${ANNOUNCEMENT} ${MESSAGE}`]);
      expect(scene.tts).toMatchObject({ start_ms: 0, ms: 8_000 });
      expect(scene).not.toHaveProperty("voice_order");
      expect(scene.layers.find(({ id }) => id === "clip")!.start).toBe(start);
      expect(scene.after_voice?.voice_end_ms).toBe(start && 8_000);
      expect(scene.visible_ms).toBe(endMs);
    });

  it("speaks both texts in one audio when voice_parts is gone during the synthesis", async () => {
    const test = await setupParts(NR6);
    await test.instance.setFetchFixturesForTest([announcementAudio({ delayMs: 700 }), messageAudio({ delayMs: 700 }), joinedAudio()]);
    await test.enqueue("downgrade");
    await test.switchCaps(OLD_CAPS, undefined, 2);
    expect(test.alerts).toHaveLength(0);
    expect(await test.row("downgrade")).toMatchObject({ status: "queued" });
    const { scene } = await test.played("downgrade");
    expect(test.alerts).toHaveLength(1);
    expect(scene).not.toHaveProperty("voice_order");
    expect(scene.tts).toMatchObject({ start_ms: 0, ms: 8_000 });
    expect((await test.spoken()).slice(2)).toEqual([`${ANNOUNCEMENT} ${MESSAGE}`]);
    expect(await test.render("downgrade")).toMatchObject({ tts_text: `${ANNOUNCEMENT} ${MESSAGE}`, cache_hit: false });
    expect(ttsIssues((await test.detail("downgrade")).actions)).toEqual([]);
  });
});

describe("one of two parts is missing", () => {
  it.each<[string, VoiceOrder, "announcement" | "message", Delivery]>([
    // Die Ansage vor dem Video fehlt: Das Video startet sofort, die Nachricht folgt ihm.
    ["3", NR3, "announcement", { message: [10_000, 15_000], videoMs: 0, endMs: 17_000 }],
    ["3", NR3, "message", { announcement: [0, 3_000], videoMs: 3_000, endMs: 13_000 }],
    ["7", NR7, "announcement", { message: [0, 5_000], videoMs: 5_000, endMs: 15_000 }],
    ["7", NR7, "message", { announcement: [10_000, 13_000], videoMs: 0, endMs: 15_000 }]
  ])("goes out after 4 s with the other part: row %s without the $2", async (_nr, order, missing, expected) => {
    const test = await setupParts(order);
    const slow = { delayMs: 5_000 };
    await test.instance.setFetchFixturesForTest([announcementAudio(missing === "announcement" ? slow : {}),
      messageAudio(missing === "message" ? slow : {})]);
    const stored = await test.countStored();
    await test.enqueue("missing");
    const alert = await test.played("missing", () => withClock(test.stub, async (turn) => {
      const pending = test.instance.processQueuedAlertForTest();
      await eventually(async () => stored.value === 1 && (await test.spoken()).length === 2);
      await expectSentAfter(test.alerts, turn, 4_000);
      await turn(10_000);
      await pending;
    }));
    expectDelivery(alert, order, expected);
    expect(stored.value).toBe(1);
    expect(ttsIssues((await test.detail("missing")).actions)).toEqual([`${missing}_unavailable`]);
    const text = order === NR3 ? `${ANNOUNCEMENT} ${MESSAGE}` : `${MESSAGE} ${ANNOUNCEMENT}`;
    expect(await test.render("missing")).toMatchObject({ tts_text: text, cache_hit: false });

    // Das Replay spielt die gespeicherte Szene, auch wenn der Sprachdienst wieder antwortet.
    await test.instance.setFetchFixturesForTest([announcementAudio(), messageAudio()]);
    const { alert: again, id } = await test.replay("missing");
    expect(again.scene).toEqual(alert.scene);
    expect(await test.spoken()).toEqual([]);
    expect(ttsIssues((await test.detail(id)).actions)).toEqual([]);
  });

  it.each([["the message is missing", 500, ["message_unavailable"]], ["both are there", 200, []]] as const)(
    "names only what the stored scene lacks after a redelivery: %s", async (_name, status, issues) => {
      const test = await setupParts(NR3);
      await test.instance.setFetchFixturesForTest([announcementAudio({ status: 500 }), messageAudio()]);
      await test.enqueue("redelivery");
      await test.instance.processQueuedAlertForTest();
      await vi.waitFor(() => expect(test.alerts).toHaveLength(1));
      expect(ttsIssues((await test.detail("redelivery")).actions)).toEqual(["announcement_unavailable"]);
      test.disconnect();
      await vi.waitFor(async () => expect(await test.row("redelivery")).toMatchObject({ status: "queued" }));

      await test.connect(CAPS);
      // Sonst käme die Nachricht des ersten Versuchs aus dem Cache.
      await test.forgetAudio();
      await test.instance.setFetchFixturesForTest([announcementAudio(), messageAudio({ status })]);
      const alert = await test.played("redelivery");
      expectDelivery(alert, NR3, { announcement: [0, 3_000], videoMs: 3_000,
        ...(status === 200 ? { message: [13_000, 18_000], endMs: 20_000 } : { endMs: 13_000 }) });
      expect((await test.render("redelivery")).scene).toEqual(alert.scene);
      expect(ttsIssues((await test.detail("redelivery")).actions)).toEqual(issues);
      expect((await test.replay("redelivery")).alert.scene).toEqual(alert.scene);
      // Beide Anfragen gehören zum zweiten Versuch, das Replay stellt keine.
      expect((await test.spoken()).sort()).toEqual([ANNOUNCEMENT, MESSAGE]);
    });
});

describe("two parts within the limits of the alarm tick", () => {
  /** Kaltes Dienstkonto, das Ereignis wartet, der Tick darf laufen. Den Live-Stand fragt er nicht ab: Diese Anfrage
   *  geht wirklich ins Netz, und ihr Ende gibt zu beliebiger Zeit eine Verbindung an eine wartende Synthese weiter. */
  async function setupTick(...answers: FetchFixture[]) {
    const test = await setupParts(NR3);
    await test.instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: null,
      GOOGLE_SA_KEY_B64: await serviceAccount("tick@example.test") });
    await test.instance.setFetchFixturesForTest(answers);
    const stored = await test.countStored();
    await test.enqueue("tick");
    await runInDurableObject(test.stub, (_instance, state) => {
      state.storage.sql.exec(`INSERT INTO kv (key, value) VALUES ('channel_state_refresh_retry_at', ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value`, String(Date.now() + 60_000));
    });
    await test.instance.suppressAlarmsForTest(false);
    const logins = async () => (await test.instance.fetchCallsForTest()).filter(({ url }) => url.endsWith("/token")).length;
    return { ...test, stored, logins };
  }

  it("sends the finished part at the end of a short tick", async () => {
    const test = await setupTick(login({ delayMs: 400 }), announcementAudio(), messageAudio({ delayMs: 3_000 }));
    const alert = await test.played("tick", () => withClock(test.stub, async (turn) => {
      const pending = test.instance.runAlarmForTest(1_500);
      await eventually(async () => await test.logins() === 1);
      await turn(400);
      await eventually(async () => test.stored.value === 1 && (await test.spoken()).length === 2);
      await expectSentAfter(test.alerts, turn, 1_100);
      await turn(10_000);
      await pending;
    }));
    expectDelivery(alert, NR3, { announcement: [0, 3_000], videoMs: 3_000, endMs: 13_000 });
    expect(ttsIssues((await test.detail("tick")).actions)).toEqual(["message_unavailable"]);
    expect(await test.spoken()).toHaveLength(2);
    expect(test.stored.value).toBe(1);
  });

  it("starts no synthesis when the login outlasts the tick", async () => {
    const test = await setupTick(login({ delayMs: 1_800 }), announcementAudio(), messageAudio());
    expectSilent(await test.played("tick", () => withClock(test.stub, async (turn) => {
      const pending = test.instance.runAlarmForTest(1_500);
      await eventually(async () => await test.logins() === 1);
      await expectSentAfter(test.alerts, turn, 1_500);
      await turn(10_000);
      await pending;
      await pause();
    })));
    expect(await test.spoken()).toEqual([]);
    expect(test.stored.value).toBe(0);
    expect(ttsIssues((await test.detail("tick")).actions)).toEqual(["unavailable"]);
  });

  it("starts no synthesis that got no connection before the end of the tick", async () => {
    const test = await setupTick(login(), announcementAudio(), messageAudio());
    let budget: TickFetchBudget | undefined;
    await test.beforeFirstSynthesis((current) => {
      budget = current;
      current.activeConnections = 6;
    });
    expectSilent(await test.played("tick", () => withClock(test.stub, async (turn) => {
      const pending = test.instance.runAlarmForTest(1_500);
      await eventually(() => (budget?.connectionWaiters.length ?? 0) >= 2);
      // Anmeldung und zwei Synthesen: Keine andere Anfrage des Ticks kann eine Verbindung freigeben.
      expect(budget!.requestCount).toBe(3);
      await expectSentAfter(test.alerts, turn, 1_500);
      // Erst jetzt werden Verbindungen frei.
      await runInDurableObject(test.stub, () => { for (const resume of budget!.connectionWaiters.splice(0)) resume(); });
      await turn(10_000);
      await pending;
      await pause();
    })));
    expect(await test.spoken()).toEqual([]);
    expect(ttsIssues((await test.detail("tick")).actions)).toEqual(["unavailable"]);
  });

  it("sends the part that got the last request of the tick", async () => {
    const test = await setupTick(login(), announcementAudio(), messageAudio());
    await test.beforeFirstSynthesis((budget) => { budget.requestCount = 39; });
    const alert = await test.played("tick", () => test.instance.runAlarmForTest());
    // Welcher Text zuerst anfragt, ist nicht zugesichert.
    const spoken = await test.spoken();
    expect(spoken).toHaveLength(1);
    const announced = spoken[0] === ANNOUNCEMENT;
    expectDelivery(alert, NR3, announced ? { announcement: [0, 3_000], videoMs: 3_000, endMs: 13_000 }
      : { message: [10_000, 15_000], videoMs: 0, endMs: 17_000 });
    expect(ttsIssues((await test.detail("tick")).actions)).toEqual([announced ? "message_unavailable" : "announcement_unavailable"]);
  });
});

describe("replay after a new overlay link", () => {
  it.each([
    ["untrimmed", false, 1], ["trimmed", true, 1], ["untrimmed, two parts", false, 2], ["trimmed, two parts", true, 2]
  ] as const)("renews every address of the scene (%s)", async (_name, trimmed, parts) => {
    const test = parts === 2 ? await setupParts(NR3, { trimmed }) : await setup({ trimmed });
    const first = await test.play("original");
    const oldToken = test.token();
    // Zugeschnitten läuft das Video 6 statt 10 s.
    if (parts === 2) expectDelivery(first, NR3, { announcement: [0, 3_000], videoMs: 3_000,
      ...(trimmed ? { message: [9_000, 14_000], endMs: 16_000 } : { message: [13_000, 18_000], endMs: 20_000 }) });
    const requests = (await test.spoken()).length;
    expect(await test.instance.rotateLink("overlay", testActor)).toBe(1);
    await test.connect(CAPS);
    const token = test.token();
    expect(token).not.toBe(oldToken);

    const { alert, id } = await test.replay("original");
    expect(alert.scene.voice_order!.parts).toHaveLength(parts);
    expect(alert.scene.voice_order!.plan).toEqual(first.scene.voice_order!.plan);
    expect(alert.scene.voice_order!.parts.map(({ at, ms }) => [at, ms]))
      .toEqual(first.scene.voice_order!.parts.map(({ at, ms }) => [at, ms]));
    expect(await test.spoken()).toHaveLength(requests);
    const stored = (await test.render(id)).scene;
    for (const scene of [alert.scene, stored]) {
      const urls = mediaUrls(scene);
      // Video, erster Teil als Stimme und jeder Teil der Liste.
      expect(urls).toHaveLength(2 + parts);
      for (const url of urls) expect(new URL(url, "https://alertwerk.test").searchParams.getAll("t")).toEqual([token]);
    }
    expect(alert.scene.tts!.url).toBe(alert.scene.voice_order!.parts[0]!.url);

    const detail = await test.detail(id);
    expect(mediaUrls(detail)).toHaveLength(2 + parts);
    expect(JSON.stringify(detail)).not.toMatch(/[?&]t=/u);
  });
});

describe("prepareAlertSpeech with one audio and hanging storage", () => {
  // Der Digest läuft außerhalb der falschen Uhr.
  const settle = () => new Promise<void>((resolve) => realSetTimeout(resolve, 20));

  it.each([["head", 1_500, 1_500], ["put", 1_500, 1_500], ["head", 9_000, 4_000], ["put", 9_000, 4_000]] as const)(
    "gives up on a hanging %s with %i ms left after %i ms", async (method, left, expected) => {
      vi.useFakeTimers();
      let result: unknown;
      void prepareAlertSpeech({
        doc: voiceDocument(1, { order: undefined }), placeholders: { name: "Testperson", message: "Hallo" }, phrase: "",
        neutral: false, aiText: null, textOverride: null, readUserText: null, blockTerms: [], linkToken: "token",
        channelId: "fixture-channel", env: { GOOGLE_TTS_API_KEY: "fixture-google-key" },
        bucket: hangingBucket(method, []), deadlineAt: Date.now() + left,
        fetcher: async () => Response.json({ audioContent: btoa("fixture-audio") })
      }).then((value) => { result = value; });
      await settle();
      await vi.advanceTimersByTimeAsync(expected - 1);
      await settle();
      expect(result).toBeUndefined();
      await vi.advanceTimersByTimeAsync(1);
      await settle();
      expect(result).toEqual({ ttsUrl: null, ttsMs: 0, voice: null, issue: "unavailable", text: "Danke Hallo",
        voiceName: expect.any(String), cacheHit: null });
    });
});

describe("prepareAlertSpeech with two audios", () => {
  const bucket = (cached: boolean) => ({ head: async () => cached ? { size: 13 } : null, put: async () => undefined });
  const ask = (patch: Partial<AlertSpeechRequest>) => prepareAlertSpeech({
    doc: voiceDocument(1, { order: { announcement: "with", message: "after" } }),
    placeholders: { name: "Testperson", message: "Hallo" }, phrase: "", neutral: false, aiText: null, textOverride: null,
    readUserText: null, blockTerms: [], linkToken: "token", channelId: "fixture-channel",
    env: { GOOGLE_TTS_API_KEY: "fixture-google-key" }, bucket: bucket(false), deadlineAt: Date.now() + 8_000,
    fetcher: async () => Response.json({ audioContent: btoa("fixture-audio") }), ...patch });
  const failing = (text: string): typeof fetch => async (_input, init) =>
    String(init?.body).includes(`"${text}"`) ? Response.json({}, { status: 500 })
      : Response.json({ audioContent: btoa("fixture-audio") });

  it("returns both parts in their order", async () => {
    expect(await ask({})).toMatchObject({ ttsUrl: null, ttsMs: 0, issue: null, text: "Danke Hallo", cacheHit: false,
      voice: { parts: [{ at: "with", ms: 4 }, { at: "after", ms: 4 }], last_at: "after" } });
    expect(await ask({ bucket: bucket(true) })).toMatchObject({ issue: null, cacheHit: true });
  });

  it.each([["Danke", "after", "announcement_unavailable"], ["Hallo", "with", "message_unavailable"]])(
    "keeps the other part when %s fails", async (text, at, issue) => {
    expect(await ask({ fetcher: failing(text) })).toMatchObject({ issue, cacheHit: false,
      voice: { parts: [{ at }], last_at: "after" } });
  });

  const TWO_PARTS: VoiceOrder[] = [
    { announcement: "before", message: "with" }, { announcement: "before", message: "after" },
    { announcement: "with", message: "before" }, { announcement: "with", message: "after" },
    { announcement: "after", message: "before" }, { announcement: "after", message: "with" }
  ];
  const POSITION = { before: 0, with: 1, after: 2 } as const;
  const ordered = (order: VoiceOrder, tts: Partial<AlertDocument["tts"]> = {}) => voiceDocument(1, { order, ...tts });

  it.each(TWO_PARTS.flatMap((order) => (["announcement", "message"] as const).map((missing) =>
    [order.announcement, order.message, missing] as const)))(
    "names the missing part with announcement %s and message %s: %s", async (announcement, message, missing) => {
      const messageFirst = POSITION[message] < POSITION[announcement];
      const kept = missing === "announcement" ? message : announcement;
      expect(await ask({ doc: ordered({ announcement, message }),
        fetcher: failing(missing === "announcement" ? "Danke" : "Hallo") })).toMatchObject({
        issue: `${missing}_unavailable`, text: messageFirst ? "Hallo Danke" : "Danke Hallo", cacheHit: false,
        voice: { parts: [{ at: kept }], last_at: messageFirst ? announcement : message } });
    });

  const noAudio: typeof fetch = async () => Response.json({}, { status: 500 });

  it.each(TWO_PARTS)("stays unavailable without any audio: %o", async (order) => {
    expect(await ask({ doc: ordered(order), fetcher: noAudio }))
      .toMatchObject({ voice: null, issue: "unavailable", cacheHit: null });
  });

  it.each([
    ["the message is empty", { placeholders: { name: "Testperson", message: "" } }],
    ["the message is not read", { readUserText: false }],
    ["after, after has no audio", { doc: ordered(AFTER) }]
  ] as const)("stays unavailable with only one part: %s", async (_name, patch) => {
    expect(await ask({ ...patch, fetcher: noAudio })).toMatchObject({ voice: null, issue: "unavailable" });
  });

  it("counts one part from the cache as no hit", async () => {
    let heads = 0;
    const half = { head: async () => ++heads === 1 ? { size: 13 } : null, put: async () => undefined };
    expect(await ask({ bucket: half })).toMatchObject({ issue: null, cacheHit: false });
  });

  it("has no voice when both fail, without a token and after the deadline", async () => {
    expect(await ask({ fetcher: async () => Response.json({}, { status: 500 }) }))
      .toMatchObject({ voice: null, issue: "unavailable", cacheHit: null });
    const fetcher = vi.fn(async () => Response.json({}));
    for (const patch of [{ linkToken: null }, { deadlineAt: Date.now() - 1 }]) {
      expect(await ask({ ...patch, fetcher })).toEqual({ ttsUrl: null, ttsMs: 0, voice: null, issue: null, text: null,
        voiceName: null, cacheHit: null });
    }
    expect(fetcher).not.toHaveBeenCalled();
  });
});
