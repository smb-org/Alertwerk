import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { composeAlertScene } from "../../src/channel/scene-media";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { signLink } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import type { WorkerEnvironment } from "../../src/index";
import { validateComposition } from "../../src/shared/compose";
import { alertSpeech } from "../../src/shared/speech";
import type { AlertDocument, AlertFrame, TextLayer, VideoLayer } from "../../src/shared/types";
import {
  EXPECTED_DELIVERY, EXPECTED_PLACED_DELIVERY, SPEECH_BASELINE, VOICE_BASELINE_MEDIA, VOICE_SCENE_BASELINE, type DeliveryText
} from "../fixtures/voice-scene-baseline";
import { actorHeaders } from "./actor";
import { alertInFirstScene } from "./first-scene";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

const mediaKinds = new Map([...VOICE_BASELINE_MEDIA].map(([id, row]) => [id, row.kind]));

describe("voice scene baseline", () => {
  it.each(VOICE_SCENE_BASELINE())("keeps scene, deadline and trim record: $name", ({ input, media, expected }) => {
    expect(validateComposition(input.storedDoc, mediaKinds).errors).toEqual([]);
    // Compared as JSON text, so an additional field with `null` shows up too.
    expect(JSON.stringify(composeAlertScene(input, media))).toBe(expected);
  });

  it.each(SPEECH_BASELINE())("keeps the spoken text: $name", ({ input, expected }) => {
    expect(JSON.stringify(alertSpeech(input))).toBe(expected);
  });
});

interface StageChannel {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  getLinkGenerations(): Promise<{ overlay: number; goal: number }>;
  ownerHelloAtForTest(role: "overlay" | "goal"): Promise<number | null>;
  ingest(type: string, version: string, id: string, at: number, event: Record<string, unknown>,
    options?: Record<string, unknown>): Promise<string>;
  processQueuedAlertForTest(now?: number): Promise<void>;
  eventByMessageIdForTest(id: string): Promise<Record<string, unknown> | null>;
  insertMediaForTest(kind: "video" | "image", name: string, durationMs?: number | null): Promise<number>;
  setLegacyRuleActionsForTest(ruleId: number, alwaysActions: unknown[], choices?: unknown[]): Promise<void>;
  setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
  setBlockTermsForTest(terms: string[]): Promise<void>;
  setFetchFixturesForTest(responses: FetchFixture[]): Promise<void>;
}

interface FetchFixture { path?: string; bodyIncludes?: string; status?: number; body?: unknown }

const SPEECH_MS = 5_000;
const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
const channelStubs = new Set<ChannelAlarmStub>();
const testSockets = new Set<WebSocket>();

afterEach(async () => {
  await cleanupWorkerTestEnvironment(channelStubs, new Set(), testSockets);
});

/** A video of 12 s beside the standard alert, which speaks and reads the message. */
function voiceDocument(mediaId: number, anchored = false): AlertDocument {
  const doc = createStandardAlertDocument();
  const clip: VideoLayer = { id: "clip", type: "video", name: "Clip", media_id: mediaId, audio: true, loop: false,
    fit: "cover", x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: still, exit: still, states: ["normal"],
    ...(anchored ? { start: "after_voice" as const } : {}) };
  const layers = doc.layers.map((layer) => anchored && layer.type === "text" && (layer as TextLayer).role === "main"
    ? { ...layer, end: "with_voice" as const } : layer);
  return { ...doc, duration: { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true },
    tts: { ...doc.tts, enabled: true, text: "Danke", read_user_text: true }, layers: [...layers, clip] };
}

const FRAME: AlertFrame = { w: 800, h: 600, x: 12.5, y: 20, sw: 40 };

/** A small alert with one text and a video of 12 s, with a canvas and place of its own if `framed`. */
function placedDocument(mediaId: number, framed: boolean, ordered: boolean): AlertDocument {
  const doc = createStandardAlertDocument();
  const title: TextLayer = { id: "title", type: "text", name: "Titel", text: "{name}", role: "main",
    font: "Schibsted Grotesk", weight: 700, size_pct: 8, color: "#ffffff", stroke: null, shadow: null, align: "center",
    valign: "middle", max_lines: 1, bg: null, x: 0, y: 60, w: 100, h: 20, z: 2, opacity: 1, enter: still, exit: still,
    states: ["normal"] };
  const clip: VideoLayer = { id: "clip", type: "video", name: "Clip", media_id: mediaId, audio: true, loop: false,
    fit: "cover", x: 0, y: 0, w: 100, h: 50, z: 1, opacity: 1, enter: still, exit: still, states: ["normal"] };
  return { ...doc, ...(framed ? { frame: FRAME } : {}),
    duration: { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true },
    tts: { ...doc.tts, enabled: ordered, text: "Danke", read_user_text: true,
      ...(ordered ? { order: { announcement: "before", message: "after" } } : {}) },
    layers: [title, clip] };
}

