import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { signLink } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import type { WorkerEnvironment } from "../../src/index";
import type { AlertDocument, ResolvedScene, TextLayer, VideoLayer } from "../../src/shared/types";
import { actorHeaders } from "./actor";
import { alertInFirstScene } from "./first-scene";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, type ChannelAlarmStub } from "./test-lifecycle";

interface StageChannel {
  activate(channelId: string): Promise<boolean>;
  fetch(request: Request): Promise<Response>;
  suppressAlarmsForTest(suppress: boolean): Promise<void>;
  getLinkGenerations(): Promise<{ overlay: number; goal: number }>;
  ownerHelloAtForTest(role: "overlay" | "goal"): Promise<number | null>;
  ingest(type: string, version: string, id: string, at: number, event: Record<string, unknown>,
    options?: Record<string, unknown>): Promise<string>;
  processQueuedAlertForTest(now?: number): Promise<void>;
  processTopfiForTest(now?: number): Promise<void>;
  eventByMessageIdForTest(id: string): Promise<Record<string, unknown> | null>;
  insertMediaForTest(kind: "video" | "image", name: string, durationMs?: number | null): Promise<number>;
  setLegacyRuleActionsForTest(ruleId: number, alwaysActions: unknown[], choices?: unknown[]): Promise<void>;
  setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
  setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown }>): Promise<void>;
}

interface AlertMessage {
  id: string;
  delivery_id: string;
  deadline_ms: number;
  scene: ResolvedScene;
}

const SPEECH_MS = 5_000;
const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
const channelStubs = new Set<ChannelAlarmStub>();
const testSockets = new Set<WebSocket>();

afterEach(async () => {
  await cleanupWorkerTestEnvironment(channelStubs, new Set(), testSockets);
});

/** Speaks first (the title leaves with the voice), then plays the video. */
function orderedDocument(mediaId: number, ordered = true): AlertDocument {
  const doc = createStandardAlertDocument();
  const title = doc.layers.find((layer): layer is TextLayer => layer.type === "text" && layer.role === "main")!;
  const clip: VideoLayer = { id: "clip", type: "video", name: "Clip", media_id: mediaId, audio: true, loop: false,
    fit: "cover", x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: still, exit: still, states: ["normal"],
    ...(ordered ? { start: "after_voice" as const } : {}) };
  return { ...doc, duration: { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true },
    tts: { ...doc.tts, enabled: true, text: "Danke" },
    layers: [{ ...title, ...(ordered ? { end: "with_voice" as const } : {}) }, clip] };
}

async function setup(trimmed: boolean) {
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
  const alerts: AlertMessage[] = [];
  socket.accept();
  testSockets.add(socket);
  socket.addEventListener("message", (message) => {
    const value = JSON.parse(String(message.data)) as { t: string };
    if (value.t === "alert") alerts.push(value as unknown as AlertMessage);
  });
  socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, caps: ["trim", "after_voice"] }));
  await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).not.toBeNull());

  const request = async (path: string, method: string, body: unknown, status: number): Promise<Record<string, unknown>> => {
    const response = await instance.fetch(new Request(`https://channel.internal${path}`, { method,
      headers: { ...actorHeaders(), "content-type": "application/json" }, body: JSON.stringify(body) }));
    expect(response.status, await response.clone().text()).toBe(status);
    return await response.json() as Record<string, unknown>;
  };
  const mediaId = await instance.insertMediaForTest("video", "clip", 12_000);
  if (trimmed) await request(`/media/${String(mediaId)}`, "PATCH", { trim_start_ms: 2_000, trim_end_ms: 8_000 }, 200);
  const created = await request("/alerts", "POST", { name: "Ablauf", doc: orderedDocument(mediaId), expected_revision: 0 }, 201);
  const alertId = created.id as number;
  await alertInFirstScene(channelId, created);
  const ruleId = await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec<{ id: number }>(
    "SELECT id FROM rule WHERE event_type = 'channel.cheer' AND is_fallback = 1").one().id);
  const setAction = (action: unknown): Promise<void> =>
    instance.setLegacyRuleActionsForTest(ruleId, [], [{ weight_pct: 100, actions: [action] }]);
  // The fixture of the speech service answers with 4 bytes per millisecond.
  await instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
  await instance.setFetchFixturesForTest([{ body: { audioContent: btoa("x".repeat(SPEECH_MS * 4)) } }]);

  const row = async (id: string): Promise<Record<string, unknown>> => (await instance.eventByMessageIdForTest(id))!;
  const enqueue = async (id: string): Promise<void> => {
    expect(await instance.ingest("channel.cheer", "1", id, Date.now(),
      fixtureFor("channel.cheer", { broadcasterId: channelId, actorId: "viewer-fixture" }), { isTest: true })).toBe("accepted");
  };
  /** Waits for the alert that `process` puts on the stage and reports it as played. */
  const played = async (id: string, process: () => Promise<void>): Promise<AlertMessage> => {
    const before = alerts.length;
    await process();
    await vi.waitFor(() => expect(alerts).toHaveLength(before + 1));
    const alert = alerts.at(-1)!;
    socket.send(JSON.stringify({ t: "started", id: alert.id, delivery_id: alert.delivery_id }));
    socket.send(JSON.stringify({ t: "done", id: alert.id, delivery_id: alert.delivery_id, reason: "ok" }));
    await vi.waitFor(async () => expect(await row(id)).toMatchObject({ status: "done" }));
    return alert;
  };
  return { instance, mediaId, alertId, revision: created.revision, recordId: created.record_id, request, setAction, row, enqueue, played };
}

