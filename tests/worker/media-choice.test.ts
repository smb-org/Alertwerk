import { env, runInDurableObject } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { alertIdFromPlan, chooseMedia, reserveNextMedia, type MediaChoiceContext } from "../../src/channel/media-choice";
import type { EventSqlRow } from "../../src/channel/types";
import { createStandardAlertDocument } from "../../src/composition-presets";
import { signLink } from "../../src/crypto";
import { fixtureFor } from "../../src/fixtures";
import type { WorkerEnvironment } from "../../src/index";
import type { AlertDocument, VideoLayer } from "../../src/shared/types";
import type { ChangeActor } from "../../src/shared/changes";
import { actorHeaders, testActor } from "./actor";
import { uniqueTwitchId } from "./test-ids";
import { cleanupWorkerTestEnvironment, holdFetchRequest, type ChannelAlarmStub } from "./test-lifecycle";

interface MediaState { media_last_id: number | null; media_next_id: number | null; revision: number; updated_at: number }

interface MediaChannel {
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
  insertMediaForTest(kind: "video" | "image", name: string): Promise<number>;
  alertMediaStateForTest(alertId: number): Promise<MediaState>;
  setAlertMediaStateForTest(alertId: number, lastId: number | null, nextId: number | null): Promise<void>;
  setMediaRandomForTest(values: number[]): Promise<void>;
  setLegacyRuleActionsForTest(ruleId: number, alwaysActions: unknown[], choices?: unknown[]): Promise<void>;
  setActionEnvironmentForTest(patch: Record<string, string | null>): Promise<void>;
  setFetchFixturesForTest(responses: Array<{ path?: string; status?: number; body?: unknown }>): Promise<void>;
  runAlarmForTest(deadlineMs?: number): Promise<void>;
  nextWakeForTest(now: number): Promise<void>;
  getAlarmForTest(): Promise<number | null>;
  overlayMediaTokenForTest(): Promise<string | null>;
  setConfigForTest(patch: Record<string, unknown>): Promise<void>;
  setSuspended(suspended: boolean, channelId: string | null, actor: ChangeActor): Promise<unknown>;
}

interface AlertMessage { id: string; delivery_id: string; deadline_ms: number; scene: {
  visual_ms: number; visible_ms: number; state: string; start_wait_ms?: number; sound: { url: string; ms?: number } | null;
  tts: { start_ms: number; ms: number } | null;
  layers: Array<{ id: string; type: string; text?: string; media?: { url: string; kind: string } | null }>;
} }

const channelStubs = new Set<ChannelAlarmStub>();
const testSockets = new Set<WebSocket>();

afterEach(async () => cleanupWorkerTestEnvironment(channelStubs, new Set(), testSockets));

