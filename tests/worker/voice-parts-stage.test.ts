import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareAlertSpeech, type AlertSpeechRequest } from "../../src/channel/alert-speech";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { signLink } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import type { WorkerEnvironment } from "../../src/index";
import type { ChangeActor } from "../../src/shared/changes";
import type { AlertDocument, ResolvedScene, VideoLayer, VoiceOrder } from "../../src/shared/types";
import { actorHeaders, testActor } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface FetchFixture { path?: string; status?: number; body?: unknown; delayMs?: number }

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
  setStoredSceneForTest(messageId: string, scene: unknown): Promise<void>;
  setStoredRenderFxForTest(messageId: string, fx: unknown[]): Promise<void>;
  runAlarmForTest(deadlineMs?: number): Promise<void>;
  runFxForTest(now?: number): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
  listCounters(): Promise<Array<Record<string, unknown>>>;
  alertMediaStateForTest(alertId: number): Promise<Record<string, unknown>>;
  setBlockTermsForTest(terms: string[]): Promise<void>;
  setLegacyRuleActionsForTest(ruleId: number, alwaysActions: unknown[], choices?: unknown[]): Promise<void>;
  setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
  setFetchFixturesForTest(responses: FetchFixture[]): Promise<void>;
  fetchCallsForTest(): Promise<Array<{ url: string; body: string }>>;
}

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

/** Startfall: Video von 12 s, danach Ansage „Danke“ und die Nachricht. */
function voiceDocument(mediaId: number, tts: Partial<AlertDocument["tts"]> = {}): AlertDocument {
  const doc = createStandardAlertDocument();
  const clip: VideoLayer = { id: "clip", type: "video", name: "Clip", media_id: mediaId, audio: true, loop: false,
    fit: "cover", x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: still, exit: still, states: ["normal"] };
  return { ...doc, duration: { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true },
    tts: { ...doc.tts, enabled: true, text: "Danke", read_user_text: true, order: AFTER, ...tts },
    layers: [...doc.layers, clip] };
}

async function setup(options: { trimmed?: boolean; caps?: string[]; tts?: Partial<AlertDocument["tts"]> } = {}) {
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
  const mediaId = await instance.insertMediaForTest("video", "clip", 12_000);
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
  /** Führt `process` aus; während der Synthese meldet dieselbe Verbindung andere Fähigkeiten. */
  const switchCaps = async (caps: string[], process = () => instance.processQueuedAlertForTest()): Promise<void> => {
    const pending = process();
    await vi.waitFor(async () => expect(await spoken()).toHaveLength(1));
    await hello(socket, caps);
    await pending;
  };
  return { instance, switchCaps, mediaId, alertId, alerts, disconnect, hangStorage, token: () => token, connect, hello: (caps: string[]) => hello(socket, caps),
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

  it("plays an order that is not released yet as if there was none", async () => {
    const test = await setup();
    await test.setDoc(voiceDocument(test.mediaId, { order: { announcement: "before", message: "after" } }));
    const ordered = await test.play("unreleased");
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

describe("replay after a new overlay link", () => {
  it.each([
    ["untrimmed", false, 1], ["trimmed", true, 1], ["untrimmed, two parts", false, 2], ["trimmed, two parts", true, 2]
  ] as const)("renews every address of the scene (%s)", async (_name, trimmed, parts) => {
    const test = await setup({ trimmed });
    const first = await test.play("original");
    const oldToken = test.token();
    if (parts === 2) {
      const scene = (await test.render("original")).scene as ResolvedScene;
      const second = { ...scene.voice_order!.parts[0]!, url: scene.tts!.url.replace(".mp3", "-b.mp3") };
      scene.voice_order!.parts.push(second);
      await test.instance.setStoredSceneForTest("original", scene);
    }
    expect(await test.instance.rotateLink("overlay", testActor)).toBe(1);
    await test.connect(CAPS);
    const token = test.token();
    expect(token).not.toBe(oldToken);

    const { alert, id } = await test.replay("original");
    expect(alert.scene.voice_order!.parts).toHaveLength(parts);
    expect(alert.scene.voice_order!.plan).toEqual(first.scene.voice_order!.plan);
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
  const realSetTimeout = globalThis.setTimeout.bind(globalThis);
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

/** Zwei Audios stellt erst PR 2 zu; hier zählt nur, was aus ihnen wird. */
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
