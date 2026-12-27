import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { signLink } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import type { WorkerEnvironment } from "../../src/index";
import { parseSceneTrim } from "../../src/shared/scene-trim";
import type { AlertDocument, ResolvedScene, VideoLayer } from "../../src/shared/types";
import { actorHeaders } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, holdFetchRequest, type ChannelAlarmStub } from "./test-lifecycle";
import { answerHelixWithNothing } from "./network-guard";

interface TrimChannel {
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
  alertMediaStateForTest(alertId: number): Promise<{ media_last_id: number | null; media_next_id: number | null }>;
  setAlertMediaStateForTest(alertId: number, lastId: number | null, nextId: number | null): Promise<void>;
  setLegacyRuleActionsForTest(ruleId: number, alwaysActions: unknown[], choices?: unknown[]): Promise<void>;
  setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
  setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown }>): Promise<void>;
  runAlarmForTest(deadlineMs?: number): Promise<void>;
  nextWakeForTest(now: number): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
}

interface AlertMessage {
  id: string;
  delivery_id: string;
  deadline_ms: number;
  scene: ResolvedScene;
}

type Prefetched = { url: string; kind: string; full?: true; start_ms?: number };

const channelStubs = new Set<ChannelAlarmStub>();
const testSockets = new Set<WebSocket>();

afterEach(async () => {
  vi.unstubAllGlobals();
  await cleanupWorkerTestEnvironment(channelStubs, new Set(), testSockets);
});

async function openOverlay(instance: TrimChannel, channelId: string, canTrim: boolean) {
  const { overlay: generation } = await instance.getLinkGenerations();
  const token = await signLink((env as unknown as WorkerEnvironment).LINK_KEY!, channelId, "o", generation);
  const response = await instance.fetch(new Request("https://alertwerk.test/ws?r=overlay", {
    headers: { upgrade: "websocket", "sec-websocket-protocol": `alertwerk.v1, tok.${token}` }
  }));
  expect(response.status).toBe(101);
  const socket = (response as Response & { webSocket: WebSocket }).webSocket;
  const messages: Array<Record<string, unknown>> = [];
  socket.accept();
  testSockets.add(socket);
  socket.addEventListener("message", (message) => {
    messages.push(JSON.parse(String(message.data)) as Record<string, unknown>);
  });
  const before = await instance.ownerHelloAtForTest("overlay") ?? 0;
  socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080, ...(canTrim ? { caps: ["trim"] } : {}) }));
  await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(before));
  return {
    socket, messages,
    alerts: () => messages.filter((message) => message.t === "alert") as unknown as AlertMessage[],
    prefetches: () => messages.filter((message) => message.t === "prefetch").map((message) => message.media as Prefetched[])
  };
}

type Overlay = Awaited<ReturnType<typeof openOverlay>>;

const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };

function videoLayer(mediaId: number, patch: Partial<VideoLayer> = {}): VideoLayer {
  return { id: "clip", type: "video", name: "Clip", media_id: mediaId, audio: false, loop: false, fit: "cover",
    x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: still, exit: still, states: ["normal", "neutral"], ...patch };
}

const exactDuration: AlertDocument["duration"] = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };
const fixedDuration = (ms: number): AlertDocument["duration"] => ({ mode: "fixed", min_ms: ms, max_ms: ms });

function mediaDocument(layers: VideoLayer[], patch: Partial<AlertDocument> = {}): AlertDocument {
  const doc = createStandardAlertDocument();
  return { ...doc, layers: [...doc.layers, ...layers], ...patch };
}

function clipOf(alert: AlertMessage) {
  return alert.scene.layers.find((layer) => layer.id === "clip");
}