async function openOverlay(instance: MediaChannel, channelId: string) {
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
  socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
  await vi.waitFor(async () => expect(await instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(before));
  return { socket, messages,
    alerts: () => messages.filter((message) => message.t === "alert") as unknown as AlertMessage[] };
}

type Overlay = Awaited<ReturnType<typeof openOverlay>>;

function videoLayer(mediaId: number, ids?: number[], patch: Partial<VideoLayer> = {}): VideoLayer {
  const still = { type: "none" as const, delay_ms: 0, duration_ms: 0 };
  return { id: "clip", type: "video", name: "Clip", media_id: mediaId, audio: false, loop: false, fit: "cover",
    x: 0, y: 0, w: 50, h: 50, z: 1, opacity: 1, enter: still, exit: still, states: ["normal", "neutral"],
    ...(ids ? { media_list: { ids } } : {}), ...patch };
}

const exactDuration: AlertDocument["duration"] = { mode: "media", min_ms: 6_000, max_ms: 30_000, exact: true };

function mediaDocument(layers: VideoLayer[], patch: Partial<AlertDocument> = {}): AlertDocument {
  const doc = createStandardAlertDocument();
  return { ...doc, layers: [...doc.layers, ...layers], ...patch };
}

async function setup() {
  const channelId = uniqueTwitchId();
  const stub = env.CHANNEL.getByName(channelId);
  channelStubs.add(stub as unknown as ChannelAlarmStub);
  const instance = stub as unknown as MediaChannel;
  await instance.suppressAlarmsForTest(true);
  await instance.activate(channelId);
  const overlay = await openOverlay(instance, channelId);
  const sql = <T extends Record<string, SqlStorageValue>>(query: string, ...bindings: unknown[]): Promise<T[]> =>
    runInDurableObject(stub, (_instance, state) => state.storage.sql.exec<T>(query, ...bindings as SqlStorageValue[]).toArray());
  const request = (path: string, method = "GET", body?: unknown): Promise<Response> => instance.fetch(new Request(
    `https://channel.internal${path}`, { method, headers: { ...actorHeaders(), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }) }));

  const media = async (kind: "video" | "image", name: string, durationMs?: number): Promise<number> => {
    const id = await instance.insertMediaForTest(kind, name);
    if (durationMs !== undefined) await sql("UPDATE media SET duration_ms = ? WHERE id = ?", durationMs, id);
    return id;
  };
  const sound = async (durationMs: number): Promise<number> => (await sql<{ id: number }>(
    `INSERT INTO media (r2_key, kind, mime, bytes, duration_ms, width, height, name, created_at)
     VALUES ('c/fixture/media/sound', 'audio', 'audio/mpeg', 1, ?, NULL, NULL, 'sound', 1) RETURNING id`,
    durationMs))[0]!.id;
  const createAlert = async (doc: AlertDocument): Promise<number> => {
    const response = await request("/alerts", "POST", { name: `Alert ${crypto.randomUUID()}`, doc, expected_revision: 0 });
    expect(response.status, await response.clone().text()).toBe(201);
    return (await response.json() as { id: number }).id;
  };
  const useActions = async (actions: unknown[], always: unknown[] = []): Promise<void> => {
    const rule = (await sql<{ id: number }>(
      "SELECT id FROM rule WHERE event_type = 'channel.cheer' AND is_fallback = 1"))[0]!;
    await instance.setLegacyRuleActionsForTest(rule.id, always, [{ weight_pct: 100, actions }]);
  };
  const useAlert = (alertId: number): Promise<void> => useActions([{ type: "alert", alert_id: alertId }]);
  const enqueue = async (id: string, patch: Record<string, unknown> = {}): Promise<void> => {
    expect(await instance.ingest("channel.cheer", "1", id, Date.now(), {
      ...fixtureFor("channel.cheer", { broadcasterId: channelId, actorId: "viewer-fixture" }), ...patch
    }, { isTest: true, runFx: true })).toBe("accepted");
  };
  const row = async (id: string): Promise<Record<string, unknown>> => (await instance.eventByMessageIdForTest(id))!;
  const plan = async (id: string) => JSON.parse(String((await row(id)).plan)) as Record<string, unknown>;
  const render = async (id: string) => JSON.parse(String((await row(id)).render)) as Record<string, unknown>;
  /** Delivers the head of the queue and returns the alert the overlay received. */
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
  const play = async (id: string, patch?: Record<string, unknown>): Promise<AlertMessage> => {
    await enqueue(id, patch);
    const alert = await deliver();
    await finish(id, alert);
    return alert;
  };
  const chosen = async (id: string): Promise<number | undefined> =>
    ((await plan(id)).media_choice as { media_id: number } | undefined)?.media_id;
  return { channelId, stub, instance, overlay, sql, request, media, sound, createAlert, useActions, useAlert, enqueue, row,
    plan, render, deliver, finish, play, chosen };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

function clip(alert: AlertMessage) {
  return alert.scene.layers.find((layer) => layer.id === "clip");
}

/** Runs a module function against the channel's database and records every statement. */
function withContext<T>(test: Fixture, run: (ctx: MediaChoiceContext) => T, random = 0): Promise<{ result: T; writes: string[] }> {
  return runInDurableObject(test.stub, (_instance, state) => {
    const writes: string[] = [];
    const sql = { exec: (query: string, ...bindings: SqlStorageValue[]) => {
      if (!/^\s*SELECT/u.test(query)) writes.push(query);
      return state.storage.sql.exec(query, ...bindings);
    } } as unknown as SqlStorage;
    const result = run({ sql, transactionSync: (work) => state.storage.transactionSync(work), random: () => random });
    return { result, writes };
  });
}

async function listAlert(test: Fixture, names = ["a", "b"], doc: Partial<AlertDocument> = {}) {
  const ids: number[] = [];
  for (const name of names) ids.push(await test.media("video", name));
  const alertId = await test.createAlert(mediaDocument([videoLayer(ids[0]!, ids)], doc));
  await test.useAlert(alertId);
  return { alertId, ids };
}

describe("media choice before playback", () => {
  it("never chooses a medium that was deleted through the route", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test, ["a", "b", "c"]);
    const doc = (listed: number[]): string => JSON.stringify(mediaDocument([videoLayer(ids[0]!, listed)]));
    // A listed medium cannot be deleted, so it leaves the list for the deletion and comes back, as with an old state.
    await test.sql("UPDATE alert SET doc = ? WHERE id = ?", doc([ids[0]!, ids[2]!]), alertId);
    expect((await test.request(`/media/${String(ids[1])}`, "DELETE", {})).status).toBe(204);
    await test.sql("UPDATE alert SET doc = ? WHERE id = ?", doc(ids), alertId);
    await test.instance.setAlertMediaStateForTest(alertId, ids[0]!, ids[1]!);
    for (const [index, random] of [0, 0.5, 0.99].entries()) {
      await test.instance.setMediaRandomForTest([random]);
      await test.play(`deleted-${String(index)}`);
      expect([ids[0], ids[2]]).toContain(await test.chosen(`deleted-${String(index)}`));
    }
  });

  it("alternates two entries over 20 events", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test);
    const played: number[] = [];
    for (let index = 0; index < 20; index += 1) {
      const alert = await test.play(`alternate-${index}`);
      const id = (await test.chosen(`alternate-${index}`))!;
      expect(clip(alert)?.media?.url).toContain(id === ids[0] ? "media%2Fa" : "media%2Fb");
      played.push(id);
    }
    expect(new Set(played)).toEqual(new Set(ids));
    for (let index = 1; index < played.length; index += 1) expect(played[index]).not.toBe(played[index - 1]);
    expect(await test.instance.alertMediaStateForTest(alertId)).toMatchObject({
      media_last_id: played.at(-1), media_next_id: null });
    expect(await test.plan("alternate-19")).toMatchObject({ media_choice: {
      alert_id: alertId, layer_id: "clip", media_id: played.at(-1) } });
    expect((await test.render("alternate-19")).media_choice).toEqual({
      media_id: played.at(-1), name: played.at(-1) === ids[0] ? "a" : "b", kind: "video" });
  });

  it("draws evenly from the entries that did not just play", async () => {
    const test = await setup();
    const { ids } = await listAlert(test, ["a", "b", "c"]);
    await test.instance.setMediaRandomForTest([0.99, 0, 0.5, 0.49]);
    const played: number[] = [];
    for (let index = 0; index < 4; index += 1) {
      await test.play(`draw-${index}`);
      played.push((await test.chosen(`draw-${index}`))!);
    }
    expect(played).toEqual([ids[2], ids[0], ids[2], ids[0]]);
  });

  it("does not repeat the entry for an overtaking event or a Topfi fallback alert", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test);
    await test.enqueue("overtaken");
    await test.instance.setAlertMediaStateForTest(alertId, ids[0]!, ids[1]!);
    await test.enqueue("overtaking");
    await test.sql("UPDATE event SET priority = 1 WHERE message_id = 'overtaking'");
    await test.finish("overtaking", await test.deliver());
    await test.finish("overtaken", await test.deliver());
    expect([await test.chosen("overtaking"), await test.chosen("overtaken")]).toEqual([ids[1], ids[0]]);

    await test.useActions([{ type: "topfi", fallback_alert_id: alertId, after_busy: "fallback" }]);
    test.overlay.socket.close();
    await vi.waitFor(async () => expect(await test.instance.ownerHelloAtForTest("overlay")).toBeNull());
    await test.enqueue("topfi-fallback");
    await test.instance.processTopfiForTest();
    expect(await test.plan("topfi-fallback")).toMatchObject({ topfi: { local: "disabled" } });
    const second = await openOverlay(test.instance, test.channelId);
    const fallback = await test.deliver(second);
    expect(clip(fallback)?.media?.url).toContain("media%2Fb");
    expect((await test.plan("topfi-fallback")).media_choice).toEqual({ alert_id: alertId, layer_id: "clip", media_id: ids[1] });
    await test.finish("topfi-fallback", fallback, second);
    expect((await test.instance.alertMediaStateForTest(alertId)).media_last_id).toBe(ids[1]);
  });

  it("plays the Topfi fallback alert once with the chosen entry while the overlay stays connected", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test);
    await test.useActions([{ type: "topfi", fallback_alert_id: alertId, after_busy: "fallback" }]);
    await test.enqueue("topfi-connected");
    await test.instance.processTopfiForTest();
    await vi.waitFor(() => expect(test.overlay.alerts()).toHaveLength(1));
    const fallback = test.overlay.alerts()[0]!;
    const chosen = await test.chosen("topfi-connected");
    expect(ids).toContain(chosen);
    expect(clip(fallback)?.media?.url).toContain(chosen === ids[0] ? "media%2Fa" : "media%2Fb");
    expect((await test.render("topfi-connected")).media_choice).toEqual({
      media_id: chosen, name: chosen === ids[0] ? "a" : "b", kind: "video" });
    await test.instance.processTopfiForTest();
    await test.instance.processQueuedAlertForTest();
    expect(test.overlay.alerts()).toHaveLength(1);
    await test.finish("topfi-connected", fallback);
    expect((await test.instance.alertMediaStateForTest(alertId)).media_last_id).toBe(chosen);
  });

  it("redelivers exactly once with the same choice when the socket breaks after alert and before started", async () => {
    const test = await setup();
    await listAlert(test, ["a", "b", "c"], { duration: exactDuration });
    await test.enqueue("broken");
    const first = await test.deliver();
    const choice = await test.chosen("broken");
    expect(choice).toEqual(expect.any(Number));
    test.overlay.socket.close();
    await vi.waitFor(async () => expect(await test.row("broken")).toMatchObject({ status: "queued", delivery_attempts: 1 }));

    await test.instance.setMediaRandomForTest([0, 0.5, 0.99]);
    const second = await openOverlay(test.instance, test.channelId);
    const again = await test.deliver(second);
    expect(again.delivery_id).not.toBe(first.delivery_id);
    expect(clip(again)).toEqual(clip(first));
    expect(await test.chosen("broken")).toBe(choice);
    await test.finish("broken", again, second);
    await test.instance.processQueuedAlertForTest();
    expect(second.alerts()).toHaveLength(1);
    expect(test.overlay.alerts()).toHaveLength(1);
  });

  it("redelivers exactly once with the same choice when a new hello precedes the close of the old socket", async () => {
    const test = await setup();
    await listAlert(test, ["a", "b", "c"], { duration: exactDuration });
    await test.enqueue("replaced");
    const first = await test.deliver();
    const choice = await test.chosen("replaced");
    expect(choice).toEqual(expect.any(Number));
    const second = await openOverlay(test.instance, test.channelId);
    await vi.waitFor(async () => expect(await test.row("replaced")).toMatchObject({ status: "playing", phase: "stopping" }));
    await test.instance.processQueuedAlertForTest();
    expect(second.alerts()).toHaveLength(0);

    test.overlay.socket.close();
    await vi.waitFor(async () => expect(await test.row("replaced")).toMatchObject({ status: "queued", delivery_attempts: 1 }));
    await test.instance.setMediaRandomForTest([0, 0.5, 0.99]);
    const again = await test.deliver(second);
    expect(clip(again)).toEqual(clip(first));
    expect(await test.chosen("replaced")).toBe(choice);
    await test.finish("replaced", again, second);
    expect(await test.row("replaced")).toMatchObject({ delivery_attempts: 1 });
    await test.instance.processQueuedAlertForTest();
    expect(second.alerts()).toHaveLength(1);
  });

  it("does not repeat a redelivered entry in the next fresh event", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test);
    await test.instance.setAlertMediaStateForTest(alertId, ids[1]!, null);
    await test.enqueue("a");
    await test.deliver();
    expect(await test.chosen("a")).toBe(ids[0]);
    test.overlay.socket.close();
    await vi.waitFor(async () => expect(await test.row("a")).toMatchObject({ status: "queued" }));

    const second = await openOverlay(test.instance, test.channelId);
    await test.enqueue("b");
    await test.sql("UPDATE event SET priority = 1 WHERE message_id = 'b'");
    await test.finish("b", await test.deliver(second), second);
    expect(await test.chosen("b")).toBe(ids[1]);
    await test.instance.setAlertMediaStateForTest(alertId, ids[1]!, ids[0]!);

    await test.finish("a", await test.deliver(second), second);
    expect(await test.chosen("a")).toBe(ids[0]);
    expect(await test.instance.alertMediaStateForTest(alertId)).toMatchObject({ media_last_id: ids[0], media_next_id: null });
    await test.enqueue("c");
    await test.finish("c", await test.deliver(second), second);
    expect(await test.chosen("c")).toBe(ids[1]);
  });

  it("keeps the reserved entry when a redelivery plays a different one", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test, ["a", "b", "c"]);
    await test.enqueue("kept");
    await test.sql("UPDATE event SET plan = json_set(plan, '$.media_choice', json(?)) WHERE message_id = 'kept'",
      JSON.stringify({ alert_id: alertId, layer_id: "clip", media_id: ids[0] }));
    await test.instance.setAlertMediaStateForTest(alertId, ids[1]!, ids[2]!);
    await test.deliver();
    expect(await test.instance.alertMediaStateForTest(alertId)).toMatchObject({ media_last_id: ids[0], media_next_id: ids[2] });
  });

  it("never changes the columns for a redelivered forced test, even when its entry is gone", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test, ["a", "b", "c"]);
    await test.instance.setAlertMediaStateForTest(alertId, ids[0]!, ids[1]!);
    const before = await test.instance.alertMediaStateForTest(alertId);
    await test.enqueue("forced");
    await test.sql("UPDATE event SET plan = json_set(plan, '$.media_choice', json(?)) WHERE message_id = 'forced'",
      JSON.stringify({ alert_id: alertId, layer_id: "clip", media_id: ids[0], forced: true }));
    const first = await test.deliver();
    expect(clip(first)?.media?.url).toContain("media%2Fa");
    expect((await test.render("forced")).media_choice).toEqual({ media_id: ids[0], name: "a", kind: "video" });
    expect(await test.instance.alertMediaStateForTest(alertId)).toEqual(before);

    test.overlay.socket.close();
    await vi.waitFor(async () => expect(await test.row("forced")).toMatchObject({ status: "queued" }));
    await test.sql("UPDATE media SET pending_deletion = 1 WHERE id = ?", ids[0]!);
    const second = await openOverlay(test.instance, test.channelId);
    await test.deliver(second);
    const { media_choice: choice } = await test.plan("forced");
    expect(choice).toMatchObject({ forced: true });
    expect([ids[1], ids[2]]).toContain((choice as { media_id: number }).media_id);
    expect(await test.instance.alertMediaStateForTest(alertId)).toEqual(before);
  });

  it("keeps action results and the plan written between reading the row and choosing", async () => {
    const test = await setup();
    const { ids } = await listAlert(test);
    const actions = [{ type: "alert", alert_id: (await test.sql<{ id: number }>("SELECT MAX(id) AS id FROM alert"))[0]!.id }];
    await test.useActions(actions, [{ type: "counter", counter: "media_choice", delta: 1 }]);
    await test.enqueue("stale-plan");
    const stale = await test.row("stale-plan") as unknown as EventSqlRow;
    await test.instance.runFxForTest();
    await test.sql("UPDATE event SET plan = json_set(plan, '$.text_override', 'Frischer Text') WHERE seq = ?", stale.seq);
    await runInDurableObject(test.stub, async (instance, state) => {
      const channel = instance as unknown as {
        getOwner(role: "overlay"): WebSocket; fetcher: typeof fetch;
        buildAndSendReservedAlert(row: EventSqlRow, owner: WebSocket, ownerGen: number, deadlineAt: number,
          fetcher: typeof fetch): Promise<void>;
      };
      const owner = channel.getOwner("overlay");
      const { ownerGen } = owner.deserializeAttachment() as { ownerGen: number };
      state.storage.sql.exec("UPDATE event SET status = 'playing', phase = 'prep', deadline_at = ?, owner_gen = ? WHERE seq = ?",
        Date.now() + 10_000, ownerGen, stale.seq);
      await channel.buildAndSendReservedAlert(stale, owner, ownerGen, Date.now() + 8_000, channel.fetcher);
    });
    await vi.waitFor(() => expect(test.overlay.alerts()).toHaveLength(1));
    expect(test.overlay.alerts()[0]!.scene.layers.some((layer) => layer.text === "Frischer Text")).toBe(true);
    const plan = await test.plan("stale-plan");
    expect(plan).toMatchObject({ text_override: "Frischer Text", media_choice: { media_id: expect.any(Number) } });
    expect(ids).toContain((plan.media_choice as { media_id: number }).media_id);
    expect((plan.actions as Array<Record<string, unknown>>).find((action) => action.type === "counter"))
      .toMatchObject({ state: "done" });
    expect((await test.render("stale-plan")).fx).toEqual([expect.objectContaining({ type: "counter", state: "done" })]);
  });

  it("keeps the choice when an action finishes while the scene is being built", async () => {
    const test = await setup();
    const { alertId } = await listAlert(test);
    await test.useActions([{ type: "alert", alert_id: alertId }], [{ type: "counter", counter: "media_parallel", delta: 1 }]);
    await test.instance.setFetchFixturesForTest([{ path: "/helix/users", body: { data: [] } }]);
    await test.enqueue("parallel", { user_id: uniqueTwitchId() });
    const held = await holdFetchRequest(test.instance, "/helix/users");
    const processing = test.instance.processQueuedAlertForTest();
    await held.reached();
    await test.instance.runFxForTest();
    await held.release();
    await processing;
    await vi.waitFor(() => expect(test.overlay.alerts()).toHaveLength(1));
    expect((await test.plan("parallel")).media_choice).toMatchObject({ alert_id: alertId });
    expect(await test.render("parallel")).toMatchObject({ media_choice: { kind: "video" },
      fx: [expect.objectContaining({ type: "counter", state: "done" })] });
  });

  it("uses a valid media_next_id and clears it", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test, ["a", "b", "c"]);
    await test.instance.setAlertMediaStateForTest(alertId, ids[0]!, ids[2]!);
    await test.instance.setMediaRandomForTest([0]);
    await test.play("reserved");
    expect(await test.chosen("reserved")).toBe(ids[2]);
    expect(await test.instance.alertMediaStateForTest(alertId)).toMatchObject({ media_last_id: ids[2], media_next_id: null });
  });

  it("chooses again when the reserved or stored entry was deleted or unchecked", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test, ["a", "b", "c"]);
    await test.instance.setAlertMediaStateForTest(alertId, ids[0]!, ids[2]!);
    await test.sql("UPDATE media SET pending_deletion = 1 WHERE id = ?", ids[2]!);
    await test.play("deleted-next");
    expect(await test.chosen("deleted-next")).toBe(ids[1]);

    await test.enqueue("unchecked");
    await test.sql("UPDATE event SET plan = json_set(plan, '$.media_choice', json(?)) WHERE message_id = 'unchecked'",
      JSON.stringify({ alert_id: alertId, layer_id: "clip", media_id: ids[1] }));
    await test.sql("UPDATE media SET pending_deletion = 0 WHERE id = ?", ids[2]!);
    await test.sql("UPDATE alert SET doc = ? WHERE id = ?",
      JSON.stringify(mediaDocument([videoLayer(ids[0]!, [ids[0]!, ids[2]!])])), alertId);
    await test.instance.setMediaRandomForTest([0.99]);
    const alert = await test.deliver();
    expect(await test.chosen("unchecked")).toBe(ids[2]);
    expect(clip(alert)?.media?.url).toContain("media%2Fc");
  });

  it("applies a stored entry to the current list layer, never to another one", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test);
    const other = await test.media("image", "other");
    const still = videoLayer(other);
    await test.sql("UPDATE alert SET doc = ? WHERE id = ?", JSON.stringify(mediaDocument([
      { ...still, id: "old", type: "image" } as unknown as VideoLayer, videoLayer(ids[0]!, ids)
    ], { duration: exactDuration })), alertId);
    await test.sql("UPDATE media SET duration_ms = 9000 WHERE id = ?", ids[1]!);
    await test.enqueue("moved-layer");
    await test.sql("UPDATE event SET plan = json_set(plan, '$.media_choice', json(?)) WHERE message_id = 'moved-layer'",
      JSON.stringify({ alert_id: alertId, layer_id: "old", media_id: ids[1] }));
    const alert = await test.deliver();
    expect((await test.plan("moved-layer")).media_choice).toEqual({ alert_id: alertId, layer_id: "clip", media_id: ids[1] });
    expect(clip(alert)?.media?.url).toContain("media%2Fb");
    expect(alert.scene.layers.find((layer) => layer.id === "old")?.media?.url).toContain("media%2Fother");
    expect(alert.scene.visual_ms).toBe(9_000);
  });

  it("plays the rest of the alert when no entry exists", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test);
    await test.sql("DELETE FROM media WHERE id IN (?, ?)", ids[0]!, ids[1]!);
    const alert = await test.play("empty-list");
    expect(clip(alert)).toBeUndefined();
    expect(alert.scene.layers.some((layer) => layer.type === "text")).toBe(true);
    expect(await test.plan("empty-list")).not.toHaveProperty("media_choice");
    expect(await test.render("empty-list")).not.toHaveProperty("media_choice");
    expect(await test.instance.alertMediaStateForTest(alertId)).toMatchObject({ media_last_id: null, media_next_id: null });
  });

  it("plays the document as it is when the list was removed", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test);
    await test.enqueue("list-removed");
    await test.sql(`UPDATE event SET plan = json_set(plan, '$.media_choice', json(?)),
      render = json_set(COALESCE(render, '{}'), '$.media_choice', json('{"media_id":1}')) WHERE message_id = 'list-removed'`,
    JSON.stringify({ alert_id: alertId, layer_id: "clip", media_id: ids[1] }));
    await test.sql("UPDATE alert SET doc = ? WHERE id = ?", JSON.stringify(mediaDocument([videoLayer(ids[0]!)])), alertId);
    const alert = await test.deliver();
    expect(clip(alert)?.media?.url).toContain("media%2Fa");
    expect(await test.plan("list-removed")).not.toHaveProperty("media_choice");
    expect(await test.render("list-removed")).not.toHaveProperty("media_choice");
  });
});