/** Block, layer fields, times and deadline of the document above: 5 s voice, then 12 s video or 6 s of it. */
function expectOrder(alert: AlertMessage, trimmed: boolean): void {
  const restMs = trimmed ? 6_000 : 12_000;
  expect(alert.scene.after_voice).toEqual({ voice_end_ms: 5_000, wait_ms: 2_000, min_visible_ms: 0, rest_ms: restMs });
  expect(alert.scene.layers.map(({ type, start, end }) => ({ type, start, end }))).toEqual(expect.arrayContaining([
    { type: "text", start: undefined, end: "with_voice" }, { type: "video", start: "after_voice", end: undefined }]));
  expect(alert.scene).toMatchObject({ visible_ms: 5_000 + restMs, tts: { start_ms: 0, ms: 5_000 } });
  // A late video needs no start reserve.
  expect(alert.scene).not.toHaveProperty("start_wait_ms");
  expect(alert.deadline_ms).toBe(5_000 + 2_000 + restMs + 2_000);
  const { media } = alert.scene.layers.find((layer) => layer.id === "clip")!;
  if (trimmed) expect(media?.trim).toEqual({ start_ms: 2_000, end_ms: 8_000 });
  else expect(media).not.toHaveProperty("trim");
}

describe("order after the voice on the stage", () => {
  it.each([["untrimmed", false], ["trimmed", true]] as const)(
    "replays the order of the stored scene, whatever the alert says now (%s)", async (_name, trimmed) => {
      const test = await setup(trimmed);
      await test.setAction({ type: "alert", alert_id: test.alertId });
      await test.enqueue("ordered");
      const first = await test.played("ordered", () => test.instance.processQueuedAlertForTest());
      expectOrder(first, trimmed);

      await test.request(`/alerts/${String(test.alertId)}`, "PUT",
        { name: "Ablauf", doc: orderedDocument(test.mediaId, false), expected_revision: test.revision,
          expected_record_id: test.recordId }, 200);
      const { message_id: replayId } = await test.request(
        `/events/${String((await test.row("ordered")).seq)}/replay`, "POST", {}, 202) as { message_id: string };
      const again = await test.played(replayId, () => test.instance.processQueuedAlertForTest());
      expect(again.scene).toEqual(first.scene);
      expect(again.deadline_ms).toBe(first.deadline_ms);

      // The changed alert itself plays without an order, so the replay did not just read it again.
      await test.enqueue("changed");
      const changed = await test.played("changed", () => test.instance.processQueuedAlertForTest());
      expect(changed.scene).not.toHaveProperty("after_voice");
      expect(changed.scene.layers.some((layer) => layer.start !== undefined || layer.end !== undefined)).toBe(false);
    });

  it.each([["untrimmed", false], ["trimmed", true]] as const)(
    "sends the same order for the local fallback of Topfi (%s)", async (_name, trimmed) => {
      const test = await setup(trimmed);
      await test.setAction({ type: "topfi", fallback_alert_id: test.alertId, after_busy: "fallback" });
      await test.enqueue("fallback");
      expectOrder(await test.played("fallback", () => test.instance.processTopfiForTest()), trimmed);
    });
});