async function setup(options: { canTrim?: boolean } = {}) {
  const channelId = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(channelId);
  channelStubs.add(stub as unknown as ChannelAlarmStub);
  const instance = stub as unknown as TrimChannel;
  await instance.suppressAlarmsForTest(true);
  await instance.activate(channelId);
  const overlay = await openOverlay(instance, channelId, options.canTrim ?? true);
  const sql = <T extends Record<string, SqlStorageValue>>(query: string, ...bindings: unknown[]): Promise<T[]> =>
    runInDurableObject(stub, (_instance, state) => state.storage.sql.exec<T>(query, ...bindings as SqlStorageValue[]).toArray());
  const request = (path: string, method = "GET", body?: unknown): Promise<Response> => instance.fetch(new Request(
    `https://channel.internal${path}`, { method, headers: { ...actorHeaders(), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));
  const video = (name: string, durationMs: number | null): Promise<number> => instance.insertMediaForTest("video", name, durationMs);
  const trim = async (id: number, start: number | null, end: number | null): Promise<void> => {
    const response = await request(`/media/${String(id)}`, "PATCH", { trim_start_ms: start, trim_end_ms: end });
    expect(response.status, await response.clone().text()).toBe(200);
  };
  const sound = async (durationMs: number | null): Promise<number> => (await sql<{ id: number }>(
    `INSERT INTO media (r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at)
     VALUES ('c/fixture/media/sound', 'audio', 'audio/mpeg', 1, ?, NULL, NULL, 'sound', 1) RETURNING id`,
    durationMs))[0]!.id;
  const setActions = async (actions: unknown[]): Promise<void> => {
    const rule = (await sql<{ id: number }>(
      "SELECT id FROM rule WHERE event_type = 'channel.cheer' AND is_fallback = 1"))[0]!;
    await instance.setLegacyRuleActionsForTest(rule.id, [], [{ weight_pct: 100, actions }]);
  };
  const createAlert = async (doc: AlertDocument): Promise<number> => {
    const response = await request("/alerts", "POST", { name: `Alert ${crypto.randomUUID()}`, doc, expected_revision: 0 });
    expect(response.status, await response.clone().text()).toBe(201);
    const { id } = await response.json() as { id: number };
    await setActions([{ type: "alert", alert_id: id }]);
    return id;
  };
  const enqueue = async (id: string, patch: Record<string, unknown> = {}): Promise<void> => {
    expect(await instance.ingest("channel.cheer", "1", id, Date.now(), {
      ...fixtureFor("channel.cheer", { broadcasterId: channelId, actorId: "viewer-fixture" }), ...patch
    }, { isTest: true })).toBe("accepted");
  };
  const row = async (id: string): Promise<Record<string, unknown>> => (await instance.eventByMessageIdForTest(id))!;
  const render = async (id: string) => JSON.parse(String((await row(id)).render)) as Record<string, unknown>;
  const deliver = async (target: Overlay = overlay): Promise<AlertMessage> => {
    const before = target.alerts().length;
    await instance.processQueuedAlertForTest();
    await vi.waitFor(() => expect(target.alerts()).toHaveLength(before + 1));
    return target.alerts().at(-1)!;
  };
  const finish = async (id: string, alert: AlertMessage, target: Overlay = overlay): Promise<void> => {
    target.socket.send(JSON.stringify({ t: "started", id: alert.id, delivery_id: alert.delivery_id }));
    target.socket.send(JSON.stringify({ t: "done", id: alert.id, delivery_id: alert.delivery_id, reason: "ok" }));
    await vi.waitFor(async () => expect(await row(id)).toMatchObject({ status: "done" }));
  };
  const play = async (id: string, target: Overlay = overlay): Promise<AlertMessage> => {
    await enqueue(id);
    const alert = await deliver(target);
    await finish(id, alert, target);
    return alert;
  };
  /** Queues a replay of an event and delivers it to `target`. */
  const replay = async (id: string, target: Overlay = overlay): Promise<AlertMessage> => {
    const response = await request(`/events/${String((await row(id)).seq)}/replay`, "POST");
    expect(response.status, await response.clone().text()).toBe(202);
    const { message_id: replayId } = await response.json() as { message_id: string };
    const alert = await deliver(target);
    await finish(replayId, alert, target);
    return alert;
  };
  const reconnect = (canTrim: boolean): Promise<Overlay> => openOverlay(instance, channelId, canTrim);
  return { channelId, stub, instance, overlay, sql, request, video, trim, sound, setActions, createAlert, enqueue, row,
    render, deliver, finish, play, replay, reconnect };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

/** Speech of the given length: the fixture answers with 4 bytes per millisecond. */
async function withSpeech(test: Fixture, ms: number): Promise<void> {
  await test.instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
  await test.instance.setFetchFixturesForTest([{ body: { audioContent: btoa("x".repeat(ms * 4)) } }]);
}

const speechDoc = (): Partial<AlertDocument> => ({ tts: { ...createStandardAlertDocument().tts, enabled: true, text: "Danke" } });

describe("length of a trimmed video", () => {
  it("plays the clip length in exact mode and caps it at 30 s", async () => {
    const test = await setup();
    const id = await test.video("clip", 40_000);
    await test.createAlert(mediaDocument([videoLayer(id)], { duration: exactDuration }));
    await test.trim(id, 5_000, 15_000);
    const short = await test.play("short-clip");
    expect(short).toMatchObject({ deadline_ms: 14_000, scene: { visual_ms: 10_000, visible_ms: 10_000, start_wait_ms: 2_000 } });
    expect(clipOf(short)?.media).toMatchObject({ kind: "video", trim: { start_ms: 5_000, end_ms: 15_000 } });
    await test.trim(id, 2_000, 39_000);
    const long = await test.play("long-clip");
    expect(long).toMatchObject({ deadline_ms: 34_000, scene: { visual_ms: 30_000, visible_ms: 30_000 } });
    // The stored scene stays untrimmed; the trim is stored next to it.
    const render = await test.render("long-clip");
    expect(render).toMatchObject({ deadline_ms: 34_000, scene: { visual_ms: 30_000 },
      trim: { layers: [{ id: "clip", start_ms: 2_000, end_ms: 39_000, ms: 37_000 }], visible_ms: 30_000, deadline_ms: 34_000 } });
    expect(JSON.stringify(render.scene)).not.toContain("trim");
  });

  it("trims only the chosen list entry", async () => {
    const test = await setup();
    const trimmed = await test.video("trimmed", 20_000);
    const plain = await test.video("plain", 20_000);
    const alertId = await test.createAlert(mediaDocument([videoLayer(trimmed, { media_list: { ids: [trimmed, plain] } })],
      { duration: exactDuration }));
    await test.trim(trimmed, 1_000, 5_000);
    await test.instance.setAlertMediaStateForTest(alertId, trimmed, plain);
    const untouched = await test.play("plain-entry");
    expect(untouched.scene).toMatchObject({ visible_ms: 20_000 });
    expect(clipOf(untouched)?.media).not.toHaveProperty("trim");
    expect(await test.render("plain-entry")).not.toHaveProperty("trim");
    await test.instance.setAlertMediaStateForTest(alertId, plain, trimmed);
    const cut = await test.play("trimmed-entry");
    expect(cut).toMatchObject({ deadline_ms: 8_000, scene: { visible_ms: 4_000 } });
    expect(clipOf(cut)?.media?.trim).toEqual({ start_ms: 1_000, end_ms: 5_000 });
  });

  it("reserves the seek time inside the 60 s stage limit", async () => {
    const test = await setup();
    const id = await test.video("clip", 20_000);
    await test.createAlert(mediaDocument([videoLayer(id)], { duration: fixedDuration(60_000) }));
    await test.trim(id, 2_000, null);
    expect(await test.play("with-start")).toMatchObject({ deadline_ms: 60_000,
      scene: { start_wait_ms: 2_000, visual_ms: 60_000, visible_ms: 56_000, audio_end_ms: 56_000 } });
    await test.trim(id, null, 8_000);
    const endOnly = await test.play("end-only");
    expect(endOnly).toMatchObject({ deadline_ms: 60_000, scene: { visible_ms: 60_000 } });
    expect(endOnly.scene).not.toHaveProperty("start_wait_ms");
    expect(endOnly.scene).not.toHaveProperty("audio_end_ms");
  });

  it("keeps the file-based deadline for a pure end trim", async () => {
    const test = await setup();
    const id = await test.video("clip", 30_000);
    const soundId = await test.sound(null);
    await test.createAlert(mediaDocument([videoLayer(id)], { duration: fixedDuration(6_000), sound_media_id: soundId }));
    const untrimmed = await test.play("untrimmed");
    await test.trim(id, null, 4_000);
    const trimmed = await test.play("trimmed");
    expect(untrimmed.deadline_ms).toBe(32_000);
    expect(trimmed.deadline_ms).toBe(untrimmed.deadline_ms);
    expect(trimmed.scene).toMatchObject({ visible_ms: 6_000, sound: { url: expect.any(String) as string } });
    expect(trimmed.scene.sound).not.toHaveProperty("ms");
    expect(clipOf(trimmed)?.media?.trim).toEqual({ start_ms: 0, end_ms: 4_000 });
  });

  it("marks an uncertain end only for at_most", async () => {
    const test = await setup();
    const unknown = await test.video("unknown", null);
    const known = await test.video("known", 20_000);
    const alertId = await test.createAlert(mediaDocument([videoLayer(unknown, { media_list: { ids: [unknown, known] } })],
      { duration: exactDuration }));
    await test.trim(unknown, null, 10_000);
    await test.trim(known, null, 10_000);
    await test.instance.setAlertMediaStateForTest(alertId, known, unknown);
    expect(await test.play("at-most")).toMatchObject({ deadline_ms: 14_000,
      scene: { visible_ms: 10_000, end_uncertain: true, early_end: { layers: ["clip"], min_ms: 0 } } });
    expect((await test.render("at-most")).trim).toMatchObject({ end_uncertain: true,
      early_end: { layers: ["clip"], min_ms: 0 } });
    await test.instance.setAlertMediaStateForTest(alertId, unknown, known);
    const exact = await test.play("exact");
    expect(exact.scene).toMatchObject({ visible_ms: 10_000 });
    expect(exact.scene).not.toHaveProperty("end_uncertain");
    expect((await test.render("exact")).trim).toMatchObject({ end_uncertain: null });
  });

  it("never ends a repeated deciding clip early", async () => {
    const test = await setup();
    const unknown = await test.video("unknown", null);
    const short = await test.video("short", 3_000);
    // The chosen entry repeats; a shorter extra video beside it must not end the alert when it stops.
    const alertId = await test.createAlert(mediaDocument([
      videoLayer(unknown, { loop: true, media_list: { ids: [unknown, short] } }),
      videoLayer(short, { id: "extra", name: "Extra" })
    ], { duration: exactDuration }));
    await test.trim(unknown, null, 10_000);
    await test.trim(short, null, 2_000);
    await test.instance.setAlertMediaStateForTest(alertId, short, unknown);
    const alert = await test.play("looping");
    expect(alert.scene).toMatchObject({ visible_ms: 10_000 });
    expect(alert.scene).not.toHaveProperty("end_uncertain");
    expect(alert.scene).not.toHaveProperty("early_end");
    expect((await test.render("looping")).trim).toMatchObject({ end_uncertain: null, early_end: null });
  });

  it("repeats a short looping video for the still duration on every overlay page", async () => {
    for (const canTrim of [true, false]) {
      const test = await setup({ canTrim });
      const id = await test.video("loop", 2_000);
      await test.createAlert(mediaDocument([videoLayer(id, { loop: true })], { duration: exactDuration }));
      expect(await test.play("short-loop")).toMatchObject({ deadline_ms: 10_000, scene: { visual_ms: 6_000, visible_ms: 6_000 } });
      expect(await test.render("short-loop")).not.toHaveProperty("trim");
    }
  });

  it("keeps sound and speech inside the stage budget", async () => {
    const test = await setup();
    const id = await test.video("clip", 20_000);
    const soundId = await test.sound(58_000);
    await test.createAlert(mediaDocument([videoLayer(id)], { duration: fixedDuration(60_000), sound_media_id: soundId,
      ...speechDoc() }));
    await test.trim(id, 2_000, null);
    await withSpeech(test, 10_000);
    const reserved = await test.play("reserved");
    expect(reserved).toMatchObject({ deadline_ms: 60_000, scene: { start_wait_ms: 2_000, visible_ms: 56_000,
      audio_end_ms: 56_000, tts: { start_ms: 4_000, ms: 10_000 } } });
    await test.trim(id, null, 8_000);
    await withSpeech(test, 10_000);
    const plain = await test.play("without-reserve");
    expect(plain.scene).not.toHaveProperty("audio_end_ms");
    expect(plain.scene).not.toHaveProperty("start_wait_ms");
    expect(plain.deadline_ms).toBe(60_000);
  });
});

describe("one decision per delivery", () => {
  it("sends old overlays the scene without the trim", async () => {
    const test = await setup({ canTrim: false });
    const id = await test.video("clip", 20_000);
    await test.createAlert(mediaDocument([videoLayer(id, { media_list: { ids: [id] } })], { duration: exactDuration }));
    await test.trim(id, 2_000, 8_000);
    const alert = await test.play("old-page");
    expect(alert).toMatchObject({ deadline_ms: 24_000, scene: { visual_ms: 20_000, visible_ms: 20_000 } });
    expect(JSON.stringify(alert)).not.toContain("trim");
    expect(alert.scene).not.toHaveProperty("end_uncertain");
    // The trim is stored anyway, for a replay on a newer page.
    expect((await test.render("old-page")).trim).toMatchObject({ visible_ms: 6_000, deadline_ms: 10_000 });
  });

  it("takes the trim that is stored when the scene is put together", async () => {
    const test = await setup();
    const id = await test.video("clip", 20_000);
    await test.createAlert(mediaDocument([videoLayer(id)], { duration: exactDuration }));
    await test.trim(id, 1_000, 5_000);
    await test.instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [] } }]);
    await test.enqueue("held", { user_id: uniqueTwitchId() });
    const held = await holdFetchRequest(test.instance, "/helix/users");
    const processing = test.instance.processQueuedAlertForTest();
    await held.reached();
    await test.trim(id, 3_000, 9_000);
    await held.release();
    await processing;
    await vi.waitFor(() => expect(test.overlay.alerts()).toHaveLength(1));
    const alert = test.overlay.alerts()[0]!;
    expect(clipOf(alert)?.media?.trim).toEqual({ start_ms: 3_000, end_ms: 9_000 });
    expect(alert.scene.visible_ms).toBe(6_000);
    expect((await test.render("held")).trim).toMatchObject({ layers: [{ id: "clip", start_ms: 3_000, end_ms: 9_000 }] });
  });

  it("delivers nothing when the owner changes while the scene is prepared", async () => {
    // The next delivery looks up the avatar again.
    answerHelixWithNothing("users");
    const test = await setup();
    const id = await test.video("clip", 20_000);
    await test.createAlert(mediaDocument([videoLayer(id)], { duration: exactDuration }));
    await test.trim(id, 1_000, 5_000);
    await test.instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [] } }]);
    await test.enqueue("owner-change", { user_id: uniqueTwitchId() });
    const held = await holdFetchRequest(test.instance, "/helix/users");
    const processing = test.instance.processQueuedAlertForTest();
    await held.reached();
    const second = await test.reconnect(false);
    await held.release();
    await processing;
    await vi.waitFor(async () => expect(await test.row("owner-change")).toMatchObject({ status: "queued" }));
    expect(test.overlay.alerts()).toHaveLength(0);
    expect(second.alerts()).toHaveLength(0);
    // The page that now owns the stage cannot trim: the next delivery decides for it.
    const alert = await test.deliver(second);
    expect(JSON.stringify(alert)).not.toContain("trim");
    expect(alert.scene.visible_ms).toBe(20_000);
  });

  it("decides the same for an immediate Topfi fallback", async () => {
    for (const canTrim of [false, true]) {
      const test = await setup({ canTrim });
      const id = await test.video("clip", 20_000);
      const alertId = await test.createAlert(mediaDocument([videoLayer(id)], { duration: exactDuration }));
      await test.trim(id, 2_000, 8_000);
      await test.setActions([{ type: "topfi", fallback_alert_id: alertId, after_busy: "fallback" }]);
      await test.enqueue("fallback");
      await test.instance.processTopfiForTest();
      await vi.waitFor(() => expect(test.overlay.alerts()).toHaveLength(1));
      const alert = test.overlay.alerts()[0]!;
      if (canTrim) {
        expect(alert).toMatchObject({ deadline_ms: 10_000, scene: { visible_ms: 6_000 } });
        expect(clipOf(alert)?.media?.trim).toEqual({ start_ms: 2_000, end_ms: 8_000 });
      } else {
        expect(alert).toMatchObject({ deadline_ms: 24_000, scene: { visible_ms: 20_000 } });
        expect(JSON.stringify(alert)).not.toContain("trim");
      }
    }
  });

  it("keeps sound and speech inside the stage budget for an immediate Topfi fallback", async () => {
    const test = await setup();
    const id = await test.video("clip", 20_000);
    const soundId = await test.sound(58_000);
    const alertId = await test.createAlert(mediaDocument([videoLayer(id)], { duration: fixedDuration(60_000),
      sound_media_id: soundId, ...speechDoc() }));
    await test.trim(id, 2_000, null);
    await withSpeech(test, 10_000);
    await test.setActions([{ type: "topfi", fallback_alert_id: alertId, after_busy: "fallback" }]);
    await test.enqueue("fallback-budget");
    await test.instance.processTopfiForTest();
    await vi.waitFor(() => expect(test.overlay.alerts()).toHaveLength(1));
    expect(test.overlay.alerts()[0]).toMatchObject({ deadline_ms: 60_000,
      scene: { start_wait_ms: 2_000, visible_ms: 56_000, audio_end_ms: 56_000 } });
  });

  it("leaves the queue TTL alone", async () => {
    const test = await setup();
    const id = await test.video("clip", 20_000);
    await test.createAlert(mediaDocument([videoLayer(id)], { duration: fixedDuration(60_000) }));
    await test.trim(id, 2_000, null);
    for (const [name, waitedMs, delivered] of [["in-time", 119_000, true], ["too-late", 121_000, false]] as const) {
      await test.enqueue(`${name}-first`);
      const first = await test.deliver();
      expect(first).toMatchObject({ deadline_ms: 60_000, scene: { start_wait_ms: 2_000 } });
      const holder = await test.row(`${name}-first`);
      expect(Number(holder.deadline_at)).toBeLessThanOrEqual(Date.now() + 63_000);
      await test.enqueue(`${name}-second`);
      await test.sql("UPDATE event SET received_at = ? WHERE message_id = ?", Date.now() - waitedMs, `${name}-second`);
      await test.finish(`${name}-first`, first);
      const before = test.overlay.alerts().length;
      await test.instance.processQueuedAlertForTest();
      if (delivered) {
        await vi.waitFor(() => expect(test.overlay.alerts()).toHaveLength(before + 1));
        await test.finish(`${name}-second`, test.overlay.alerts().at(-1)!);
      } else {
        expect(await test.row(`${name}-second`)).toMatchObject({ status: "expired" });
        expect((await test.render(`${name}-second`)).reason).toBe("queue_ttl");
        expect(test.overlay.alerts()).toHaveLength(before);
      }
    }
    // Nothing is left blocking the stage.
    expect((await test.play("afterwards")).scene).toMatchObject({ start_wait_ms: 2_000 });
  });
});