describe("length and deadline with a media list", () => {
  it.each([["exact", exactDuration, 2_000, 6_000],
    ["without exact", { mode: "fixed", min_ms: 5_000, max_ms: 5_000 } as const, 5_000, 7_000]] as const)(
    "ignores a long entry that was not chosen (%s)", async (_name, duration, visualMs, deadlineMs) => {
      const test = await setup();
      const short = await test.media("video", "short", 2_000);
      const long = await test.media("video", "long", 41_000);
      const alertId = await test.createAlert(mediaDocument([videoLayer(long, [long, short])], { duration }));
      await test.useAlert(alertId);
      await test.instance.setAlertMediaStateForTest(alertId, long, short);
      const alert = await test.play("short-entry");
      expect(alert).toMatchObject({ deadline_ms: deadlineMs, scene: { visual_ms: visualMs, visible_ms: visualMs } });
    });

  it("cuts a chosen video after 30 seconds", async () => {
    const test = await setup();
    const long = await test.media("video", "long", 41_000);
    const other = await test.media("image", "still");
    const alertId = await test.createAlert(mediaDocument([videoLayer(long, [long, other])], { duration: exactDuration }));
    await test.useAlert(alertId);
    await test.instance.setAlertMediaStateForTest(alertId, other, null);
    expect(await test.play("long-entry")).toMatchObject({ deadline_ms: 34_000, scene: { visible_ms: 30_000, start_wait_ms: 2_000 } });
    const still = await test.play("still-entry");
    expect(still).toMatchObject({ deadline_ms: 10_000, scene: { visible_ms: 6_000 } });
    expect(clip(still)).toMatchObject({ type: "image", media: { kind: "image" } });
  });

  it("falls back to min_ms when no entry exists although a second video layer is long", async () => {
    const test = await setup();
    const gone = [await test.media("video", "gone-a", 3_000), await test.media("video", "gone-b", 3_000)];
    const second = await test.media("video", "second", 20_000);
    const alertId = await test.createAlert(mediaDocument([videoLayer(gone[0]!, gone), videoLayer(second, undefined, { id: "second" })],
      { duration: exactDuration }));
    await test.useAlert(alertId);
    await test.sql("DELETE FROM media WHERE id IN (?, ?)", gone[0]!, gone[1]!);
    const alert = await test.play("missing-choice");
    expect(alert).toMatchObject({ deadline_ms: 10_000, scene: { visual_ms: 6_000, visible_ms: 6_000 } });
    expect(alert.scene.layers.some((layer) => layer.id === "second")).toBe(true);
  });

  it("uses min_ms for an anonymous cheer that hides the list layer", async () => {
    const test = await setup();
    const ids = [await test.media("video", "a", 12_000), await test.media("video", "b", 12_000)];
    const alertId = await test.createAlert(mediaDocument([videoLayer(ids[0]!, ids, { states: ["normal"] })],
      { duration: exactDuration }));
    await test.useAlert(alertId);
    const named = await test.play("named-cheer");
    expect(named).toMatchObject({ deadline_ms: 16_000, scene: { state: "normal", visible_ms: 12_000 } });
    const anonymous = await test.play("anonymous-cheer", { is_anonymous: true, user_id: null, user_login: null, user_name: null });
    expect(anonymous).toMatchObject({ deadline_ms: 10_000, scene: { state: "neutral", visible_ms: 6_000 } });
    expect(clip(anonymous)).toBeUndefined();
  });

  it("puts the deadline above the visible length for a short video with fixed sound and long speech", async () => {
    const test = await setup();
    const ids = [await test.media("video", "a", 2_000), await test.media("video", "b", 2_000)];
    const sound = await test.sound(3_000);
    const base = createStandardAlertDocument();
    const alertId = await test.createAlert(mediaDocument([videoLayer(ids[0]!, ids)], { duration: exactDuration,
      sound_media_id: sound, tts: { ...base.tts, enabled: true, text: "Danke" } }));
    await test.useAlert(alertId);
    await test.instance.setActionEnvironmentForTest({ GOOGLE_TTS_API_KEY: "fixture-google-key" });
    // 4 bytes per millisecond, so this is 20 seconds of speech.
    await test.instance.setFetchFixturesForTest([{ body: { audioContent: btoa("x".repeat(80_000)) } }]);
    const alert = await test.play("long-speech");
    expect(alert.scene).toMatchObject({ visual_ms: 2_000, visible_ms: 25_000, tts: { start_ms: 3_000, ms: 20_000 },
      sound: { ms: 25_000 } });
    expect(alert.deadline_ms).toBe(29_000);
  });

  it("keeps entry, deadline and columns for a replay", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test, ["a", "b"], { duration: exactDuration });
    await test.sql("UPDATE media SET duration_ms = 12000 WHERE id = ?", ids[0]!);
    await test.instance.setAlertMediaStateForTest(alertId, ids[1]!, null);
    const original = await test.play("replayed");
    const before = await test.instance.alertMediaStateForTest(alertId);
    // Der Alert ändert sich nach dem Auslösen: Wiederholen spielt trotzdem die gespeicherte Szene.
    await test.sql("UPDATE alert SET doc = json_set(doc, '$.duration_ms', 1000) WHERE id = ?", alertId);
    const response = await test.request(`/events/${String((await test.row("replayed")).seq)}/replay`, "POST");
    expect(response.status).toBe(202);
    const { message_id: replayId } = await response.json() as { message_id: string };
    const replay = await test.deliver();
    expect(replay.scene).toEqual(original.scene);
    expect(replay.deadline_ms).toBe(16_000);
    expect((await test.render(replayId)).media_choice).toEqual({ media_id: ids[0], name: "a", kind: "video" });
    expect(await test.instance.alertMediaStateForTest(alertId)).toEqual(before);
    // Auch nach dem Löschen des Alerts.
    await test.sql("DELETE FROM alert WHERE id = ?", alertId);
    const again = await test.request(`/events/${String((await test.row("replayed")).seq)}/replay`, "POST");
    expect(again.status).toBe(202);
    const { message_id: againId } = await again.json() as { message_id: string };
    expect((await test.render(againId)).scene).toEqual((await test.render("replayed")).scene);
  });

  it("leaves scene and deadline of a document without the new fields unchanged and writes nothing for it", async () => {
    const test = await setup();
    const video = await test.media("video", "plain", 41_000);
    const alertId = await test.createAlert(mediaDocument([videoLayer(video)],
      { duration: { mode: "media", min_ms: 4_000, max_ms: 10_000 } }));
    await test.useAlert(alertId);
    const alert = await test.play("plain");
    expect(alert).toMatchObject({ deadline_ms: 43_000, scene: { visual_ms: 10_000, visible_ms: 10_000 } });
    expect(alert.scene).not.toHaveProperty("start_wait_ms");
    expect(clip(alert)).toMatchObject({ type: "video", media: { kind: "video" } });
    expect(await test.plan("plain")).not.toHaveProperty("media_choice");
    expect(await test.render("plain")).not.toHaveProperty("media_choice");
    const seq = Number((await test.row("plain")).seq);
    const { result, writes } = await withContext(test, (ctx) => chooseMedia(ctx, seq));
    expect(result).toMatchObject({ plan: { actions: [{ type: "alert", alert_id: alertId }] }, choice: null });
    expect(writes).toEqual([]);
  });

  it("saves with the old revision after a playback without a conflict", async () => {
    const test = await setup();
    const { alertId } = await listAlert(test);
    const opened = await (await test.request(`/alerts/${alertId}`)).json() as {
      name: string; doc: AlertDocument; revision: number; record_id: string };
    const before = await test.instance.alertMediaStateForTest(alertId);
    await test.play("while-editing");
    const after = await test.instance.alertMediaStateForTest(alertId);
    expect(after.media_last_id).not.toBeNull();
    expect(after).toMatchObject({ revision: before.revision, updated_at: before.updated_at });
    const saved = await test.request(`/alerts/${alertId}`, "PUT", { name: opened.name, doc: opened.doc,
      expected_revision: opened.revision, expected_record_id: opened.record_id });
    expect(saved.status).toBe(200);
  });
});