/** Answer of the speech service for exactly this text. */
const speechAnswer = (text: string, ms: number): FetchFixture =>
  ({ bodyIncludes: JSON.stringify({ text }), body: { audioContent: btoa("x".repeat(ms * 4)) } });

async function setup(options: { anchored?: boolean; trimmed?: boolean; caps?: string[];
  doc?: (mediaId: number) => AlertDocument } = {}) {
  const channelId = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(channelId);
  channelStubs.add(stub as unknown as ChannelAlarmStub);
  const instance = stub as unknown as StageChannel;
  await instance.suppressAlarmsForTest(true);
  await instance.activate(channelId);
  const { overlay: generation } = await instance.getLinkGenerations();
  const token = await signLink((env as unknown as WorkerEnvironment).LINK_KEY!, channelId, "o", generation);
  const upgrade = await instance.fetch(new Request("https://alertwerk.test/ws?r=overlay", {
    headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` }
  }));
  expect(upgrade.status).toBe(101);
  const socket = (upgrade as Response & { webSocket: WebSocket }).webSocket;
  const packets: string[] = [];
  socket.accept();
  testSockets.add(socket);
  socket.addEventListener("message", (message) => {
    const text = String(message.data);
    if ((JSON.parse(text) as { t: string }).t === "alert") packets.push(text);
  });
  socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, caps: options.caps ?? ["trim", "after_voice"] }));
  await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).not.toBeNull());

  const request = async (path: string, method: string, body: unknown, status: number): Promise<Record<string, unknown>> => {
    const response = await instance.fetch(new Request(`https://channel.internal${path}`, { method,
      headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(body) }));
    expect(response.status, await response.clone().text()).toBe(status);
    return await response.json() as Record<string, unknown>;
  };
  const mediaId = await instance.insertMediaForTest("video", "clip", 12_000);
  if (options.trimmed) await request(`/media/${String(mediaId)}`, "PATCH", { trim_start_ms: 2_000, trim_end_ms: 8_000 }, 200);
  const created = await request("/alerts", "POST",
    { name: "Stimme", doc: options.doc?.(mediaId) ?? voiceDocument(mediaId, options.anchored), expected_revision: 0 }, 201);
  await alertInFirstScene(channelId, created);
  const ruleId = await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec<{ id: number }>(
    "SELECT id FROM rule WHERE event_type = 'channel.cheer' AND is_fallback = 1").one().id);
  await instance.setLegacyRuleActionsForTest(ruleId, [],
    [{ weight_pct: 100, actions: [{ type: "alert", alert_id: created.id }] }]);
  await instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
  // The fixture of the speech service answers with 4 bytes per millisecond. One answer serves one synthesis.
  await instance.setFetchFixturesForTest([{ body: { audioContent: btoa("x".repeat(SPEECH_MS * 4)) } }]);

  const row = async (id: string): Promise<Record<string, unknown>> => (await instance.eventByMessageIdForTest(id))!;
  /** Replaces only what differs from run to run; times, deadlines, texts and `fx` stay. */
  const fixed = (text: string): string => text.replaceAll(channelId, "CHANNEL")
    .replace(/^\{"t":"alert","id":"\d+"/u, '{"t":"alert","id":"ID"')
    .replace(/"delivery_id":"[^"]*"/gu, '"delivery_id":"DELIVERY"')
    .replace(/"at":\d+/gu, '"at":"AT"')
    .replace(/\?t=[^"&]+/gu, "?t=TOKEN");
  /** Delivers the next queued alert, returns both texts and reports the alert as played. */
  const deliver = async (id: string): Promise<DeliveryText> => {
    const before = packets.length;
    await instance.processQueuedAlertForTest();
    await vi.waitFor(() => expect(packets).toHaveLength(before + 1));
    const packet = packets.at(-1)!;
    const render = String((await row(id)).render);
    const alert = JSON.parse(packet) as { id: string; delivery_id: string };
    socket.send(JSON.stringify({ t: "started", id: alert.id, delivery_id: alert.delivery_id }));
    socket.send(JSON.stringify({ t: "done", id: alert.id, delivery_id: alert.delivery_id, reason: "ok" }));
    await vi.waitFor(async () => expect(await row(id)).toMatchObject({ status: "done" }));
    return { packet: fixed(packet), render: fixed(render) };
  };
  const play = async (id: string): Promise<DeliveryText> => {
    expect(await instance.ingest("channel.cheer", "1", id, Date.now(),
      fixtureFor("channel.cheer", { broadcasterId: channelId, actorId: "viewer-fixture" }), { isTest: true })).toBe("accepted");
    return await deliver(id);
  };
  const replay = async (id: string): Promise<DeliveryText> => {
    const { message_id: replayId } = await request(`/events/${String((await row(id)).seq)}/replay`, "POST", {}, 202) as
      { message_id: string };
    return await deliver(replayId);
  };
  return { instance, play, replay };
}

function expectDelivery(actual: DeliveryText, name: keyof typeof EXPECTED_DELIVERY): void {
  expectTexts(actual, EXPECTED_DELIVERY[name]);
}

function expectTexts(actual: DeliveryText, expected: DeliveryText): void {
  expect(actual.packet).toBe(expected.packet);
  // `overlays` and `alert_record_id` came later than the references. Everything else is compared as text, in its order.
  const { overlays, alert_record_id: recordId, ...render } = JSON.parse(actual.render) as Record<string, unknown>;
  expect(JSON.stringify(render)).toBe(expected.render);
  expect(overlays).toEqual({ main: "sent" });
  expect(recordId).toEqual(expect.stringMatching(/^[0-9a-f-]{36}$/u));
}

describe("delivery baseline without an order of speech", () => {
  it("keeps the delivery of a voice at the start with the message", async () => {
    const test = await setup();
    expectDelivery(await test.play("start"), "voice at the start");
  });

  it("keeps the delivery of an alert with layer anchors", async () => {
    const test = await setup({ anchored: true });
    expectDelivery(await test.play("anchored"), "layer anchors");
  });

  it.each([
    ["with trim", ["trim", "after_voice"], "trim, page with trim", "replay, page with trim"],
    ["without trim", ["after_voice"], "trim, page without trim", "replay, page without trim"]
  ] as const)("keeps delivery and replay of a trimmed video for a page %s", async (_name, caps, first, again) => {
    const test = await setup({ trimmed: true, caps: [...caps] });
    expectDelivery(await test.play("trimmed"), first);
    expectDelivery(await test.replay("trimmed"), again);
  });

  it("keeps the delivery of speech from the audio cache", async () => {
    const test = await setup();
    await test.play("first");
    expectDelivery(await test.play("second"), "audio cache hit");
  });

  it("keeps the delivery when the speech service fails", async () => {
    const test = await setup();
    await test.instance.setFetchFixturesForTest([{ status: 500, body: {} }]);
    expectDelivery(await test.play("unavailable"), "speech service fails");
  });

  it("keeps the delivery when a blocked term is in the template", async () => {
    const test = await setup();
    await test.instance.setBlockTermsForTest(["Danke"]);
    expectDelivery(await test.play("policy"), "blocked term in the template");
  });
});

describe("delivery baseline with and without a place of its own", () => {
  it.each([["with frame", true], ["without frame", false]] as const)(
    "keeps delivery and replay of a trimmed video %s", async (name, framed) => {
      const test = await setup({ trimmed: true, doc: (mediaId) => placedDocument(mediaId, framed, false) });
      expectTexts(await test.play("trimmed"), EXPECTED_PLACED_DELIVERY[`trim, ${name}`]);
      expectTexts(await test.replay("trimmed"), EXPECTED_PLACED_DELIVERY[`trim, ${name}, replay`]);
    });

  it.each([
    ["with frame", "with voice_parts", true, ["trim", "after_voice", "voice_parts"]],
    ["with frame", "without voice_parts", true, ["trim", "after_voice"]],
    ["without frame", "with voice_parts", false, ["trim", "after_voice", "voice_parts"]],
    ["without frame", "without voice_parts", false, ["trim", "after_voice"]]
  ] as const)("keeps delivery and replay of an order of speech %s for a page %s", async (name, page, framed, caps) => {
    const test = await setup({ caps: [...caps], doc: (mediaId) => placedDocument(mediaId, framed, true) });
    await test.instance.setFetchFixturesForTest(page === "with voice_parts"
      ? [speechAnswer("Danke", 3_000), speechAnswer("Hallo zusammen!", 5_000)]
      : [speechAnswer("Danke Hallo zusammen!", 8_000)]);
    expectTexts(await test.play("ordered"), EXPECTED_PLACED_DELIVERY[`order, ${name}, page ${page}`]);
    expectTexts(await test.replay("ordered"), EXPECTED_PLACED_DELIVERY[`order, ${name}, page ${page}, replay`]);
  });
});