describe("stored scene and trim", () => {
  it("builds the trimmed scene from the stored one", async () => {
    type Case = (test: Fixture) => Promise<void>;
    const cases: Array<[string, Case]> = [
      ["exact", async (test) => {
        const id = await test.video("clip", 20_000);
        await test.createAlert(mediaDocument([videoLayer(id)], { duration: exactDuration }));
        await test.trim(id, 2_000, 8_000);
      }],
      ["fixed", async (test) => {
        const id = await test.video("clip", 20_000);
        await test.createAlert(mediaDocument([videoLayer(id)], { duration: fixedDuration(60_000) }));
        await test.trim(id, 2_000, null);
      }],
      ["media list", async (test) => {
        const a = await test.video("a", 20_000);
        const b = await test.video("b", 12_000);
        const alertId = await test.createAlert(mediaDocument([videoLayer(a, { media_list: { ids: [a, b] } })],
          { duration: exactDuration }));
        await test.trim(a, 4_000, 9_000);
        await test.instance.setAlertMediaStateForTest(alertId, b, a);
      }],
      ["repeated clip", async (test) => {
        const id = await test.video("clip", 20_000);
        await test.createAlert(mediaDocument([videoLayer(id, { loop: true })], { duration: exactDuration }));
        await test.trim(id, 1_000, 3_000);
      }],
      ["sound", async (test) => {
        const id = await test.video("clip", 20_000);
        await test.createAlert(mediaDocument([videoLayer(id)], { duration: exactDuration, sound_media_id: await test.sound(3_000) }));
        await test.trim(id, 2_000, 8_000);
      }],
      ["speech longer than the clip", async (test) => {
        const id = await test.video("clip", 20_000);
        await test.createAlert(mediaDocument([videoLayer(id)], { duration: exactDuration, ...speechDoc() }));
        await test.trim(id, 2_000, 4_000);
        await withSpeech(test, 12_000);
      }]
    ];
    for (const [name, prepare] of cases) {
      const test = await setup();
      await prepare(test);
      const first = await test.play(name);
      expect(clipOf(first)?.media?.trim, name).toEqual(expect.objectContaining({ start_ms: expect.any(Number) as number }));
      const raw = String((await test.row(name)).render);
      const render = JSON.parse(raw) as Record<string, unknown>;
      expect(Object.values(render).filter((value) => typeof value === "object" && value !== null && "canvas" in value),
        name).toHaveLength(1);
      expect(parseSceneTrim(render.trim), name).not.toBeNull();
      const again = await test.replay(name);
      expect(again.scene, name).toEqual(first.scene);
      expect(again.deadline_ms, name).toBe(first.deadline_ms);
    }
  });

  it("replays by the capability of the current owner", async () => {
    const test = await setup();
    const id = await test.video("clip", 20_000);
    await test.createAlert(mediaDocument([videoLayer(id)], { duration: exactDuration }));
    await test.trim(id, 2_000, 8_000);
    const original = await test.play("original");
    await test.trim(id, null, null);
    const trimmedReplay = await test.replay("original");
    expect(trimmedReplay.scene).toEqual(original.scene);
    expect(clipOf(trimmedReplay)?.media?.trim).toEqual({ start_ms: 2_000, end_ms: 8_000 });
    const old = await test.reconnect(false);
    const plainReplay = await test.replay("original", old);
    expect(plainReplay).toMatchObject({ deadline_ms: 24_000, scene: { visible_ms: 20_000 } });
    expect(JSON.stringify(plainReplay)).not.toContain("trim");
    // The stored record is the one the fallback version must tolerate (see the schema 16 tests).
    expect(parseSceneTrim((await test.render("original")).trim)).toEqual({
      layers: [{ id: "clip", start_ms: 2_000, end_ms: 8_000, ms: 6_000 }], visual_ms: 6_000, visible_ms: 6_000,
      start_wait_ms: 2_000, audio_end_ms: null, end_uncertain: null, early_end: null, deadline_ms: 10_000 });
  });

  it.each([["cleared", null, null], ["changed", 3_000, 6_000]] as const)(
    "replaces scene and trim together on every delivery (trim %s)", async (_name, start, end) => {
      const test = await setup();
      const id = await test.video("clip", 20_000);
      await test.createAlert(mediaDocument([videoLayer(id)], { duration: exactDuration }));
      await test.trim(id, 2_000, 8_000);
      await test.enqueue("again");
      const first = await test.deliver();
      expect(clipOf(first)?.media?.trim).toEqual({ start_ms: 2_000, end_ms: 8_000 });
      const second = await test.reconnect(true);
      await vi.waitFor(async () => expect(await test.row("again")).toMatchObject({ status: "playing", phase: "stopping" }));
      test.overlay.socket.close();
      await vi.waitFor(async () => expect(await test.row("again")).toMatchObject({ status: "queued", delivery_attempts: 1 }));
      expect((await test.render("again")).trim).toMatchObject({ layers: [{ start_ms: 2_000, end_ms: 8_000 }] });

      await test.trim(id, start, end);
      const redelivered = await test.deliver(second);
      await test.finish("again", redelivered, second);
      const render = await test.render("again");
      if (start === null) {
        expect(render).not.toHaveProperty("trim");
        expect(JSON.stringify(redelivered)).not.toContain("trim");
        expect(redelivered.scene.visible_ms).toBe(20_000);
        expect((await test.replay("again", second)).scene).toEqual(redelivered.scene);
        const old = await test.reconnect(false);
        expect((await test.replay("again", old)).scene).toEqual(redelivered.scene);
      } else {
        expect(render.trim).toMatchObject({ layers: [{ id: "clip", start_ms: start, end_ms: end, ms: 3_000 }], visible_ms: 3_000 });
        expect(clipOf(redelivered)?.media?.trim).toEqual({ start_ms: start, end_ms: end });
        expect(render.scene).toMatchObject({ visible_ms: 20_000 });
      }
    });
});