describe("reserveNextMedia", () => {
  it("keeps a valid reservation, replaces an invalid one and never takes the last entry", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test, ["a", "b", "c"]);
    const before = await test.instance.alertMediaStateForTest(alertId);
    await test.instance.setAlertMediaStateForTest(alertId, ids[0]!, ids[2]!);
    const kept = await withContext(test, (ctx) => reserveNextMedia(ctx, alertId));
    expect(kept).toEqual({ result: { layer_id: "clip", media_id: ids[2], kind: "video" }, writes: [] });

    await test.instance.setAlertMediaStateForTest(alertId, ids[0]!, ids[0]!);
    expect((await withContext(test, (ctx) => reserveNextMedia(ctx, alertId))).result?.media_id).toBe(ids[1]);
    expect(await test.instance.alertMediaStateForTest(alertId)).toEqual({ ...before,
      media_last_id: ids[0], media_next_id: ids[1] });
  });

  it("reserves the only existing entry again and nothing without list or entry", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test);
    await test.sql("UPDATE media SET pending_deletion = 1 WHERE id = ?", ids[1]!);
    await test.instance.setAlertMediaStateForTest(alertId, ids[0]!, null);
    expect((await withContext(test, (ctx) => reserveNextMedia(ctx, alertId))).result?.media_id).toBe(ids[0]);
    expect((await withContext(test, (ctx) => reserveNextMedia(ctx, alertId))).writes).toEqual([]);

    await test.sql("UPDATE media SET pending_deletion = 1 WHERE id = ?", ids[0]!);
    expect(await withContext(test, (ctx) => reserveNextMedia(ctx, alertId))).toEqual({ result: null, writes: [] });
    expect(await withContext(test, (ctx) => reserveNextMedia(ctx, 1))).toEqual({ result: null, writes: [] });
  });
});

describe("alertIdFromPlan", () => {
  it("reads the alert of an alert or Topfi action", () => {
    expect(alertIdFromPlan({ actions: [{ type: "counter" }, { type: "alert", alert_id: 4 }] })).toBe(4);
    expect(alertIdFromPlan({ actions: [{ type: "topfi", fallback_alert_id: 5 }] })).toBe(5);
    for (const plan of [null, {}, { actions: [] }, { actions: [{ type: "alert", alert_id: 0 }] },
      { actions: [{ type: "topfi" }] }]) expect(alertIdFromPlan(plan)).toBeNull();
  });
});

describe("prefetching the next entry", () => {
  type Prefetched = { url: string; kind: string; full?: true };

  function prefetches(overlay: Overlay): Prefetched[][] {
    return overlay.messages.filter((message) => message.t === "prefetch").map((message) => message.media as Prefetched[]);
  }

  /** Alarms are stored but never fire by themselves; the tests run them one at a time. */
  async function setupPrefetch(): Promise<Fixture> {
    const test = await setup();
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => new URL(String(input)).pathname.endsWith("/oauth2/token")
      ? Response.json({ access_token: "fixture-app-token", expires_in: 3_600 }) : Response.json({ data: [] })));
    await test.instance.suppressAlarmsForTest(false);
    return test;
  }

  /** Time until the next alarm as the scheduler computes it now. */
  async function wakeDelay(test: Fixture): Promise<number> {
    const now = Date.now();
    await test.instance.nextWakeForTest(now);
    return (await test.instance.getAlarmForTest())! - now;
  }

  async function prefetchKey(test: Fixture): Promise<string | undefined> {
    return runInDurableObject(test.stub, (instance) => ((instance as unknown as {
      getOwner(role: "overlay"): WebSocket }).getOwner("overlay").deserializeAttachment() as { prefetchKey?: string }).prefetchKey);
  }

  /** Runs the due prefetch and proves that neither this nor further alarms ask for another one. */
  async function expectSingleAttempt(test: Fixture, sent: number): Promise<void> {
    expect(await wakeDelay(test)).toBe(0);
    await test.instance.runAlarmForTest();
    expect(await test.instance.getAlarmForTest()).toBeGreaterThan(Date.now());
    const key = await prefetchKey(test);
    expect(key).toEqual(expect.any(String));
    for (let round = 0; round < 3; round += 1) {
      expect(await wakeDelay(test)).toBeGreaterThan(1_000);
      await test.instance.runAlarmForTest();
      expect(await prefetchKey(test)).toBe(key);
    }
    expect(prefetches(test.overlay)).toHaveLength(sent);
  }

  it("plays the entry it loaded and loads it in full, before the other media", async () => {
    const test = await setupPrefetch();
    const ids = [await test.media("video", "a"), await test.media("video", "b"), await test.media("video", "c")];
    const image = await test.media("image", "backdrop");
    const sound = await test.sound(2_000);
    const alertId = await test.createAlert(mediaDocument([
      { ...videoLayer(image), id: "backdrop", type: "image", audio: undefined, loop: undefined } as unknown as VideoLayer,
      videoLayer(ids[0]!, ids)], { sound_media_id: sound }));
    await test.useAlert(alertId);
    await test.enqueue("first");
    await test.enqueue("second");
    const first = await test.deliver();
    await vi.waitFor(() => expect(prefetches(test.overlay)).toHaveLength(1));
    const reserved = (await test.instance.alertMediaStateForTest(alertId)).media_next_id!;
    expect(reserved).not.toBe(await test.chosen("first"));
    const media = prefetches(test.overlay)[0]!;
    expect(media.map(({ kind, full }) => [kind, full])).toEqual([["video", true], ["image", undefined], ["audio", undefined]]);
    await test.finish("first", first);
    const second = await test.deliver();
    expect(await test.chosen("second")).toBe(reserved);
    expect(clip(second)?.media?.url).toBe(media[0]!.url);
  });

  it("loads an event's own choice and leaves media_next_id alone", async () => {
    const test = await setupPrefetch();
    const { alertId, ids } = await listAlert(test, ["a", "b", "c"]);
    await test.enqueue("playing");
    await test.deliver();
    await test.instance.setAlertMediaStateForTest(alertId, ids[0]!, ids[1]!);
    await test.enqueue("own");
    await test.sql("UPDATE event SET plan = json_set(plan, '$.media_choice', json(?)) WHERE message_id = 'own'",
      JSON.stringify({ alert_id: alertId, layer_id: "clip", media_id: ids[2] }));
    await expectSingleAttempt(test, 1);
    expect(prefetches(test.overlay)[0]).toEqual([
      { url: expect.stringContaining("media%2Fc") as string, kind: "video", full: true }]);
    expect(await test.instance.alertMediaStateForTest(alertId)).toMatchObject({ media_last_id: ids[0], media_next_id: ids[1] });
  });

  it("loads for an event that arrives during playback with the next alarm and sends nothing without a change", async () => {
    const test = await setupPrefetch();
    const { alertId } = await listAlert(test);
    await test.enqueue("playing");
    await test.deliver();
    expect(await wakeDelay(test)).toBeGreaterThan(1_000);
    await test.enqueue("arriving");
    expect(prefetches(test.overlay)).toHaveLength(0);
    expect(await test.instance.getAlarmForTest()).toBeLessThanOrEqual(Date.now());
    await expectSingleAttempt(test, 1);
    expect((await test.instance.alertMediaStateForTest(alertId)).media_next_id).not.toBeNull();

    await test.enqueue("behind");
    expect(await wakeDelay(test)).toBeGreaterThan(1_000);
  });

  it("reserves nothing for a forced test whose entry has left the list and loads the other layers", async () => {
    const test = await setupPrefetch();
    const ids = [await test.media("video", "a"), await test.media("video", "b"), await test.media("video", "c")];
    const image = await test.media("image", "backdrop");
    const sound = await test.sound(2_000);
    const alertId = await test.createAlert(mediaDocument([
      { ...videoLayer(image), id: "backdrop", type: "image", audio: undefined, loop: undefined } as unknown as VideoLayer,
      videoLayer(ids[0]!, ids)], { sound_media_id: sound }));
    await test.useAlert(alertId);
    await test.enqueue("playing");
    await test.deliver();
    await test.instance.setAlertMediaStateForTest(alertId, ids[0]!, null);
    await test.enqueue("forced");
    await test.sql("UPDATE event SET plan = json_set(plan, '$.media_choice', json(?)) WHERE message_id = 'forced'",
      JSON.stringify({ alert_id: alertId, layer_id: "clip", media_id: ids[2], forced: true }));
    await test.sql("UPDATE media SET pending_deletion = 1 WHERE id = ?", ids[2]!);
    await expectSingleAttempt(test, 1);
    expect(await test.instance.alertMediaStateForTest(alertId)).toMatchObject({ media_last_id: ids[0], media_next_id: null });
    const kinds = prefetches(test.overlay)[0]!.map((item) => item.kind);
    expect(kinds).toEqual(expect.arrayContaining(["image", "audio"]));
    expect(prefetches(test.overlay)[0]!.some((item) => item.full === true)).toBe(false);
  });

  it("loads again when the alert at the head was edited", async () => {
    const test = await setupPrefetch();
    const { alertId } = await listAlert(test);
    await test.enqueue("playing");
    await test.deliver();
    await test.enqueue("next");
    await expectSingleAttempt(test, 1);
    await test.sql("UPDATE alert SET revision = revision + 1 WHERE id = ?", alertId);
    await expectSingleAttempt(test, 2);
  });

  it("loads again after a saved alert drops the reserved entry during playback, without a manual wake", async () => {
    const test = await setupPrefetch();
    const { alertId, ids } = await listAlert(test, ["a", "b", "c"]);
    await test.enqueue("playing");
    await test.deliver();
    await test.enqueue("next");
    await expectSingleAttempt(test, 1);
    const reserved = (await test.instance.alertMediaStateForTest(alertId)).media_next_id!;
    expect(ids).toContain(reserved);

    const stored = await (await test.request(`/alerts/${String(alertId)}`)).json() as {
      name: string; doc: AlertDocument; revision: number; record_id: string };
    const doc = structuredClone(stored.doc);
    for (const layer of doc.layers) {
      if (layer.type === "video" && layer.media_list) {
        const remaining = ids.filter((id) => id !== reserved);
        layer.media_list = { ids: remaining };
        layer.media_id = remaining[0]!;
      }
    }
    const saved = await test.request(`/alerts/${String(alertId)}`, "PUT", {
      name: stored.name, doc, expected_revision: stored.revision, expected_record_id: stored.record_id });
    expect(saved.status, await saved.clone().text()).toBe(200);

    // The PUT itself wakes the scheduler: the alarm is due again although nobody called nextWake.
    await vi.waitFor(async () => expect(await test.instance.getAlarmForTest()).toBeLessThanOrEqual(Date.now()));
    await expectSingleAttempt(test, 2);
    const renewed = (await test.instance.alertMediaStateForTest(alertId)).media_next_id!;
    expect(renewed).not.toBe(reserved);
    expect(ids.filter((id) => id !== reserved)).toContain(renewed);
  });

  it("survives a failing prefetch without aborting the tick and counts the attempt", async () => {
    const test = await setupPrefetch();
    await listAlert(test);
    await test.enqueue("playing");
    await test.deliver();
    await test.enqueue("next");
    // The attachment of the overlay cannot be written: the failure happens after the send, outside the guarded part.
    await runInDurableObject(test.stub, (instance) => {
      const target = instance as unknown as { getOwner(role: "overlay"): WebSocket };
      const getOwner = target.getOwner.bind(target);
      target.getOwner = (role) => {
        const owner = getOwner(role);
        if (owner) owner.serializeAttachment = () => { throw new Error("attachment unavailable"); };
        return owner;
      };
    });
    expect(await wakeDelay(test)).toBe(0);
    await expect(test.instance.runAlarmForTest()).resolves.toBeUndefined();
    expect(prefetches(test.overlay)).toHaveLength(1);
    for (let round = 0; round < 3; round += 1) {
      expect(await wakeDelay(test)).toBeGreaterThan(1_000);
      await test.instance.runAlarmForTest();
    }
    expect(prefetches(test.overlay)).toHaveLength(1);
  });

  /** Lets the next tick hang on the account lookup of a raid. */
  async function holdTick(test: Fixture, actions: unknown[]) {
    const raiderId = uniqueTwitchId();
    const rule = await test.request("/rules", "POST", { event_type: "channel.raid", name: "Kontoalter", enabled: true,
      priority: 0, conditions: { v: 1, all: [{ field: "ctx.account_age_days", op: "gte", value: 0 }] },
      text_override: null, cooldown_s: 0, cooldown_scope: "rule",
      always_actions: actions.filter((action) => (action as { type: string }).type !== "alert"),
      choices: actions.some((action) => (action as { type: string }).type === "alert")
        ? [{ weight_pct: 100, actions }] : [], expected_revision: 0 });
    expect(rule.status, await rule.clone().text()).toBe(201);
    await test.instance.setFetchFixturesForTest([
      { path: "/oauth2/token", body: { access_token: "fixture-app-token", expires_in: 3_600 } },
      { path: "/helix/users", body: { data: [{ id: raiderId,
        created_at: new Date(Date.now() - 86_400_000).toISOString() }] } }]);
    expect(await test.instance.ingest("channel.raid", "1", `raid-${raiderId}`, Date.now(),
      fixtureFor("channel.raid", { broadcasterId: test.channelId, actorId: raiderId }))).toBe("accepted");
    expect(await test.row(`raid-${raiderId}`)).toMatchObject({ status: "pending_eval" });
    const held = await holdFetchRequest(test.instance, "/helix/users");
    let finished = false;
    const tick = test.instance.runAlarmForTest().then(() => { finished = true; });
    await held.reached();
    return { held, tick, finished: () => finished, raid: `raid-${raiderId}` };
  }

  it("loads within a tick that hangs on the network, before done", async () => {
    const test = await setupPrefetch();
    await listAlert(test);
    await test.enqueue("playing");
    await test.deliver();
    const { held, tick, finished } = await holdTick(test, [{ type: "ignore", count_as: null }]);
    expect(prefetches(test.overlay)).toHaveLength(0);
    await test.enqueue("arriving");
    await vi.waitFor(() => expect(prefetches(test.overlay)).toHaveLength(1));
    expect(finished()).toBe(false);
    expect(await test.row("playing")).toMatchObject({ status: "playing" });
    await held.release();
    await tick;
    expect(prefetches(test.overlay)).toHaveLength(1);
    expect(await wakeDelay(test)).toBeGreaterThan(1_000);
  });

  it("sends nothing to the socket while ingest runs; the load follows as its own task", async () => {
    const test = await setupPrefetch();
    await listAlert(test);
    await test.enqueue("playing");
    await test.deliver();
    const { held, tick } = await holdTick(test, [{ type: "ignore", count_as: null }]);
    const during = await runInDurableObject(test.stub, async (instance) => {
      const target = instance as unknown as { prefetchIfDue(): void;
        ingest(...args: unknown[]): Promise<string> };
      const original = target.prefetchIfDue.bind(target);
      let calls = 0;
      target.prefetchIfDue = () => { calls += 1; original(); };
      const result = await target.ingest("channel.cheer", "1", "during-ingest", Date.now(), {
        ...fixtureFor("channel.cheer", { broadcasterId: test.channelId, actorId: "viewer-fixture" }) },
      { isTest: true, runFx: true });
      const callsAtReturn = calls;
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
      return { result, callsAtReturn, callsLater: calls };
    });
    expect(during).toEqual({ result: "accepted", callsAtReturn: 0, callsLater: 1 });
    await vi.waitFor(() => expect(prefetches(test.overlay)).toHaveLength(1));
    await held.release();
    await tick;
  });

  it("loads for an event whose pending evaluation ends in this tick", async () => {
    const test = await setupPrefetch();
    const { alertId } = await listAlert(test);
    await test.enqueue("playing");
    await test.deliver();
    const { held, tick, raid } = await holdTick(test, [{ type: "alert", alert_id: alertId }]);
    await held.release();
    await tick;
    expect(await test.row(raid)).toMatchObject({ status: "queued" });
    expect(prefetches(test.overlay)).toHaveLength(1);
    expect(await wakeDelay(test)).toBeGreaterThan(1_000);
  });

  it("does not load while the holder is still being prepared", async () => {
    const test = await setupPrefetch();
    await listAlert(test);
    await test.enqueue("playing");
    await test.deliver();
    await test.enqueue("next");
    await test.sql("UPDATE event SET phase = 'prep' WHERE message_id = 'playing'");
    expect(await wakeDelay(test)).toBeGreaterThan(1_000);
    await test.sql("UPDATE event SET phase = 'sent' WHERE message_id = 'playing'");
    expect(await wakeDelay(test)).toBe(0);
  });

  it("does not loop for an invalid alert document", async () => {
    const test = await setupPrefetch();
    const { alertId } = await listAlert(test);
    await test.enqueue("playing");
    await test.deliver();
    await test.sql("UPDATE alert SET doc = '{' WHERE id = ?", alertId);
    await test.enqueue("next");
    await expectSingleAttempt(test, 0);
  });

  it("does not loop for a deleted alert or a malformed plan", async () => {
    const test = await setupPrefetch();
    const { alertId } = await listAlert(test);
    await test.enqueue("playing");
    await test.deliver();
    await test.enqueue("next");
    await test.sql("DELETE FROM alert WHERE id = ?", alertId);
    await expectSingleAttempt(test, 0);
    await test.sql("UPDATE event SET plan = '{' WHERE message_id = 'next'");
    await expectSingleAttempt(test, 0);
  });

  it("does not loop for a head without media", async () => {
    const test = await setupPrefetch();
    await test.useAlert(await test.createAlert(createStandardAlertDocument()));
    await test.enqueue("playing");
    await test.deliver();
    await test.enqueue("next");
    await expectSingleAttempt(test, 0);
  });

  it("does not loop for a replay at the head and reserves nothing for it", async () => {
    const test = await setupPrefetch();
    const { alertId } = await listAlert(test);
    await test.play("original");
    const before = await test.instance.alertMediaStateForTest(alertId);
    await test.enqueue("playing");
    await test.deliver();
    const { media_last_id: lastId } = await test.instance.alertMediaStateForTest(alertId);
    const replay = await test.request(`/events/${String((await test.row("original")).seq)}/replay`, "POST");
    expect(replay.status).toBe(202);
    await expectSingleAttempt(test, 0);
    expect(await test.instance.alertMediaStateForTest(alertId)).toEqual({ ...before, media_last_id: lastId });
  });

  it("does not loop without an overlay media token", async () => {
    const test = await setupPrefetch();
    await listAlert(test);
    await test.enqueue("playing");
    await test.deliver();
    await test.sql("UPDATE kv SET value = '' WHERE key = 'overlay_media_token'");
    await test.enqueue("next");
    await expectSingleAttempt(test, 0);
  });

  it("does not loop when reserving the entry fails", async () => {
    const test = await setupPrefetch();
    await listAlert(test);
    await test.enqueue("playing");
    await test.deliver();
    await test.enqueue("next");
    await runInDurableObject(test.stub, (instance) => {
      (instance as unknown as { mediaRandom: () => number }).mediaRandom = () => { throw new Error("fixture_random"); };
    });
    await expectSingleAttempt(test, 0);
  });

  it("loads only metadata of the fallback video while Topfi may still take the event", async () => {
    const test = await setupPrefetch();
    const { alertId } = await listAlert(test);
    await test.enqueue("playing");
    await test.deliver();
    await test.useActions([{ type: "topfi", fallback_alert_id: alertId, after_busy: "fallback" }]);
    await test.enqueue("topfi");
    await expectSingleAttempt(test, 1);
    expect(prefetches(test.overlay)[0]).toEqual([{ url: expect.any(String) as string, kind: "video" }]);

    await test.sql("UPDATE event SET plan = json_set(plan, '$.topfi.local', 'disabled') WHERE message_id = 'topfi'");
    await expectSingleAttempt(test, 2);
    expect(prefetches(test.overlay)[1]).toEqual([{ ...prefetches(test.overlay)[0]![0]!, full: true }]);
  });

  it("plays the loaded entry for an overtaking event with the same alert and gives the overtaken one a new entry", async () => {
    const test = await setupPrefetch();
    const { alertId } = await listAlert(test, ["a", "b", "c"]);
    await test.enqueue("playing");
    const playing = await test.deliver();
    await test.enqueue("overtaken");
    await expectSingleAttempt(test, 1);
    const loaded = (await test.instance.alertMediaStateForTest(alertId)).media_next_id;
    await test.enqueue("overtaking");
    await test.sql("UPDATE event SET priority = 1 WHERE message_id = 'overtaking'");
    await expectSingleAttempt(test, 2);
    expect(prefetches(test.overlay)[1]).toEqual(prefetches(test.overlay)[0]);

    await test.finish("playing", playing);
    const overtaking = await test.deliver();
    expect(await test.chosen("overtaking")).toBe(loaded);
    await vi.waitFor(() => expect(prefetches(test.overlay)).toHaveLength(3));
    const renewed = (await test.instance.alertMediaStateForTest(alertId)).media_next_id;
    expect(renewed).not.toBe(loaded);
    await test.finish("overtaking", overtaking);
    expect(clip(await test.deliver())?.media?.url).toBe(prefetches(test.overlay)[2]![0]!.url);
    expect(await test.chosen("overtaken")).toBe(renewed);
  });

  it("puts the chosen entry first when the alert has more than ten media", async () => {
    const test = await setupPrefetch();
    const ids = [await test.media("video", "a"), await test.media("video", "b")];
    const layers: VideoLayer[] = [];
    for (let index = 0; index < 11; index += 1) {
      layers.push({ ...videoLayer(await test.media("video", `other-${index}`)), id: `other-${index}` });
    }
    const alertId = await test.createAlert(mediaDocument([]));
    const doc = mediaDocument([...layers, videoLayer(ids[0]!, ids)]);
    await test.sql("UPDATE alert SET doc = ? WHERE id = ?", JSON.stringify(doc), alertId);
    await test.useAlert(alertId);
    await test.enqueue("playing");
    await test.deliver();
    await test.enqueue("next");
    await expectSingleAttempt(test, 1);
    const media = prefetches(test.overlay)[0]!;
    const reserved = (await test.instance.alertMediaStateForTest(alertId)).media_next_id;
    expect(media).toHaveLength(10);
    expect(media[0]).toEqual({ url: expect.stringContaining(reserved === ids[0] ? "media%2Fa" : "media%2Fb") as string,
      kind: "video", full: true });
    expect(media.filter((item) => item.full)).toHaveLength(1);
  });

  it("sends the same media as before for an alert without a list", async () => {
    const test = await setupPrefetch();
    const video = await test.media("video", "plain");
    const sound = await test.sound(2_000);
    await test.useAlert(await test.createAlert(mediaDocument([videoLayer(video)], { sound_media_id: sound })));
    await test.enqueue("playing");
    await test.deliver();
    await test.enqueue("next");
    await expectSingleAttempt(test, 1);
    const token = encodeURIComponent((await test.instance.overlayMediaTokenForTest())!);
    expect(prefetches(test.overlay)[0]).toEqual([
      { url: `/media/${encodeURIComponent("c/fixture/media/plain")}?t=${token}`, kind: "video" },
      { url: `/media/${encodeURIComponent("c/fixture/media/sound")}?t=${token}`, kind: "audio" }]);
  });

  it("keeps the loaded state for a repeated hello and loads again for a new owner", async () => {
    const test = await setupPrefetch();
    await listAlert(test);
    await test.enqueue("playing");
    const playing = await test.deliver();
    test.overlay.socket.send(JSON.stringify({ t: "started", id: playing.id, delivery_id: playing.delivery_id }));
    await test.enqueue("next");
    await expectSingleAttempt(test, 1);
    const key = await prefetchKey(test);

    const helloAt = (await test.instance.ownerHelloAtForTest("overlay"))!;
    test.overlay.socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await test.instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(helloAt));
    expect(await prefetchKey(test)).toBe(key);
    expect(await wakeDelay(test)).toBeGreaterThan(1_000);

    const second = await openOverlay(test.instance, test.channelId);
    expect(await wakeDelay(test)).toBe(0);
    await test.instance.runAlarmForTest();
    expect(prefetches(second)).toEqual(prefetches(test.overlay));
    expect(await wakeDelay(test)).toBeGreaterThan(1_000);

    const secondHelloAt = (await test.instance.ownerHelloAtForTest("overlay"))!;
    test.overlay.socket.send(JSON.stringify({ t: "hello", v: 1, w: 1920, h: 1080 }));
    await vi.waitFor(async () => expect(await test.instance.ownerHelloAtForTest("overlay")).toBeGreaterThan(secondHelloAt));
    expect(await wakeDelay(test)).toBe(0);
  });
});