describe("prefetch with a trimmed start", () => {
  async function setupPrefetch(canTrim = true): Promise<Fixture> {
    const test = await setup({ canTrim });
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new URL(String(input)).pathname.endsWith("/oauth2/token")
      ? Response.json({ access_token: "fixture-app-token", expires_in: 3_600 }) : Response.json({ data: [] })));
    await test.instance.suppressAlarmsForTest(false);
    return test;
  }

  async function wakeDelay(test: Fixture): Promise<number> {
    const now = Date.now();
    await test.instance.nextWakeForTest(now);
    return (await test.instance.getAlarmForTest())! - now;
  }

  /** Runs alarms until none is due now and returns the number of prefetches the overlay got. */
  async function settle(test: Fixture): Promise<number> {
    for (let round = 0; round < 3; round += 1) {
      if (await wakeDelay(test) <= 0) await test.instance.runAlarmForTest();
    }
    expect(await wakeDelay(test)).toBeGreaterThan(1_000);
    return test.overlay.prefetches().length;
  }

  async function listAlert(test: Fixture): Promise<{ alertId: number; ids: number[] }> {
    const ids = [await test.video("a", 20_000), await test.video("b", 20_000)];
    const alertId = await test.createAlert(mediaDocument([videoLayer(ids[0]!, { media_list: { ids } })]));
    return { alertId, ids };
  }

  it("prefetches again exactly once when the start changes", async () => {
    const test = await setupPrefetch();
    const { alertId } = await listAlert(test);
    await test.enqueue("playing");
    await test.enqueue("next");
    const playing = await test.deliver();
    await vi.waitFor(() => expect(test.overlay.prefetches()).toHaveLength(1));
    expect(await settle(test)).toBe(1);
    const reserved = (await test.instance.alertMediaStateForTest(alertId)).media_next_id!;
    expect(test.overlay.prefetches()[0]![0]).toEqual({ url: expect.any(String) as string, kind: "video", full: true });

    await test.trim(reserved, 4_000, null);
    expect(await settle(test)).toBe(2);
    expect(test.overlay.prefetches()[1]![0]).toEqual({ url: test.overlay.prefetches()[0]![0]!.url, kind: "video", full: true,
      start_ms: 4_000 });
    expect((await test.instance.alertMediaStateForTest(alertId)).media_next_id).toBe(reserved);

    const renamed = await test.request(`/media/${String(reserved)}`, "PATCH", { name: "umbenannt" });
    expect(renamed.status).toBe(200);
    await test.trim(reserved, 4_000, 12_000);
    expect(await settle(test)).toBe(2);

    // A free stage loads nothing.
    await test.finish("playing", playing);
    await test.trim(reserved, 5_000, null);
    expect(await settle(test)).toBe(2);
  });

  it("prefetches nothing again for a stage whose deadline has passed", async () => {
    const test = await setupPrefetch();
    const { alertId } = await listAlert(test);
    await test.enqueue("playing");
    await test.enqueue("next");
    await test.deliver();
    await vi.waitFor(() => expect(test.overlay.prefetches()).toHaveLength(1));
    expect(await settle(test)).toBe(1);
    await test.sql("UPDATE event SET deadline_at = ? WHERE message_id = 'playing'", Date.now() - 1);
    await test.trim((await test.instance.alertMediaStateForTest(alertId)).media_next_id!, 4_000, null);
    await test.instance.runAlarmForTest();
    expect(test.overlay.prefetches()).toHaveLength(1);
  });

  it("sends no start to an overlay without trim and none in the Topfi metadata mode", async () => {
    const old = await setupPrefetch(false);
    const { alertId } = await listAlert(old);
    const [first] = (await old.sql<{ id: number }>("SELECT id FROM media WHERE name = 'a'"));
    await old.trim(first!.id, 4_000, null);
    const second = (await old.sql<{ id: number }>("SELECT id FROM media WHERE name = 'b'"))[0]!.id;
    await old.trim(second, 4_000, null);
    await old.enqueue("playing");
    await old.enqueue("next");
    await old.deliver();
    await vi.waitFor(() => expect(old.overlay.prefetches()).toHaveLength(1));
    expect(old.overlay.prefetches()[0]![0]).toEqual({ url: expect.any(String) as string, kind: "video", full: true });
    expect((await old.instance.alertMediaStateForTest(alertId)).media_next_id).not.toBeNull();

    const topfi = await setupPrefetch(true);
    const { alertId: fallbackId, ids } = await listAlert(topfi);
    await topfi.trim(ids[0]!, 4_000, null);
    await topfi.trim(ids[1]!, 4_000, null);
    await topfi.enqueue("playing");
    await topfi.deliver();
    await topfi.setActions([{ type: "topfi", fallback_alert_id: fallbackId, after_busy: "fallback" }]);
    await topfi.enqueue("delegated");
    expect(await settle(topfi)).toBe(1);
    expect(topfi.overlay.prefetches()[0]).toEqual([{ url: expect.any(String) as string, kind: "video" }]);
  });
});