describe("alert test without rules", () => {
  /** Sends an alert test as `/test` does and returns the stored event. */
  async function alertTest(test: Fixture, id: string, options: Record<string, unknown>, type = "channel.cheer",
    patch: Record<string, unknown> = {}): Promise<string> {
    return test.instance.ingest(type, "1", id, Date.now(), {
      ...fixtureFor(type as "channel.cheer", { broadcasterId: test.channelId, actorId: "viewer-fixture" }), ...patch
    }, { isTest: true, ...options });
  }

  it("plays the alert without a matching rule", async () => {
    const test = await setup();
    const { alertId } = await listAlert(test);
    await test.useActions([{ type: "ignore", count_as: null }]);
    expect(await alertTest(test, "plain", { forceAlertId: alertId })).toBe("accepted");
    expect(await test.row("plain")).toMatchObject({ status: "queued", rule_id: null, is_test: 1 });
    expect(JSON.parse(String((await test.row("plain")).trace))).toMatchObject({ reason: "alert_test", rules: [] });
    const alert = await test.deliver();
    expect(clip(alert)?.media?.url).toBeTruthy();
    await test.finish("plain", alert);
  });

  it("triggers no rule action although a rule matches", async () => {
    const test = await setup();
    const { alertId } = await listAlert(test);
    const other = await test.createAlert(mediaDocument([]));
    await test.useActions([{ type: "alert", alert_id: other }, { type: "ignore", count_as: null }],
      [{ type: "counter", counter: "alert_test_probe", delta: 1 }]);
    await alertTest(test, "single", { forceAlertId: alertId, runFx: true });
    await test.instance.runFxForTest();
    expect(await test.sql("SELECT value FROM counter WHERE name = 'alert_test_probe'")).toEqual([]);
    const stored = await test.plan("single");
    expect(stored.actions).toEqual([{ type: "alert", alert_id: alertId, i: 0, source: "always", state: "pending" }]);
    expect(stored).toMatchObject({ rule_id: null, choice_index: null });
    expect(await test.row("single")).toMatchObject({ rule_id: null, fx_pending: 0 });
  });

  it("plays the forced entry and leaves the columns unchanged", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test, ["a", "b", "c"]);
    await test.instance.setAlertMediaStateForTest(alertId, ids[0]!, ids[1]!);
    const before = await test.instance.alertMediaStateForTest(alertId);
    await alertTest(test, "forced", { forceAlertId: alertId, forceMediaId: ids[2] });
    expect(await test.plan("forced")).toMatchObject({ media_choice: {
      alert_id: alertId, layer_id: "clip", media_id: ids[2], forced: true } });
    const alert = await test.deliver();
    expect(clip(alert)?.media?.url).toContain("media%2Fc");
    expect((await test.render("forced")).media_choice).toEqual({ media_id: ids[2], name: "c", kind: "video" });
    expect(await test.instance.alertMediaStateForTest(alertId)).toEqual(before);
  });

  it("sets media_last_id for a random test", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test);
    await alertTest(test, "random", { forceAlertId: alertId });
    const alert = await test.deliver();
    const id = (await test.chosen("random"))!;
    expect(ids).toContain(id);
    expect(clip(alert)?.media?.url).toContain(id === ids[0] ? "media%2Fa" : "media%2Fb");
    expect(await test.instance.alertMediaStateForTest(alertId)).toMatchObject({ media_last_id: id });
  });

  it("is not held back by the gift recipient filter", async () => {
    const test = await setup();
    const { alertId } = await listAlert(test);
    expect(await alertTest(test, "gift", { forceAlertId: alertId }, "channel.subscribe",
      { is_gift: true })).toBe("accepted");
    expect(await test.row("gift")).toMatchObject({ status: "queued", rule_id: null });
    await test.deliver();
  });

  it("wakes the scheduler like any other event", async () => {
    const test = await setup();
    const { alertId } = await listAlert(test);
    await test.instance.suppressAlarmsForTest(false);
    await alertTest(test, "wake", { forceAlertId: alertId });
    expect(await test.instance.getAlarmForTest()).not.toBeNull();
  });

  it("still enforces the queue limit for alert tests", async () => {
    const test = await setup();
    const { alertId } = await listAlert(test);
    await test.instance.setConfigForTest({ queue_max: 1 });
    for (const id of ["q1", "q2", "q3"]) expect(await alertTest(test, id, { forceAlertId: alertId })).toBe("accepted");
    const states = await test.sql<{ message_id: string; status: string }>(
      "SELECT message_id, status FROM event WHERE message_id IN ('q1','q2','q3') ORDER BY seq");
    expect(states.filter((item) => item.status === "queued")).toHaveLength(1);
    expect(states.filter((item) => item.status === "expired")).toHaveLength(2);
    expect(states.at(-1)).toEqual({ message_id: "q3", status: "queued" });
  });

  it("still reports a repeated message id as duplicate and stores one row", async () => {
    const test = await setup();
    const { alertId } = await listAlert(test);
    expect(await alertTest(test, "twice", { forceAlertId: alertId })).toBe("accepted");
    expect(await alertTest(test, "twice", { forceAlertId: alertId })).toBe("duplicate");
    expect(await test.sql("SELECT 1 FROM event WHERE message_id = 'twice'")).toHaveLength(1);
  });

  it("refuses an alert test for a suspended channel without storing anything", async () => {
    const test = await setup();
    const { alertId } = await listAlert(test);
    await test.instance.setSuspended(true, null, testActor);
    expect(await alertTest(test, "blocked-channel", { forceAlertId: alertId })).toBe("suspended");
    expect(await test.instance.eventByMessageIdForTest("blocked-channel")).toBeNull();
  });

  it("rejects wrong combinations and unknown targets", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test);
    const outside = await test.media("video", "outside");
    const ruleId = (await test.sql<{ id: number }>("SELECT id FROM rule LIMIT 1"))[0]!.id;
    expect(await alertTest(test, "m1", { forceMediaId: ids[0] })).toBe("invalid_input");
    expect(await alertTest(test, "m2", { forceAlertId: alertId, forceRuleId: ruleId })).toBe("invalid_input");
    expect(await alertTest(test, "m3", { forceAlertId: alertId, forceChoice: 0 })).toBe("invalid_input");
    expect(await alertTest(test, "m4", { isTest: false, forceAlertId: alertId })).toBe("invalid_input");
    expect(await alertTest(test, "m5", { forceAlertId: 999_999 })).toBe("force_alert_missing");
    expect(await alertTest(test, "m6", { forceAlertId: alertId, forceMediaId: outside })).toBe("force_media_mismatch");
    expect(await alertTest(test, "m7", { forceAlertId: alertId, forceMediaId: 999_999 })).toBe("force_media_mismatch");
    await test.sql("UPDATE media SET pending_deletion = 1 WHERE id = ?", ids[0]!);
    expect(await alertTest(test, "m8", { forceAlertId: alertId, forceMediaId: ids[0] })).toBe("force_media_mismatch");
    for (const id of ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"]) expect(await test.instance.eventByMessageIdForTest(id)).toBeNull();
  });

  it("rejects a test whose alert id was reused by another record", async () => {
    const test = await setup();
    const { alertId } = await listAlert(test);
    const recordId = (await test.sql<{ record_id: string }>("SELECT record_id FROM alert WHERE id = ?", alertId))[0]!.record_id;
    expect(await alertTest(test, "r1", { forceAlertId: alertId, forceAlertRecordId: recordId })).toBe("accepted");
    expect(await alertTest(test, "r2", { forceAlertRecordId: recordId })).toBe("invalid_input");
    expect(await alertTest(test, "r3", { forceAlertId: alertId, forceAlertRecordId: "" })).toBe("invalid_input");
    expect(await alertTest(test, "r4", { forceAlertId: alertId, forceAlertRecordId: 7 })).toBe("invalid_input");
    // Another editor deleted the alert with the highest id and created a new one: the id is handed out again.
    await test.sql("DELETE FROM alert WHERE id = ?", alertId);
    await test.sql("INSERT INTO alert (id, name, doc, updated_at, record_id) VALUES (?, 'Replacement', '{}', 0, 'other-record')", alertId);
    expect(await alertTest(test, "r5", { forceAlertId: alertId, forceAlertRecordId: recordId })).toBe("force_alert_missing");
    expect(await test.instance.eventByMessageIdForTest("r5")).toBeNull();
    expect(await alertTest(test, "r6", { forceAlertId: alertId, forceAlertRecordId: "other-record" })).toBe("accepted");
  });
});

describe("blocked person", () => {
  const states = (list: Array<"normal" | "neutral">): Partial<VideoLayer> => ({ states: list });

  it("shows the neutral scene: no clip when the layer is normal-only, and its length comes from the neutral state", async () => {
    const test = await setup();
    const a = await test.media("video", "a", 9_000);
    const b = await test.media("video", "b", 9_000);
    const alertId = await test.createAlert(mediaDocument([videoLayer(a, [a, b], states(["normal"]))],
      { duration: { mode: "media", min_ms: 2_000, max_ms: 30_000, exact: true } }));
    await test.useAlert(alertId);
    await test.enqueue("person");
    await test.enqueue("blocked-person");
    await test.sql("UPDATE event SET blocked = 1 WHERE message_id = 'blocked-person'");
    const normal = await test.deliver();
    expect(normal.scene.visible_ms).toBe(9_000);
    await test.finish("person", normal);
    const neutral = await test.deliver();
    expect(clip(neutral)).toBeUndefined();
    expect(neutral.scene.visible_ms).toBe(2_000);
    expect(await test.chosen("blocked-person")).toEqual(expect.any(Number));
  });

  it("keeps the clip and its length when the layer is also shown in the neutral state", async () => {
    const test = await setup();
    const a = await test.media("video", "a", 9_000);
    const b = await test.media("video", "b", 5_000);
    const alertId = await test.createAlert(mediaDocument([videoLayer(a, [a, b], states(["normal", "neutral"]))],
      { duration: { mode: "media", min_ms: 2_000, max_ms: 30_000, exact: true } }));
    await test.useAlert(alertId);
    await test.enqueue("blocked-visible");
    await test.sql("UPDATE event SET blocked = 1 WHERE message_id = 'blocked-visible'");
    const alert = await test.deliver();
    const chosen = (await test.chosen("blocked-visible"))!;
    expect(clip(alert)?.media?.url).toContain(chosen === a ? "media%2Fa" : "media%2Fb");
    expect(alert.scene.visible_ms).toBe(chosen === a ? 9_000 : 5_000);
  });
});

describe("event log without a visible list layer", () => {
  const eventList = async (test: Fixture): Promise<Array<{ message_id: string; summary: string }>> =>
    (await (await test.request("/events")).json() as { events: Array<{ message_id: string; summary: string }> }).events;
  const detail = async (test: Fixture, id: string) => await (await test.request(
    `/events/${String((await test.row(id)).seq)}`)).json() as { playback: { media_choice: unknown } };
  const normalOnly = async (test: Fixture): Promise<number[]> => {
    const a = await test.media("video", "a", 9_000);
    const b = await test.media("video", "b", 9_000);
    await test.useAlert(await test.createAlert(mediaDocument([videoLayer(a, [a, b], { states: ["normal"] })])));
    return [a, b];
  };
  const expectNoMedium = async (test: Fixture, id: string): Promise<void> => {
    expect((await test.render(id)).media_choice).toBeUndefined();
    expect((await eventList(test)).find((item) => item.message_id === id)!.summary).not.toMatch(/ · [ab]$/u);
    expect((await detail(test, id)).playback.media_choice).toBeNull();
  };

  it("names no clip for an anonymous cheer, but keeps the plan's choice and the last entry", async () => {
    const test = await setup();
    await normalOnly(test);
    const alertId = (await test.sql<{ id: number }>("SELECT max(id) AS id FROM alert"))[0]!.id;
    const alert = await test.play("anonymous", { is_anonymous: true });
    expect(clip(alert)).toBeUndefined();
    await expectNoMedium(test, "anonymous");
    expect(await test.chosen("anonymous")).toEqual(expect.any(Number));
    expect((await test.instance.alertMediaStateForTest(alertId)).media_last_id).toBe(await test.chosen("anonymous"));
  });

  it("names no clip after a redelivery either and chooses the same entry", async () => {
    const test = await setup();
    await normalOnly(test);
    await test.enqueue("again", { is_anonymous: true });
    await test.deliver();
    const choice = await test.chosen("again");
    test.overlay.socket.close();
    await vi.waitFor(async () => expect(await test.row("again")).toMatchObject({ status: "queued", delivery_attempts: 1 }));
    await test.instance.setMediaRandomForTest([0.99, 0, 0.5]);
    const second = await openOverlay(test.instance, test.channelId);
    const again = await test.deliver(second);
    expect(clip(again)).toBeUndefined();
    expect(await test.chosen("again")).toBe(choice);
    await test.finish("again", again, second);
    await expectNoMedium(test, "again");
  });

  it("still names the clip when the layer is visible, and a replay of the anonymous event names none", async () => {
    const test = await setup();
    await normalOnly(test);
    await test.play("visible");
    expect((await eventList(test)).find((item) => item.message_id === "visible")!.summary).toMatch(/ · [ab]$/u);
    expect((await detail(test, "visible")).playback.media_choice).toMatchObject({ kind: "video" });
    await test.play("hidden", { is_anonymous: true });
    const response = await test.request(`/events/${String((await test.row("hidden")).seq)}/replay`, "POST");
    expect(response.status).toBe(202);
    const { message_id: replayId } = await response.json() as { message_id: string };
    await test.deliver();
    expect((await test.render(replayId)).media_choice).toBeUndefined();
    expect((await detail(test, replayId)).playback.media_choice).toBeNull();
    expect((await eventList(test)).find((item) => item.message_id === replayId)!.summary).not.toMatch(/ · [ab]$/u);
  });
});

describe("event log and media library", () => {
  const eventList = async (test: Fixture): Promise<Array<{ message_id: string; summary: string }>> =>
    (await (await test.request("/events")).json() as { events: Array<{ message_id: string; summary: string }> }).events;
  const detail = async (test: Fixture, id: string) => await (await test.request(
    `/events/${String((await test.row(id)).seq)}`)).json() as { playback: { media_choice: unknown } };

  it("names the played entry in list and detail after rename and delete", async () => {
    const test = await setup();
    const { ids } = await listAlert(test, ["a", "b"]);
    await test.play("named");
    const played = (await test.render("named")).media_choice as { media_id: number; name: string };
    const plain = (await eventList(test)).find((item) => item.message_id === "named")!.summary;
    expect(plain).toMatch(/ · [ab]$/u);
    await test.request(`/media/${String(ids[0])}`, "PATCH", { name: "renamed" });
    await test.sql("UPDATE media SET pending_deletion = 1 WHERE id = ?", ids[1]!);
    await test.sql("DELETE FROM media WHERE id = ?", ids[1]!);
    expect((await eventList(test)).find((item) => item.message_id === "named")!.summary).toBe(plain);
    expect((await detail(test, "named")).playback.media_choice).toEqual({ ...played, kind: "video" });
  });

  it("names the same entry for a replay", async () => {
    const test = await setup();
    await listAlert(test, ["a", "b"]);
    await test.play("source");
    const response = await test.request(`/events/${String((await test.row("source")).seq)}/replay`, "POST");
    const { message_id: replayId } = await response.json() as { message_id: string };
    await test.deliver();
    const original = (await detail(test, "source")).playback.media_choice;
    expect(original).toMatchObject({ kind: "video" });
    expect((await detail(test, replayId)).playback.media_choice).toEqual(original);
    const list = await eventList(test);
    const suffix = (id: string) => list.find((item) => item.message_id === id)!.summary.split(" · ").at(-1);
    expect(suffix(replayId)).toBe(suffix("source"));
  });

  it("keeps the summary of an event without a choice", async () => {
    const test = await setup();
    const video = await test.media("video", "plain");
    await test.useAlert(await test.createAlert(mediaDocument([videoLayer(video)])));
    await test.play("plain");
    const summary = (await eventList(test)).find((item) => item.message_id === "plain")!.summary;
    expect(summary).not.toContain("plain");
    expect(summary).not.toContain("undefined");
    expect((await detail(test, "plain")).playback.media_choice).toBeNull();
  });

  it("lists an entry that is both in a layer and in the list once for that alert", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test, ["a", "b"]);
    const listed = await (await test.request("/media")).json() as { media: Array<{ id: number;
      used_by: Array<{ kind: string; id: number; layer?: string }> }> };
    const refs = (id: number) => listed.media.find((item) => item.id === id)!.used_by.filter((ref) => ref.kind === "alert" && ref.id === alertId);
    expect(refs(ids[0]!)).toEqual([expect.objectContaining({ layer: "Clip" })]);
    expect(refs(ids[1]!)).toEqual([expect.objectContaining({ layer: "Medienliste" })]);
  });

  it("protects an entry that is only in a list and names the alert once", async () => {
    const test = await setup();
    const { alertId, ids } = await listAlert(test, ["a", "b"]);
    for (const id of ids) {
      const response = await test.request(`/media/${String(id)}`, "DELETE", {});
      expect(response.status).toBe(409);
      const body = await response.json() as { error: string; used_by: Array<{ kind: string; id: number }> };
      expect(body.error).toBe("in_use");
      expect(body.used_by.filter((ref) => ref.kind === "alert" && ref.id === alertId)).toHaveLength(1);
    }
  });
});
